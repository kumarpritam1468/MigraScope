/**
 * AST → normalised `Operation`s. Pure: no schema knowledge here (see schema.ts for the fields
 * that replay fills in, such as `fromType`).
 */
import type {
  AlterEnumStmt,
  AlterTableCmd,
  AlterTableStmt,
  ClusterStmt,
  ColumnDef,
  CommentStmt,
  Constraint,
  CreateEnumStmt,
  CreateExtensionStmt,
  CreateFunctionStmt,
  CreateSchemaStmt,
  CreateSeqStmt,
  CreateStmt,
  CreateTableAsStmt,
  CreateTrigStmt,
  DefElem,
  DeleteStmt,
  DoStmt,
  DropStmt,
  IndexElem,
  IndexStmt,
  InsertStmt,
  LockStmt,
  Node,
  PartitionCmd,
  RangeVar,
  RefreshMatViewStmt,
  ReindexStmt,
  RenameStmt,
  ResTarget,
  SelectStmt,
  TableLikeClause,
  TransactionStmt,
  TruncateStmt,
  TypeName,
  UpdateStmt,
  VacuumRelation,
  VacuumStmt,
  VariableSetStmt,
  ViewStmt,
} from "@pgsql/types";
import {
  as,
  columnType,
  constText,
  listItems,
  refFromNames,
  relationRef,
  str,
  strs,
  unwrap,
  walk,
  type RelationRef,
} from "./ast.js";
import type {
  ColumnSpec,
  ConstraintInfo,
  ConstraintType,
  Operation,
  TransactionAction,
} from "./operations.js";
import type { ParsedStatement } from "./parser.js";
import { exprVolatility } from "./volatility.js";

export function classifyStatement(stmt: ParsedStatement): Operation[] {
  return classifyNode(stmt.ast);
}

