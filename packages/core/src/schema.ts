/**
 * Minimal in-memory schema model, built by replaying the repo's migrations in order.
 *
 * Some verdicts depend on what is already in the database: `varchar(50) → varchar(100)` is
 * catalog-only, `int → bigint` rewrites; `DROP INDEX i` locks whatever table `i` is on.
 * The model answers those questions when the history is in the repo, and says "unknown" when
 * it is not (tables created outside migrations, `CREATE TABLE … AS`, extensions…).
 *
 * Limits (also in KNOWLEDGE_BASE §7): no search_path (unqualified = `public`), no DO blocks or
 * functions, no data, coarse view dependencies (column names, not per table).
 */
import type { ColumnType, RelationRef } from "./ast.js";
import type { ColumnSpec, ConstraintInfo, ConstraintType, Operation } from "./operations.js";

export interface ColumnModel {
  name: string;
  type: ColumnType;
  notNull: boolean;
  hasDefault: boolean;
}

export interface ConstraintModel {
  name: string;
  type: ConstraintType;
  validated: boolean;
  columns: string[];
  refTable: RelationRef | null;
  /** UNIQUE / PRIMARY KEY: the backing index. */
  index: string | null;
}

export interface TableModel {
  schema: string;
  name: string;
  columns: Map<string, ColumnModel>;
  /** False when some columns came from somewhere we cannot see (CREATE TABLE AS, LIKE an unknown table…). */
  columnsKnown: boolean;
  constraints: Map<string, ConstraintModel>;
}

export interface IndexModel {
  schema: string;
  name: string;
  /** Key of the table it is on. */
  table: string;
  unique: boolean;
  columns: string[];
}

export interface ViewModel {
  schema: string;
  name: string;
  materialized: boolean;
  /** Keys of the tables it reads. */
  sourceTables: string[];
  columnsUsed: string[];
}

export class SchemaModel {
  readonly tables = new Map<string, TableModel>();
  readonly indexes = new Map<string, IndexModel>();
  readonly views = new Map<string, ViewModel>();
  readonly enums = new Map<string, string[]>();

  constructor(readonly defaultSchema = "public") {}

  key(ref: RelationRef): string {
    return `${ref.schema ?? this.defaultSchema}.${ref.name}`;
  }

  private toRef(key: string): RelationRef {
    const dot = key.indexOf(".");
    return { schema: key.slice(0, dot), name: key.slice(dot + 1) };
  }

  getTable(ref: RelationRef): TableModel | undefined {
    return this.tables.get(this.key(ref));
  }

  getColumn(table: RelationRef, column: string): ColumnModel | undefined {
    return this.getTable(table)?.columns.get(column);
  }

  /** Table an index is on (null if the index is unknown). */
  indexTable(index: RelationRef): RelationRef | null {
    const model = this.indexes.get(this.key(index));
    return model ? this.toRef(model.table) : null;
  }

  /** Views that read `table` and mention `column` (or `*`). Coarse: names are not tied to tables. */
  viewsUsingColumn(table: RelationRef, column: string): string[] {
    const key = this.key(table);
    return [...this.views.values()]
      .filter((v) => v.sourceTables.includes(key))
      .filter((v) => v.columnsUsed.includes(column) || v.columnsUsed.includes("*"))
      .map((v) => (v.schema === this.defaultSchema ? v.name : `${v.schema}.${v.name}`));
  }

  /**
   * Fills in the fields of `ops` that need the schema *before* the statement runs
   * (`fromType`, `dependentViews`, index → table, constraint type). Mutates the operations.
   */
  annotate(ops: Operation[]): void {
    for (const op of ops) {
      switch (op.kind) {
        case "alter_column_type":
          op.fromType = this.getColumn(op.table, op.column)?.type ?? "unknown";
          op.dependentViews = this.viewsUsingColumn(op.table, op.column);
          break;
        case "validate_constraint": {
          const c = this.getTable(op.table)?.constraints.get(op.name);
          op.constraintType = c?.type ?? null;
          op.refTable = c?.refTable ?? null;
          break;
        }
        case "drop_index":
          for (const target of op.indexes) target.table = this.indexTable(target.index);
          break;
        case "rename_index":
          op.table = this.indexTable(op.index);
          break;
        case "reindex":
          if (op.target === "index" && op.relation) op.table = this.indexTable(op.relation);
          break;
        default:
          break;
      }
    }
  }

  /** Applies the effect of `ops` to the model. */
  apply(ops: Operation[]): void {
    for (const op of ops) this.applyOne(op);
  }

