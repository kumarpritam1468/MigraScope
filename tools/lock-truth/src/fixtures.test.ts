import { describe, expect, it } from "vitest";
import { loadFixtures, splitStatements } from "./fixtures.js";

describe("fixture corpus", async () => {
  const fixtures = await loadFixtures();

  it("has a fixture for every MVP operation family", () => {
    const families = new Set(fixtures.map((f) => f.id.split("/")[0]));
    for (const family of [
      "add-column",
      "set-not-null",
      "alter-type",
      "create-index",
      "foreign-key",
      "check",
      "unique-pk",
      "drop-rename",
      "index-maintenance",
      "table-maintenance",
      "lock-timeout",
    ]) {
      expect(families, family).toContain(family);
    }
  });

  it("uses unique ids", () => {
    const ids = fixtures.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(fixtures.map((f) => [f.file, f] as const))("%s is well formed", (_file, f) => {
    expect(f.migration.length).toBeGreaterThan(0);
    if (f.expect !== "safe") expect(f.rule, "unsafe/depends fixtures name a rule").toBeTruthy();
    const fileExpect = f.file.match(/\/\d+_(safe|unsafe|depends)_/)?.[1];
    expect(fileExpect, "file name prefix matches expect header").toBe(f.expect);
    if (f.migration.some((s) => s.needsAutocommit) && f.harness)
      expect(f.transactional).toBe(false);
  });
});

describe("splitStatements", () => {
  it("splits on statement boundaries and detects autocommit-only statements", async () => {
    const stmts = await splitStatements(
      "-- comment\nCREATE INDEX CONCURRENTLY i ON t (a);\nALTER TABLE t ADD COLUMN b text;\nVACUUM FULL t;\nREINDEX INDEX CONCURRENTLY i;",
    );
    expect(stmts.map((s) => [s.nodeType, s.needsAutocommit])).toEqual([
      ["IndexStmt", true],
      ["AlterTableStmt", false],
      ["VacuumStmt", true],
      ["ReindexStmt", true],
    ]);
    expect(stmts[1]!.sql).toBe("ALTER TABLE t ADD COLUMN b text");
  });

  it("handles multi-byte characters before a statement", async () => {
    const stmts = await splitStatements("COMMENT ON TABLE t IS 'café ☕';\nDROP TABLE t;");
    expect(stmts[1]!.sql).toBe("DROP TABLE t");
  });
});