export function classifyNode(ast: Node): Operation[] {
  const [type, n] = unwrap(ast);
  switch (type) {
    case "AlterTableStmt":
      return alterTable(n as AlterTableStmt);
    case "IndexStmt":
      return [createIndex(n as IndexStmt)];
    case "DropStmt":
      return [drop(n as DropStmt)];
    case "RenameStmt":
      return [rename(n as RenameStmt)];
    case "ReindexStmt":
      return [reindex(n as ReindexStmt)];
    case "VacuumStmt":
      return [vacuum(n as VacuumStmt)];
    case "ClusterStmt": {
      const c = n as ClusterStmt;
      return [
        {
          kind: "cluster",
          table: c.relation ? relationRef(c.relation) : null,
          index: c.indexname ?? null,
        },
      ];
    }
    case "TruncateStmt": {
      const t = n as TruncateStmt;
      return [
        {
          kind: "truncate",
          tables: rangeVars(t.relations),
          cascade: t.behavior === "DROP_CASCADE",
          restartIdentity: t.restart_seqs === true,
        },
      ];
    }
    case "CreateStmt":
      return [createTable(n as CreateStmt)];
    case "CreateTableAsStmt": {
      const c = n as CreateTableAsStmt;
      return [
        {
          kind: "create_table_as",
          table: relationRef(c.into?.rel),
          materialized: c.objtype === "OBJECT_MATVIEW",
          withNoData: c.into?.skipData === true,
          ifNotExists: c.if_not_exists === true,
          sourceTables: sourceTables(c.query),
          columnsUsed: columnsUsed(c.query),
        },
      ];
    }
    case "ViewStmt": {
      const v = n as ViewStmt;
      return [
        {
          kind: "create_view",
          view: relationRef(v.view),
          replace: v.replace === true,
          sourceTables: sourceTables(v.query),
          columnsUsed: columnsUsed(v.query),
        },
      ];
    }
    case "RefreshMatViewStmt": {
      const r = n as RefreshMatViewStmt;
      return [
        {
          kind: "refresh_materialized_view",
          view: relationRef(r.relation),
          concurrent: r.concurrent === true,
          withNoData: r.skipData === true,
        },
      ];
    }
    case "CreateTrigStmt":
      return [createTrigger(n as CreateTrigStmt)];
    case "CreateFunctionStmt": {
      const f = n as CreateFunctionStmt;
      const language = defElems(f.options).find((d) => d.defname === "language");
      return [
        {
          kind: "create_function",
          name: strs(f.funcname).join("."),
          replace: f.replace === true,
          language: language ? (str(language.arg) ?? null) : null,
          isProcedure: f.is_procedure === true,
        },
      ];
    }
    case "DoStmt": {
      const language = defElems((n as DoStmt).args).find((d) => d.defname === "language");
      return [{ kind: "do_block", language: (language && str(language.arg)) || "plpgsql" }];
    }
    case "CreateEnumStmt": {
      const e = n as CreateEnumStmt;
      return [
        {
          kind: "create_type",
          name: refFromNames(strs(e.typeName)),
          variant: "enum",
          values: strs(e.vals),
        },
      ];
    }
    case "CompositeTypeStmt":
      return [
        {
          kind: "create_type",
          name: relationRef(n.typevar as RangeVar),
          variant: "composite",
          values: [],
        },
      ];
    case "CreateRangeStmt":
      return [
        {
          kind: "create_type",
          name: refFromNames(strs(n.typeName as Node[])),
          variant: "range",
          values: [],
        },
      ];
    case "CreateDomainStmt":
      return [
        {
          kind: "create_type",
          name: refFromNames(strs(n.domainname as Node[])),
          variant: "domain",
          values: [],
        },
      ];
    case "AlterEnumStmt": {
      const e = n as AlterEnumStmt;
      const rename = e.oldVal !== undefined;
      return [
        {
          kind: "alter_enum",
          type: refFromNames(strs(e.typeName)),
          action: rename ? "rename_value" : "add_value",
          value: e.newVal ?? "",
          ifNotExists: e.skipIfNewValExists === true,
        },
      ];
    }
    case "CreateExtensionStmt": {
      const e = n as CreateExtensionStmt;
      return [
        { kind: "create_extension", name: e.extname ?? "", ifNotExists: e.if_not_exists === true },
      ];
    }
    case "CreateSchemaStmt":
      return [{ kind: "create_schema", name: (n as CreateSchemaStmt).schemaname ?? "" }];
    case "CreateSeqStmt":
      return [{ kind: "create_sequence", sequence: relationRef((n as CreateSeqStmt).sequence) }];
    case "LockStmt": {
      const l = n as LockStmt;
      return [
        {
          kind: "lock_table",
          tables: rangeVars(l.relations),
          mode: LOCK_MODE_BY_NUMBER[l.mode ?? 8] ?? "AccessExclusiveLock",
          nowait: l.nowait === true,
        },
      ];
    }
    case "InsertStmt": {
      const i = n as InsertStmt;
      const select = as<SelectStmt>(i.selectStmt, "SelectStmt");
      return [
        {
          kind: "insert",
          table: relationRef(i.relation),
          fromSelect: select !== undefined && !select.valuesLists,
        },
      ];
    }
    case "UpdateStmt": {
      const u = n as UpdateStmt;
      return [
        {
          kind: "update",
          table: relationRef(u.relation),
          columns: (u.targetList ?? [])
            .map((t) => as<ResTarget>(t, "ResTarget")?.name)
            .filter((c): c is string => !!c),
          hasWhere: u.whereClause !== undefined,
        },
      ];
    }
    case "DeleteStmt": {
      const d = n as DeleteStmt;
      return [
        { kind: "delete", table: relationRef(d.relation), hasWhere: d.whereClause !== undefined },
      ];
    }
    case "SelectStmt":
      return [
        {
          kind: "select",
          tables: sourceTables(ast),
          functions: exprVolatility(ast).functions,
        },
      ];
    case "TransactionStmt": {
      const t = n as TransactionStmt;
      return [
        {
          kind: "transaction",
          action: TRANSACTION_ACTIONS[t.kind ?? ""] ?? "begin",
          chain: t.chain === true,
        },
      ];
    }
    case "VariableSetStmt":
      return [variableSet(n as VariableSetStmt)];
    case "CommentStmt":
      return [{ kind: "comment_on", objectType: objectTypeName((n as CommentStmt).objtype) }];
    default: {
      const detail = typeof n.objtype === "string" ? objectTypeName(n.objtype) : null;
      return [{ kind: "other", nodeType: type, detail }];
    }
  }
}

