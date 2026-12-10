/**
 * The normalised operations the rule engine works on. One SQL statement can yield several
 * operations (`ALTER TABLE t ADD COLUMN a int, ADD COLUMN b int` → two). Nothing is dropped:
 * statements we do not model become `{ kind: "other" }`.
 */
import type { ColumnType, RelationRef } from "./ast.js";
import type { Volatility } from "./volatility.js";

export type ConstraintType = "check" | "fk" | "unique" | "pk" | "exclude" | "not_null";

export interface ConstraintInfo {
  type: ConstraintType;
  name: string | null;
  /** `NOT VALID`: existing rows are not checked (only CHECK, FK and, on PG 18+, NOT NULL). */
  notValid: boolean;
  /** PG 18 `NOT ENFORCED` (CHECK / FK): never checked. */
  notEnforced: boolean;
  /** `… USING INDEX name` (UNIQUE / PRIMARY KEY). */
  usingIndex: string | null;
  /** Constrained columns (empty for CHECK and EXCLUDE). */
  columns: string[];
  /** FK target table. */
  refTable: RelationRef | null;
  refColumns: string[];
  deferrable: boolean;
}

/** Shared by ADD COLUMN and CREATE TABLE column definitions. */
export interface ColumnSpec {
  name: string;
  type: ColumnType;
  /** A DEFAULT clause other than `DEFAULT NULL`, or a serial type. */
  hasDefault: boolean;
  /** `null` when there is no default. serial types report `volatile` (nextval). */
  defaultVolatility: Volatility | null;
  /** Functions called by the default expression. */
  defaultFunctions: string[];
  notNull: boolean;
  /** `GENERATED ALWAYS AS (expr) STORED | VIRTUAL` (VIRTUAL is PG 18+ and its default). */
  generated: "stored" | "virtual" | null;
  /** `GENERATED { ALWAYS | BY DEFAULT } AS IDENTITY`. */
  identity: "always" | "by_default" | null;
  serial: boolean;
  /** Inline column constraints other than NOT NULL/DEFAULT (REFERENCES, CHECK, UNIQUE, PRIMARY KEY). */
  constraints: ConstraintInfo[];
}

interface TableOp {
  table: RelationRef;
  /** `ALTER TABLE ONLY` / `CREATE INDEX … ON ONLY`: not recursing to partitions/children. */
  only: boolean;
}

export interface AddColumnOp extends TableOp, ColumnSpec {
  kind: "add_column";
  /** The column name (same as `name`). */
  column: string;
  ifNotExists: boolean;
}

export interface DropColumnOp extends TableOp {
  kind: "drop_column";
  column: string;
  ifExists: boolean;
  cascade: boolean;
}

export interface AlterColumnTypeOp extends TableOp {
  kind: "alter_column_type";
  column: string;
  toType: ColumnType;
  /** Filled in by schema replay; `"unknown"` when the column's history is not in the repo. */
  fromType: ColumnType | "unknown";
  /** `USING expr` given. */
  using: boolean;
  usingVolatility: Volatility | null;
  collation: string | null;
  /** Filled in by schema replay: views/materialized views that seem to use this column. */
  dependentViews: string[];
}

export interface SetNotNullOp extends TableOp {
  kind: "set_not_null";
  column: string;
}

export interface DropNotNullOp extends TableOp {
  kind: "drop_not_null";
  column: string;
}

export interface SetDefaultOp extends TableOp {
  kind: "set_default";
  column: string;
  defaultVolatility: Volatility;
  defaultFunctions: string[];
}

export interface DropDefaultOp extends TableOp {
  kind: "drop_default";
  column: string;
}

export interface AddConstraintOp extends TableOp {
  kind: "add_constraint";
  type: ConstraintType;
  name: string | null;
  notValid: boolean;
  notEnforced: boolean;
  usingIndex: string | null;
  columns: string[];
  refTable: RelationRef | null;
  refColumns: string[];
  deferrable: boolean;
}

export interface ValidateConstraintOp extends TableOp {
  kind: "validate_constraint";
  name: string;
  /** Filled in by schema replay when the constraint was created in an earlier statement. */
  constraintType: ConstraintType | null;
  refTable: RelationRef | null;
}

export interface DropConstraintOp extends TableOp {
  kind: "drop_constraint";
  name: string;
  ifExists: boolean;
  cascade: boolean;
}

export interface AlterIdentityOp extends TableOp {
  kind: "alter_identity";
  column: string;
  action: "add" | "set" | "drop";
}

export interface SetTableOptionsOp extends TableOp {
  kind: "set_table_options";
  objectType: string;
  action: "set" | "reset";
  options: string[];
}

export interface SetColumnStatisticsOp extends TableOp {
  kind: "set_column_statistics";
  column: string;
}

