import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { loadBaseSchema, type Fixture } from "./fixtures.js";
import { measureFixture, quoteIdent, type Connections, type FixtureResult } from "./measure.js";

const { Client } = pg;
const TEMPLATE_DB = "pgsim_template";

export interface VersionRun {
  pgMajor: number;
  serverVersion: string;
  versionNum: number;
  generatedAt: string;
  results: FixtureResult[];
}

export interface RunOptions {
  /** Image tag suffix, e.g. "alpine" -> postgres:17-alpine */
  imageVariant?: string;
  log?: (msg: string) => void;
}

export async function startPostgres(
  major: number,
  variant = "alpine",
): Promise<StartedPostgreSqlContainer> {
  return new PostgreSqlContainer(`postgres:${major}-${variant}`)
    .withLabels({ "pgsim.tool": "lock-truth" })
    .withDatabase("postgres")
    .withUsername("postgres")
    .withPassword("postgres")
    .start();
}

function clientFor(container: StartedPostgreSqlContainer, database: string) {
  return new Client({
    host: container.getHost(),
    port: container.getPort(),
    user: container.getUsername(),
    password: container.getPassword(),
    database,
  });
}

/** Run every fixture against one PostgreSQL major version. */
export async function runVersion(
  major: number,
  fixtures: Fixture[],
  opts: RunOptions = {},
): Promise<VersionRun> {
  const log = opts.log ?? (() => undefined);
  log(`PG ${major}: starting container`);
  const container = await startPostgres(major, opts.imageVariant);
  try {
    const admin = clientFor(container, "postgres");
    await admin.connect();
    const v = await admin.query<{ server_version: string; num: string }>(
      "SELECT current_setting('server_version') AS server_version, current_setting('server_version_num') AS num",
    );
    const serverVersion = v.rows[0]!.server_version;
    const versionNum = Number(v.rows[0]!.num);

    await admin.query(`CREATE DATABASE ${TEMPLATE_DB}`);
    const tpl = clientFor(container, TEMPLATE_DB);
    await tpl.connect();
    await tpl.query(loadBaseSchema());
    await tpl.query("ANALYZE");
    await tpl.end();
    log(`PG ${major}: ${serverVersion}, template ready`);

    const results: FixtureResult[] = [];
    for (const [i, fixture] of fixtures.entries()) {
      const db = `f_${i}`;
      await admin.query(`CREATE DATABASE ${quoteIdent(db)} TEMPLATE ${TEMPLATE_DB}`);
      const connect = async (): Promise<Connections> => {
        const conns = {
          exec: clientFor(container, db),
          probe: clientFor(container, db),
          sampler: clientFor(container, db),
          blocker: clientFor(container, db),
        };
        await Promise.all(Object.values(conns).map((c) => c.connect()));
        return conns;
      };
      const result = await measureFixture(fixture, major, connect);
      results.push(result);
      await admin.query(`DROP DATABASE ${quoteIdent(db)}`);
      const status = result.skipped
        ? `skipped (${result.skipped})`
        : result.setupError
          ? `SETUP ERROR ${result.setupError}`
          : result.statements.map((s) => (s.ok ? "ok" : `ERR ${s.error?.code}`)).join(",");
      log(`PG ${major}: ${fixture.id} → ${status}`);
    }
    await admin.end();
    return {
      pgMajor: major,
      serverVersion,
      versionNum,
      generatedAt: new Date().toISOString(),
      results,
    };
  } finally {
    await container.stop();
  }
}