// ---------------------------------------------------------------------------------------------
// ALTER TABLE
// ---------------------------------------------------------------------------------------------

function alterTable(stmt: AlterTableStmt): Operation[] {
  const table = relationRef(stmt.relation);
  const only = stmt.relation?.inh !== true;
  const objectType = objectTypeName(stmt.objtype);
  return (stmt.cmds ?? []).map((node): Operation => {
    const cmd = as<AlterTableCmd>(node, "AlterTableCmd") ?? {};
    const base = { table, only };
    const column = cmd.name ?? "";
    switch (cmd.subtype) {
      case "AT_AddColumn": {
        const spec = columnSpec(as<ColumnDef>(cmd.def, "ColumnDef") ?? {});
        return {
          kind: "add_column",
          ...base,
          ...spec,
          column: spec.name,
          ifNotExists: cmd.missing_ok === true,
        };
      }
      case "AT_DropColumn":
        return {
          kind: "drop_column",
          ...base,
          column,
          ifExists: cmd.missing_ok === true,
          cascade: cmd.behavior === "DROP_CASCADE",
        };
      case "AT_AlterColumnType": {
        const def = as<ColumnDef>(cmd.def, "ColumnDef") ?? {};
        return {
          kind: "alter_column_type",
          ...base,
          column,
          toType: columnType(def.typeName),
          fromType: "unknown",
          using: def.raw_default !== undefined,
          usingVolatility: def.raw_default ? exprVolatility(def.raw_default).volatility : null,
          collation: def.collClause ? strs(def.collClause.collname).join(".") : null,
          dependentViews: [],
        };
      }
      case "AT_SetNotNull":
        return { kind: "set_not_null", ...base, column };
      case "AT_DropNotNull":
        return { kind: "drop_not_null", ...base, column };
      case "AT_ColumnDefault": {
        if (!cmd.def) return { kind: "drop_default", ...base, column };
        const v = exprVolatility(cmd.def);
        return {
          kind: "set_default",
          ...base,
          column,
          defaultVolatility: v.volatility,
          defaultFunctions: v.functions,
        };
      }
      case "AT_AddConstraint": {
        const c = constraintInfo(as<Constraint>(cmd.def, "Constraint") ?? {});
        return { kind: "add_constraint", ...base, ...c };
      }
      case "AT_ValidateConstraint":
        return {
          kind: "validate_constraint",
          ...base,
          name: column,
          constraintType: null,
          refTable: null,
        };
      case "AT_DropConstraint":
        return {
          kind: "drop_constraint",
          ...base,
          name: column,
          ifExists: cmd.missing_ok === true,
          cascade: cmd.behavior === "DROP_CASCADE",
        };
      case "AT_AddIdentity":
      case "AT_SetIdentity":
      case "AT_DropIdentity":
        return {
          kind: "alter_identity",
          ...base,
          column,
          action:
            cmd.subtype === "AT_AddIdentity"
              ? "add"
              : cmd.subtype === "AT_SetIdentity"
                ? "set"
                : "drop",
        };
      case "AT_SetRelOptions":
      case "AT_ResetRelOptions":
      case "AT_ReplaceRelOptions":
        return {
          kind: "set_table_options",
          ...base,
          objectType,
          action: cmd.subtype === "AT_ResetRelOptions" ? "reset" : "set",
          options: defElems(listItems(cmd.def)).map((d) => d.defname ?? ""),
        };
      case "AT_SetStatistics":
        return { kind: "set_column_statistics", ...base, column };
      case "AT_SetTableSpace":
        return { kind: "set_tablespace", ...base, objectType, tablespace: column };
      case "AT_SetLogged":
      case "AT_SetUnLogged":
        return { kind: "set_persistence", ...base, logged: cmd.subtype === "AT_SetLogged" };
      case "AT_AttachPartition": {
        const p = as<PartitionCmd>(cmd.def, "PartitionCmd") ?? {};
        return { kind: "attach_partition", ...base, partition: relationRef(p.name) };
      }
      case "AT_DetachPartition":
      case "AT_DetachPartitionFinalize": {
        const p = as<PartitionCmd>(cmd.def, "PartitionCmd") ?? {};
        return {
          kind: "detach_partition",
          ...base,
          partition: relationRef(p.name),
          concurrent: p.concurrent === true,
          finalize: cmd.subtype === "AT_DetachPartitionFinalize",
        };
      }
      default:
        return {
          kind: "alter_table_other",
          ...base,
          objectType,
          subtype: cmd.subtype ?? "unknown",
          column: cmd.name ?? null,
        };
    }
  });
}

