import { isRecord } from "../../../src/values/records.js";

/**
 * Whether a recording's rows through a keep's cut hold the keep's events (#3040 comment 68207): the cut's capture names
 * its session and event count; that session's latest witness before the cut names its lineage, whose events rows,
 * dense from its first, end at that count and are the keep's events as their JSON carries them.
 */
export class KeptEvents {
  readonly #events: readonly string[];
  // Per lineage, its events rows so far: where the next begins, and whether each event was the keep's at its place.
  readonly #lineages = new Map<string, { next: number; same: boolean }>();
  // Each reply row's connection and session, by its row; the lineage each session's latest witness named.
  readonly #replies = new Map<number, { readonly connection: unknown; readonly key: string }>();
  readonly #latest = new Map<string, string>();
  // The session of each `captureKeep` request, by its connection and ID.
  readonly #captures = new Map<string, string>();
  #last: Record<string, unknown> | null = null;

  constructor(events: readonly unknown[]) {
    this.#events = events.map((event) => JSON.stringify(event));
  }

  /** Takes the next rows of the recording, in order. */
  take(rows: readonly unknown[]): void {
    for (const row of rows) {
      this.#last = isRecord(row) ? row : null;
      if (!isRecord(row)) continue;
      const { kind, connection } = row;
      if (kind === "request" && isRecord(row["message"])) {
        const { op, args } = row["message"];
        if (op === "captureKeep" && isRecord(args) && typeof args["session"] === "string")
          this.#captures.set(JSON.stringify([connection, row["id"]]), args["session"]);
      } else if (kind === "reply" && isRecord(row["reply"])) {
        const { session } = row["reply"];
        if (typeof session === "string" && typeof row["ordinal"] === "number")
          this.#replies.set(row["ordinal"], {
            connection,
            key: JSON.stringify([connection, session]),
          });
      } else if (
        kind === "witness" &&
        isRecord(row["receipt"]) &&
        typeof row["lineage"] === "string"
      ) {
        const { connection: from, ordinal } = row["receipt"];
        const reply = typeof ordinal === "number" ? this.#replies.get(ordinal) : undefined;
        if (reply !== undefined && reply.connection === from)
          this.#latest.set(reply.key, row["lineage"]);
      } else if (
        kind === "events" &&
        typeof row["lineage"] === "string" &&
        Array.isArray(row["events"])
      ) {
        const lineage = this.#lineages.get(row["lineage"]) ?? { next: 0, same: true };
        lineage.same &&=
          row["from"] === lineage.next &&
          row["events"].every(
            (event: unknown, index) => JSON.stringify(event) === this.#events[lineage.next + index],
          );
        lineage.next += row["events"].length;
        this.#lineages.set(row["lineage"], lineage);
      }
    }
  }

  /** Whether the rows taken, the cut's row last, hold the keep's events. */
  holds(): boolean {
    const cut = this.#last;
    if (!isRecord(cut) || cut["kind"] !== "reply" || !isRecord(cut["reply"])) return false;
    const { result } = cut["reply"];
    const session = this.#captures.get(JSON.stringify([cut["connection"], cut["id"]]));
    if (!isRecord(result) || session === undefined) return false;
    const lineage = this.#latest.get(JSON.stringify([cut["connection"], session]));
    const events = lineage === undefined ? undefined : this.#lineages.get(lineage);
    return (
      events !== undefined &&
      events.same &&
      events.next === this.#events.length &&
      result["eventsThrough"] === this.#events.length
    );
  }
}
