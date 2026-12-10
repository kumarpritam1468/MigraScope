import { describe, expect, it } from "vitest";
import { baseSchemaSql, fixtureFiles } from "./fixtures.test-util.js";
import { parseMigration } from "./parser.js";

describe("parseMigration", () => {
  it("returns nothing for empty and comment-only files", async () => {
    expect((await parseMigration("")).statements).toEqual([]);
    const commentsOnly = await parseMigration("-- just a note\n/* and a block */\n");
    expect(commentsOnly.statements).toEqual([]);
    expect(commentsOnly.errors).toEqual([]);
    expect(commentsOnly.comments.map((c) => c.kind)).toEqual(["line", "block"]);
  });

  it("maps multi-line statements to the line/column of their first keyword", async () => {
    const sql = [
      "-- header comment",
      "SET lock_timeout = '2s';",
      "",
      "  /* leading block */ ALTER TABLE orders",
      "    ADD COLUMN coupon text;  -- trailing note",
      "CREATE INDEX CONCURRENTLY i",
      "  ON orders (coupon)", // no final semicolon
    ].join("\n");
    const { statements, errors } = await parseMigration(sql);
    expect(errors).toEqual([]);
    expect(statements.map((s) => [s.nodeType, s.start.line, s.start.column, s.end.line])).toEqual([
      ["VariableSetStmt", 2, 1, 2],
      ["AlterTableStmt", 4, 23, 5],
      ["IndexStmt", 6, 1, 7],
    ]);
    expect(statements[1]!.text).toBe("ALTER TABLE orders\n    ADD COLUMN coupon text");
    expect(statements[2]!.text).toBe("CREATE INDEX CONCURRENTLY i\n  ON orders (coupon)");
  });

  it("attaches leading, inner and same-line trailing comments to the right statement", async () => {
    const sql = [
      "-- pgsim:ignore missing-lock-timeout reviewed",
      "ALTER TABLE t ADD COLUMN a int; -- same line",
      "-- about the next one",
      "ALTER TABLE t /* inner */ ADD COLUMN b int;",
      "-- after everything",
    ].join("\n");
    const { statements, comments } = await parseMigration(sql);
    expect(statements[0]!.comments.map((c) => c.text)).toEqual([
      "-- pgsim:ignore missing-lock-timeout reviewed",
      "-- same line",
    ]);
    expect(statements[1]!.comments.map((c) => c.text)).toEqual([
      "-- about the next one",
      "/* inner */",
    ]);
    expect(comments).toHaveLength(5);
  });

  it("counts columns in characters and offsets in UTF-8 bytes", async () => {
    const sql = "COMMENT ON TABLE t IS 'café ☕'; DROP TABLE t;";
    const { statements } = await parseMigration(sql);
    const drop = statements[1]!;
    expect(drop.text).toBe("DROP TABLE t");
    expect(drop.start.column).toBe(sql.indexOf("DROP") + 1); // characters
    expect(drop.start.offset).toBe(Buffer.byteLength(sql.slice(0, sql.indexOf("DROP")))); // bytes
  });

  it("does not split inside strings, dollar quotes or comments", async () => {
    const sql =
      "SELECT 'a;b';\nCREATE FUNCTION f() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$;\n-- c;d\nSELECT 2;";
    const { statements } = await parseMigration(sql);
    expect(statements.map((s) => s.nodeType)).toEqual([
      "SelectStmt",
      "CreateFunctionStmt",
      "SelectStmt",
    ]);
  });

  it("reports a syntax error with file and line, and keeps the other statements", async () => {
    const sql =
      "ALTER TABLE t ADD COLUMN a int;\nALTER TABLE t ADD COLUM b int;\nCREATE INDEX i ON t (a);";
    const result = await parseMigration(sql, { file: "db/V2__bad.sql" });
    expect(result.statements.map((s) => [s.nodeType, s.start.line])).toEqual([
      ["AlterTableStmt", 1],
      ["IndexStmt", 3],
    ]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({
      file: "db/V2__bad.sql",
      // COLUMN is optional, so "ADD COLUM b" is column "colum" of type "b"; "int" is the error.
      message: 'syntax error at or near "int"',
      position: { line: 2, column: 27 },
      statementText: "ALTER TABLE t ADD COLUM b int",
    });
  });

  it("locates errors after multi-byte characters correctly", async () => {
    const sql = "SELECT 'é☕';\nSELEC 2;";
    const { errors } = await parseMigration(sql);
    expect(errors[0]!.position).toMatchObject({ line: 2, column: 1 });
  });

  it("reports one error for an unterminated literal (no reliable boundaries)", async () => {
    const result = await parseMigration("SELECT 1;\nSELECT 'oops;\nSELECT 3;");
    expect(result.statements).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.message).toMatch(/unterminated quoted string/);
    expect(result.errors[0]!.position.line).toBe(2);
  });

  it("parses every fixture and the base schema without errors", async () => {
    for (const f of [...fixtureFiles(), { file: "base-schema.sql", sql: baseSchemaSql() }]) {
      const result = await parseMigration(f.sql, { file: f.file });
      expect(result.errors, f.file).toEqual([]);
      expect(result.statements.length, f.file).toBeGreaterThan(0);
      // The text of each statement re-parses to exactly one statement of the same type.
      for (const s of result.statements) {
        const again = await parseMigration(s.text);
        expect(
          again.statements.map((x) => x.nodeType),
          `${f.file}:${s.start.line}`,
        ).toEqual([s.nodeType]);
      }
    }
  });
});