  private applyOne(op: Operation): void {
    switch (op.kind) {
      case "create_table": {
        const key = this.key(op.table);
        if (this.tables.has(key) && op.ifNotExists) return;
        const table = this.newTable(op.table);
        // Columns inherited from LIKE / PARTITION OF / INHERITS parents, when we know them.
        for (const parent of [
          ...op.likeTables,
          ...op.inherits,
          ...(op.partitionOf ? [op.partitionOf] : []),
        ]) {
          const model = this.getTable(parent);
          if (!model) table.columnsKnown = false;
          else {
            if (!model.columnsKnown) table.columnsKnown = false;
            for (const [name, col] of model.columns) table.columns.set(name, { ...col });
          }
        }
        for (const spec of op.columns) this.addColumn(table, spec);
        for (const c of op.constraints) this.addConstraint(table, c);
        return;
      }
      case "create_table_as": {
        const table = this.newTable(op.table);
        table.columnsKnown = false;
        if (op.materialized) this.addView(op.table, true, op.sourceTables, op.columnsUsed);
        return;
      }
      case "create_view":
        this.addView(op.view, false, op.sourceTables, op.columnsUsed);
        return;
      case "add_column": {
        const table = this.getTable(op.table);
        if (table && !(op.ifNotExists && table.columns.has(op.column))) this.addColumn(table, op);
        return;
      }
      case "drop_column":
        this.getTable(op.table)?.columns.delete(op.column);
        return;
      case "alter_column_type": {
        const col = this.getColumn(op.table, op.column);
        if (col) col.type = op.toType;
        return;
      }
      case "set_not_null":
      case "drop_not_null": {
        const col = this.getColumn(op.table, op.column);
        if (col) col.notNull = op.kind === "set_not_null";
        return;
      }
      case "set_default":
      case "drop_default": {
        const col = this.getColumn(op.table, op.column);
        if (col) col.hasDefault = op.kind === "set_default";
        return;
      }
      case "add_constraint": {
        const table = this.getTable(op.table);
        if (table) this.addConstraint(table, op);
        return;
      }
      case "validate_constraint": {
        const c = this.getTable(op.table)?.constraints.get(op.name);
        if (c) c.validated = true;
        return;
      }
      case "drop_constraint": {
        const table = this.getTable(op.table);
        const c = table?.constraints.get(op.name);
        if (!table || !c) return;
        table.constraints.delete(op.name);
        if (c.index) this.indexes.delete(`${table.schema}.${c.index}`);
        if (c.type === "pk" || c.type === "not_null") {
          for (const name of c.columns) {
            const col = table.columns.get(name);
            if (col) col.notNull = false;
          }
        }
        return;
      }
      case "create_index": {
        const table = this.getTable(op.table);
        const tableKey = this.key(op.table);
        const schema = table?.schema ?? this.toRef(tableKey).schema!;
        const name = op.name ?? defaultName(op.table.name, op.columns, "idx");
        if (op.ifNotExists && this.indexes.has(`${schema}.${name}`)) return;
        this.indexes.set(`${schema}.${name}`, {
          schema,
          name,
          table: tableKey,
          unique: op.unique,
          columns: op.columns,
        });
        return;
      }
      case "drop_index":
        for (const target of op.indexes) this.indexes.delete(this.key(target.index));
        return;
      case "drop_table":
        for (const ref of op.tables) this.dropTable(this.key(ref));
        return;
      case "drop_object":
        if (op.objectType === "view" || op.objectType === "materialized_view") {
          for (const name of op.names) {
            const key = this.key(refFromDotted(name));
            this.views.delete(key);
            if (op.objectType === "materialized_view") this.dropTable(key);
          }
        } else if (op.objectType === "type") {
          for (const name of op.names) this.enums.delete(this.key(refFromDotted(name)));
        }
        return;
      case "rename_column": {
        const table = this.getTable(op.table);
        const col = table?.columns.get(op.from);
        if (!table || !col) return;
        table.columns.delete(op.from);
        table.columns.set(op.to, { ...col, name: op.to });
        const key = this.key(op.table);
        for (const index of this.indexes.values()) {
          if (index.table === key)
            index.columns = index.columns.map((c) => (c === op.from ? op.to : c));
        }
        // Views keep working after a column rename (they bind by attnum): follow the new name.
        for (const view of this.views.values()) {
          if (view.sourceTables.includes(key))
            view.columnsUsed = view.columnsUsed.map((c) => (c === op.from ? op.to : c));
        }
        return;
      }
      case "rename_table": {
        const from = this.key(op.table);
        const to = `${this.toRef(from).schema}.${op.to}`;
        const table = this.tables.get(from);
        if (table) {
          this.tables.delete(from);
          this.tables.set(to, { ...table, name: op.to });
        }
        const view = this.views.get(from);
        if (view) {
          this.views.delete(from);
          this.views.set(to, { ...view, name: op.to });
        }
        for (const index of this.indexes.values()) if (index.table === from) index.table = to;
        for (const v of this.views.values())
          v.sourceTables = v.sourceTables.map((t) => (t === from ? to : t));
        return;
      }
      case "rename_index": {
        const from = this.key(op.index);
        const index = this.indexes.get(from);
        if (!index) return;
        this.indexes.delete(from);
        this.indexes.set(`${index.schema}.${op.to}`, { ...index, name: op.to });
        return;
      }
      case "rename_constraint": {
        const table = this.getTable(op.table);
        const c = table?.constraints.get(op.from);
        if (!table || !c) return;
        table.constraints.delete(op.from);
        table.constraints.set(op.to, { ...c, name: op.to });
        return;
      }
      case "create_type":
        if (op.variant === "enum") this.enums.set(this.key(op.name), [...op.values]);
        return;
      case "alter_enum": {
        const values = this.enums.get(this.key(op.type));
        if (!values) return;
        if (op.action === "add_value" && !values.includes(op.value)) values.push(op.value);
        return;
      }
      default:
        return;
    }
  }

