import { computed, type Ref, shallowRef, watch } from "vue";
import { markLine, type CodeLine } from "../../../debug/draw-code.js";
import type { BridgeClient } from "../../../engine-bridge/client.js";
import type { RuntimeFailureSnapshot } from "../../../../src/index.js";
import type { StopFacts } from "./useLeftFault.js";

/** What the stop dialog has of the line a session stopped at. */
export interface StoppedLineHost {
  failure(): RuntimeFailureSnapshot | null;
  /** The source text of the failing file, or `null` while it is not there (`useFailingSource`). */
  source(): string | null;
  /** Whether the failing expression is marked: a script error's is, a fault of ours blames no code. */
  marked(): boolean;
  /** The engine whose Worker colours the line. */
  engine(): BridgeClient | null;
  /** Whether the line shows, which is when its colours are asked for. */
  shown(): boolean;
}

/**
 * The text of the file that `facts` failed in, asked for as the dialog opens (`facts` is then not `null`), or `null`. One
 * that comes while the details are open shows the next time they are opened: its line would move the dialog's buttons
 * under a press.
 */
export function useFailingSource(
  facts: () => StopFacts | null,
  detailsOpen: Readonly<Ref<boolean>>,
): Readonly<Ref<string | null>> {
  let arrived: string | null = null;
  const source = shallowRef<string | null>(null);
  watch(
    facts,
    (failed, _, onCleanup) => {
      if (failed === null) return;
      let current = true;
      onCleanup(() => (current = false));
      arrived = null;
      source.value = null;
      void failed.source().then((text) => {
        if (!current) return;
        arrived = text;
        if (!detailsOpen.value) source.value = text;
      });
    },
    { immediate: true },
  );
  watch(detailsOpen, () => (source.value = arrived), { flush: "sync" });
  return source;
}

/**
 * The line a session stopped at, as code without its indentation: plain at once, and in the Debug room's colours when
 * the engine's Worker answered, which parses the whole file for them. An engine that is gone leaves it plain.
 */
export function useStoppedLine(host: StoppedLineHost) {
  const place = computed(() => {
    const [failure, source] = [host.failure(), host.source()];
    if (failure === null || source === null) return null;
    const { start, end } = failure.span;
    const lineStart = start.offset - start.column;
    if (lineStart < 0 || start.offset > source.length) return null;
    const newline = source.indexOf("\n", lineStart);
    let lineEnd = newline < 0 ? source.length : newline;
    if (source[lineEnd - 1] === "\r") lineEnd -= 1;
    const text = source.slice(lineStart, lineEnd);
    const indent = text.length - text.trimStart().length;
    // The span's columns on its first line, at least one character.
    const from = Math.min(Math.max(start.column, indent), text.length);
    let to = end.line === start.line ? Math.min(end.column, text.length) : text.length;
    if (to <= from) to = Math.min(from + 1, text.length);
    return { source, number: start.line + 1, text, indent, mark: { from, to } };
  });
  const coloured = shallowRef<CodeLine | null>(null);
  // Whose colours `coloured` has: hiding the line keeps them.
  let colouredPlace: object | null = null;
  watch(
    () => (host.shown() ? place.value : null),
    (wanted, _, onCleanup) => {
      if (wanted === null || wanted === colouredPlace) return;
      coloured.value = null;
      colouredPlace = null;
      const engine = host.engine();
      if (engine === null) return;
      let current = true;
      onCleanup(() => (current = false));
      engine.request("sourceLine", { source: wanted.source, line: wanted.number }).then(
        (reply) => {
          if (!current) return;
          coloured.value = reply.result;
          colouredPlace = wanted;
        },
        () => {},
      );
    },
    { immediate: true },
  );
  return computed((): CodeLine | null => {
    if (place.value === null) return null;
    const { number, text, indent, mark } = place.value;
    const line = coloured.value ?? { number, segments: [{ text, kind: null, mark: false }] };
    return withoutIndent(host.marked() ? markLine(line, 0, mark) : line, indent);
  });
}

function withoutIndent(line: CodeLine, indent: number): CodeLine {
  let left = indent;
  const segments: CodeLine["segments"][number][] = [];
  for (const segment of line.segments) {
    const text = segment.text.slice(left);
    left = Math.max(0, left - segment.text.length);
    if (text !== "") segments.push({ ...segment, text });
  }
  return { number: line.number, segments };
}