/** Column definition (ADD COLUMN / CREATE TABLE). */
export function columnSpec(def: ColumnDef): ColumnSpec {
  const type = columnType(def.typeName);
  const spec: ColumnSpec = {
    name: def.colname ?? "",
    type,
    hasDefault: false,
    defaultVolatility: null,
    defaultFunctions: [],
    notNull: false,
    generated: null,
    identity: null,
    serial: type.serial,
    constraints: [],
  };
  if (type.serial) {
    // serial = integer + NOT NULL + DEFAULT nextval('seq'): a volatile default.
    spec.hasDefault = true;
    spec.defaultVolatility = "volatile";
    spec.defaultFunctions = ["nextval"];
    spec.notNull = true;
  }
  for (const node of def.constraints ?? []) {
    const c = as<Constraint>(node, "Constraint") ?? {};
    switch (c.contype) {
      case "CONSTR_NOTNULL":
        spec.notNull = true;
        break;
      case "CONSTR_DEFAULT": {
        if (constText(c.raw_expr) === null) break; // DEFAULT NULL is no default
        const v = exprVolatility(c.raw_expr);
        spec.hasDefault = true;
        spec.defaultVolatility = v.volatility;
        spec.defaultFunctions = v.functions;
        break;
      }
      case "CONSTR_IDENTITY":
        spec.identity = c.generated_when === "d" ? "by_default" : "always";
        spec.notNull = true;
        break;
      case "CONSTR_GENERATED":
        // libpg-query 18 always sets generated_kind ("s" | "v"; VIRTUAL is the PG 18 default).
        spec.generated = c.generated_kind === "v" ? "virtual" : "stored";
        break;
      case "CONSTR_PRIMARY":
      case "CONSTR_UNIQUE":
      case "CONSTR_CHECK":
      case "CONSTR_FOREIGN":
      case "CONSTR_EXCLUSION": {
        const info = constraintInfo(c);
        if (info.type !== "check" && info.columns.length === 0) info.columns = [spec.name];
        if (info.type === "pk") spec.notNull = true;
        spec.constraints.push(info);
        break;
      }
      case "CONSTR_ATTR_DEFERRABLE": {
        const last = spec.constraints[spec.constraints.length - 1];
        if (last) last.deferrable = true;
        break;
      }
      default:
        break; // CONSTR_NULL, other attributes
    }
  }
  return spec;
}

const CONSTRAINT_TYPES: Record<string, ConstraintType> = {
  CONSTR_CHECK: "check",
  CONSTR_FOREIGN: "fk",
  CONSTR_UNIQUE: "unique",
  CONSTR_PRIMARY: "pk",
  CONSTR_EXCLUSION: "exclude",
  CONSTR_NOTNULL: "not_null",
};