  private newTable(ref: RelationRef): TableModel {
    const key = this.key(ref);
    const { schema } = this.toRef(key);
    const table: TableModel = {
      schema: schema!,
      name: ref.name,
      columns: new Map(),
      columnsKnown: true,
      constraints: new Map(),
    };
    this.tables.set(key, table);
    return table;
  }

  private addView(
    ref: RelationRef,
    materialized: boolean,
    sources: RelationRef[],
    columnsUsed: string[],
  ) {
    const key = this.key(ref);
    const { schema } = this.toRef(key);
    this.views.set(key, {
      schema: schema!,
      name: ref.name,
      materialized,
      sourceTables: sources.map((s) => this.key(s)),
      columnsUsed,
    });
  }

  private addColumn(table: TableModel, spec: ColumnSpec): void {
    table.columns.set(spec.name, {
      name: spec.name,
      type: spec.type,
      notNull: spec.notNull,
      hasDefault: spec.hasDefault || spec.identity !== null,
    });
    for (const c of spec.constraints) this.addConstraint(table, c);
  }

  private addConstraint(table: TableModel, c: ConstraintInfo): void {
    const suffix: Record<ConstraintType, string> = {
      pk: "pkey",
      unique: "key",
      fk: "fkey",
      check: "check",
      exclude: "excl",
      not_null: "not_null",
    };
    const name =
      c.name ??
      (c.type === "pk" ? `${table.name}_pkey` : defaultName(table.name, c.columns, suffix[c.type]));
    let index: string | null = null;
    if (c.type === "pk" || c.type === "unique" || c.type === "exclude") {
      // USING INDEX renames the index to the constraint name; otherwise a new index of that name.
      if (c.usingIndex) this.indexes.delete(`${table.schema}.${c.usingIndex}`);
      index = name;
      this.indexes.set(`${table.schema}.${name}`, {
        schema: table.schema,
        name,
        table: `${table.schema}.${table.name}`,
        unique: c.type !== "exclude",
        columns: c.columns,
      });
    }
    if (c.type === "pk" || c.type === "not_null") {
      for (const col of c.columns) {
        const model = table.columns.get(col);
        if (model) model.notNull = true;
      }
    }
    table.constraints.set(name, {
      name,
      type: c.type,
      validated: !c.notValid,
      columns: c.columns,
      refTable: c.refTable,
      index,
    });
  }

  private dropTable(key: string): void {
    this.tables.delete(key);
    for (const [k, index] of this.indexes) if (index.table === key) this.indexes.delete(k);
  }
}

/** PostgreSQL's default name: `<table>_<col1>_<col2>_<suffix>` (63-byte truncation ignored). */
function defaultName(table: string, columns: string[], suffix: string): string {
  const cols = columns.filter((c) => c !== "(expression)");
  return [table, ...(cols.length ? cols : ["expr"]), suffix].join("_");
}

function refFromDotted(name: string): RelationRef {
  const parts = name.split(".");
  return parts.length > 1
    ? { schema: parts[parts.length - 2]!, name: parts[parts.length - 1]! }
    : { schema: null, name };
}
