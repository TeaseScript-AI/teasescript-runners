import { textSha256 } from "../../../src/text-hash.js";
import type { WireReceipt } from "../../engine-bridge/client.js";
import type { PlayerSession } from "../../runtime/runtime-view.js";
import { publicationOf } from "../session-store.js";
import type { RecordingJournal } from "./recording-journal.js";

/**
 * A reply's receipt in a recording (`WireJournal.received`): the journal it went to, its connection, request ID and
 * row, and the journal's rolling digest and units through that row.
 */
export class Receipt implements WireReceipt {
  readonly recorded = true;
  constructor(
    readonly journal: RecordingJournal,
    readonly connection: string,
    readonly id: number,
    readonly ordinal: number,
    readonly prefix: string,
    readonly units: number,
  ) {}
}

/**
 * What the player sees of `session` (design report, #3040 comment 64190): its state (the interaction and draft,
 * scene time, stage, media, storage view), facts, call view, marks and incident. Without connection-local IDs (session,
 * plan token, run, history), without what its events give (transcript, speakers), which the events rows hold, and
 * without the count of the flow's breaks, which begins again at the save a replay starts from (`FlowBreaks`).
 */
function normalizedPublication(session: Shown) {
  const { flowBreaks: _flowBreaks, ...state } = session.state;
  return {
    state,
    facts: session.facts,
    callView: session.callView,
    marks: session.marks,
    incident: session.incident,
  };
}

/**
 * `value` as JSON with each object's keys sorted by code unit, so that equal values give equal text; `JSON.stringify`
 * still writes an object's array-index keys first, in numeric order.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

/** What a publication shows the player, by which its witness knows it (`normalizedPublication`). */
export type Shown = Pick<PlayerSession, "state" | "facts" | "callView" | "marks" | "incident">;

/** The digest a witness of `session` records of what the player sees of it (`normalizedPublication`). */
export const publicationDigest = (session: Shown): string =>
  textSha256(canonicalJson(normalizedPublication(session)));

interface Lineage {
  readonly id: string;
  // The lineage's events this recording holds: `events` rows through this index of `session.events`.
  events: number;
  // The publication witnessed last; the Playroom may accept the one it shows again.
  last: PlayerSession | null;
}

/**
 * The page's witnesses of the engine publications the Playroom shows (design report 64190): each in the recording its
 * reply's receipt went to, after the lineage's new events, and not again while it stays the lineage's last witnessed.
 * A publication whose reply has no receipt there, or none at all, has no witness.
 */
export class PublicationWitnesses {
  readonly #uuid: () => string;
  readonly #lineages = new WeakMap<RecordingJournal, WeakMap<object, Lineage>>();
  // Per journal, the row of each session's latest witness there, by its connection and session ID: two connections
  // can give the same ID.
  readonly #latest = new WeakMap<RecordingJournal, Map<string, number>>();
  // The row of each engine publication's witness, in the journal its reply's receipt went to.
  readonly #rows = new WeakMap<
    object,
    { readonly journal: RecordingJournal; readonly ordinal: number }
  >();

  constructor(uuid: () => string) {
    this.#uuid = uuid;
  }

  /** The row of the latest witness in `journal` of a publication of session `session` of `connection`, or `null`. */
  latest(journal: RecordingJournal, connection: string, session: string): number | null {
    return this.#latest.get(journal)?.get(JSON.stringify([connection, session])) ?? null;
  }

  /** The witness of the engine publication `shown` shows (`publicationOf`): its journal and row, or `null` without one. */
  rowOf(
    shown: PlayerSession,
  ): { readonly journal: RecordingJournal; readonly ordinal: number } | null {
    const engine = publicationOf(shown);
    return engine === null ? null : (this.#rows.get(engine.publication) ?? null);
  }

  /** Witnesses the engine publication `shown` shows (`publicationOf`), unless it is its lineage's last witnessed. */
  witness(shown: PlayerSession): void {
    const engine = publicationOf(shown);
    const receipt = engine?.receipt;
    if (engine === null || !(receipt instanceof Receipt)) return;
    const session = engine.publication;
    const { journal } = receipt;
    let lineages = this.#lineages.get(journal);
    if (lineages === undefined) this.#lineages.set(journal, (lineages = new WeakMap()));
    let lineage = lineages.get(session.lineage);
    if (lineage === undefined)
      lineages.set(session.lineage, (lineage = { id: this.#uuid(), events: 0, last: null }));
    if (lineage.last === session) return;
    if (session.events.length > lineage.events) {
      const from = lineage.events;
      journal.noted(() => ({
        kind: "events",
        lineage: lineage.id,
        from,
        through: session.events.length,
        events: session.events.slice(from),
      }));
      lineage.events = session.events.length;
    }
    // The first and the terminal presentation are kept whole, for display only.
    const kept =
      lineage.last === null || !["ready", "running", "waiting"].includes(session.state.status);
    lineage.last = session;
    const { id: lineageId, events } = lineage;
    // A publication too deep for JSON stops the recording, as a row past its budget does.
    const ordinal = journal.noted(() => {
      const normalized = normalizedPublication(session);
      return {
        kind: "witness",
        lineage: lineageId,
        receipt: { connection: receipt.connection, id: receipt.id, ordinal: receipt.ordinal },
        revision: session.revision,
        events,
        publication: textSha256(canonicalJson(normalized)),
        ...(kept ? { presentation: normalized } : {}),
      };
    });
    if (ordinal === null) return;
    this.#rows.set(session, { journal, ordinal });
    let latest = this.#latest.get(journal);
    if (latest === undefined) this.#latest.set(journal, (latest = new Map()));
    latest.set(JSON.stringify([receipt.connection, session.id]), ordinal);
  }
}
