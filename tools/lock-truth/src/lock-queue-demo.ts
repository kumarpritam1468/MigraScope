/**
 * Reproduces the lock queue problem (KNOWLEDGE_BASE §3.4):
 *   A holds ACCESS SHARE in an open transaction (a long report query),
 *   B runs an "instant" ALTER TABLE and waits for ACCESS EXCLUSIVE,
 *   C, a plain SELECT, now queues behind B even though it doesn't conflict with A.
 * Then repeats with `SET lock_timeout` on B to show the mitigation.
 *
 * Usage: pnpm lock-queue-demo [--pg 18] [--hold 3000]
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { startPostgres } from "./runner.js";

const { values } = parseArgs({
  options: { pg: { type: "string", default: "18" }, hold: { type: "string", default: "3000" } },
});
const holdMs = Number(values.hold);
const { Client } = pg;

const container = await startPostgres(Number(values.pg));
const connect = async () => {
  const c = new Client({ connectionString: container.getConnectionUri() });
  await c.connect();
  return c;
};
const t0 = Date.now();
const log = (who: string, msg: string) =>
  console.log(`${String(Date.now() - t0).padStart(6)} ms  ${who.padEnd(8)} ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

try {
  const setup = await connect();
  await setup.query("CREATE TABLE t (id bigint PRIMARY KEY, v text)");
  await setup.query("INSERT INTO t SELECT g, md5(g::text) FROM generate_series(1, 100000) g");

  for (const lockTimeout of [null, "500ms"] as const) {
    console.log(
      `\n=== Scenario ${lockTimeout ? `WITH lock_timeout = ${lockTimeout}` : "WITHOUT lock_timeout"} ===`,
    );
    const [a, b, c] = [await connect(), await connect(), await connect()];

    await a.query("BEGIN");
    await a.query("SELECT count(*) FROM t");
    log("A", `BEGIN; SELECT count(*) FROM t;  -- holds ACCESS SHARE for ${holdMs} ms`);

    if (lockTimeout) await b.query(`SET lock_timeout = '${lockTimeout}'`);
    const bStart = Date.now();
    const bDone = b.query("ALTER TABLE t ADD COLUMN IF NOT EXISTS x int").then(
      () => log("B", `ALTER TABLE finished after ${Date.now() - bStart} ms`),
      (e: { code?: string; message: string }) =>
        log("B", `ALTER TABLE failed after ${Date.now() - bStart} ms: ${e.code} ${e.message}`),
    );
    log("B", "ALTER TABLE t ADD COLUMN x int;  -- needs ACCESS EXCLUSIVE, waits for A");
    await sleep(100);

    const cStart = Date.now();
    const cDone = c
      .query("SELECT count(*) FROM t")
      .then(() => log("C", `plain SELECT finished after ${Date.now() - cStart} ms`));
    log("C", "SELECT count(*) FROM t;  -- a normal read arriving after B");
    await sleep(200);

    const { rows } = await setup.query<{ pid: number; blocked_by: number[]; query: string }>(
      `SELECT pid, pg_blocking_pids(pid) AS blocked_by, left(query, 45) AS query
       FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`,
    );
    for (const r of rows)
      log("monitor", `pid ${r.pid} blocked by ${JSON.stringify(r.blocked_by)}: ${r.query}`);
    if (rows.length === 0) log("monitor", "nobody is blocked");

    await sleep(holdMs - 300);
    await a.query("COMMIT");
    log("A", "COMMIT");
    await Promise.all([bDone, cDone]);
    await Promise.all([a.end(), b.end(), c.end()]);
    await setup.query("ALTER TABLE t DROP COLUMN IF EXISTS x");
  }
  await setup.end();
  console.log(
    "\nTakeaway: without lock_timeout the SELECT waited about as long as A's transaction. " +
      "With it, B gives up quickly, C proceeds, and the migration can retry.",
  );
} finally {
  await container.stop();
}
