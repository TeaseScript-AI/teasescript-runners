import type { BridgeReply } from "../../engine-bridge/protocol.js";
import { textSha256 } from "../../../src/text-hash.js";
import { HeldText, type ThinnedRow } from "./held-text.js";
import type { RecordingLink } from "./recording-link.js";

type Answered = Extract<BridgeReply, { ok: true }>;

/**
 * Of the view a reply published, what the journal keeps (design round 10): that there was one, and the events cursor
 * it starts from (a publication's `from`), else `null`.
 */
export type ViewMark = { readonly from: number | null } | null;

/** A reply as the journal keeps it: a successful one with only the mark of the view it published (`ViewMark`). */
export function recordedReply(
  reply: BridgeReply,
): (Omit<Answered, "view"> & { readonly view: ViewMark }) | Extract<BridgeReply, { ok: false }> {
  if (!reply.ok) return reply;
  const { view, ...rest } = reply;
  if (view === null) return { ...rest, view: null };
  const from: unknown = typeof view === "object" && "from" in view ? view.from : null;
  return { ...rest, view: { from: typeof from === "number" ? from : null } };
}

/**
 * One row of a recording's journal (#3040 comment 64190): a request as admitted to connection `connection`'s wire,
 * encoded, and whether it was posted (an unposted one keeps no message); the reply that settled one, decoded, with its
 * view's mark, in its request's journal; or a row of the page's own (`PageRow`). A row JSON does not carry exactly is
 * kept as JSON carries it, marked `inexact` (`exactJson`).
 */
export type WireRow =
  | {
      readonly ordinal: number;
      readonly connection: string;
      readonly kind: "request";
      readonly id: number;
      readonly posted: boolean;
      readonly message: unknown;
      readonly inexact?: true;
    }
  | {
      readonly ordinal: number;
      readonly connection: string;
      readonly kind: "reply";
      readonly id: number;
      readonly reply:
        | (Omit<Answered, "view"> & { readonly view: ViewMark })
        | Extract<BridgeReply, { ok: false }>;
      readonly inexact?: true;
    }
  | PageRow;

/**
 * What the page itself records (design report 64190): a lineage's events once, from its cursor `from` through `through`;
 * the witness of a publication the Playroom accepted for display (`publication-witness.ts`); or a save of the Worker's,
 * as its descriptor and its payload; or where a Continue's rows begin.
 */
export type PageRow = EventsRow | WitnessRow | SaveRow | SavePayloadRow | ThinnedRow | ContinueRow;

export interface EventsRow {
  readonly ordinal: number;
  readonly kind: "events";
  readonly lineage: string;
  readonly from: number;
  readonly through: number;
  readonly events: readonly unknown[];
  readonly inexact?: true;
}

export interface WitnessRow {
  readonly ordinal: number;
  readonly kind: "witness";
  readonly lineage: string;
  /** The reply that brought the publication: its connection, request ID and row. */
  readonly receipt: { readonly connection: string; readonly id: number; readonly ordinal: number };
  readonly revision: number;
  /** The lineage's events the publication accounts for, through this cursor. */
  readonly events: number;
  /** The journal's rolling digest through the row before this one (`RecordingJournal`). */
  readonly prefix: string;
  /** SHA-256 of the normalized publication's canonical JSON. */
  readonly publication: string;
  /** The normalized publication itself, for a lineage's first and terminal witness, else absent. */
  readonly presentation?: unknown;
  readonly inexact?: true;
}

/**
 * The descriptor of a session's save as the Worker sent it (`BridgeSave`), apart from its payload (design report
 * 64190): the reply it follows, its execution cursor, by connection, request ID and row, with the rolling digest it is
 * accounted at; its session; the row of that session's latest witness before it, if any; its revision and events; and
 * the digest of its bytes and bindings (`saveDigest`), which its payload is checked against.
 */
export interface SaveRow {
  readonly ordinal: number;
  readonly kind: "save";
  readonly receipt: { readonly connection: string; readonly id: number; readonly ordinal: number };
  /** The session the save is of, by its connection's ID. */
  readonly session: string;
  readonly witness: number | null;
  /** The journal's rolling digest through the row before this one: the cursor the save is accounted at. */
  readonly prefix: string;
  readonly revision: number;
  readonly delivered: number;
  readonly digest: string;
  /** The work of the session's requests since its previous save, in ms, as the Worker measured it (`SaveSpacing`). */
  readonly work: number;
  /** The work of the last of them, whose reply the save follows: at most `work`. */
  readonly closing: number;
  readonly inexact?: true;
}

/**
 * A save's payload, after its descriptor's row `descriptor`: its context and its text. On disk only. Outside the
 * rolling digest: its descriptor's `digest`, which is in it, binds what it holds (`chained`).
 */