export interface SetTablespaceOp extends TableOp {
  kind: "set_tablespace";
  objectType: string;
  tablespace: string;
}

export interface SetPersistenceOp extends TableOp {
  kind: "set_persistence";
  logged: boolean;
}

export interface AttachPartitionOp extends TableOp {
  kind: "attach_partition";
  partition: RelationRef;
}

export interface DetachPartitionOp extends TableOp {
  kind: "detach_partition";
  partition: RelationRef;
  concurrent: boolean;
  finalize: boolean;
}

/** Any other ALTER TABLE subcommand (owner, triggers, RLS, storage, …). */
export interface AlterTableOtherOp extends TableOp {
  kind: "alter_table_other";
  objectType: string;
  /** libpg_query `AlterTableType`, e.g. `AT_ChangeOwner`. */
  subtype: string;
  column: string | null;
}

export interface CreateIndexOp extends TableOp {
  kind: "create_index";
  name: string | null;
  concurrent: boolean;
  unique: boolean;
  ifNotExists: boolean;
  method: string;
  /** Key columns. Expression keys appear as `(expression)`. */
  columns: string[];
  hasExpressions: boolean;
  include: string[];
  partial: boolean;
}

export interface IndexTarget {
  index: RelationRef;
  /** Filled in by schema replay when the index was created in an earlier statement. */
  table: RelationRef | null;
}

export interface DropIndexOp {
  kind: "drop_index";
  indexes: IndexTarget[];
  concurrent: boolean;
  ifExists: boolean;
  cascade: boolean;
}

export interface DropTableOp {
  kind: "drop_table";
  tables: RelationRef[];
  ifExists: boolean;
  cascade: boolean;
}

/** DROP of anything other than a table or index. */
export interface DropObjectOp {
  kind: "drop_object";
  /** Lower-case object type: `view`, `materialized_view`, `type`, `trigger`, `function`… */
  objectType: string;
  names: string[];
  /** For DROP TRIGGER / DROP RULE / DROP POLICY: the table it is on. */
  table: RelationRef | null;
  ifExists: boolean;
  cascade: boolean;
}

export interface RenameColumnOp {
  kind: "rename_column";
  table: RelationRef;
  from: string;
  to: string;
}

export interface RenameTableOp {
  kind: "rename_table";
  table: RelationRef;
  to: string;
  /** `ALTER VIEW … RENAME`, `ALTER MATERIALIZED VIEW … RENAME` use the same node. */
  objectType: string;
}

export interface RenameIndexOp {
  kind: "rename_index";
  index: RelationRef;
  to: string;
  table: RelationRef | null;
}

export interface RenameConstraintOp {
  kind: "rename_constraint";
  table: RelationRef;
  from: string;
  to: string;
}

export interface RenameOtherOp {
  kind: "rename_other";
  objectType: string;
  to: string;
}

export interface ReindexOp {
  kind: "reindex";
  target: "index" | "table" | "schema" | "database" | "system";
  /** Index or table (for `index` / `table` targets). */
  relation: RelationRef | null;
  /** Schema or database name (other targets). */
  name: string | null;
  concurrent: boolean;
  /** For an `index` target: filled in by schema replay. */
  table: RelationRef | null;
}

export interface VacuumOp {
  kind: "vacuum";
  /** Empty = the whole database. */
  tables: RelationRef[];
  full: boolean;
  freeze: boolean;
  analyze: boolean;
}

export interface AnalyzeOp {
  kind: "analyze";
  tables: RelationRef[];
}

export interface ClusterOp {
  kind: "cluster";
  /** `null` = re-cluster every previously clustered table. */
  table: RelationRef | null;
  index: string | null;
}

export interface TruncateOp {
  kind: "truncate";
  tables: RelationRef[];
  cascade: boolean;
  restartIdentity: boolean;
}

export interface CreateTableOp {
  kind: "create_table";
  table: RelationRef;
  ifNotExists: boolean;
  persistence: "permanent" | "unlogged" | "temporary";
  columns: ColumnSpec[];
  /** Table-level constraints (column-level ones stay on the column). */
  constraints: ConstraintInfo[];
  partitioned: boolean;
  partitionOf: RelationRef | null;
  inherits: RelationRef[];
  likeTables: RelationRef[];
  /** Every table referenced by a FOREIGN KEY (column or table level). These get SHARE ROW EXCLUSIVE. */
  referencedTables: RelationRef[];
}

export interface CreateTableAsOp {
  kind: "create_table_as";
  table: RelationRef;
  materialized: boolean;
  withNoData: boolean;
  ifNotExists: boolean;
  sourceTables: RelationRef[];
  /** Column names referenced anywhere in the query (`*` for SELECT *). Coarse: not per table. */
  columnsUsed: string[];
}

