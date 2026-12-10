import type { Node } from "@pgsql/types";
import { hasSqlDetails, loadModule, parseSync, scanSync, type ScanToken } from "libpg-query";
import { SourceText, type SourcePosition } from "./source.js";

export interface SqlComment {
  kind: "line" | "block";
  /** Raw comment text including `--` or the comment delimiters. */
  text: string;
  start: SourcePosition;
  end: SourcePosition;
}

export interface ParsedStatement {
  /** 0-based position of the statement in its file. */
  index: number;
  /** Top-level AST node name, e.g. "AlterTableStmt". */
  nodeType: string;
  /** The AST as libpg_query returns it: `{ [nodeType]: {...} }`. */
  ast: Node;
  /** Source text of the statement: no leading comments/whitespace, no trailing `;`. */
  text: string;
  /** First character of the statement keyword (after leading comments). */
  start: SourcePosition;
  /** End of the statement text (exclusive), before the `;`. */
  end: SourcePosition;
  /**
   * Comments that belong to this statement: those between the previous statement and this one,
   * those inside it, and a comment on the same line after its `;`.
   * `-- pgsim:ignore` suppressions are read from here (Phase 3).
   */
  comments: SqlComment[];
}

export interface ParseError {
  file?: string;
  message: string;
  /** Where PostgreSQL's parser stopped. */
  position: SourcePosition;
  /** Source text of the statement that failed (when it could be isolated). */
  statementText?: string;
}

export interface ParsedMigration {
  file?: string;
  statements: ParsedStatement[];
  /** Statements that failed to parse. The other statements in the file are still returned. */
  errors: ParseError[];
  /** Every comment in the file, in order. */
  comments: SqlComment[];
  source: SourceText;
}

export interface ParseOptions {
  /** File path, copied into errors for reporting. */
  file?: string;
}

let loading: Promise<void> | undefined;
let loaded = false;

/** Loads the libpg_query WASM module. Idempotent. Required before `parseMigrationSync`. */
export async function initParser(): Promise<void> {
  loading ??= loadModule().then(() => {
    loaded = true;
  });
  await loading;
}

/** Parses a migration file. Never throws on SQL errors: they are returned in `errors`. */
export async function parseMigration(
  sql: string,
  options: ParseOptions = {},
): Promise<ParsedMigration> {
  await initParser();
  return parseMigrationSync(sql, options);
}

/** Synchronous variant. Call `await initParser()` once first. */
export function parseMigrationSync(sql: string, options: ParseOptions = {}): ParsedMigration {
  if (!loaded)
    throw new Error("@pgsim/core: call `await initParser()` before parseMigrationSync()");
  const source = new SourceText(sql);
  const result: ParsedMigration = {
    file: options.file,
    statements: [],
    errors: [],
    comments: [],
    source,
  };

  let tokens: ScanToken[];
  try {
    tokens = scanSync(sql).tokens;
  } catch (error) {
    // The scanner only fails on lexical errors (e.g. an unterminated string or dollar quote),
    // which leave no reliable statement boundaries: report one error for the file.
    result.errors.push(toParseError(error, source, 0, options.file));
    return result;
  }

  const isComment = (t: ScanToken) => t.tokenName === "SQL_COMMENT" || t.tokenName === "C_COMMENT";
  result.comments = tokens.filter(isComment).map((t) => ({
    kind: t.tokenName === "SQL_COMMENT" ? "line" : "block",
    text: t.text,
    start: source.position(t.start),
    end: source.position(t.end),
  }));
  const code = tokens.filter((t) => !isComment(t));
  if (code.length === 0) return result; // empty file or comments only

  const raws: RawSpan[] = [];
  try {
    raws.push(...toSpans(parseSync(sql).stmts ?? [], 0, source.length));
  } catch {
    // Recover: split at top-level `;` tokens (the scanner already skipped strings, dollar-quoted
    // bodies and comments) and parse each chunk on its own, so one bad statement does not hide
    // the others.
    raws.push(...parseChunks(code, source, options.file, result.errors));
  }

  for (const raw of raws) {
    // Trim the raw span to its first and last real tokens: stmt_location can point at whitespace
    // before the statement, and stmt_len may or may not cover the `;`.
    let first = lowerBound(code, raw.start);
    let last = lowerBound(code, raw.end) - 1;
    while (last >= first && (code[last]!.end > raw.end || code[last]!.text === ";")) last--;
    while (first <= last && code[first]!.text === ";") first++;
    if (first > last) continue;
    const startByte = code[first]!.start;
    const endByte = code[last]!.end;
    const stmt = raw.stmt as Record<string, unknown>;
    result.statements.push({
      index: result.statements.length,
      nodeType: Object.keys(stmt)[0] ?? "Unknown",
      ast: raw.stmt,
      text: source.slice(startByte, endByte),
      start: source.position(startByte),
      end: source.position(endByte),
      comments: [],
    });
  }
  attachComments(result, code);
  return result;
}

