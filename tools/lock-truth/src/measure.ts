import pg from "pg";
import { blocksReads, blocksWrites, isLockMode, strongest, type LockMode } from "@pgsim/rules";
import type { Fixture, FixtureStatement } from "./fixtures.js";

type PgClient = pg.Client;

export type Effect = "meta" | "scan" | "index_build" | "rewrite" | "new_file";

export interface RelationLock {
  relation: string;
  /** pg_class.relkind: r table, p partitioned, m matview, i/I index, S sequence */
  relkind: string;
  mode: LockMode;
  /** For index locks: the table the index belongs to. */
  table?: string;
  /** false if the lock was only ever seen as requested (waiting). */
  granted: boolean;
  /** The request was seen waiting at least once (it conflicted with another session). */
  waited: boolean;
}

export interface Probe {
  /** A plain SELECT on the table could not get its lock while the statement's locks were held. */
  readsBlocked: boolean | null;
  /** A ROW EXCLUSIVE lock (INSERT/UPDATE/DELETE) could not be acquired. */
  writesBlocked: boolean | null;
}

export interface StatementResult {
  index: number;
  sql: string;
  nodeType: string;
  /** transaction: run in BEGIN..COMMIT, locks read from the same session (exact).
   *  sampled: cannot run in a transaction; locks sampled from another session. */
  method: "transaction" | "sampled" | "session-setting";
  ok: boolean;
  error?: { code?: string; message: string };
  durationMs: number;
  locks: RelationLock[];
  /** Strongest lock per table/matview (indexes and sequences excluded). */
  tableLocks: Record<string, LockMode>;
  /** Strongest lock on any index of each table. AE on an index blocks reads of the table too,
   *  because the planner locks every index of a table it plans against. */
  indexLocks: Record<string, LockMode>;
  effect: Effect | null;
  rewritten: string[];
  indexesRebuilt: string[];
  indexesCreated: string[];
  dropped: string[];
  /** Tables whose tuples were all read (seq + index fetches ≥ 90% of reltuples). null = not measurable (sampled). */
  scanned: string[] | null;
  tuplesRead: Record<string, number> | null;
  probes: Record<string, Probe>;
  /** Probe result disagrees with the conflict matrix applied to the observed lock. */
  probeMismatch: string[];
  /** Wait events observed while sampling (e.g. "Lock:relation", "Lock:virtualxid"). */
  waitEvents?: string[];
}

export interface FixtureResult {
  id: string;
  file: string;
  expect: Fixture["expect"];
  table: string;
  skipped?: string;
  setupError?: string;
  statements: StatementResult[];
}

interface RelInfo {
  oid: number;
  name: string;
  kind: string;
  relfilenode: number;
  reltuples: number;
  /** For indexes: owning table name. */
  table?: string;
}

export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

const TABLE_KINDS = new Set(["r", "p", "m"]);
const INDEX_KINDS = new Set(["i", "I"]);

async function snapshot(c: PgClient): Promise<Map<number, RelInfo>> {
  const { rows } = await c.query<{
    oid: string;
    name: string;
    kind: string;
    relfilenode: string;
    reltuples: number;
    table_name: string | null;
  }>(`
    SELECT c.oid::bigint AS oid, c.relname AS name, c.relkind::text AS kind,
           c.relfilenode::bigint AS relfilenode, c.reltuples::float8 AS reltuples,
           t.relname AS table_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_index i ON i.indexrelid = c.oid
    LEFT JOIN pg_class t ON t.oid = i.indrelid
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','m','i','I','S')`);
  return new Map(
    rows.map((r) => [
      Number(r.oid),
      {
        oid: Number(r.oid),
        name: r.name,
        kind: r.kind,
        relfilenode: Number(r.relfilenode),
        reltuples: r.reltuples,
        table: r.table_name ?? undefined,
      },
    ]),
  );
}

