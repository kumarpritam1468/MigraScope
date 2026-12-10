/**
 * Dev tool: print what @pgsim/core makes of migration files (until the real CLI exists, Step 6.1).
 *
 *   pnpm inspect-sql fixtures/migrations/lock-timeout/*.sql
 *   pnpm inspect-sql --base fixtures/base-schema.sql --transactional db/migrations/*.sql
 *   pnpm inspect-sql --json some.sql
 */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { analyzeMigrationFiles, sortMigrationPaths } from "../src/index.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: "string" },
    transactional: { type: "boolean", default: false },
    json: { type: "boolean", default: false },
  },
});
if (positionals.length === 0) {
  console.error(
    "usage: pnpm inspect-sql [--base schema.sql] [--transactional] [--json] <files...>",
  );
  process.exit(2);
}

const files = sortMigrationPaths(positionals).map((path) => ({
  path,
  sql: readFileSync(path, "utf8"),
}));
const { migrations } = await analyzeMigrationFiles(files, {
  transactional: values.transactional,
  baseSchema: values.base ? readFileSync(values.base, "utf8") : undefined,
});

if (values.json) {
  const out = migrations.map(({ statements, ...m }) => ({
    ...m,
    statements: statements.map(({ ast: _ast, ...s }) => s),
  }));
  console.log(JSON.stringify(out, (k, v) => (k === "source" ? undefined : v), 2));
  process.exit(0);
}

for (const m of migrations) {
  console.log(`\n== ${m.file}${m.directives.tool ? `  [${m.directives.tool}]` : ""}`);
  for (const e of m.errors) console.log(`  ✗ ${e.position.line}:${e.position.column} ${e.message}`);
  for (const w of m.transactions.warnings) console.log(`  ! stmt ${w.statementIndex}: ${w.code}`);
  for (const s of m.statements) {
    const tx = `${s.tx.mode}#${s.tx.transactionId}`;
    const lt = s.tx.lockTimeout ? ` lock_timeout=${s.tx.lockTimeout.value}` : "";
    console.log(
      `  L${s.start.line} ${s.nodeType} (${tx}${lt}${s.requiresAutocommit ? ", no-tx" : ""})`,
    );
    for (const op of s.operations) console.log(`      ${summarize(op)}`);
  }
}

function summarize(op: object): string {
  return JSON.stringify(op, (_k, v: unknown) => {
    if (v && typeof v === "object" && "display" in v && "modifiers" in v)
      return (v as { display: string }).display;
    if (v === null || v === false || (Array.isArray(v) && v.length === 0)) return undefined;
    return v;
  });
}
