import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyStatement, parseMigration, requiresAutocommit } from "@pgsim/core";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const FIXTURES_DIR = join(REPO_ROOT, "fixtures");
export const MIGRATIONS_DIR = join(FIXTURES_DIR, "migrations");
export const BASE_SCHEMA_PATH = join(FIXTURES_DIR, "base-schema.sql");

export type Expectation = "safe" | "unsafe" | "depends";

export interface FixtureStatement {
  sql: string;
  /** Top-level AST node name, e.g. "AlterTableStmt". */
  nodeType: string;
  /** True when PostgreSQL refuses to run it inside a transaction block (CONCURRENTLY, VACUUM). */
  needsAutocommit: boolean;
}

export interface Fixture {
  id: string;
  /** Path relative to the repo root. */
  file: string;
  expect: Expectation;
  rule?: string;
  table: string;
  minPg?: number;
  transactional: boolean;
  harness: boolean;
  description: string;
  setup: FixtureStatement[];
  migration: FixtureStatement[];
}

/**
 * Split SQL into statements with @pgsim/core (libpg_query underneath). Throws on a syntax error:
 * a fixture that does not parse is a broken fixture.
 */
export async function splitStatements(sql: string): Promise<FixtureStatement[]> {
  if (sql.trim() === "") return [];
  const parsed = await parseMigration(sql);
  const error = parsed.errors[0];
  if (error) throw new Error(`${error.message} (line ${error.position.line})`);
  return parsed.statements.map((stmt) => ({
    sql: stripComments(stmt.text).trim(),
    nodeType: stmt.nodeType,
    needsAutocommit: requiresAutocommit(stmt.nodeType, classifyStatement(stmt)),
  }));
}

function stripComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

const HEADER_RE = /^--\s*([a-z_]+):\s*(.*)$/;

export async function parseFixture(path: string): Promise<Fixture> {
  const text = readFileSync(path, "utf8");
  const header: Record<string, string> = {};
  const sections: Record<"setup" | "migration", string[]> = { setup: [], migration: [] };
  let section: "header" | "setup" | "migration" = "header";

  for (const line of text.split("\n")) {
    const marker = line.trim().match(/^--\s*@(setup|migration)\s*$/);
    if (marker) {
      section = marker[1] as "setup" | "migration";
      continue;
    }
    if (section === "header") {
      const m = line.match(HEADER_RE);
      if (m) header[m[1]!] = m[2]!.trim();
      continue;
    }
    sections[section].push(line);
  }

  const file = relative(REPO_ROOT, path);
  const need = (key: string): string => {
    const v = header[key];
    if (!v) throw new Error(`${file}: missing header "-- ${key}:"`);
    return v;
  };
  const expect = need("expect");
  if (!["safe", "unsafe", "depends"].includes(expect)) {
    throw new Error(`${file}: expect must be safe|unsafe|depends, got "${expect}"`);
  }

  return {
    id: need("id"),
    file,
    expect: expect as Expectation,
    rule: header.rule,
    table: need("table"),
    minPg: header.min_pg ? Number(header.min_pg) : undefined,
    transactional: header.transactional !== "false",
    harness: header.harness !== "false",
    description: header.description ?? "",
    setup: await splitStatements(sections.setup.join("\n")),
    migration: await splitStatements(sections.migration.join("\n")),
  };
}

function listSqlFiles(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return listSqlFiles(p);
      return name.endsWith(".sql") ? [p] : [];
    });
}

export async function loadFixtures(filter?: string): Promise<Fixture[]> {
  const fixtures = await Promise.all(listSqlFiles(MIGRATIONS_DIR).map(parseFixture));
  return filter
    ? fixtures.filter((f) => f.id.includes(filter) || f.file.includes(filter))
    : fixtures;
}

export function loadBaseSchema(): string {
  return readFileSync(BASE_SCHEMA_PATH, "utf8");
}
