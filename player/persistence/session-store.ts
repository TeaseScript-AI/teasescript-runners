import type { MissingName } from "../../src/playback.js";
import type { PlayerEvent } from "../runtime/runtime-adapter.js";
import type { WireReceipt } from "../engine-bridge/client.js";
import type {
  CallViewReply,
  Introduction,
  Publication,
  StopReply,
} from "../engine-bridge/session-protocol.js";
import type {
  PlayerSpeakerPresentation,
  PlayerTranscriptEntryPresentation,
} from "../presentation/model.js";
import type { PlayerBridge } from "../runtime/player-bridge.js";
import { appendTranscript, DEFAULT_SPEAKERS, type PlayerSession } from "../runtime/runtime-view.js";

/** A publication the store cannot apply: its events do not continue the ones it holds. */
export class PublicationGapError extends Error {
  override readonly name = "PublicationGapError";
}

/**
 * An engine publication, an introduction or an applied view, with the receipt in Debug's recording of the reply that
 * brought it (`BridgeResult.receipt`).
 */
export interface EnginePublication {
  readonly publication: PlayerSession;
  readonly receipt: WireReceipt | null;
}

// Each session's engine publication: itself, or for one derived from it (a call view merged into it, a stop's frozen
// form), the publication it was derived from.
const publications = new WeakMap<PlayerSession, EnginePublication>();

/** The engine publication `session` shows, or `null` for a session no store made. */
export function publicationOf(session: PlayerSession): EnginePublication | null {
  return publications.get(session) ?? null;
}

/**
 * A publication's identity is its revision: an older or repeated one is dropped. A newer one must continue the store's
 * event cursor, or it is a `PublicationGapError`, never a silent merge. At a Playroom error stop it applies the
 * replies to ops the host ran before the stop, until the host's acknowledgement, and then nothing more.
 */
export class SessionStore {
  readonly #id: string;
  readonly #connection: PlayerBridge;
  readonly #planToken: string;
  readonly #liveEventSequence: number;
  readonly #historyKey: string;
  readonly #keys: PlayerSession["keys"];
  readonly #events: PlayerEvent[] = [];
  readonly #entries: PlayerTranscriptEntryPresentation[] = [];
  readonly #rows = new Map<number, number>();
  readonly #removed: number[] = [];
  readonly #missingNames: MissingName[] = [];
  readonly #speakers: Record<string, PlayerSpeakerPresentation> = { ...DEFAULT_SPEAKERS };
  #transcriptRevision = 0;
  #cursor = 0;
  /** `live`; `stopping` from a Playroom error stop until the host acknowledged it; then `frozen`. */
  #phase: "live" | "stopping" | "frozen" = "live";
  #session: PlayerSession;

  constructor(
    id: string,
    connection: PlayerBridge,
    introduction: Introduction,
    receipt: WireReceipt | null = null,
  ) {
    this.#id = id;
    this.#connection = connection;
    this.#planToken = introduction.planToken;
    this.#liveEventSequence = introduction.liveEventSequence;
    this.#historyKey = introduction.historyKey;
    this.#keys = introduction.keys;
    this.#session = this.#append(introduction, receipt);
  }

  get session(): PlayerSession {
    return this.#session;
  }

  /** Whether the store froze at a Playroom error stop: it applies nothing more. */
  get halted(): boolean {
    return this.#phase === "frozen";
  }

  /**
   * A Playroom error stop began: the store still applies the replies to ops the host ran before it, which arrive before
   * the host's acknowledgement, and freezes at that acknowledgement (`freeze`).
   */
  stopping(): void {
    if (this.#phase === "live") this.#phase = "stopping";
  }

  /**
   * Applies nothing more: what is shown is what the host ran before the stop, with the call view `final` of the
   * acknowledgement when it is of that publication (`mergeCallView`).
   */
  freeze(final: CallViewReply | StopReply | null = null): void {
    if (this.#phase === "frozen") return;
    if (final !== null) this.mergeCallView(final);
    // A Playroom error stop's identity and incident, installed at the revision it froze: the stop is no engine publication.
    if (final !== null && "diagnostic" in final && final.revision === this.#session.revision)
      this.#derive({ diagnostic: final.diagnostic, incident: final.incident });
    this.#phase = "frozen";
  }

  /**
   * Merges `reply` into the store's publication of the same revision, as a new session of that revision with its
   * facts and call view: its state, events and transcript are the publication's. A reply of another
   * revision is dropped, and so is any reply once the store froze. Returns the merged session, or `null`.
   */
  mergeCallView(reply: CallViewReply): PlayerSession | null {
    if (this.halted || reply.revision !== this.#session.revision) return null;
    return this.#derive({ facts: reply.facts, callView: reply.callView });
  }

  // The store's publication with `changes`, a session of the same engine publication.
  #derive(changes: Partial<PlayerSession>): PlayerSession {
    const from = publications.get(this.#session);
    this.#session = Object.freeze({ ...this.#session, ...changes });
    if (from !== undefined) publications.set(this.#session, from);
    return this.#session;
  }

  /**
   * Applies `view` when it is newer than the store's publication and continues its events, then hands the new session to
   * `publish`, in the same tick (a request's effects before Vue renders it). Returns whether it applied.
   */
  apply(
    view: Publication | null,
    publish?: (next: PlayerSession) => void,
    receipt: WireReceipt | null = null,
  ): boolean {
    if (this.halted || view === null || view.revision <= this.#session.revision) return false;
    if (view.from !== this.#cursor)
      throw new PublicationGapError(
        `A publication of events from ${view.from} does not continue the ${this.#cursor} held.`,
      );
    this.#session = this.#append(view, receipt);
    const next = this.#session;
    publish?.(next);
    return true;
  }

  #append(view: Publication, receipt: WireReceipt | null): PlayerSession {
    if (view.events.length > 0) {
      for (const event of view.events) this.#events.push(event);
      appendTranscript(this.#entries, this.#rows, this.#removed, this.#speakers, view.events);
      this.#transcriptRevision += 1;
    }
    this.#cursor = view.eventsThrough;
    if (view.missingNames !== undefined) this.#missingNames.push(...view.missingNames);
    const session: PlayerSession = Object.freeze({
      id: this.#id,
      connection: this.#connection,
      planToken: this.#planToken,
      lineage: this,
      revision: view.revision,
      state: Object.freeze(view.state),
      facts: view.facts,
      callView: view.callView,
      marks: view.marks,
      diagnostic: view.diagnostic,
      incident: view.incident,
      history: view.history,
      missingNames: this.#missingNames,
      historyKey: this.#historyKey,
      keys: this.#keys,
      liveEventSequence: this.#liveEventSequence,
      events: this.#events,
      transcriptEntries: this.#entries,
      transcriptMessageRows: this.#rows,
      transcriptRemovedRows: this.#removed,
      transcriptRevision: this.#transcriptRevision,
      speakers: this.#speakers,
    });
    publications.set(session, { publication: session, receipt });
    return session;
  }
}
