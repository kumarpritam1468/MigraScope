/**
 * Transaction context of each statement in a migration file.
 *
 * Locks are held until the end of the transaction, so the rule engine needs to know which
 * statements share a transaction, and which `lock_timeout` / `statement_timeout` is in force when
 * each statement runs.
 */
import type { FuncCall, Node } from "@pgsql/types";
import { constText, strs, walk } from "./ast.js";
import type { Operation } from "./operations.js";
import type { ParsedMigration } from "./parser.js";

export type TransactionMode =
  /** Each statement commits on its own (psql without -1, golang-migrate). */
  | "autocommit"
  /** Inside an explicit BEGIN … COMMIT written in the file. */
  | "explicit"
  /** The migration tool wraps the whole file in one transaction (Flyway, goose, dbmate, Rails…). */
  | "implicit";

export interface SettingValue {
  /** As written: `2s`, `5000`, `0`. */
  value: string;
  /** Parsed to milliseconds (both timeouts default to ms). `0` = disabled. `null` if unparsable. */
  ms: number | null;
  /** Index of the statement that set it. */
  setBy: number;
  local: boolean;
}

export interface TransactionContext {
  transactionId: number;
  mode: TransactionMode;
  /** In force when the statement starts (its own SET is not counted). */
  lockTimeout: SettingValue | null;
  statementTimeout: SettingValue | null;
}

export interface TransactionBlock {
  id: number;
  mode: TransactionMode;
  /** Statement indexes, in order. */
  statements: number[];
  end: "commit" | "rollback" | "end_of_file" | "statement";
}

export type TransactionWarningCode =
  | "begin_inside_transaction"
  | "commit_outside_transaction"
  | "unterminated_transaction"
  | "set_local_outside_transaction";

export interface TransactionWarning {
  code: TransactionWarningCode;
  statementIndex: number;
  message: string;
}

export interface TransactionAnalysis {
  /** Was the file wrapped in a transaction by the tool (after directives)? */
  transactional: boolean;
  /** One entry per statement, same order as the statements. */
  contexts: TransactionContext[];
  blocks: TransactionBlock[];
  warnings: TransactionWarning[];
}

export interface StatementForTransactions {
  ast: Node;
  operations: Operation[];
}

const TRACKED = ["lock_timeout", "statement_timeout"] as const;
type Tracked = (typeof TRACKED)[number];
type Settings = Partial<Record<Tracked, SettingValue>>;

export function analyzeTransactions(
  statements: StatementForTransactions[],
  options: { transactional: boolean },
): TransactionAnalysis {
  const blocks: TransactionBlock[] = [];
  const contexts: TransactionContext[] = [];
  const warnings: TransactionWarning[] = [];
  let session: Settings = {};
  let local: Settings = {};
  let snapshot: Settings = {};
  let open: TransactionBlock | null = null;

  const begin = (mode: TransactionMode): TransactionBlock => {
    const block: TransactionBlock = { id: blocks.length, mode, statements: [], end: "end_of_file" };
    blocks.push(block);
    snapshot = { ...session };
    return block;
  };
  const finish = (end: TransactionBlock["end"]) => {
    if (!open) return;
    open.end = end;
    if (end === "rollback") session = { ...snapshot };
    local = {};
    open = null;
  };

  if (options.transactional) open = begin("implicit");

  statements.forEach((stmt, index) => {
    const tx = stmt.operations.find((op) => op.kind === "transaction");
    let block: TransactionBlock;
    if (tx?.kind === "transaction" && tx.action === "begin") {
      if (open) {
        warnings.push({
          code: "begin_inside_transaction",
          statementIndex: index,
          message:
            open.mode === "implicit"
              ? "BEGIN inside a file the migration tool already wraps in a transaction: PostgreSQL ignores it (WARNING: there is already a transaction in progress), and the next COMMIT ends the tool's transaction early."
              : "BEGIN inside an open transaction is ignored by PostgreSQL.",
        });
      } else open = begin("explicit");
      block = open;
    } else if (open) {
      block = open;
    } else {
      block = begin("autocommit");
      block.end = "statement";
    }
    block.statements.push(index);
    contexts.push({
      transactionId: block.id,
      mode: block.mode,
      lockTimeout: local.lock_timeout ?? session.lock_timeout ?? null,
      statementTimeout: local.statement_timeout ?? session.statement_timeout ?? null,
    });

    // Apply this statement's settings after recording the context it runs under.
    for (const change of settingChanges(stmt)) {
      if (change.local && block.mode === "autocommit") {
        warnings.push({
          code: "set_local_outside_transaction",
          statementIndex: index,
          message: `SET LOCAL ${change.name ?? ""} outside a transaction block has no effect.`,
        });
        continue;
      }
      const target = change.local ? local : session;
      if (change.name === null) {
        // RESET ALL
        session = {};
        local = {};
      } else if (change.value === null) {
        delete target[change.name];
        if (!change.local) delete local[change.name];
      } else {
        target[change.name] = {
          value: change.value,
          ms: parseDurationMs(change.value),
          setBy: index,
          local: change.local,
        };
        if (!change.local) delete local[change.name];
      }
    }

    if (tx?.kind === "transaction" && (tx.action === "commit" || tx.action === "rollback")) {
      if (block.mode === "autocommit") {
        warnings.push({
          code: "commit_outside_transaction",
          statementIndex: index,
          message: `${tx.action.toUpperCase()} without an open transaction does nothing.`,
        });
      } else {
        const mode = block.mode;
        finish(tx.action);
        // COMMIT AND CHAIN starts a new transaction right away.
        if (tx.chain) open = begin(mode === "implicit" ? "explicit" : mode);
      }
    } else if (block.mode === "autocommit") {
      local = {};
    }
  });

  if (open) {
    const block: TransactionBlock = open;
    if (block.mode === "explicit") {
      warnings.push({
        code: "unterminated_transaction",
        statementIndex: block.statements[0] ?? 0,
        message:
          "BEGIN without COMMIT: the transaction stays open until the end of the file. Unless the tool commits it, it is rolled back when the session ends.",
      });
      finish("end_of_file");
    } else finish("commit"); // the tool commits its wrapper transaction
  }

  return { transactional: options.transactional, contexts, blocks, warnings };
}

