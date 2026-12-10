import { beforeAll, describe, expect, it } from "vitest";
import { loadFixtures } from "./fixtures.js";
import type { FixtureResult, StatementResult } from "./measure.js";
import { runVersion } from "./runner.js";

// Known-good facts on a recent version, so a broken harness fails loudly.
const IDS = [
  "add-column/nullable",
  "add-column/volatile-default",
  "create-index/plain",
  "create-index/concurrently",
  "set-not-null/direct",
  "set-not-null/via-check",
  "foreign-key/validated",
  "table-maintenance/truncate",
  "alter-type/varchar-widen",
  "index-maintenance/reindex-index",
];

describe("lock truth harness (PG 17)", () => {
  let results: FixtureResult[] = [];
  beforeAll(async () => {
    const fixtures = (await loadFixtures()).filter((f) => IDS.includes(f.id));
    results = (await runVersion(17, fixtures)).results;
  });

  const stmts = (id: string): StatementResult[] =>
    results.find((r) => r.id === id)!.statements.filter((s) => s.method !== "session-setting");

  it("nullable ADD COLUMN: AE, catalog only, blocks reads and writes while held", () => {
    const [s] = stmts("add-column/nullable");
    expect(s!.tableLocks).toEqual({ orders: "AccessExclusiveLock" });
    expect(s!.effect).toBe("meta");
    expect(s!.probes.orders).toEqual({ readsBlocked: true, writesBlocked: true });
  });

  it("volatile default rewrites the table", () => {
    const [s] = stmts("add-column/volatile-default");
    expect(s!.effect).toBe("rewrite");
    expect(s!.rewritten).toContain("orders");
  });

  it("CREATE INDEX takes SHARE: reads allowed, writes blocked", () => {
    const [s] = stmts("create-index/plain");
    expect(s!.tableLocks.orders).toBe("ShareLock");
    expect(s!.effect).toBe("index_build");
    expect(s!.probes.orders).toEqual({ readsBlocked: false, writesBlocked: true });
  });

  it("CREATE INDEX CONCURRENTLY takes SHARE UPDATE EXCLUSIVE (sampled)", () => {
    const [s] = stmts("create-index/concurrently");
    expect(s!.method).toBe("sampled");
    expect(s!.tableLocks.orders).toBe("ShareUpdateExclusiveLock");
    expect(s!.indexesCreated).toContain("orders_user_id_idx");
  });

  it("SET NOT NULL scans; with a validated CHECK it does not", () => {
    expect(stmts("set-not-null/direct")[0]!.effect).toBe("scan");
    const viaCheck = stmts("set-not-null/via-check");
    expect(viaCheck[1]!.tableLocks.orders).toBe("ShareUpdateExclusiveLock"); // VALIDATE
    expect(viaCheck[1]!.effect).toBe("scan");
    expect(viaCheck[2]!.effect).toBe("meta"); // SET NOT NULL uses the CHECK
  });

  it("validated FK locks both tables with SHARE ROW EXCLUSIVE", () => {
    const [s] = stmts("foreign-key/validated");
    expect(s!.tableLocks).toMatchObject({
      orders: "ShareRowExclusiveLock",
      users: "ShareRowExclusiveLock",
    });
    expect(s!.scanned).toContain("orders");
  });

  it("TRUNCATE swaps in a new empty file", () => {
    expect(stmts("table-maintenance/truncate")[0]!.effect).toBe("new_file");
  });

  it("binary-coercible type change reuses the index file (no build)", () => {
    const s = stmts("alter-type/varchar-widen")[0]!;
    expect(s.effect).toBe("meta");
    expect(s.indexesRebuilt).toEqual([]);
  });

  it("REINDEX: SHARE on the table but AE on the index, so reads block too", () => {
    const s = stmts("index-maintenance/reindex-index")[0]!;
    expect(s.tableLocks.orders).toBe("ShareLock");
    expect(s.indexLocks.orders).toBe("AccessExclusiveLock");
    expect(s.probes.orders).toEqual({ readsBlocked: true, writesBlocked: true });
  });

  it("the probe never disagrees with the conflict matrix", () => {
    const mismatches = results.flatMap((r) => r.statements.flatMap((s) => s.probeMismatch));
    expect(mismatches).toEqual([]);
  });
});
