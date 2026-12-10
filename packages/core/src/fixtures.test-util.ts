// Test-only helpers: read the shared fixture corpus (fixtures/README.md).
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const MIGRATIONS_DIR = join(REPO_ROOT, "fixtures", "migrations");

export interface FixtureFile {
  /** Path relative to the repo root. */
  file: string;
  sql: string;
  header: Record<string, string>;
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

export function fixtureFiles(): FixtureFile[] {
  return listSqlFiles(MIGRATIONS_DIR).map((path) => {
    const sql = readFileSync(path, "utf8");
    const header: Record<string, string> = {};
    for (const line of sql.split("\n")) {
      if (/^--\s*@(setup|migration)\s*$/.test(line.trim())) break;
      const m = line.match(/^--\s*([a-z_]+):\s*(.*)$/);
      if (m) header[m[1]!] = m[2]!.trim();
    }
    return { file: relative(REPO_ROOT, path), sql, header };
  });
}

export function baseSchemaSql(): string {
  return readFileSync(join(REPO_ROOT, "fixtures", "base-schema.sql"), "utf8");
}
