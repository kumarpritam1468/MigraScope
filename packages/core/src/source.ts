/**
 * Position bookkeeping for SQL source text.
 *
 * libpg_query reports `stmt_location`/`stmt_len` and scanner token offsets as UTF-8 **byte**
 * offsets, but error `cursorPosition` as a 0-based **character** (code point) offset.
 * Everything in @pgsim/core stores byte offsets and converts to 1-based line/column
 * (column counted in characters) for humans and GitHub annotations.
 */

export interface SourcePosition {
  /** UTF-8 byte offset from the start of the file. */
  offset: number;
  /** 1-based line number. */
  line: number;
  /** 1-based column, counted in characters (code points). */
  column: number;
}

export class SourceText {
  readonly bytes: Buffer;
  /** Byte offset of the first byte of each line. */
  private readonly lineStarts: number[];

  constructor(readonly text: string) {
    this.bytes = Buffer.from(text, "utf8");
    this.lineStarts = [0];
    for (let i = 0; i < this.bytes.length; i++) {
      if (this.bytes[i] === 0x0a) this.lineStarts.push(i + 1);
    }
  }

  get length(): number {
    return this.bytes.length;
  }

  /** Text between two byte offsets. */
  slice(start: number, end: number): string {
    return this.bytes.subarray(start, end).toString("utf8");
  }

  position(offset: number): SourcePosition {
    const clamped = Math.max(0, Math.min(offset, this.bytes.length));
    let lo = 0;
    let hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid]! <= clamped) lo = mid;
      else hi = mid - 1;
    }
    const lineStart = this.lineStarts[lo]!;
    const column = countCodePoints(this.bytes, lineStart, clamped) + 1;
    return { offset: clamped, line: lo + 1, column };
  }

  /** Converts a 0-based character offset (as in libpg_query's `cursorPosition`) into a byte offset. */
  byteOffsetOfChar(charOffset: number, fromByte = 0): number {
    let bytes = fromByte;
    let chars = 0;
    while (chars < charOffset && bytes < this.bytes.length) {
      bytes += utf8SequenceLength(this.bytes[bytes]!);
      chars++;
    }
    return Math.min(bytes, this.bytes.length);
  }
}

function utf8SequenceLength(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead >= 0xf0) return 4;
  if (lead >= 0xe0) return 3;
  if (lead >= 0xc0) return 2;
  return 1; // stray continuation byte: count it as one so we always advance
}

function countCodePoints(bytes: Buffer, start: number, end: number): number {
  let count = 0;
  for (let i = start; i < end; i++) {
    // Count every byte that is not a UTF-8 continuation byte (10xxxxxx).
    if ((bytes[i]! & 0xc0) !== 0x80) count++;
  }
  return count;
}
