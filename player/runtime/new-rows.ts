import type { PlayerTranscriptEntryPresentation } from "../presentation/model.js";
import { playerRuntimeTranscriptEventSequence, type PlayerSessionView } from "./runtime-view.js";

/** How far a reader has read one game: a count of its events and one of its transcript rows, which differ. */
export interface ReadMark {
  readonly events: number;
  readonly rows: number;
}

/** A row that is new to a reader, by its index in `transcriptEntries`. */
export interface NewRow {
  readonly row: number;
  /** Whether it was added; else it was read before, and changed or was removed. */
  readonly added: boolean;
}

type Read = Pick<
  PlayerSessionView,
  "events" | "transcriptEntries" | "transcriptMessageRows" | "liveEventSequence"
>;

const sequenceOf = (entry: PlayerTranscriptEntryPresentation | undefined): number | null =>
  entry === undefined ? null : playerRuntimeTranscriptEventSequence(entry.id);

/**
 * Where a reader of a game it has not read begins: past its history. `liveEventSequence` is an event's sequence, not a
 * count of events.
 */
function pastHistory({ events, transcriptEntries, liveEventSequence }: Read): ReadMark {
  let read = events.length;
  while (read > 0 && events[read - 1]!.sequence >= liveEventSequence) read -= 1;
  let rows = transcriptEntries.length;
  while (rows > 0 && (sequenceOf(transcriptEntries[rows - 1]) ?? 0) >= liveEventSequence) rows -= 1;
  return { events: read, rows };
}

/**
 * The rows of `session` that are new since `mark`, or without one since its history ended: each once, where it first
 * came or changed, but none added and removed since. All publications of a game share lists that grow, so two of them
 * never show a difference: a reader keeps its own mark per game (`PlayerSession.lineage`), also while another is shown.
 */
export function newSince(
  session: Read,
  mark: ReadMark | undefined,
): { readonly rows: readonly NewRow[]; readonly mark: ReadMark } {
  const { events, transcriptEntries, transcriptMessageRows } = session;
  const from = mark ?? pastHistory(session);
  const rows: NewRow[] = [];
  const changed = new Set<number>();
  let next = from.rows;
  for (let index = from.events; index < events.length; index += 1) {
    const event = events[index]!;
    const entry = transcriptEntries[next];
    if (sequenceOf(entry) === event.sequence) {
      if (entry?.kind !== "message" || entry.removed !== true)
        rows.push({ row: next, added: true });
      next += 1;
    } else if (event.kind === "messageUpdated" || event.kind === "messageRemoved") {
      const row = transcriptMessageRows.get(event.messageId);
      if (row === undefined || row >= from.rows || changed.has(row)) continue;
      changed.add(row);
      rows.push({ row, added: false });
    }
  }
  return { rows, mark: { events: events.length, rows: transcriptEntries.length } };
}
