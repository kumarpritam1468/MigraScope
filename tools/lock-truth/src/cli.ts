import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPO_ROOT, loadFixtures } from "./fixtures.js";
import { runVersion, type VersionRun } from "./runner.js";
import { renderSummary } from "./summary.js";

const DEFAULT_VERSIONS = [12, 13, 14, 15, 16, 17, 18, 19];
const OUT_DIR = join(REPO_ROOT, "tools/lock-truth/out");

const { values } = parseArgs({
  options: {
    pg: { type: "string", short: "p" },
    filter: { type: "string", short: "f" },
    out: { type: "string", short: "o" },
    "summary-only": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

if (values.help) {
  console.log(`Usage: pnpm truth [--pg 12,16,18] [--filter add-column] [--out dir] [--summary-only]

Runs every fixture in fixtures/migrations against each PostgreSQL major version in Docker
and records the locks taken, rewrites, index builds and full scans.
Writes <out>/truth-pg<N>.json per version and <out>/SUMMARY.md for all versions found in <out>.`);
  process.exit(0);
}

const outDir = values.out ?? OUT_DIR;
mkdirSync(outDir, { recursive: true });
const versions = values.pg ? values.pg.split(",").map((v) => Number(v.trim())) : DEFAULT_VERSIONS;

if (!values["summary-only"]) {
  const fixtures = await loadFixtures(values.filter);
  console.log(`${fixtures.length} fixtures × PG ${versions.join(", ")}`);
  for (const major of versions) {
    const started = Date.now();
    const run = await runVersion(major, fixtures, { log: (m) => console.log(m) });
    const file = join(outDir, `truth-pg${major}.json`);
    // A filtered run merges into the existing file instead of replacing it.
    if (values.filter) {
      try {
        const prev = JSON.parse(readFileSync(file, "utf8")) as VersionRun;
        const replaced = new Set(run.results.map((r) => r.id));
        run.results = [...prev.results.filter((r) => !replaced.has(r.id)), ...run.results].sort(
          (a, b) => a.file.localeCompare(b.file),
        );
      } catch {
        // no previous file
      }
    }
    writeFileSync(file, JSON.stringify(run, null, 2) + "\n");
    console.log(`PG ${major}: wrote ${file} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  }
}

const runs = readdirSync(outDir)
  .filter((f) => /^truth-pg\d+\.json$/.test(f))
  .map((f) => JSON.parse(readFileSync(join(outDir, f), "utf8")) as VersionRun);
writeFileSync(join(outDir, "SUMMARY.md"), renderSummary(runs));
console.log(`Summary: ${join(outDir, "SUMMARY.md")}`);