export interface CreateViewOp {
  kind: "create_view";
  view: RelationRef;
  replace: boolean;
  sourceTables: RelationRef[];
  /** Column names referenced anywhere in the query (`*` for SELECT *). Coarse: not per table. */
  columnsUsed: string[];
}

export interface RefreshMaterializedViewOp {
  kind: "refresh_materialized_view";
  view: RelationRef;
  concurrent: boolean;
  withNoData: boolean;
}

export interface CreateTriggerOp {
  kind: "create_trigger";
  table: RelationRef;
  name: string;
  replace: boolean;
  timing: "before" | "after" | "instead_of";
  events: ("insert" | "update" | "delete" | "truncate")[];
  forEachRow: boolean;
  function: string;
}

export interface CreateFunctionOp {
  kind: "create_function";
  name: string;
  replace: boolean;
  language: string | null;
  isProcedure: boolean;
}

export interface DoBlockOp {
  kind: "do_block";
  language: string;
}

export interface CreateTypeOp {
  kind: "create_type";
  name: RelationRef;
  variant: "enum" | "composite" | "range" | "domain" | "other";
  values: string[];
}

export interface AlterEnumOp {
  kind: "alter_enum";
  type: RelationRef;
  action: "add_value" | "rename_value";
  value: string;
  ifNotExists: boolean;
}

export interface CreateExtensionOp {
  kind: "create_extension";
  name: string;
  ifNotExists: boolean;
}

export interface CreateSchemaOp {
  kind: "create_schema";
  name: string;
}

export interface CreateSequenceOp {
  kind: "create_sequence";
  sequence: RelationRef;
}

export interface LockTableOp {
  kind: "lock_table";
  tables: RelationRef[];
  /** `pg_locks.mode` spelling, e.g. `AccessExclusiveLock`. */
  mode: string;
  nowait: boolean;
}

export interface InsertOp {
  kind: "insert";
  table: RelationRef;
  /** `INSERT … SELECT` (possibly many rows) vs `VALUES`. */
  fromSelect: boolean;
}

export interface UpdateOp {
  kind: "update";
  table: RelationRef;
  columns: string[];
  /** No WHERE clause: every row is updated (a full-table backfill). */
  hasWhere: boolean;
}

export interface DeleteOp {
  kind: "delete";
  table: RelationRef;
  hasWhere: boolean;
}

export interface SelectOp {
  kind: "select";
  tables: RelationRef[];
  functions: string[];
}

export type TransactionAction =
  | "begin"
  | "commit"
  | "rollback"
  | "savepoint"
  | "release"
  | "rollback_to"
  | "prepare"
  | "commit_prepared"
  | "rollback_prepared";

export interface TransactionOp {
  kind: "transaction";
  action: TransactionAction;
  chain: boolean;
}

export interface SetOp {
  kind: "set";
  action: "set" | "reset" | "reset_all";
  /** Setting name, lower-case; null for RESET ALL. */
  name: string | null;
  /** Value as written (`'2s'` → `2s`, `5000`); null for RESET / SET … TO DEFAULT. */
  value: string | null;
  local: boolean;
}

export interface CommentOnOp {
  kind: "comment_on";
  objectType: string;
}

export interface OtherOp {
  kind: "other";
  nodeType: string;
  /** e.g. the object type of a GRANT or ALTER statement, when available. */
  detail: string | null;
}

export type Operation =
  | AddColumnOp
  | DropColumnOp
  | AlterColumnTypeOp
  | SetNotNullOp
  | DropNotNullOp
  | SetDefaultOp
  | DropDefaultOp
  | AddConstraintOp
  | ValidateConstraintOp
  | DropConstraintOp
  | AlterIdentityOp
  | SetTableOptionsOp
  | SetColumnStatisticsOp
  | SetTablespaceOp
  | SetPersistenceOp
  | AttachPartitionOp
  | DetachPartitionOp
  | AlterTableOtherOp
  | CreateIndexOp
  | DropIndexOp
  | DropTableOp
  | DropObjectOp
  | RenameColumnOp
  | RenameTableOp
  | RenameIndexOp
  | RenameConstraintOp
  | RenameOtherOp
  | ReindexOp
  | VacuumOp
  | AnalyzeOp
  | ClusterOp
  | TruncateOp
  | CreateTableOp
  | CreateTableAsOp
  | CreateViewOp
  | RefreshMaterializedViewOp
  | CreateTriggerOp
  | CreateFunctionOp
  | DoBlockOp
  | CreateTypeOp
  | AlterEnumOp
  | CreateExtensionOp
  | CreateSchemaOp
  | CreateSequenceOp
  | LockTableOp
  | InsertOp
  | UpdateOp
  | DeleteOp
  | SelectOp
  | TransactionOp
  | SetOp
  | CommentOnOp
  | OtherOp;

export type OperationKind = Operation["kind"];
