/**
 * Small helpers over the libpg_query AST (protobuf-JSON shape).
 * Reminder: fields with default values (false, 0, "", empty lists) are omitted.
 */
import type { A_Const, Node, RangeVar, TypeName } from "@pgsql/types";

/** `{ AlterTableStmt: {...} }` → `["AlterTableStmt", {...}]`. */
export function unwrap(node: Node | undefined): [string, Record<string, unknown>] {
  if (!node) return ["", {}];
  const key = Object.keys(node)[0] ?? "";
  return [key, ((node as Record<string, unknown>)[key] ?? {}) as Record<string, unknown>];
}

/** Returns the inner node if `node` is of type `type`. */
export function as<T>(node: Node | undefined, type: string): T | undefined {
  if (!node) return undefined;
  const [key, inner] = unwrap(node);
  return key === type ? (inner as T) : undefined;
}

/** Reads `{ String: { sval } }` nodes. */
export function str(node: Node | undefined): string | undefined {
  const s = as<{ sval?: string }>(node, "String");
  return s ? (s.sval ?? "") : undefined;
}

/** A list of `String` nodes → strings (non-strings are skipped). */
export function strs(nodes: Node[] | undefined): string[] {
  return (nodes ?? []).map(str).filter((s): s is string => s !== undefined);
}

/** `{ List: { items } }` → items. */
export function listItems(node: Node | undefined): Node[] {
  return as<{ items?: Node[] }>(node, "List")?.items ?? [];
}

/** A schema-qualified relation name. Identifiers are already case-folded by the parser. */
export interface RelationRef {
  /** `null` when unqualified (resolved through search_path, assumed `public`). */
  schema: string | null;
  name: string;
}

export function relationRef(rv: RangeVar | undefined): RelationRef {
  return { schema: rv?.schemaname ?? null, name: rv?.relname ?? "" };
}

/** `["s", "t"]` or `["t"]` → RelationRef. */
export function refFromNames(names: string[]): RelationRef {
  if (names.length >= 2)
    return { schema: names[names.length - 2]!, name: names[names.length - 1]! };
  return { schema: null, name: names[0] ?? "" };
}

export function formatRef(ref: RelationRef): string {
  return ref.schema ? `${ref.schema}.${ref.name}` : ref.name;
}

/** Literal value of an `A_Const` as text, `null` for NULL, `undefined` if not a constant. */
export function constText(node: Node | undefined): string | null | undefined {
  const c = as<A_Const>(node, "A_Const");
  if (!c) return undefined;
  if (c.isnull) return null;
  if (c.sval) return c.sval.sval ?? "";
  if (c.ival) return String(c.ival.ival ?? 0); // ival 0 is serialised as `{}`
  if (c.fval) return c.fval.fval ?? "0";
  if (c.boolval) return String(c.boolval.boolval ?? false);
  if (c.bsval) return c.bsval.bsval ?? "";
  // Every value field omitted: the integer 0.
  return "0";
}

// ---------------------------------------------------------------------------------------------
// Column types
// ---------------------------------------------------------------------------------------------

export interface ColumnType {
  /** Canonical type name: `int4`, `varchar`, `timestamptz`, `order_kind`… */
  name: string;
  /** Schema as written (`pg_catalog` for SQL-standard spellings the grammar expands), else null. */
  schema: string | null;
  /** Type modifiers: `varchar(100)` → [100], `numeric(12,2)` → [12, 2]. */
  modifiers: (number | string)[];
  /** Number of array dimensions (`int[]` → 1). */
  arrayDims: number;
  /** Human-readable form, e.g. `bigint`, `varchar(100)`, `numeric(12,2)[]`. */
  display: string;
  /** True for serial/bigserial/smallserial (an integer column with a nextval() default). */
  serial: boolean;
}

/** Spellings that name the same built-in type. Keys are lower-case names as written. */
const TYPE_ALIASES: Record<string, string> = {
  int: "int4",
  integer: "int4",
  smallint: "int2",
  bigint: "int8",
  serial: "int4",
  serial4: "int4",
  bigserial: "int8",
  serial8: "int8",
  smallserial: "int2",
  serial2: "int2",
  boolean: "bool",
  decimal: "numeric",
  real: "float4",
  float: "float8",
  "double precision": "float8",
  "character varying": "varchar",
  character: "bpchar",
  char: "bpchar",
  "timestamp with time zone": "timestamptz",
  "timestamp without time zone": "timestamp",
  "time with time zone": "timetz",
  "time without time zone": "time",
};

const SERIALS = new Set(["serial", "serial4", "bigserial", "serial8", "smallserial", "serial2"]);

const DISPLAY: Record<string, string> = {
  int2: "smallint",
  int4: "integer",
  int8: "bigint",
  float4: "real",
  float8: "double precision",
  bool: "boolean",
  bpchar: "char",
};

/** Built-in types: `schema` is irrelevant when comparing them. */
const BUILTIN_SCHEMAS = new Set([null, "pg_catalog"]);

export function columnType(typeName: TypeName | undefined): ColumnType {
  const names = strs(typeName?.names);
  const written = names[names.length - 1] ?? "unknown";
  const schema = names.length > 1 ? names[names.length - 2]! : null;
  const lower = written.toLowerCase();
  const name = BUILTIN_SCHEMAS.has(schema) ? (TYPE_ALIASES[lower] ?? written) : written;
  const modifiers = (typeName?.typmods ?? []).map((m) => {
    const v = constText(m);
    if (v === undefined || v === null) return "?";
    return /^-?\d+$/.test(v) ? Number(v) : v;
  });
  const arrayDims = typeName?.arrayBounds?.length ?? 0;
  const base = (BUILTIN_SCHEMAS.has(schema) ? DISPLAY[name] : undefined) ?? name;
  const qualified = schema && schema !== "pg_catalog" ? `${schema}.${base}` : base;
  const display =
    qualified + (modifiers.length ? `(${modifiers.join(",")})` : "") + "[]".repeat(arrayDims);
  return {
    name,
    schema,
    modifiers,
    arrayDims,
    display,
    serial: BUILTIN_SCHEMAS.has(schema) && SERIALS.has(lower),
  };
}

/** Same type (name, schema for user types, modifiers, array dims)? */
export function sameType(a: ColumnType, b: ColumnType): boolean {
  const schemaA = BUILTIN_SCHEMAS.has(a.schema) ? null : a.schema;
  const schemaB = BUILTIN_SCHEMAS.has(b.schema) ? null : b.schema;
  return (
    a.name === b.name &&
    schemaA === schemaB &&
    a.arrayDims === b.arrayDims &&
    a.modifiers.join(",") === b.modifiers.join(",")
  );
}

/** Generic depth-first walk over every AST node below `node` (including `node`). */
export function walk(node: unknown, visit: (type: string, inner: Record<string, unknown>) => void) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (value && typeof value === "object") {
      // Node wrappers have a PascalCase key (`FuncCall`, `A_Const`, `RangeVar`).
      if (/^[A-Z]/.test(key) && !Array.isArray(value)) visit(key, value as Record<string, unknown>);
      walk(value, visit);
    }
  }
}
