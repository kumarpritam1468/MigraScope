/**
 * Ties parsing, classification, transaction context and schema replay together.
 */
import { classifyStatement } from "./classify.js";
import type { Operation } from "./operations.js";
import {
  initParser,
  parseMigrationSync,
  type ParsedMigration,
  type ParsedStatement,
  type ParseError,
  type SqlComment,
} from "./parser.js";
import { SchemaModel } from "./schema.js";
import {
  analyzeTransactions,
  detectDirectives,
  requiresAutocommit,
  type MigrationDirectives,
  type TransactionAnalysis,
  type TransactionContext,
} from "./transactions.js";

export interface ClassifiedStatement extends ParsedStatement {
  operations: Operation[];
  tx: TransactionContext;
  /** PostgreSQL refuses to run it inside a transaction block (CONCURRENTLY, VACUUM…). */
  requiresAutocommit: boolean;
}

export interface ClassifiedMigration {
  file?: string;
  statements: ClassifiedStatement[];
  errors: ParseError[];
  comments: SqlComment[];
  directives: MigrationDirectives;
  transactions: TransactionAnalysis;
  /** Statements skipped because they are in a "down" section (goose / dbmate). */
  skippedDownStatements: number;
}

export interface ClassifyOptions {
  /**
   * Does the migration tool wrap each file in a transaction? Comes from `.pgsim.yml`
   * (`migrations.transactional`). In-file directives (`-- +goose NO TRANSACTION`) override it.
   * Default: false (each statement autocommits, as with `psql -f`).
   */
  transactional?: boolean;
  /** Target PostgreSQL major version. Default 12. */
  pgVersion?: number;
  /** Schema state before this file. Annotated from and then updated with this file's operations. */
  schema?: SchemaModel;
}

export function classifyMigration(
  parsed: ParsedMigration,
  options: ClassifyOptions = {},
): ClassifiedMigration {
  const directives = detectDirectives(parsed);
  const up = directives.upSection;
  const inUp = (s: ParsedStatement) =>
    !up || (s.start.offset >= up.start && s.start.offset < up.end);
  const kept = parsed.statements.filter(inUp);

  const classified = kept.map((stmt, index) => {
    const operations = classifyStatement(stmt);
    if (options.schema) {
      options.schema.annotate(operations);
      options.schema.apply(operations);
    }
    return {
      ...stmt,
      index,
      operations,
      requiresAutocommit: requiresAutocommit(stmt.nodeType, operations, options.pgVersion),
    };
  });

  const transactional = directives.transactional ?? options.transactional ?? false;
  const transactions = analyzeTransactions(classified, { transactional });
  return {
    file: parsed.file,
    statements: classified.map((s, i) => ({ ...s, tx: transactions.contexts[i]! })),
    errors: parsed.errors.filter(
      (e) => !up || (e.position.offset >= up.start && e.position.offset < up.end),
    ),
    comments: parsed.comments,
    directives,
    transactions,
    skippedDownStatements: parsed.statements.length - kept.length,
  };
}

export interface MigrationFile {
  path: string;
  sql: string;
  /** Per-file override of `ClassifyOptions.transactional`. */
  transactional?: boolean;
}

export interface AnalyzeFilesOptions extends Omit<ClassifyOptions, "schema"> {
  /** A `schema.sql` / `structure.sql` to replay before the migrations. */
  baseSchema?: string;
  schema?: SchemaModel;
}

/**
 * Parses and classifies migration files **in the order given** (use `sortMigrationPaths`),
 * replaying each one into a shared schema model so later files see earlier changes.
 */
export async function analyzeMigrationFiles(
  files: MigrationFile[],
  options: AnalyzeFilesOptions = {},
): Promise<{ migrations: ClassifiedMigration[]; schema: SchemaModel }> {
  await initParser();
  const schema = options.schema ?? new SchemaModel();
  const { baseSchema, ...classifyOptions } = options;
  if (baseSchema) {
    classifyMigration(parseMigrationSync(baseSchema, { file: "<base schema>" }), { schema });
  }
  const migrations = files.map((f) =>
    classifyMigration(parseMigrationSync(f.sql, { file: f.path }), {
      ...classifyOptions,
      transactional: f.transactional ?? classifyOptions.transactional,
      schema,
    }),
  );
  return { migrations, schema };
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "variant" });

/**
 * Natural sort, so `V2__x.sql` comes before `V10__x.sql`. Works for timestamp prefixes
 * (`20240101_init/migration.sql`, Prisma / Rails / dbmate) and Flyway versions in one folder.
 */
export function sortMigrationPaths(paths: string[]): string[] {
  return [...paths].sort((a, b) => collator.compare(a, b));
}
