import type { LanguageTokenClass } from "../../src/index.js";

/*
 * A script's code as the Playroom shows it, as plain data: the engine host makes it (`random-draw-code.ts`), and the
 * page shows it, in Debug's random-draw picker and in the stop dialog.
 */

/** What a stretch of code is, for its colour: the compiler's class of its token or comment (`classifyTokens`). */
export type CodeTokenClass = LanguageTokenClass;

export interface CodeSegment {
  readonly text: string;
  readonly kind: CodeTokenClass | null;
  /** Whether the segment is marked, as the draw is. */
  readonly mark: boolean;
}

export interface CodeLine {
  /** One-based. */
  readonly number: number;
  readonly segments: readonly CodeSegment[];
}

/** `line`, which starts at offset `lineStart`, with its segments split and marked from `mark.from` to `mark.to`. */
export function markLine(
  line: CodeLine,
  lineStart: number,
  mark: { readonly from: number; readonly to: number },
): CodeLine {
  const segments: CodeSegment[] = [];
  let from = lineStart;
  for (const segment of line.segments) {
    const to = from + segment.text.length;
    const cuts = [from, mark.from, mark.to, to]
      .filter((cut) => cut >= from && cut <= to)
      .sort((left, right) => left - right);
    for (let index = 0; index + 1 < cuts.length; index += 1) {
      const [start, end] = [cuts[index]!, cuts[index + 1]!];
      if (end > start)
        segments.push({
          text: segment.text.slice(start - from, end - from),
          kind: segment.kind,
          mark: start >= mark.from && end <= mark.to,
        });
    }
    from = to;
  }
  return { number: line.number, segments };
}

/** How many lines the code around a draw shows by default: the draw's line in the middle. */
export const CONTEXT_ROWS = 7;

/** What the picker shows of the draw's file: every line with the draw marked, and the range "Show whole" fits. */
export interface DrawCode {
  readonly lines: readonly CodeLine[];
  readonly enclosing: {
    readonly kind: "function" | "block" | "file";
    readonly from: number;
    readonly to: number;
  } | null;
}