async function ownLocks(c: PgClient): Promise<{ oid: number; mode: string; granted: boolean }[]> {
  const { rows } = await c.query<{ oid: string; mode: string; granted: boolean }>(`
    SELECT relation::bigint AS oid, mode, granted FROM pg_locks
    WHERE pid = pg_backend_pid() AND locktype = 'relation'
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
  return rows.map((r) => ({ oid: Number(r.oid), mode: r.mode, granted: r.granted }));
}

async function xactTuplesRead(c: PgClient): Promise<Map<number, number>> {
  const { rows } = await c.query<{ relid: string; n: string }>(`
    SELECT relid::bigint AS relid, (coalesce(seq_tup_read,0) + coalesce(idx_tup_fetch,0))::bigint AS n
    FROM pg_stat_xact_user_tables`);
  return new Map(rows.map((r) => [Number(r.relid), Number(r.n)]));
}

function pgError(e: unknown): { code?: string; message: string } {
  const err = e as { code?: string; message?: string };
  return { code: err.code, message: err.message ?? String(e) };
}

async function probeTable(probe: PgClient, rel: RelInfo): Promise<Probe> {
  const run = async (sql: string): Promise<boolean | null> => {
    try {
      await probe.query("BEGIN");
      await probe.query("SET LOCAL lock_timeout = '50ms'");
      await probe.query(sql);
      return false;
    } catch (e) {
      const { code } = pgError(e);
      return code === "55P03" ? true : null; // lock_not_available
    } finally {
      await probe.query("ROLLBACK").catch(() => undefined);
    }
  };
  const name = `public.${quoteIdent(rel.name)}`;
  return {
    readsBlocked: await run(`SELECT 1 FROM ${name} LIMIT 0`),
    writesBlocked:
      rel.kind === "m" ? null : await run(`LOCK TABLE ONLY ${name} IN ROW EXCLUSIVE MODE`),
  };
}

function classify(
  pre: Map<number, RelInfo>,
  post: Map<number, RelInfo>,
  tuplesRead: Map<number, number> | null,
): Pick<
  StatementResult,
  | "effect"
  | "rewritten"
  | "indexesRebuilt"
  | "indexesCreated"
  | "dropped"
  | "scanned"
  | "tuplesRead"
> {
  const rewritten: string[] = [];
  const indexesRebuilt: string[] = [];
  const dropped: string[] = [];
  // ALTER COLUMN TYPE and REINDEX CONCURRENTLY recreate indexes under a new OID with the same
  // name. Same relfilenode => the old file was reused (no build); different => rebuilt.
  const postIndexByName = new Map(
    [...post.values()].filter((r) => INDEX_KINDS.has(r.kind)).map((r) => [r.name, r]),
  );
  const preIndexNames = new Set(
    [...pre.values()].filter((r) => INDEX_KINDS.has(r.kind)).map((r) => r.name),
  );
  for (const [oid, before] of pre) {
    const isIndex = INDEX_KINDS.has(before.kind);
    const after = post.get(oid) ?? (isIndex ? postIndexByName.get(before.name) : undefined);
    if (!after) {
      dropped.push(before.name);
      continue;
    }
    if (before.relfilenode === 0 || before.relfilenode === after.relfilenode) continue;
    if (TABLE_KINDS.has(before.kind)) rewritten.push(before.name);
    else if (isIndex) indexesRebuilt.push(before.name);
  }
  const indexesCreated = [...post.values()]
    .filter((r) => INDEX_KINDS.has(r.kind) && !pre.has(r.oid) && !preIndexNames.has(r.name))
    .map((r) => r.name);

  let scanned: string[] | null = null;
  let readCounts: Record<string, number> | null = null;
  if (tuplesRead) {
    scanned = [];
    readCounts = {};
    for (const [oid, n] of tuplesRead) {
      const rel = pre.get(oid) ?? post.get(oid);
      if (!rel || n === 0) continue;
      readCounts[rel.name] = n;
      const rows = pre.get(oid)?.reltuples ?? 0;
      if (rows > 0 && n >= rows * 0.9) scanned.push(rel.name);
    }
  }

  let effect: Effect = "meta";
  if (rewritten.length > 0) {
    // A rewrite copies every tuple; a new empty file (TRUNCATE) reads none.
    const copied = scanned === null || rewritten.some((t) => scanned.includes(t));
    effect = copied ? "rewrite" : "new_file";
  } else if (indexesCreated.length > 0 || indexesRebuilt.length > 0) effect = "index_build";
  else if (scanned && scanned.length > 0) effect = "scan";

  return {
    effect,
    rewritten,
    indexesRebuilt,
    indexesCreated,
    dropped,
    scanned,
    tuplesRead: readCounts,
  };
}

function summariseLocks(
  raw: {
    oid: number;
    mode: string;
    granted: boolean;
    name?: string;
    kind?: string;
    table?: string;
  }[],
  pre: Map<number, RelInfo>,
  post: Map<number, RelInfo>,
  /** Sampled mode: count index locks only if a reader actually waited for them. The final
   *  AE of DROP/REINDEX CONCURRENTLY is taken on an already-dead index that queries no longer
   *  lock, so it never blocks readers and is only caught by chance. */
  indexLocksMustWait = false,
): {
  locks: RelationLock[];
  tableLocks: Record<string, LockMode>;
  indexLocks: Record<string, LockMode>;
} {
  const byKey = new Map<string, RelationLock>();
  for (const l of raw) {
    if (!isLockMode(l.mode)) continue;
    const rel = pre.get(l.oid) ?? post.get(l.oid);
    const name = rel?.name ?? l.name;
    const kind = rel?.kind ?? l.kind;
    const table = rel?.table ?? l.table;
    if (!name || !kind) continue; // catalog relations, not ours
    const key = `${name}|${l.mode}`;
    const prev = byKey.get(key);
    byKey.set(key, {
      relation: name,
      relkind: kind,
      mode: l.mode,
      ...(table ? { table } : {}),
      granted: (prev?.granted ?? false) || l.granted,
      waited: (prev?.waited ?? false) || !l.granted,
    });
  }
  const locks = [...byKey.values()].sort((a, b) =>
    a.relation === b.relation ? a.mode.localeCompare(b.mode) : a.relation.localeCompare(b.relation),
  );
  const perTable = new Map<string, LockMode[]>();
  for (const l of locks) {
    if (!TABLE_KINDS.has(l.relkind)) continue;
    perTable.set(l.relation, [...(perTable.get(l.relation) ?? []), l.mode]);
  }
  const tableLocks: Record<string, LockMode> = {};
  for (const [t, modes] of perTable) tableLocks[t] = strongest(modes)!;
  // Only pre-existing indexes matter: a lock on an index created by this statement is
  // invisible to other sessions until commit.
  const preIndexNames = new Set(
    [...pre.values()].filter((r) => INDEX_KINDS.has(r.kind)).map((r) => r.name),
  );
  const perIndexTable = new Map<string, LockMode[]>();
  for (const l of locks) {
    if (!INDEX_KINDS.has(l.relkind) || !l.table || !preIndexNames.has(l.relation)) continue;
    if (indexLocksMustWait && !l.waited) continue;
    perIndexTable.set(l.table, [...(perIndexTable.get(l.table) ?? []), l.mode]);
  }
  const indexLocks: Record<string, LockMode> = {};
  for (const [t, modes] of perIndexTable) indexLocks[t] = strongest(modes)!;
  return { locks, tableLocks, indexLocks };
}

function probeMismatches(
  tableLocks: Record<string, LockMode>,
  indexLocks: Record<string, LockMode>,
  probes: Record<string, Probe>,
): string[] {
  const out: string[] = [];
  for (const [table, p] of Object.entries(probes)) {
    const mode = tableLocks[table];
    const idx = indexLocks[table];
    const expReads = (mode ? blocksReads(mode) : false) || (idx ? blocksReads(idx) : false);
    const expWrites = mode ? blocksWrites(mode) : false;
    if (p.readsBlocked !== null && p.readsBlocked !== expReads)
      out.push(
        `${table}: reads ${p.readsBlocked ? "blocked" : "allowed"} but ${mode ?? "no lock"} says otherwise`,
      );
    if (p.writesBlocked !== null && p.writesBlocked !== expWrites)
      out.push(
        `${table}: writes ${p.writesBlocked ? "blocked" : "allowed"} but ${mode ?? "no lock"} says otherwise`,
      );
  }
  return out;
}

const emptyResult = (index: number, stmt: FixtureStatement): StatementResult => ({
  index,
  sql: stmt.sql,
  nodeType: stmt.nodeType,
  method: stmt.needsAutocommit ? "sampled" : "transaction",
  ok: true,
  durationMs: 0,
  locks: [],
  tableLocks: {},
  indexLocks: {},
  effect: null,
  rewritten: [],
  indexesRebuilt: [],
  indexesCreated: [],
  dropped: [],
  scanned: null,
  tuplesRead: null,
  probes: {},
  probeMismatch: [],
});

/** Run in BEGIN..COMMIT; read locks and tuple counters from the same session before COMMIT. */
async function measureInTransaction(
  exec: PgClient,
  probe: PgClient,
  index: number,
  stmt: FixtureStatement,
): Promise<StatementResult> {
  const result = emptyResult(index, stmt);
  const pre = await snapshot(exec);
  await exec.query("BEGIN");
  // pg_stat_xact_* includes counts from earlier, not-yet-flushed transactions (PG 15+),
  // so take a baseline inside the transaction and use the difference.
  const readsBefore = await xactTuplesRead(exec);
  const t0 = performance.now();
  try {
    await exec.query(stmt.sql);
  } catch (e) {
    result.durationMs = performance.now() - t0;
    result.ok = false;
    result.error = pgError(e);
    await exec.query("ROLLBACK");
    return result;
  }
  result.durationMs = performance.now() - t0;
  const raw = await ownLocks(exec);
  const readsAfter = await xactTuplesRead(exec);
  const reads = new Map(
    [...readsAfter].map(([oid, n]) => [oid, n - (readsBefore.get(oid) ?? 0)] as const),
  );
  const postInTx = await snapshot(exec);
  const { locks, tableLocks, indexLocks } = summariseLocks(raw, pre, postInTx);
  result.locks = locks;
  result.tableLocks = tableLocks;
  result.indexLocks = indexLocks;

  // While the locks are still held, check what other sessions can do.
  for (const table of Object.keys(tableLocks)) {
    const rel = [...pre.values()].find((r) => r.name === table && TABLE_KINDS.has(r.kind));
    if (rel) result.probes[table] = await probeTable(probe, rel);
  }
  result.probeMismatch = probeMismatches(tableLocks, indexLocks, result.probes);

  await exec.query("COMMIT");
  const post = await snapshot(exec);
  Object.assign(result, classify(pre, post, reads));
  return result;
}

/**
 * Statements that cannot run in a transaction block. A blocker session repeatedly opens a
 * transaction that reads the fixture's table (ACCESS SHARE on the table *and*, via planning, on
 * each of its indexes), holds it for `holdMs`, commits, and starts again, `cycles` times.
 * Every phase of the statement that conflicts with a plain reader (its table lock, the brief
 * index ACCESS EXCLUSIVE at the end of DROP/REINDEX CONCURRENTLY, the "wait for older
 * transactions" steps) therefore waits long enough for the sampler to see it.
 */
async function measureSampled(
  exec: PgClient,
  sampler: PgClient,
  blocker: PgClient,
  table: string,
  index: number,
  stmt: FixtureStatement,
  holdMs = 150,
  cycles = 4,
): Promise<StatementResult> {
  const result = emptyResult(index, stmt);
  const pre = await snapshot(exec);
  const { rows } = await exec.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  const pid = rows[0]!.pid;

  const block = async (): Promise<boolean> => {
    try {
      await blocker.query("BEGIN");
      await blocker.query(`SELECT 1 FROM public.${quoteIdent(table)} LIMIT 1`);
      return true;
    } catch {
      await blocker.query("ROLLBACK").catch(() => undefined);
      return false; // e.g. the table was dropped by an earlier statement
    }
  };
  let blocking = await block();

  const seen: {
    oid: number;
    mode: string;
    granted: boolean;
    name: string;
    kind: string;
    table?: string;
  }[] = [];
  const waitEvents = new Set<string>();
  let done = false;
  const t0 = performance.now();
  const running = exec.query(stmt.sql).then(
    () => undefined,
    (e: unknown) => e,
  );
  void running.finally(() => {
    done = true;
  });

  const release = (async () => {
    for (let cycle = 0; cycle < cycles && blocking; cycle++) {
      await new Promise((r) => setTimeout(r, holdMs));
      await blocker.query("COMMIT");
      blocking = !done && cycle < cycles - 1 && (await block());
    }
  })();

  while (!done) {
    const s = await sampler.query<{
      oid: string;
      mode: string;
      granted: boolean;
      name: string | null;
      kind: string | null;
      table_name: string | null;
      wait: string | null;
    }>(
      `SELECT l.relation::bigint AS oid, l.mode, l.granted, c.relname AS name, c.relkind::text AS kind,
              t.relname AS table_name, a.wait_event_type || ':' || a.wait_event AS wait
       FROM pg_stat_activity a
       LEFT JOIN pg_locks l ON l.pid = a.pid AND l.locktype = 'relation'
       LEFT JOIN pg_class c ON c.oid = l.relation AND c.relnamespace = 'public'::regnamespace
       LEFT JOIN pg_index i ON i.indexrelid = c.oid
       LEFT JOIN pg_class t ON t.oid = i.indrelid
       WHERE a.pid = $1`,
      [pid],
    );
    for (const r of s.rows) {
      if (r.wait) waitEvents.add(r.wait);
      if (r.oid && r.name && r.kind)
        seen.push({
          oid: Number(r.oid),
          mode: r.mode,
          granted: r.granted,
          name: r.name,
          kind: r.kind,
          table: r.table_name ?? undefined,
        });
    }
    await new Promise((r) => setTimeout(r, 2));
  }
  const err = await running;
  result.durationMs = performance.now() - t0;
  await release;
  if (err) {
    result.ok = false;
    result.error = pgError(err);
  }
  const post = await snapshot(exec);
  const { locks, tableLocks, indexLocks } = summariseLocks(seen, pre, post, true);
  result.locks = locks;
  result.tableLocks = tableLocks;
  result.indexLocks = indexLocks;
  result.waitEvents = [...waitEvents].sort();
  Object.assign(result, classify(pre, post, null));
  return result;
}

export interface Connections {
  exec: PgClient;
  probe: PgClient;
  sampler: PgClient;
  blocker: PgClient;
}

export async function measureFixture(
  fixture: Fixture,
  pgMajor: number,
  connect: () => Promise<Connections>,
): Promise<FixtureResult> {
  const base: FixtureResult = {
    id: fixture.id,
    file: fixture.file,
    expect: fixture.expect,
    table: fixture.table,
    statements: [],
  };
  if (!fixture.harness) return { ...base, skipped: "analyzer-only fixture" };
  if (fixture.minPg && pgMajor < fixture.minPg)
    return { ...base, skipped: `needs PG ${fixture.minPg}+` };

  const conns = await connect();
  try {
    for (const s of fixture.setup) {
      try {
        await conns.exec.query(s.sql);
      } catch (e) {
        return { ...base, setupError: pgError(e).message };
      }
    }
    await conns.exec.query("ANALYZE");

    for (const [i, stmt] of fixture.migration.entries()) {
      if (stmt.nodeType === "VariableSetStmt") {
        await conns.exec.query(stmt.sql);
        base.statements.push({ ...emptyResult(i, stmt), method: "session-setting" });
        continue;
      }
      base.statements.push(
        stmt.needsAutocommit
          ? await measureSampled(conns.exec, conns.sampler, conns.blocker, fixture.table, i, stmt)
          : await measureInTransaction(conns.exec, conns.probe, i, stmt),
      );
    }
    return base;
  } finally {
    await Promise.all(Object.values(conns).map((c) => c.end().catch(() => undefined)));
  }
}