export function constraintInfo(c: Constraint): ConstraintInfo {
  const type = CONSTRAINT_TYPES[c.contype ?? ""] ?? "check";
  let columns: string[] = [];
  if (type === "fk") columns = strs(c.fk_attrs);
  else if (type === "exclude") {
    columns = (c.exclusions ?? []).flatMap((pair) => {
      const elem = as<IndexElem>(listItems(pair)[0], "IndexElem");
      return elem ? [indexElemLabel(elem)] : [];
    });
  } else if (type !== "check") columns = strs(c.keys);
  return {
    type,
    name: c.conname ?? null,
    notValid: c.skip_validation === true,
    // The PG 18 grammar sets is_enforced: true on CHECK/FK unless NOT ENFORCED is written.
    notEnforced: (type === "check" || type === "fk") && c.is_enforced !== true,
    usingIndex: c.indexname ?? null,
    columns,
    refTable: c.pktable ? relationRef(c.pktable) : null,
    refColumns: strs(c.pk_attrs),
    deferrable: c.deferrable === true,
  };
}

// ---------------------------------------------------------------------------------------------
// Other DDL
// ---------------------------------------------------------------------------------------------

function createIndex(stmt: IndexStmt): Operation {
  const elems = (stmt.indexParams ?? []).map((p) => as<IndexElem>(p, "IndexElem") ?? {});
  return {
    kind: "create_index",
    table: relationRef(stmt.relation),
    only: stmt.relation?.inh !== true,
    name: stmt.idxname ?? null,
    concurrent: stmt.concurrent === true,
    unique: stmt.unique === true,
    ifNotExists: stmt.if_not_exists === true,
    method: stmt.accessMethod ?? "btree",
    columns: elems.map(indexElemLabel),
    hasExpressions: elems.some((e) => e.expr !== undefined),
    include: (stmt.indexIncludingParams ?? []).map((p) =>
      indexElemLabel(as<IndexElem>(p, "IndexElem") ?? {}),
    ),
    partial: stmt.whereClause !== undefined,
  };
}

function indexElemLabel(elem: IndexElem): string {
  return elem.name ?? "(expression)";
}

function drop(stmt: DropStmt): Operation {
  const ifExists = stmt.missing_ok === true;
  const cascade = stmt.behavior === "DROP_CASCADE";
  const objects = (stmt.objects ?? []).map(objectNameParts);
  switch (stmt.removeType) {
    case "OBJECT_INDEX":
      return {
        kind: "drop_index",
        indexes: objects.map((parts) => ({ index: refFromNames(parts), table: null })),
        concurrent: stmt.concurrent === true,
        ifExists,
        cascade,
      };
    case "OBJECT_TABLE":
      return { kind: "drop_table", tables: objects.map(refFromNames), ifExists, cascade };
    case "OBJECT_TRIGGER":
    case "OBJECT_RULE":
    case "OBJECT_POLICY": {
      // objects: [[schema?, table, name]]
      const parts = objects[0] ?? [];
      return {
        kind: "drop_object",
        objectType: objectTypeName(stmt.removeType),
        names: objects.map((p) => p[p.length - 1] ?? ""),
        table: refFromNames(parts.slice(0, -1)),
        ifExists,
        cascade,
      };
    }
    default:
      return {
        kind: "drop_object",
        objectType: objectTypeName(stmt.removeType),
        names: objects.map((p) => p.join(".")),
        table: null,
        ifExists,
        cascade,
      };
  }
}

/** The name parts of an object in DropStmt.objects (List of String, TypeName, ObjectWithArgs, String). */
function objectNameParts(node: Node): string[] {
  const [type, inner] = unwrap(node);
  switch (type) {
    case "List":
      return strs(listItems(node));
    case "String":
      return [str(node) ?? ""];
    case "TypeName":
      return strs((inner as TypeName).names);
    case "ObjectWithArgs":
      return strs(inner.objname as Node[]);
    default:
      return [];
  }
}

function rename(stmt: RenameStmt): Operation {
  const relation = relationRef(stmt.relation);
  const to = stmt.newname ?? "";
  switch (stmt.renameType) {
    case "OBJECT_COLUMN":
      return { kind: "rename_column", table: relation, from: stmt.subname ?? "", to };
    case "OBJECT_TABLE":
    case "OBJECT_VIEW":
    case "OBJECT_MATVIEW":
    case "OBJECT_FOREIGN_TABLE":
    case "OBJECT_SEQUENCE":
      return {
        kind: "rename_table",
        table: relation,
        to,
        objectType: objectTypeName(stmt.renameType),
      };
    case "OBJECT_INDEX":
      return { kind: "rename_index", index: relation, to, table: null };
    case "OBJECT_TABCONSTRAINT":
      return { kind: "rename_constraint", table: relation, from: stmt.subname ?? "", to };
    default:
      return { kind: "rename_other", objectType: objectTypeName(stmt.renameType), to };
  }
}