interface SettingChange {
  /** null = RESET ALL */
  name: Tracked | null;
  /** null = reset to default */
  value: string | null;
  local: boolean;
}

function isTracked(name: string | null): name is Tracked {
  return name !== null && (TRACKED as readonly string[]).includes(name);
}

function settingChanges(stmt: StatementForTransactions): SettingChange[] {
  const changes: SettingChange[] = [];
  for (const op of stmt.operations) {
    if (op.kind !== "set") continue;
    if (op.action === "reset_all") changes.push({ name: null, value: null, local: false });
    else if (isTracked(op.name)) changes.push({ name: op.name, value: op.value, local: op.local });
  }
  // SELECT set_config('lock_timeout', '2s', false)
  if (stmt.operations.some((op) => op.kind === "select")) {
    walk(stmt.ast, (type, inner) => {
      if (type !== "FuncCall") return;
      const call = inner as FuncCall;
      const names = strs(call.funcname);
      if (names[names.length - 1] !== "set_config" || call.args?.length !== 3) return;
      const [name, value, isLocal] = call.args.map(constText);
      if (typeof name !== "string" || !isTracked(name.toLowerCase())) return;
      changes.push({
        name: name.toLowerCase() as Tracked,
        value: typeof value === "string" ? value : null,
        local: isLocal === "true",
      });
    });
  }
  return changes;
}

const UNIT_MS: Record<string, number> = {
  us: 0.001,
  ms: 1,
  s: 1000,
  min: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** `2s` → 2000, `5000` → 5000, `1min` → 60000. Bare numbers are milliseconds. */
export function parseDurationMs(value: string): number | null {
  const m = value.trim().match(/^(\d+(?:\.\d+)?)\s*(us|ms|s|min|h|d)?$/i);
  if (!m) return null;
  return Number(m[1]) * UNIT_MS[(m[2] ?? "ms").toLowerCase()]!;
}

// ---------------------------------------------------------------------------------------------
// Statements that cannot run inside a transaction block
// ---------------------------------------------------------------------------------------------

const NO_TRANSACTION_NODES = new Set([
  "CreatedbStmt",
  "DropdbStmt",
  "CreateTableSpaceStmt",
  "DropTableSpaceStmt",
  "AlterSystemStmt",
]);

/**
 * True when PostgreSQL refuses to run the statement inside a transaction block
 * ("… cannot run inside a transaction block").
 */
export function requiresAutocommit(
  nodeType: string,
  operations: Operation[],
  pgVersion = 12,
): boolean {
  if (NO_TRANSACTION_NODES.has(nodeType)) return true;
  return operations.some((op) => {
    switch (op.kind) {
      case "create_index":
      case "drop_index":
        return op.concurrent;
      case "reindex":
        return op.concurrent || op.target === "database" || op.target === "system";
      case "vacuum":
        return true; // ANALYZE alone (kind "analyze") is fine in a transaction
      case "detach_partition":
        return op.concurrent && !op.finalize;
      case "alter_enum":
        return op.action === "add_value" && pgVersion < 12;
      default:
        return false;
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Migration tool directives written as comments
// ---------------------------------------------------------------------------------------------

export interface MigrationDirectives {
  tool: "goose" | "dbmate" | null;
  /** `false` when the file opts out of the tool's transaction; `null` = no directive. */
  transactional: boolean | null;
  /** Byte range of the "up" migration when the file also holds a "down" section. */
  upSection: { start: number; end: number } | null;
}

/**
 * goose:  `-- +goose Up`, `-- +goose Down`, `-- +goose NO TRANSACTION`
 * dbmate: `-- migrate:up transaction:false`, `-- migrate:down`
 * (Flyway's `executeInTransaction` lives in a separate `.conf` file; Rails/Django/Knex use code.)
 */
export function detectDirectives(parsed: ParsedMigration): MigrationDirectives {
  const result: MigrationDirectives = { tool: null, transactional: null, upSection: null };
  let upStart: number | null = null;
  const downStarts: number[] = [];
  for (const c of parsed.comments) {
    if (c.kind !== "line") continue;
    const text = c.text.replace(/^--\s*/, "");
    let m: RegExpMatchArray | null;
    if ((m = text.match(/^\+goose\s+(up|down|no\s+transaction)\b/i))) {
      result.tool = "goose";
      const word = m[1]!.toLowerCase();
      if (word === "up") upStart ??= c.end.offset;
      else if (word === "down") downStarts.push(c.start.offset);
      else result.transactional = false;
    } else if ((m = text.match(/^migrate:(up|down)\b(.*)$/i))) {
      result.tool = "dbmate";
      if (m[1]!.toLowerCase() === "up") {
        upStart ??= c.end.offset;
        if (/\btransaction:\s*false\b/i.test(m[2]!)) result.transactional = false;
      } else downStarts.push(c.start.offset);
    }
  }
  if (upStart !== null) {
    const start = upStart;
    const end = downStarts.find((d) => d > start) ?? parsed.source.length;
    result.upSection = { start, end };
  } else if (downStarts.length > 0) {
    result.upSection = { start: 0, end: downStarts[0]! };
  }
  return result;
}
