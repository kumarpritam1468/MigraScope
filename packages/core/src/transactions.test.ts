import { describe, expect, it } from "vitest";
import { analyzeMigrationFiles, type ClassifiedMigration } from "./migration.js";
import { parseDurationMs } from "./transactions.js";

async function analyze(sql: string, transactional = false): Promise<ClassifiedMigration> {
  const { migrations } = await analyzeMigrationFiles([{ path: "m.sql", sql }], { transactional });
  return migrations[0]!;
}

/** `mode#id` per statement, plus lock_timeout when set. */
function txs(m: ClassifiedMigration): string[] {
  return m.statements.map(
    (s) =>
      `${s.tx.mode}#${s.tx.transactionId}${s.tx.lockTimeout ? `@${s.tx.lockTimeout.value}` : ""}`,
  );
}

describe("transaction context", () => {
  it("autocommit: each statement is its own transaction; session SET carries over", async () => {
    const m = await analyze(
      "ALTER TABLE t ADD a int;\nSET lock_timeout = '2s';\nALTER TABLE t ADD b int;",
    );
    expect(txs(m)).toEqual(["autocommit#0", "autocommit#1", "autocommit#2@2s"]);
    expect(m.statements[2]!.tx.lockTimeout).toMatchObject({ ms: 2000, setBy: 1, local: false });
  });

  it("explicit BEGIN/COMMIT groups statements; SET LOCAL ends with the transaction", async () => {
    const m = await analyze(
      "BEGIN;\nSET LOCAL lock_timeout = '1s';\nALTER TABLE t ADD a int;\nCOMMIT;\nALTER TABLE t ADD b int;",
    );
    expect(txs(m)).toEqual([
      "explicit#0",
      "explicit#0",
      "explicit#0@1s",
      "explicit#0@1s",
      "autocommit#1",
    ]);
    expect(m.transactions.blocks.map((b) => [b.mode, b.statements, b.end])).toEqual([
      ["explicit", [0, 1, 2, 3], "commit"],
      ["autocommit", [4], "statement"],
    ]);
  });

  it("ROLLBACK reverts session SETs made inside the transaction", async () => {
    const m = await analyze("BEGIN;\nSET lock_timeout = '1s';\nROLLBACK;\nSELECT 1;");
    expect(m.statements[3]!.tx.lockTimeout).toBeNull();
  });

  it("the tool's implicit transaction wraps the file; a COMMIT inside ends it early", async () => {
    const m = await analyze("ALTER TABLE t ADD a int;\nCOMMIT;\nALTER TABLE t ADD b int;", true);
    expect(txs(m)).toEqual(["implicit#0", "implicit#0", "autocommit#1"]);
    const wrapped = await analyze("ALTER TABLE t ADD a int;\nUPDATE t SET a = 1;", true);
    expect(wrapped.transactions.blocks).toEqual([
      { id: 0, mode: "implicit", statements: [0, 1], end: "commit" },
    ]);
  });

  it("warns about BEGIN in a wrapped file, stray COMMIT, unterminated BEGIN, SET LOCAL outside a transaction", async () => {
    expect(
      (await analyze("BEGIN;\nSELECT 1;", true)).transactions.warnings.map((w) => w.code),
    ).toEqual(["begin_inside_transaction"]);
    expect((await analyze("COMMIT;")).transactions.warnings.map((w) => w.code)).toEqual([
      "commit_outside_transaction",
    ]);
    const open = await analyze("BEGIN;\nALTER TABLE t ADD a int;");
    expect(open.transactions.warnings.map((w) => w.code)).toEqual(["unterminated_transaction"]);
    expect(open.transactions.blocks[0]!.end).toBe("end_of_file");
    const local = await analyze("SET LOCAL lock_timeout = '1s';\nALTER TABLE t ADD a int;");
    expect(local.transactions.warnings.map((w) => w.code)).toEqual([
      "set_local_outside_transaction",
    ]);
    expect(local.statements[1]!.tx.lockTimeout).toBeNull();
  });

  it("tracks RESET, RESET ALL, statement_timeout and set_config()", async () => {
    const m = await analyze(
      [
        "SET lock_timeout = 500;",
        "SET statement_timeout = '1min';",
        "SELECT 1;",
        "RESET lock_timeout;",
        "SELECT 2;",
        "SELECT set_config('lock_timeout', '3s', false);",
        "SELECT 3;",
        "RESET ALL;",
        "SELECT 4;",
      ].join("\n"),
    );
    const at = (i: number) => [
      m.statements[i]!.tx.lockTimeout?.ms ?? null,
      m.statements[i]!.tx.statementTimeout?.ms ?? null,
    ];
    expect(at(2)).toEqual([500, 60_000]);
    expect(at(4)).toEqual([null, 60_000]);
    expect(at(6)).toEqual([3000, 60_000]);
    expect(at(8)).toEqual([null, null]);
  });

  it("flags statements that cannot run in a transaction block", async () => {
    const m = await analyze(
      [
        "CREATE INDEX CONCURRENTLY i ON t (a);",
        "CREATE INDEX j ON t (a);",
        "DROP INDEX CONCURRENTLY i;",
        "REINDEX TABLE CONCURRENTLY t;",
        "VACUUM t;",
        "ANALYZE t;",
        "ALTER TABLE p DETACH PARTITION c CONCURRENTLY;",
        "ALTER TYPE e ADD VALUE 'x';",
      ].join("\n"),
    );
    expect(m.statements.map((s) => s.requiresAutocommit)).toEqual([
      true,
      false,
      true,
      true,
      true,
      false,
      true,
      false,
    ]);
  });
});

describe("migration tool directives", () => {
  it("goose: only the Up section, and NO TRANSACTION overrides the config", async () => {
    const sql = [
      "-- +goose NO TRANSACTION",
      "-- +goose Up",
      "CREATE INDEX CONCURRENTLY i ON t (a);",
      "-- +goose Down",
      "DROP INDEX i;",
    ].join("\n");
    const m = await analyze(sql, true);
    expect(m.directives).toMatchObject({ tool: "goose", transactional: false });
    expect(m.transactions.transactional).toBe(false);
    expect(m.statements.map((s) => s.nodeType)).toEqual(["IndexStmt"]);
    expect(m.statements[0]!.tx.mode).toBe("autocommit");
    expect(m.skippedDownStatements).toBe(1);
  });

  it("dbmate: migrate:up transaction:false and migrate:down", async () => {
    const sql = [
      "-- migrate:up transaction:false",
      "CREATE INDEX CONCURRENTLY i ON t (a);",
      "",
      "-- migrate:down",
      "DROP INDEX i;",
    ].join("\n");
    const m = await analyze(sql, true);
    expect(m.directives).toMatchObject({ tool: "dbmate", transactional: false });
    expect(m.statements).toHaveLength(1);
  });

  it("no directives: the whole file, config decides", async () => {
    const m = await analyze("SELECT 1;", true);
    expect(m.directives).toEqual({ tool: null, transactional: null, upSection: null });
    expect(m.statements[0]!.tx.mode).toBe("implicit");
  });
});

describe("parseDurationMs", () => {
  it.each([
    ["2s", 2000],
    ["5000", 5000],
    ["1.5s", 1500],
    ["1min", 60_000],
    ["250ms", 250],
    ["2 s", 2000],
    ["0", 0],
    ["1h", 3_600_000],
    ["soon", null],
  ])("%s → %s", (input, ms) => {
    expect(parseDurationMs(input)).toBe(ms);
  });
});
