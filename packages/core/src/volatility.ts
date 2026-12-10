/**
 * Static volatility of an expression (used for column defaults).
 *
 * The parser cannot know a function's volatility, so we keep lookup tables for the common
 * built-ins. Anything else is `unknown`; the dry run resolves it with
 * `SELECT provolatile FROM pg_proc WHERE proname = …` (Step 8.2).
 *
 * Why it matters: on PG 11+, `ADD COLUMN … DEFAULT <non-volatile>` is catalog-only (the value is
 * evaluated once and stored as `attmissingval`). A volatile default is evaluated per row, which
 * rewrites the table under ACCESS EXCLUSIVE.
 */
import type { Node } from "@pgsql/types";
import { strs, walk } from "./ast.js";

export type Volatility = "immutable" | "stable" | "volatile" | "unknown";

export const VOLATILE_FUNCTIONS: ReadonlySet<string> = new Set([
  "random",
  "random_normal",
  "setseed",
  "clock_timestamp",
  "timeofday",
  "gen_random_uuid",
  "uuidv4",
  "uuidv7",
  "uuid_generate_v1",
  "uuid_generate_v1mc",
  "uuid_generate_v4",
  "gen_random_bytes",
  "nextval",
  "currval",
  "lastval",
  "setval",
  "txid_current",
  "pg_current_xact_id",
]);

export const STABLE_FUNCTIONS: ReadonlySet<string> = new Set([
  "now",
  "current_timestamp",
  "transaction_timestamp",
  "statement_timestamp",
  "localtimestamp",
  "current_date",
  "current_setting",
  "current_schema",
  "current_database",
  "to_char",
  "to_timestamp",
  "to_date",
  "age",
  "concat",
  "concat_ws",
  // "any"-typed arguments make these stable, not immutable
  "jsonb_build_object",
  "jsonb_build_array",
  "json_build_object",
  "json_build_array",
]);

export const IMMUTABLE_FUNCTIONS: ReadonlySet<string> = new Set([
  "lower",
  "upper",
  "length",
  "char_length",
  "abs",
  "round",
  "floor",
  "ceil",
  "ceiling",
  "trunc",
  "btrim",
  "ltrim",
  "rtrim",
  "substr",
  "substring",
  "replace",
  "md5",
  "make_date",
  "make_interval",
]);

const RANK: Record<Volatility, number> = { immutable: 0, stable: 1, unknown: 2, volatile: 3 };

/** The most volatile of the inputs (volatile > unknown > stable > immutable). */
export function maxVolatility(...values: Volatility[]): Volatility {
  return values.reduce<Volatility>((a, b) => (RANK[b] > RANK[a] ? b : a), "immutable");
}

export interface ExprVolatility {
  volatility: Volatility;
  /** Every function called in the expression (lower-case, schema-qualified if written so). */
  functions: string[];
  /** The functions whose volatility is not in the lookup tables. */
  unknownFunctions: string[];
}

export function functionVolatility(name: string, schema: string | null = null): Volatility {
  if (schema && schema !== "pg_catalog") return "unknown"; // a user function that shadows a name
  const n = name.toLowerCase();
  if (VOLATILE_FUNCTIONS.has(n)) return "volatile";
  if (STABLE_FUNCTIONS.has(n)) return "stable";
  if (IMMUTABLE_FUNCTIONS.has(n)) return "immutable";
  return "unknown";
}

export function exprVolatility(expr: Node | undefined): ExprVolatility {
  const result: ExprVolatility = { volatility: "immutable", functions: [], unknownFunctions: [] };
  if (!expr) return result;
  walk(expr, (type, inner) => {
    if (type === "FuncCall") {
      const names = strs(inner.funcname as Node[] | undefined);
      const name = names[names.length - 1] ?? "";
      const schema = names.length > 1 ? names[names.length - 2]! : null;
      const label = (schema ? `${schema}.${name}` : name).toLowerCase();
      const v = functionVolatility(name, schema);
      result.functions.push(label);
      if (v === "unknown") result.unknownFunctions.push(label);
      result.volatility = maxVolatility(result.volatility, v);
    } else if (type === "SQLValueFunction") {
      // CURRENT_TIMESTAMP, CURRENT_DATE, LOCALTIMESTAMP, CURRENT_USER…: all stable.
      result.volatility = maxVolatility(result.volatility, "stable");
    } else if (type === "SubLink") {
      // Not allowed in a DEFAULT, but a USING expression may have one.
      result.volatility = maxVolatility(result.volatility, "unknown");
    }
    // A_Const, TypeCast, A_Expr (operators), CoalesceExpr, CaseExpr… count as immutable; their
    // children are walked. Some built-in operators and casts are really stable (timestamptz +
    // interval, text → timestamptz). That never changes a verdict: only `volatile` forces a rewrite.
  });
  return result;
}