export interface SavePayloadRow {
  readonly ordinal: number;
  readonly kind: "savePayload";
  readonly descriptor: number;
  readonly context: Record<string, unknown>;
  readonly save: string;
  readonly inexact?: true;
}

/** The rolling digest after a row of kind `kind` whose JSON is `json`, from `prefix`: a payload's, or its stub's, adds none. */
export function chained(prefix: string, kind: unknown, json: string): string {
  return kind === "savePayload" || kind === "thinned" ? prefix : textSha256(`${prefix}\n${json}`);
}

/** The units a row of kind `kind` whose JSON is `json` adds to the rolling digest's (`JournalHead.units`). */
export function chainedUnits(kind: unknown, json: string): number {
  return kind === "savePayload" || kind === "thinned" ? 0 : json.length;
}

/**
 * `value` as JSON, and whether JSON carries it exactly: no number JSON writes otherwise (not finite, or -0), no value it
 * drops or writes as `null` (`undefined`, a function, a symbol, an array's hole), no object of another kind than a plain
 * object or an array (a `Map`, a typed array), and none a `toJSON` replaces (a `Date`).
 */
export function exactJson(value: unknown): { readonly json: string; readonly exact: boolean } {
  let exact = true;
  const json = JSON.stringify(value, function (this: unknown, key: string, item: unknown) {
    if (!exact) return item;
    if (typeof item === "number") exact = Number.isFinite(item) && !Object.is(item, -0);
    else if (item === undefined || typeof item === "function" || typeof item === "symbol")
      exact = false;
    // A `toJSON` replaced the holder's own value (a `Date`).
    else if (Object.getOwnPropertyDescriptor(this, key)?.value !== item) exact = false;
    else if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const prototype: unknown = Object.getPrototypeOf(item);
      exact = prototype === Object.prototype || prototype === null;
    }
    return item;
  });
  return { json, exact };
}

/**
 * Where a Continue's rows begin (design round 6, #3040 comment 68207): after its keep's cut `from`, in the recording
 * that holds it, or, with no cut, at the start of a recording of its own, rooted at the kept save `save`.
 */
export interface ContinueRow {
  readonly ordinal: number;
  readonly kind: "continue";
  readonly from: RecordingLink | null;
  readonly save: string | null;
}

/**
 * Where a recording's rows go: `add` writes `rows`, each of `thinned` in place of the payload row it names, and the
 * journal's end after them in one transaction and resolves once the browser reports it committed, or rejects once it
 * reports it rolled back or could not make it; it may report neither (docs/DEBUGGER.md "Recording").
 */
export interface RecordingRows {
  add(rows: readonly WireRow[], head: JournalHead, thinned?: readonly ThinnedRow[]): Promise<void>;
}

/**
 * A journal's end: its last row's ordinal, the rolling digest through it and the units its chained rows take
 * (`chainedUnits`); `stopped` once it stopped (`RecordingJournal`), which no Continue appends to (design round 6,
 * #3040 comment 68207).
 */
export interface JournalHead {
  readonly ordinal: number;
  readonly prefix: string;
  readonly units: number;
  readonly stopped: boolean;
}

/**
 * One recording's writer (#3040): `frontier` is never past the durable end. Before a row would take the text it holds
 * past `budget` UTF-16 units it thins saves; where that cannot make room, or at a refused open or write, it stops once
 * (`stopped`). A seed comes with the text its rows hold, or, for a copy not yet made, without: its rows wait unwritten
 * until `adopt` gives that text (#3040 comment 94112, clause 3).
 */
export class RecordingJournal {
  readonly #budget: number;
  readonly #stopped: (kept: boolean) => void;
  #rows: RecordingRows | null = null;
  #queue: WireRow[] = [];
  #writing = false;
  #idle: (() => void)[] = [];
  #ordinal = 0;
  #units = 0;
  // The text the recording holds, with its saves.
  #text = new HeldText();
  // Rows wait for `adopt`: each takes an ordinal and counts toward their own bound, but is not yet weighed against the
  // text the recording holds, nor written.
  #staged = false;
  // The text of the rows waiting.
  #waiting = 0;
  // The recording written to holds the rows through the seed: it has none, they came with their text, or a batch
  // committed after them.
  #holds = true;
  // Stubs to write in place of payloads already written.
  #thinned: ThinnedRow[] = [];
  // Takes no more rows.
  #ended = false;
  // Writes no more rows.
  #broken = false;
  // Stopped: the stop is marked on the recording's end.
  #told = false;
  // `stopped` was told.
  #notified = false;
  // Writes wait for it to settle.
  #gate: Promise<void> | null = null;
  // The stop is in a head written or attempted.
  #marked = false;
  #frontier = 0;
  #prefix: string;
  // The end of the last batch the browser committed, or the seed.
  #committed: JournalHead;