const REINDEX_TARGETS: Record<string, "index" | "table" | "schema" | "database" | "system"> = {
  REINDEX_OBJECT_INDEX: "index",
  REINDEX_OBJECT_TABLE: "table",
  REINDEX_OBJECT_SCHEMA: "schema",
  REINDEX_OBJECT_DATABASE: "database",
  REINDEX_OBJECT_SYSTEM: "system",
};

function reindex(stmt: ReindexStmt): Operation {
  return {
    kind: "reindex",
    target: REINDEX_TARGETS[stmt.kind ?? ""] ?? "table",
    relation: stmt.relation ? relationRef(stmt.relation) : null,
    name: stmt.name ?? null,
    // PG 14+ grammar: CONCURRENTLY is a DefElem in params for both spellings.
    concurrent: defElems(stmt.params).some((d) => d.defname === "concurrently"),
    table: null,
  };
}

function vacuum(stmt: VacuumStmt): Operation {
  const tables = (stmt.rels ?? []).map((r) =>
    relationRef(as<VacuumRelation>(r, "VacuumRelation")?.relation),
  );
  const options = new Set(defElems(stmt.options).map((d) => d.defname));
  if (stmt.is_vacuumcmd !== true) return { kind: "analyze", tables };
  return {
    kind: "vacuum",
    tables,
    full: options.has("full"),
    freeze: options.has("freeze"),
    analyze: options.has("analyze"),
  };
}

function createTable(stmt: CreateStmt): Operation {
  const columns: ColumnSpec[] = [];
  const constraints: ConstraintInfo[] = [];
  const likeTables: RelationRef[] = [];
  for (const elt of stmt.tableElts ?? []) {
    const [type, inner] = unwrap(elt);
    if (type === "ColumnDef") columns.push(columnSpec(inner as ColumnDef));
    else if (type === "Constraint") constraints.push(constraintInfo(inner as Constraint));
    else if (type === "TableLikeClause")
      likeTables.push(relationRef((inner as TableLikeClause).relation));
  }
  const parents = rangeVars(stmt.inhRelations);
  const fks = [...columns.flatMap((c) => c.constraints), ...constraints].filter(
    (c) => c.type === "fk",
  );
  const persistence = stmt.relation?.relpersistence;
  return {
    kind: "create_table",
    table: relationRef(stmt.relation),
    ifNotExists: stmt.if_not_exists === true,
    persistence: persistence === "u" ? "unlogged" : persistence === "t" ? "temporary" : "permanent",
    columns,
    constraints,
    partitioned: stmt.partspec !== undefined,
    partitionOf: stmt.partbound ? (parents[0] ?? null) : null,
    inherits: stmt.partbound ? [] : parents,
    likeTables,
    referencedTables: fks.map((c) => c.refTable).filter((t): t is RelationRef => t !== null),
  };
}

const TRIGGER_EVENTS: [number, "insert" | "delete" | "update" | "truncate"][] = [
  [4, "insert"],
  [8, "delete"],
  [16, "update"],
  [32, "truncate"],
];

function createTrigger(stmt: CreateTrigStmt): Operation {
  // timing bits: 2 = BEFORE, 64 = INSTEAD OF, 0 = AFTER (pg_trigger.tgtype)
  const timing = stmt.timing ?? 0;
  const events = stmt.events ?? 0;
  return {
    kind: "create_trigger",
    table: relationRef(stmt.relation),
    name: stmt.trigname ?? "",
    replace: stmt.replace === true,
    timing: timing & 2 ? "before" : timing & 64 ? "instead_of" : "after",
    events: TRIGGER_EVENTS.filter(([bit]) => events & bit).map(([, e]) => e),
    forEachRow: stmt.row === true,
    function: strs(stmt.funcname).join("."),
  };
}

