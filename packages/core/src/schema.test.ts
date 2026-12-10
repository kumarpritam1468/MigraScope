import { describe, expect, it } from "vitest";
import { analyzeMigrationFiles, sortMigrationPaths } from "./migration.js";
import type { AlterColumnTypeOp, Operation } from "./operations.js";

async function lastOps(files: string[], baseSchema?: string): Promise<Operation[]> {
  const { migrations } = await analyzeMigrationFiles(
    files.map((sql, i) => ({ path: `V${i + 1}.sql`, sql })),
    { baseSchema },
  );
  return migrations[migrations.length - 1]!.statements.flatMap((s) => s.operations);
}

async function typeChange(files: string[]): Promise<AlterColumnTypeOp> {
  const op = (await lastOps(files)).find((o) => o.kind === "alter_column_type");
  if (!op || op.kind !== "alter_column_type") throw new Error("no alter_column_type");
  return op;
}

describe("schema replay", () => {
  it("resolves fromType across files, following earlier type changes and renames", async () => {
    const op = await typeChange([
      "CREATE TABLE orders (id serial PRIMARY KEY, note varchar(50));",
      "ALTER TABLE orders ALTER COLUMN note TYPE varchar(80);",
      "ALTER TABLE orders RENAME COLUMN note TO remark;",
      "ALTER TABLE orders ALTER COLUMN remark TYPE varchar(100);",
    ]);
    expect(op.fromType).toMatchObject({ name: "varchar", modifiers: [80] });
    expect(op.toType).toMatchObject({ name: "varchar", modifiers: [100] });
  });

  it("serial becomes integer, schema-qualified tables stay separate", async () => {
    const op = await typeChange([
      "CREATE TABLE a.t (id serial);\nCREATE TABLE t (id bigint);",
      "ALTER TABLE a.t ALTER COLUMN id TYPE bigint;",
    ]);
    expect(op.fromType).toMatchObject({ name: "int4", display: "integer" });
  });

  it("follows table renames and added columns", async () => {
    const op = await typeChange([
      "CREATE TABLE t (id int);",
      "ALTER TABLE t ADD COLUMN amount numeric(10,2);\nALTER TABLE t RENAME TO payments;",
      "ALTER TABLE payments ALTER COLUMN amount TYPE numeric(12,2);",
    ]);
    expect(op.fromType).toMatchObject({ display: "numeric(10,2)" });
  });

  it("says unknown when the history is not in the repo", async () => {
    expect((await typeChange(["ALTER TABLE ghost ALTER COLUMN c TYPE bigint;"])).fromType).toBe(
      "unknown",
    );
    // CREATE TABLE AS: the columns are not known statically.
    expect(
      (
        await typeChange([
          "CREATE TABLE t AS SELECT 1 AS c;",
          "ALTER TABLE t ALTER COLUMN c TYPE bigint;",
        ])
      ).fromType,
    ).toBe("unknown");
  });

  it("copies columns from LIKE / PARTITION OF when the parent is known", async () => {
    const op = await typeChange([
      "CREATE TABLE p (id int, v text) PARTITION BY RANGE (id);\nCREATE TABLE c PARTITION OF p FOR VALUES FROM (1) TO (10);",
      "ALTER TABLE c ALTER COLUMN v TYPE varchar(10);",
    ]);
    expect(op.fromType).toMatchObject({ name: "text" });
  });

  it("finds views that use the column (and not the ones that don't)", async () => {
    const files = [
      "CREATE TABLE orders (id int, user_id int, amount numeric);",
      "CREATE VIEW totals AS SELECT user_id, sum(amount) FROM orders GROUP BY user_id;\nCREATE VIEW everything AS SELECT * FROM orders;",
    ];
    expect(
      (await typeChange([...files, "ALTER TABLE orders ALTER amount TYPE numeric(12,2);"]))
        .dependentViews,
    ).toEqual(["totals", "everything"]);
    expect(
      (await typeChange([...files, "ALTER TABLE orders ALTER id TYPE bigint;"])).dependentViews,
    ).toEqual(["everything"]);
  });

  it("resolves the table behind DROP INDEX / REINDEX / ALTER INDEX RENAME, including constraint indexes", async () => {
    const ops = await lastOps([
      "CREATE TABLE t (id int PRIMARY KEY, email text UNIQUE);\nCREATE INDEX t_id_idx ON t (id);\nCREATE INDEX ON t (email);",
      "DROP INDEX t_id_idx, t_email_idx, t_pkey, t_email_key, unknown_idx;\nREINDEX INDEX t_email_idx;\nALTER INDEX t_email_key RENAME TO k;",
    ]);
    expect(ops[0]).toMatchObject({
      kind: "drop_index",
      indexes: [
        { table: { schema: "public", name: "t" } },
        { table: { schema: "public", name: "t" } },
        { table: { schema: "public", name: "t" } },
        { table: { schema: "public", name: "t" } },
        { table: null },
      ],
    });
    // DROP INDEX ran first in the same file, so these indexes are gone by now.
    expect(ops[1]).toMatchObject({ kind: "reindex", table: null });
    expect(ops[2]).toMatchObject({ kind: "rename_index", table: null });
  });

  it("USING INDEX renames the index to the constraint name", async () => {
    const ops = await lastOps([
      "CREATE TABLE t (id int);\nCREATE UNIQUE INDEX CONCURRENTLY t_id_uq ON t (id);\nALTER TABLE t ADD CONSTRAINT t_pk PRIMARY KEY USING INDEX t_id_uq;",
      "DROP INDEX t_id_uq;\nDROP INDEX t_pk;",
    ]);
    expect(ops.map((o) => (o.kind === "drop_index" ? o.indexes[0]!.table : "?"))).toEqual([
      null,
      { schema: "public", name: "t" },
    ]);
  });

  it("knows the constraint type on VALIDATE, including FK targets", async () => {
    const ops = await lastOps([
      "CREATE TABLE users (id int PRIMARY KEY);\nCREATE TABLE orders (id int, user_id int);",
      "ALTER TABLE orders ADD CONSTRAINT fk FOREIGN KEY (user_id) REFERENCES users NOT VALID;\nALTER TABLE orders ADD CONSTRAINT ck CHECK (id > 0) NOT VALID;",
      "ALTER TABLE orders VALIDATE CONSTRAINT fk;\nALTER TABLE orders VALIDATE CONSTRAINT ck;\nALTER TABLE orders VALIDATE CONSTRAINT nope;",
    ]);
    expect(ops).toMatchObject([
      { constraintType: "fk", refTable: { schema: null, name: "users" } },
      { constraintType: "check", refTable: null },
      { constraintType: null, refTable: null },
    ]);
  });

  it("uses a base schema.sql when given", async () => {
    const { migrations, schema } = await analyzeMigrationFiles(
      [{ path: "V1.sql", sql: "ALTER TABLE t ALTER c TYPE bigint;" }],
      { baseSchema: "CREATE TABLE t (c smallint NOT NULL);" },
    );
    const op = migrations[0]!.statements[0]!.operations[0] as AlterColumnTypeOp;
    expect(op.fromType).toMatchObject({ name: "int2" });
    expect(schema.getColumn({ schema: null, name: "t" }, "c")).toMatchObject({
      type: { name: "int8" },
      notNull: true,
    });
  });
});

describe("sortMigrationPaths", () => {
  it("sorts version numbers naturally", () => {
    expect(
      sortMigrationPaths(["db/V10__c.sql", "db/V2__b.sql", "db/V1_1__a2.sql", "db/V1__a.sql"]),
    ).toEqual(["db/V1__a.sql", "db/V1_1__a2.sql", "db/V2__b.sql", "db/V10__c.sql"]);
    expect(
      sortMigrationPaths([
        "prisma/migrations/20240201000000_b/migration.sql",
        "prisma/migrations/20240101000000_a/migration.sql",
      ]),
    ).toEqual([
      "prisma/migrations/20240101000000_a/migration.sql",
      "prisma/migrations/20240201000000_b/migration.sql",
    ]);
  });
});