  /**
   * `stopped` is told once, with whether the recording it writes to keeps rows: none where it never opened, or no batch
   * of a recording that held none committed (#5924). `text` is what the rows through `seed` hold.
   */
  constructor(
    budget: number,
    stopped: (kept: boolean) => void,
    head: unknown,
    seed?: JournalHead,
    text?: HeldText,
  ) {
    this.#budget = budget;
    this.#stopped = stopped;
    this.#prefix = textSha256(JSON.stringify(head));
    this.#committed = { ordinal: 0, prefix: this.#prefix, units: 0, stopped: false };
    if (seed !== undefined) {
      this.#committed = { ...seed, stopped: false };
      ({ ordinal: this.#ordinal, prefix: this.#prefix, units: this.#units } = seed);
      this.#frontier = seed.ordinal;
      if (text === undefined) this.#staged = true;
      else this.#text = text;
      this.#holds = !this.#staged;
    }
  }

  get frontier(): number {
    return this.#frontier;
  }

  /**
   * The last row admitted to be written, so far: while rows wait for `adopt`, the last offered, which it may yet refuse;
   * after an open or write failure, `frontier`.
   */
  get end(): number {
    return this.#broken ? this.#frontier : this.#ordinal;
  }

  get stopped(): boolean {
    return this.#ended;
  }

  /** The rolling digest through the last row admitted. */
  get prefix(): string {
    return this.#prefix;
  }

  /** The units of the chained rows admitted (`chainedUnits`). */
  get units(): number {
    return this.#units;
  }

  /** The units of the text the recording holds once its queue is written. */
  get held(): number {
    return this.#text.units;
  }

  /**
   * Takes `rows`, the text of the rows through the seed as a copy read them, with their saves; then admits the rows that
   * waited, in order, as any row: where thinning cannot make room for one, it stops before it and writes none after it.
   */
  adopt(rows: HeldText): void {
    if (!this.#staged) return;
    this.#staged = false;
    this.#holds = true;
    this.#text = rows;
    const waiting = this.#queue.splice(0);
    ({ ordinal: this.#ordinal, prefix: this.#prefix, units: this.#units } = this.#committed);
    for (const row of waiting)
      if (!this.#admit(row, JSON.stringify(row))) {
        this.#end();
        break;
      }
    this.#flush();
  }

  requested(connection: string, id: number, message: unknown, posted: boolean): void {
    this.#enqueue((ordinal) => ({
      ordinal,
      connection,
      kind: "request",
      id,
      posted,
      message: posted ? message : null,
    }));
  }

  /** Admits the reply that settled a request of `connection`; returns its ordinal, or `null` once stopped. */
  received(connection: string, reply: BridgeReply): number | null {
    return this.#enqueue((ordinal) => ({
      ordinal,
      connection,
      kind: "reply",
      id: reply.id,
      reply: recordedReply(reply),
    }));
  }

  /**
   * Admits the row `body` makes, of the page's own; a witness or a save's descriptor names the digest through the row
   * before it. Before a row it cannot make or measure, the journal stops, as before one past its budget.
   */
  noted(
    body: () =>
      | Omit<EventsRow, "ordinal">
      | Omit<WitnessRow, "ordinal" | "prefix">
      | Omit<SaveRow, "ordinal" | "prefix">
      | Omit<SavePayloadRow, "ordinal">
      | Omit<ContinueRow, "ordinal">,
  ): number | null {
    return this.#enqueue((ordinal, prefix): PageRow => {
      const made = body();
      return made.kind === "witness" || made.kind === "save"
        ? { ...made, ordinal, prefix }
        : { ...made, ordinal };
    });
  }

  /** The storage the rows go to, once the recording opened; the rows enqueued meanwhile are written now, if it writes. */
  bind(rows: RecordingRows): void {
    this.#rows = rows;
    this.#flush();
  }

  /** The recording could not be opened, or the browser closed it: it stops, writes nothing more, and tells `stopped`. */
  fail(): void {
    this.#break();
  }

  /** The page let the recording go: it takes no more rows and writes those it has; it stops quietly. */
  close(): void {
    this.#ended = true;
  }

  /** Writes nothing until `until` settles, still taking rows: a read the page lent of the recording closes first. */
  pause(until: Promise<unknown>): void {
    const gate = until.then(
      () => {},
      () => {},
    );
    this.#gate = gate;
    void gate.then(() => {
      if (this.#gate !== gate) return;
      this.#gate = null;
      this.#flush();
    });
  }

  /** Settles once no batch is being written and none waits: each written, or dropped by a storage stop. */
  settled(): Promise<void> {
    return new Promise((resolve) => {
      this.#idle.push(resolve);
      this.#flush();
    });
  }

  #enqueue(make: (ordinal: number, prefix: string) => WireRow): number | null {
    if (this.#ended) return null;
    // Text the row would take as JSON: the measure of the budget, which a row that fails to be made or measured exceeds.
    let row: WireRow | null = null;
    let json: string | null = null;
    try {
      row = make(this.#ordinal + 1, this.#prefix);
      const encoded = exactJson(row);
      json = encoded.exact ? encoded.json : JSON.stringify({ ...row, inexact: true });
      // EVIDENCE: validation: the JSON of a row read back is that row, with `inexact` where it differed.
      row = JSON.parse(json) as WireRow;
    } catch {
      // Measured as exceeding below.
    }
    if (row === null || json === null || !this.#admit(row, json)) {
      this.#end();
      return null;
    }
    this.#flush();
    return row.ordinal;
  }

  // Queues `row`, whose JSON is `json`, where thinning makes room for it; rows waiting for `adopt` take no more than the
  // budget together, and are weighed against the text only then.
  #admit(row: WireRow, json: string): boolean {
    if (this.#staged ? this.#waiting + json.length > this.#budget : !this.#fit(json.length))
      return false;
    if (this.#staged) this.#waiting += json.length;
    else this.#text.add(row, json.length);
    this.#units += chainedUnits(row.kind, json);
    this.#ordinal = row.ordinal;
    this.#prefix = chained(this.#prefix, row.kind, json);
    this.#queue.push(row);
    return true;
  }

  // Makes room for `row` units where thinning can; a stub replaces its payload in the queue, found by its ordinal's
  // place there, or is written over it.
  #fit(row: number): boolean {
    const { stubs, fits } = this.#text.fit(row, this.#budget);
    for (const stub of stubs) {
      const queued = stub.ordinal - (this.#queue[0]?.ordinal ?? Infinity);
      if (queued >= 0) this.#queue[queued] = stub;
      else this.#thinned.push(stub);
    }
    return fits;
  }

  // Takes no more rows past those admitted, and tells the stop once; its mark is written now where no batch is being
  // written, else after.
  #end(): void {
    this.#ended = true;
    this.#told = true;
    this.#flush();
    this.#tell();
  }

  // Writes the queued rows as one batch once no batch is being written; a refused batch stops the journal.
  #flush(): void {
    if (this.#writing || this.#gate !== null || (this.#staged && !this.#broken)) return;
    if (this.#broken || (this.#queue.length === 0 && this.#thinned.length === 0)) {
      // A stop after the last batch, or a refused one, is written on its own, on the last committed end.
      if (this.#told && !this.#marked && this.#rows !== null) {
        this.#marked = true;
        try {
          void this.#rows.add([], { ...this.#committed, stopped: true }).catch(() => {});
        } catch {
          // Storage that throws keeps no mark either.
        }
      }
      for (const resolve of this.#idle.splice(0)) resolve();
      return;
    }
    if (this.#rows === null) return;
    const batch = this.#queue.splice(0);
    const stubs = this.#thinned.splice(0);
    // The queue ends at the last row admitted.
    const head = {
      ordinal: this.#ordinal,
      prefix: this.#prefix,
      units: this.#units,
      stopped: this.#told,
    };
    this.#writing = true;
    let written: Promise<void>;
    try {
      written = this.#rows.add(batch, head, stubs);
    } catch (error) {
      written = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    void written
      .then(
        // A commit reported after a storage stop (a refusal or a lost connection) confirms nothing more.
        () => {
          if (this.#broken) return;
          this.#frontier = head.ordinal;
          this.#committed = head;
          this.#holds = true;
          // A batch whose head is stopped marks the stop once it committed; a refused one leaves the mark to be written.
          if (head.stopped) this.#marked = true;
        },
        () => this.#break(),
      )
      .then(() => {
        this.#writing = false;
        this.#flush();
        this.#tell();
      });
  }

  #break(): void {
    this.#ended = true;
    this.#broken = true;
    // A recording that never opened has no end to mark.
    if (this.#rows === null) this.#marked = true;
    this.#queue = [];
    this.#thinned = [];
    this.#told = true;
    this.#flush();
    this.#tell();
  }

  // Tells a stop once the recording it writes to keeps rows, or once nothing it admitted is left to commit.
  #tell(): void {
    if (!this.#told || this.#notified) return;
    const kept = this.#holds && this.#frontier > 0;
    if (!kept && !this.#broken && (this.#writing || this.#queue.length > 0)) return;
    this.#notified = true;
    this.#stopped(kept);
  }
}