// ---------------------------------------------------------------------------------------------
// Session / transaction
// ---------------------------------------------------------------------------------------------

const TRANSACTION_ACTIONS: Record<string, TransactionAction> = {
  TRANS_STMT_BEGIN: "begin",
  TRANS_STMT_START: "begin",
  TRANS_STMT_COMMIT: "commit",
  TRANS_STMT_ROLLBACK: "rollback",
  TRANS_STMT_SAVEPOINT: "savepoint",
  TRANS_STMT_RELEASE: "release",
  TRANS_STMT_ROLLBACK_TO: "rollback_to",
  TRANS_STMT_PREPARE: "prepare",
  TRANS_STMT_COMMIT_PREPARED: "commit_prepared",
  TRANS_STMT_ROLLBACK_PREPARED: "rollback_prepared",
};

function variableSet(stmt: VariableSetStmt): Operation {
  const name = stmt.name?.toLowerCase() ?? null;
  const local = stmt.is_local === true;
  switch (stmt.kind) {
    case "VAR_RESET":
      return { kind: "set", action: "reset", name, value: null, local };
    case "VAR_RESET_ALL":
      return { kind: "set", action: "reset_all", name: null, value: null, local };
    case "VAR_SET_VALUE": {
      const values = (stmt.args ?? []).map(constText).map((v) => v ?? "null");
      return { kind: "set", action: "set", name, value: values.join(", "), local };
    }
    default:
      // SET … TO DEFAULT, SET … FROM CURRENT, SET TRANSACTION …
      return { kind: "set", action: "set", name, value: null, local };
  }
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** pg_locks spelling by LockStmt.mode (1 = AccessShareLock … 8 = AccessExclusiveLock). */
const LOCK_MODE_BY_NUMBER: Record<number, string> = {
  1: "AccessShareLock",
  2: "RowShareLock",
  3: "RowExclusiveLock",
  4: "ShareUpdateExclusiveLock",
  5: "ShareLock",
  6: "ShareRowExclusiveLock",
  7: "ExclusiveLock",
  8: "AccessExclusiveLock",
};

/** `OBJECT_MATVIEW` → `materialized_view`, `OBJECT_TABLE` → `table`. */
export function objectTypeName(objtype: string | undefined): string {
  if (!objtype) return "unknown";
  if (objtype === "OBJECT_MATVIEW") return "materialized_view";
  if (objtype === "OBJECT_TABCONSTRAINT") return "constraint";
  return objtype.replace(/^OBJECT_/, "").toLowerCase();
}

function defElems(nodes: Node[] | undefined): DefElem[] {
  return (nodes ?? []).map((n) => as<DefElem>(n, "DefElem")).filter((d): d is DefElem => !!d);
}

function rangeVars(nodes: Node[] | undefined): RelationRef[] {
  return (nodes ?? []).map((n) => relationRef(as<RangeVar>(n, "RangeVar")));
}

/** Tables read by a query (RangeVar nodes, minus CTE names). */
function sourceTables(query: Node | undefined): RelationRef[] {
  const ctes = new Set<string>();
  const refs: RelationRef[] = [];
  walk(query, (type, inner) => {
    if (type === "CommonTableExpr" && typeof inner.ctename === "string") ctes.add(inner.ctename);
    if (type === "RangeVar") refs.push(relationRef(inner as RangeVar));
  });
  const seen = new Set<string>();
  return refs.filter((r) => {
    const key = `${r.schema ?? ""}.${r.name}`;
    if ((r.schema === null && ctes.has(r.name)) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Column names referenced anywhere in a query; `*` for a star. */
function columnsUsed(query: Node | undefined): string[] {
  const cols = new Set<string>();
  walk(query, (type, inner) => {
    if (type !== "ColumnRef") return;
    const fields = (inner.fields as Node[] | undefined) ?? [];
    const last = fields[fields.length - 1];
    if (last && "A_Star" in last) cols.add("*");
    else {
      const name = str(last);
      if (name) cols.add(name);
    }
  });
  return [...cols].sort();
}