interface RawSpan {
  stmt: Node;
  start: number;
  end: number;
}

function toSpans(
  stmts: { stmt?: Node; stmt_location?: number; stmt_len?: number }[],
  base: number,
  limit: number,
): RawSpan[] {
  return stmts
    .filter((s): s is typeof s & { stmt: Node } => s.stmt !== undefined)
    .map((s) => {
      const start = base + (s.stmt_location ?? 0);
      // stmt_len is 0 (omitted) for the last statement when it has no trailing `;`.
      const end = s.stmt_len ? start + s.stmt_len : limit;
      return { stmt: s.stmt, start, end };
    });
}

function parseChunks(
  code: ScanToken[],
  source: SourceText,
  file: string | undefined,
  errors: ParseError[],
): RawSpan[] {
  const spans: RawSpan[] = [];
  let chunk: ScanToken[] = [];
  const flush = () => {
    if (chunk.length === 0) return;
    const start = chunk[0]!.start;
    const end = chunk[chunk.length - 1]!.end;
    chunk = [];
    const text = source.slice(start, end);
    try {
      spans.push(...toSpans(parseSync(text).stmts ?? [], start, end));
    } catch (error) {
      const err = toParseError(error, source, start, file);
      err.statementText = text.replace(/;\s*$/, "");
      errors.push(err);
    }
  };
  for (const token of code) {
    chunk.push(token);
    if (token.text === ";") flush();
  }
  flush();
  return spans;
}

function toParseError(
  error: unknown,
  source: SourceText,
  baseByte: number,
  file: string | undefined,
): ParseError {
  const message = error instanceof Error ? error.message : String(error);
  const cursor = hasSqlDetails(error) ? (error.sqlDetails?.cursorPosition ?? 0) : 0;
  return { file, message, position: source.position(source.byteOffsetOfChar(cursor, baseByte)) };
}

/**
 * Leading comments (after the previous statement), inner comments and a same-line trailing
 * comment (after the `;`) go to the statement. Comments after the last statement are only in
 * `ParsedMigration.comments`.
 */
function attachComments(result: ParsedMigration, code: ScanToken[]): void {
  const { statements, comments } = result;
  let ci = 0;
  for (let i = 0; i < statements.length; i++) {
    const stmt = statements[i]!;
    const next = statements[i + 1];
    // A trailing comment must sit on the line where the statement ends and before the next one.
    const nextStart = next ? next.start.offset : Number.POSITIVE_INFINITY;
    while (ci < comments.length && comments[ci]!.start.offset < stmt.end.offset) {
      stmt.comments.push(comments[ci]!);
      ci++;
    }
    const trailing = comments[ci];
    if (
      trailing &&
      trailing.start.line === stmt.end.line &&
      trailing.start.offset < nextStart &&
      onlySemicolonBetween(code, stmt.end.offset, trailing.start.offset)
    ) {
      stmt.comments.push(trailing);
      ci++;
    }
  }
}

function onlySemicolonBetween(code: ScanToken[], from: number, to: number): boolean {
  for (let i = lowerBound(code, from); i < code.length && code[i]!.start < to; i++) {
    if (code[i]!.text !== ";") return false;
  }
  return true;
}

/** Index of the first token starting at or after `offset` (tokens are sorted by start). */
function lowerBound(tokens: ScanToken[], offset: number): number {
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tokens[mid]!.start < offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
