import type { PlanSourceLocation } from "./model.js";
import { filled, pair, such, type ValueOf, whole } from "./table-data.js";

// The source spans of a generated table. Half of its text would be spans with their lines and columns, so it holds two
// numbers of each, and the reader works out the rest from the lines of the file.

/** Where a span starts in its file, and its length, in UTF-16 code units. */
export const TABLE_SPAN = pair(whole, whole);
export type TableSpan = ValueOf<typeof TABLE_SPAN>;

/**
 * What gives one file's spans their lines and columns, and nothing else: no list of the file's lines. By line, up to the
 * last that a span names, how far the next one starts after it; after the last, how far the last span ends. Line 0
 * starts at 0; any other line that no span names, where the next named one does.
 */
export const SPAN_LINES = such(
  filled(whole),
  // (an exact end, or a span past it could round to it)
  (lines) => Number.isSafeInteger(lines.reduce((end, length) => end + length, 0)),
  "must add up to a whole number",
);

/** `Row` with its span in another form: a table's (`TableSpan`) or a play's (`PlanSourceLocation`). */
export type Spanned<Row, Span> = Row extends unknown
  ? Omit<Row, "span"> & { readonly span: Span }
  : never;

export function tableSpan({ so, eo }: PlanSourceLocation): TableSpan {
  return [so, eo - so];
}

/** The lines of a file that has `spans` (`SPAN_LINES`), from which each of them reads back as it is. */
export function spanLines(spans: readonly PlanSourceLocation[]): ValueOf<typeof SPAN_LINES> {
  let last = 0;
  let end = 0;
  for (const { eo, el } of spans) {
    last = Math.max(last, el);
    end = Math.max(end, eo);
  }
  // By line, where it starts, and after the last where that ends; -1 for a line after line 0 that no span names.
  const starts = [0, ...new Array<number>(last).fill(-1), end];
  for (const { so, sl, sc, eo, el, ec } of spans) {
    starts[sl] = so - sc;
    starts[el] = eo - ec;
  }
  for (let line = last; line > 0; line -= 1)
    if (starts[line]! < 0) starts[line] = starts[line + 1]!;
  const lines = starts.slice(1).map((start, line) => start - starts[line]!);
  const read = spanReader(lines);
  for (const span of spans) {
    const back = read(tableSpan(span));
    if (back?.sl !== span.sl || back.sc !== span.sc || back.el !== span.el || back.ec !== span.ec)
      throw new Error(`A line of the source starts elsewhere than ${JSON.stringify(span)} says.`);
  }
  return lines;
}

/** Reads a span of a file by its `lines`; `null` for one that ends past them. */
export function spanReader(
  lines: ValueOf<typeof SPAN_LINES>,
): (span: TableSpan) => PlanSourceLocation | null {
  let end = 0;
  const starts = lines.map((length) => {
    const start = end;
    end += length;
    return start;
  });
  /** The last line that starts at or before `offset`: of lines with one start, the one that a span names. */
  const lineAt = (offset: number): number => {
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle]! <= offset) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  };
  return ([so, length]) => {
    const eo = so + length;
    if (eo > end) return null;
    const sl = lineAt(so);
    const el = lineAt(eo);
    return { so, sl, sc: so - starts[sl]!, eo, el, ec: eo - starts[el]! };
  };
}
