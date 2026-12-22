import type { WireJournal } from "../../engine-bridge/client.js";
import type { BuildIdentity } from "../../engine-bridge/protocol.js";
import { quotaRefusal } from "../persistence-ownership.js";
import { isRecord } from "../../../src/values/records.js";
import {
  copyThrough,
  createRecording,
  reclaimRecordings,
  recordingHead,
  sweepRecordings,
  verifyThrough,
  type HeldRecording,
  type RecordingEnvironment,
} from "./recording-database.js";
import { RecordingJournal, type JournalHead, type WireRow } from "./recording-journal.js";
import { HeldText, type ThinnedRow } from "./held-text.js";
import { sameLink, type RecordingLink } from "./recording-link.js";
import { PublicationWitnesses, Receipt } from "./publication-witness.js";
import type { PlayerSession } from "../../runtime/runtime-view.js";
import type { PlayerEvent } from "../../runtime/runtime-adapter.js";
import type { WireReceipt } from "../../engine-bridge/client.js";
import { KeptEvents } from "./kept-events.js";
import {
  markRecordings,
  type MarkedRecordings,
  NONE_MARKED,
  recordingsUnlisted,
  settleOwed,
} from "./owed-deletion.js";
import type { Activation } from "./recording-reader.js";
import { RecordingLoss } from "./recording-loss.js";

/**
 * The text one recording holds at most: 500 MB, 250 Mi UTF-16 units (owner, #3040 comment 81737); past it the journal
 * thins saves, and stops where that is not enough.
 */
const RECORDING_BUDGET_UNITS = 250 * 1024 * 1024;

/**
 * How long a new recording may take to open, the script's lock and the database together, before it stops with its
 * notice; the rows admitted meanwhile wait in memory (#3040 comment 68453). Opening takes milliseconds: this ends a
 * stuck opening in a page that runs, not another page's hold of the script's lock while the browser froze it (#5423).
 */
const RECORDING_OPEN_DEADLINE_MS = 10_000;

/** What the session learns of its recording: that it stopped where it kept rows, and that a new one took its place. */
interface RecorderEvents {
  stopped(): void;
  replaced(): void;
}

/** A Continue's keep: its save and events, and its cut in a recording where it has one. */
export interface ContinuedKeep {
  readonly snapshotJson: string;
  readonly events: readonly PlayerEvent[];
  readonly link?: RecordingLink;
}

/** The recording a keep's cut names, opened and held while its Continue is offered (`PageRecorder.prepare`). */
interface Prepared {
  readonly link: RecordingLink;
  readonly held: Promise<HeldRecording | null>;
  // Once it opened, or `null` where it could not; `undefined` meanwhile.
  opened: HeldRecording | null | undefined;
  // Once its row at the cut was read: whether it is the reply that captured the kept save.
  binds: boolean | undefined;
  // Once its rows through the cut were read: whether they give its ordinal, digest and units, and the keep's events.
  proves: boolean | undefined;
  // The text of those rows and their saves, once read.
  text: HeldText | undefined;
  // Told when the browser closes it: it is no longer offered, or the journal that took it stops.
  lost: () => void;
}

/**
 * The recording of the session the page plays, from its Start or Continue (docs/DEBUGGER.md "Recording"), in a database
 * of its own, else in memory. A new one, once its first rows committed, sweeps every recording no page holds; an ended
 * session's stays until then, or until a Clear of its script. Its rows: each connection's wire with the Worker's saves,
 * and the page's own, each lineage's events and the witnesses of what it shows.
 */
export class PageRecorder {
  readonly #env: RecordingEnvironment | null;
  readonly #scope: string;
  readonly #build: BuildIdentity;
  readonly #budget: number;
  #events: RecorderEvents = { stopped: () => {}, replaced: () => {} };
  #journal: RecordingJournal | null = null;
  // Each journal's recording, named as the journal is made (`link`).
  readonly #uuids = new WeakMap<RecordingJournal, string>();
  #prepared: Prepared | null = null;
  // Every prepared recording's release so far, which a Clear's sweep follows.
  #releases: Promise<void> = Promise.resolve();
  // Each `begin`'s count: a connection made after the last one records nothing until the next.
  #begins = 0;
  // What connections made since the last `begin` sent and received before the next: a Continue's records it.
  #early: ((journal: RecordingJournal) => void)[] = [];
  // Whether a keep is being restored for a Continue (`restoring`): until the next `begin`, every connection's traffic is
  // early.
  #restoring = false;
  // Per recording, the attempted deletion that gives its space back for quota, and its outcome, which every refusal
  // waiting on it shares (#3040 comment 69479).
  readonly #disposals = new WeakMap<
    RecordingJournal,
    { outcome: Promise<boolean>; settled: boolean }
  >();
  // The storage of the current recording, once it is open.
  #held: Promise<HeldRecording | null> = Promise.resolve(null);
  // The name of every recording this page opened, which a quota refusal of the player's may delete once it is let go.
  readonly #opened = new Set<string>();
  #connections = 0;
  readonly #witnesses: PublicationWitnesses;
  // Per journal, the Start or Continue it took last, by its first request (`Activation`).
  readonly #activations = new WeakMap<RecordingJournal, Activation>();
  // The reservation of the current recording by a lost Worker or Debug's rewind, until revoked (`reserveLoss`,
  // `reserveSeek`).
  #loss: RecordingLoss | null = null;
  // Every revoked reservation's end, which releases, deletions, copies and Clear's sweep follow.
  #lossCleared: Promise<void> = Promise.resolve();

  constructor(
    env: RecordingEnvironment | null,
    scope: string,
    build: BuildIdentity,
    budget = RECORDING_BUDGET_UNITS,
  ) {
    this.#env = env;
    this.#scope = scope;
    this.#build = build;
    this.#budget = budget;
    let lineages = 0;
    this.#witnesses = new PublicationWitnesses(() => env?.uuid() ?? `lineage-${(lineages += 1)}`);
  }

  /** Tells the session what happens to its recording. */
  listen(events: RecorderEvents): void {
    this.#events = events;
  }

  /**
   * The journal of one connection to the engine, under an identity of its own. A reply goes to the recording its request
   * was admitted to. A request made while none takes it, before the connection's first `begin` or while a keep is
   * restored, goes with its reply to a Continue's recording at its `begin`, or to none at a Start's.
   */
  connection(): WireJournal {
    this.#connections += 1;
    const made = this.#begins;
    const journal = connectionJournal(
      this.#env?.uuid() ?? `connection-${this.#connections}`,
      () => (this.#begins > made && !this.#restoring ? this.#journal : null),
      (journal, connection, session) => this.#witnesses.latest(journal, connection, session),
      // Saves go to disk only: a page that records in memory keeps none.
      this.#env !== null,
      (record) => {
        if (this.#begins === made || this.#restoring) this.#early.push(record);
      },
      (journal, activation) => this.#activations.set(journal, activation),
    );
    return {
      ...journal,
      // A keep restored for a Continue, on this connection or one an earlier session used: from its request on, what
      // any connection sends and receives goes to that Continue's recording at its `begin`, or to none at a Start's.
      requested: (id, message, posted) => {
        if (isRecord(message) && message["op"] === "restoreKept") this.#restoring = true;
        journal.requested(id, message, posted);
      },
    };
  }

  /**
   * The Playroom shows `session`, at its ownership check or a stop (design report 64190): the witness of the engine
   * publication it shows goes to the recording its reply's receipt went to (`PublicationWitnesses`).
   */
  witness(session: PlayerSession): void {
    this.#witnesses.witness(session);
  }

  /**
   * The engine's Worker was lost while the Playroom shows `shown` (#3040 design round 11, step 1): the current recording
   * is reserved for one recovery of the Start or Continue it took last, its cut the rows confirmed once the writes
   * admitted until now settled; `null` where the page records in memory, or the recording holds no witness of `shown`.
   * A new reservation, `revokeLoss`, a Start or Continue, a release, a deletion, Clear and the recording taken away revoke it.
   */
  reserveLoss(shown: PlayerSession): RecordingLoss | null {
    return this.#reserve(shown);
  }

  /**
   * Debug's rewind holds the live session, its latest publication `pinned` (#3040 row 6, ruling 83880): the current
   * recording is reserved for its seeks as for a lost Worker's recovery (`reserveLoss`), and revoked the same ways.
   */
  reserveSeek(pinned: PlayerSession): RecordingLoss | null {
    return this.#reserve(pinned);
  }

  #reserve(shown: PlayerSession): RecordingLoss | null {
    void this.revokeLoss();
    const journal = this.#journal;
    if (this.#env === null || journal === null) return null;
    const activation = this.#activations.get(journal);
    const row = this.#witnesses.rowOf(shown);
    if (activation === undefined || row?.journal !== journal) return null;
    return (this.#loss = new RecordingLoss(journal, this.#held, activation, row.ordinal));
  }

  /**
   * The row of the witness of the publication `shown` shows in the current recording on disk, or `null`: none, or a
   * recording kept in memory, which no seek reads.
   */
  witnessRow(shown: PlayerSession): number | null {
    const row = this.#witnesses.rowOf(shown);
    return this.#env !== null &&
      row !== null &&
      row.journal === this.#journal &&
      row.ordinal <= row.journal.end
      ? row.ordinal
      : null;
  }

  /** Whether the page records on disk, which Debug's rewind seeks in; a recording kept in memory has no seeks. */
  get keepsHistory(): boolean {
    return this.#env !== null;
  }

  /** Whether `loss` is the reservation this page keeps (`reserveLoss`), not revoked. */
  reserves(loss: RecordingLoss): boolean {
    return this.#loss === loss;
  }

  /** Revokes the reservation, if any; resolves once every revoked reservation's read closed or its Worker is gone. */
  revokeLoss(): Promise<void> {
    const loss = this.#loss;
    this.#loss = null;
    if (loss !== null)
      this.#lossCleared = Promise.all([this.#lossCleared, loss.revoke()]).then(() => {});
    return this.#lossCleared;
  }

  // The browser took the recording `journal` writes to away (deleted, closed or its lock lost): it stops, and a
  // reservation of it is revoked, as its point would be of a recording the page no longer holds.
  #lost(journal: RecordingJournal): void {
    journal.fail();
    if (this.#loss?.journal === journal) void this.revokeLoss();
  }

  /**
   * A keep's cut in its recording, from the receipt of the reply that captured it: `null` where the reply was not
   * recorded, or the page records in memory. The cut proves itself only once its rows committed (`begin`).
   */
  link(receipt: WireReceipt | null | undefined): RecordingLink | null {
    if (!(receipt instanceof Receipt)) return null;
    const uuid = this.#uuids.get(receipt.journal);
    return uuid === undefined || receipt.ordinal > receipt.journal.end
      ? null
      : { uuid, ordinal: receipt.ordinal, prefix: receipt.prefix, units: receipt.units };
  }

  /**
   * A Continue of `keep` is offered: the recording its cut names is opened and held, which changes nothing in it, and
   * its row at the cut and its rows through it read, so that the click can decide at once (`begin`). Another page's
   * hold, a recording gone or of another script or build leaves none. Without a cut, or for this page's own recording,
   * nothing is opened.
   */
  prepare(keep: ContinuedKeep | undefined): void {
    void this.#unprepare();
    const env = this.#env;
    const link = keep?.link;
    const own = this.#journal === null ? undefined : this.#uuids.get(this.#journal);
    if (keep === undefined || link === undefined || env === null || own === link.uuid) return;
    const held = createRecording(
      env,
      this.#scope,
      this.#build,
      RECORDING_OPEN_DEADLINE_MS,
      () => prepared.lost(),
      link.uuid,
    ).catch(() => null);
    const prepared: Prepared = {
      link,
      held,
      opened: undefined,
      binds: undefined,
      proves: undefined,
      text: undefined,
      lost: () => void (prepared.opened &&= null),
    };
    void held.then(async (opened) => {
      if (prepared.opened !== undefined) return;
      prepared.opened = opened;
      if (opened === null) return;
      this.#opened.add(opened.name);
      // The cut is the reply that captured this very save; equal revisions or event counts would not say so.
      const [row] = await opened.rows(link.ordinal, link.ordinal).catch(() => []);
      prepared.binds = captured(row, keep.snapshotJson);
      // An append and a copy alike stand on the rows through the cut: read now, while the Continue is offered.
      if (prepared.binds && link.ordinal <= opened.head.ordinal) {
        const events = new KeptEvents(keep.events);
        const text = new HeldText();
        prepared.proves =
          (await verifyThrough(opened, link, (rows) => events.take(rows), text)) && events.holds();
        prepared.text = text;
      }
    });
    this.#prepared = prepared;
  }

  /** For a Continue no longer offered: lets its prepared recording go; resolves once that release ended. */
  unprepare(): Promise<void> {
    return this.#unprepare();
  }

  // Lets the prepared recording go, unless `kept` takes it; resolves once that release ended.
  #unprepare(kept?: HeldRecording): Promise<void> {
    const prepared = this.#prepared;
    this.#prepared = null;
    const released =
      prepared?.held.then((held) => (held === kept ? undefined : held?.release())) ??
      Promise.resolve();
    this.#releases = Promise.all([this.#releases, released.catch(() => {})]).then(() => {});
    return released;
  }

  /**
   * A Start's or Continue's recording, before its first request (docs/DEBUGGER.md "Recording", #3040 comment 68207): a
   * Start's is new; a Continue's goes on at its proved cut where that is the recording's end, else copies the rows
   * through it, else roots at the kept save. Its rows begin with a `continue` row, then what was sent and received from
   * the keep's restore until the click.
   */
  begin(continued?: ContinuedKeep): void {
    void this.revokeLoss();
    this.#begins += 1;
    this.#restoring = false;
    const early = this.#early.splice(0);
    this.#start(continued);
    const journal = this.#journal;
    if (continued !== undefined && journal !== null) for (const record of early) record(journal);
  }

  #start(continued: ContinuedKeep | undefined): void {
    const link = continued?.link;
    const own = this.#journal;
    const ownUuid = own === null ? undefined : this.#uuids.get(own);
    // This page's own recording proves a cut its committed rows reach; one past them takes a new root.
    if (
      link !== undefined &&
      own !== null &&
      ownUuid === link.uuid &&
      own.frontier >= link.ordinal
    ) {
      void this.#unprepare();
      if (
        !own.stopped &&
        own.prefix === link.prefix &&
        own.units === link.units &&
        own.frontier === link.ordinal
      ) {
        own.noted(() => ({ kind: "continue", from: link, save: null }));
        return;
      }
      // An older cut of this page's own recording: it is let go once the copy read it.
      own.close();
      this.#journal = null;
      const source = this.#held.then(async (held) => {
        await own.settled();
        await this.#lossCleared;
        return this.#disposals.has(own) ? null : held;
      });
      this.#held = Promise.resolve(null);
      return this.#fork(link, source);
    }
    const prepared = sameLink(this.#prepared?.link, link) ? this.#prepared : null;
    const opened = prepared?.opened ?? null;
    void this.#unprepare(opened ?? undefined);
    if (link !== undefined && prepared !== null && opened !== null) {
      if (prepared.binds !== true || prepared.proves !== true) void opened.release();
      else if (atEnd(opened.head, link))
        return this.#append(
          link,
          opened,
          prepared.text!,
          (journal) => (prepared.lost = () => this.#lost(journal)),
        );
      else return this.#fork(link, Promise.resolve(opened));
    }
    this.#open(
      undefined,
      async (create) => ({ held: await create(), keep: [] }),
      continued === undefined
        ? undefined
        : { kind: "continue", from: null, save: continued.snapshotJson },
    );
  }

  // Goes on in the prepared recording `held` after the cut `link`, its end, whose rows hold `text`; `adopt` hands its
  // loss to the journal.
  #append(
    link: RecordingLink,
    held: HeldRecording,
    text: HeldText,
    adopt: (journal: RecordingJournal) => void,
  ): void {
    this.#open(
      link,
      async () => ({ held, keep: [] }),
      { kind: "continue", from: link, save: null },
      adopt,
      held.uuid,
      text,
    );
  }

  // Goes on in a new recording that copies the rows of `source` through the cut `link`; `source` is let go once copied,
  // and stays until a later sweep. Its rows wait for the copy's text (`RecordingJournal.adopt`). A copy that fails stops
  // the new recording and deletes it.
  #fork(link: RecordingLink, source: Promise<HeldRecording | null>): void {
    this.#open(
      link,
      async (create) => {
        const from = await source;
        if (from === null) throw new Error("The recording to copy is not held.");
        let created: HeldRecording | undefined;
        const text = new HeldText();
        try {
          created = await create();
          await copyThrough(from, created, link, text);
        } catch (error) {
          void created?.discard();
          throw error;
        } finally {
          void from.release();
        }
        return { held: created, keep: [from.name], text };
      },
      { kind: "continue", from: link, save: null },
    );
  }

  // Makes the current journal, seeded at `seed` or empty, its first row `first`; it writes to the recording `recording`
  // gives once the previous one was let go, which may create a new one, named `uuid` or fresh, counting `text` for the
  // seed's rows, or the text `recording` gives. A keep's cut names it at once. The sweep once its first batch committed
  // keeps that one and `keep`.
  #open(
    seed: RecordingLink | undefined,
    recording: (
      create: () => Promise<HeldRecording>,
    ) => Promise<{
      readonly held: HeldRecording;
      readonly keep: readonly string[];
      readonly text?: HeldText;
    }>,
    first?: {
      readonly kind: "continue";
      readonly from: RecordingLink | null;
      readonly save: string | null;
    },
    adopt?: (journal: RecordingJournal) => void,
    uuid?: string,
    text?: HeldText,
  ): void {
    const previous = this.#let().catch((error: unknown) =>
      console.error("[playroom] a recording could not be let go", error),
    );
    this.#events.replaced();
    const head: JournalHead | undefined =
      seed === undefined ? undefined : { ...seed, stopped: false };
    const journal = new RecordingJournal(
      this.#budget,
      (kept) => {
        if (this.#journal === journal && kept) this.#events.stopped();
      },
      recordingHead(this.#scope, this.#build),
      head,
      text,
    );
    this.#journal = journal;
    adopt?.(journal);
    if (first !== undefined) journal.noted(() => first);
    const env = this.#env;
    const named = env === null ? undefined : (uuid ?? env.uuid());
    if (named !== undefined) this.#uuids.set(journal, named);
    this.#held = previous.then(async () => {
      if (env === null) {
        journal.bind(memoryRecording());
        return null;
      }
      let opened: Awaited<ReturnType<typeof recording>>;
      try {
        opened = await recording(() =>
          createRecording(
            env,
            this.#scope,
            this.#build,
            RECORDING_OPEN_DEADLINE_MS,
            () => this.#lost(journal),
            undefined,
            named,
          ),
        );
      } catch (error) {
        console.error("[playroom] a recording could not be opened", error);
        journal.fail();
        return null;
      }
      const { held, keep, text: copied } = opened;
      this.#opened.add(held.name);
      if (copied !== undefined) journal.adopt(copied);
      // The sweep is best effort, once the recording's first rows committed: a refused root, whose stop mark alone may
      // commit, leaves the earlier ones.
      let swept = false;
      const sweep = () => {
        if (swept) return;
        swept = true;
        void sweepRecordings(env, { keep: [held.name, ...keep] }).catch((error: unknown) =>
          console.error("[playroom] recordings could not be swept", error),
        );
      };
      // A write the browser refuses for quota attempts to give the recording's space back to the player's data (#3040
      // comment 69145); the journal stops at the refusal.
      journal.bind({
        add: (rows, after, thinned) =>
          held.add(rows, after, thinned).then(
            () => {
              if (rows.length > 0) sweep();
            },
            (error: unknown) => {
              if (quotaRefusal(error)) void this.#giveBack(journal, Promise.resolve(held));
              throw error;
            },
          ),
      });
      return held;
    });
  }

  /**
   * For a write of the player's that the browser refused for quota: the current recording stops and the page attempts
   * to delete its database (#3040 comments 69145, 69479 and 69571), and every recording no page holds, such as the
   * source of a copy that failed (`reclaimRecordings`), whose space only a later write uses (#5447). Resolves once those
   * attempts settled, with whether the current one's deletion, made once, deleted its database.
   */
  async relieve(): Promise<boolean> {
    const journal = this.#journal;
    let own: Promise<boolean> = Promise.resolve(false);
    if (journal !== null && this.#disposals.get(journal)?.settled !== true) {
      journal.fail();
      own = this.#giveBack(journal, this.#held);
    }
    if (this.#env !== null) await reclaimRecordings(this.#env, this.#opened);
    return own;
  }

  // The deletion of the recording `journal` writes to, once its journal settled, made once and shared: whether it
  // deleted the database.
  #giveBack(journal: RecordingJournal, held: Promise<HeldRecording | null>): Promise<boolean> {
    const known = this.#disposals.get(journal);
    if (known !== undefined) return known.outcome;
    const disposal = { outcome: Promise.resolve(false), settled: false };
    const cleared = this.revokeLoss();
    disposal.outcome = deleteHeld(
      journal,
      cleared.then(() => held),
    ).finally(() => (disposal.settled = true));
    this.#disposals.set(journal, disposal);
    return disposal.outcome;
  }

  /**
   * Sweeps this script's recordings that no other page holds, the current one included: its saved data was cleared.
   * One another page holds goes at a later sweep (#3040 comment 68209); one another connection keeps open, once that
   * connection closes; one whose deletion fails stays for a later sweep.
   */
  async clear(): Promise<void> {
    // A Continue still offered, or one withdrawn whose release has not ended, holds its recording: the sweep follows.
    void this.#unprepare();
    await this.#releases;
    await this.#let();
    if (this.#env === null) return;
    await sweepRecordings(this.#env, { scope: this.#scope }).catch((error: unknown) =>
      console.error("[playroom] recordings could not be cleared", error),
    );
  }

  /** Marks this script's recordings with hosted Clear `clearId`, whose deletion it owes (`owed-deletion.ts`). */
  async mark(clearId: string, savedRevision: number): Promise<MarkedRecordings> {
    if (this.#env === null) {
      if (recordingsUnlisted())
        throw new Error("This browser cannot list the script's recordings.");
      return NONE_MARKED;
    }
    return markRecordings(this.#env, this.#scope, clearId, savedRevision, this.#opened);
  }

  /**
   * Deletes the recordings `clearIds` marked, this page's hold of one let go first; resolves those of `clearIds` whose
   * recordings are all gone, and takes down the rows of Clears neither marked nor `pending` (`owed-deletion.ts`).
   */
  async settleOwed(
    clearIds: readonly string[],
    pending: ReadonlySet<string>,
  ): Promise<ReadonlySet<string>> {
    if (this.#env === null) return recordingsUnlisted() ? new Set() : new Set(clearIds);
    return settleOwed(
      this.#env,
      this.#scope,
      clearIds,
      async (name) => {
        if ((await this.#prepared?.held)?.name === name) await this.#unprepare();
        await this.#releases;
        if ((await this.#held)?.name === name) await this.#let();
      },
      pending,
    );
  }

  // Lets the current recording go once its journal settled (`RecordingJournal.settled`); resolves once the lock of the
  // recording it held, if it held one, is free. A deletion for quota under way takes the place of the release.
  async #let(): Promise<void> {
    const cleared = this.revokeLoss();
    const journal = this.#journal;
    journal?.close();
    this.#journal = null;
    const held = this.#held;
    this.#held = Promise.resolve(null);
    const recording = await held;
    await journal?.settled();
    await cleared;
    const disposal = journal === null ? undefined : this.#disposals.get(journal);
    if (disposal !== undefined) await disposal.outcome;
    else await recording?.release();
  }
}

// Attempts to delete the recording `journal` writes to once its journal settled; whether it was deleted. A failure is
// reported.
async function deleteHeld(
  journal: RecordingJournal,
  held: Promise<HeldRecording | null>,
): Promise<boolean> {
  try {
    const recording = await held;
    await journal.settled();
    return (await recording?.discard()) === "deleted";
  } catch (error) {
    console.error("[playroom] a recording's space could not be given back", error);
    return false;
  }
}

/**
 * The journal of connection `connection`: a request goes to the recording `current` gives at its admission, if any, and
 * its reply to the same one, which answers with its `Receipt`; a save that follows that reply goes there too, as its
 * descriptor, naming the row of the session's latest witness there that `witnessed` gives, and its payload. With
 * `keepsSaves`, a request asks for that save while its recording takes rows; without, it asks for none and keeps none.
 */
export function connectionJournal(
  connection: string,
  current: () => RecordingJournal | null,
  witnessed: (
    journal: RecordingJournal,
    connection: string,
    session: string,
  ) => number | null = () => null,
  keepsSaves = true,
  early?: (record: (journal: RecordingJournal) => void) => void,
  activated?: (journal: RecordingJournal, activation: Activation) => void,
): WireJournal {
  const admitted = new Map<number, RecordingJournal>();
  // Requests sent while no recording was current, whose replies wait for `early`'s recording.
  const before = new Set<number>();
  // The receipt of the reply received last: the Worker sends a save right after the reply it follows.
  let last: Receipt | null = null;
  // A posted Start or Continue request is the activation the reader selects by (`RecordingRead.targets`).
  const take = (journal: RecordingJournal, id: number, message: unknown, posted: boolean) => {
    journal.requested(connection, id, message, posted);
    if (
      posted &&
      isRecord(message) &&
      (message["op"] === "start" || message["op"] === "restoreKept")
    )
      activated?.(journal, { connection, id });
  };
  return {
    requested: (id, message, posted) => {
      const journal = current();
      if (journal === null) {
        before.add(id);
        early?.((at) => {
          take(at, id, message, posted);
          if (before.delete(id) && posted) admitted.set(id, at);
        });
        return;
      }
      take(journal, id, message, posted);
      if (posted) admitted.set(id, journal);
    },
    saves: () => keepsSaves && current()?.stopped === false,
    received: (reply) => {
      // A reply to a request sent before any recording took it goes with that request, if one takes it.
      if (before.delete(reply.id)) {
        early?.((at) => void at.received(connection, reply));
        last = null;
        return null;
      }
      const journal = admitted.get(reply.id);
      admitted.delete(reply.id);
      const ordinal = journal?.received(connection, reply) ?? null;
      last =
        journal === undefined || ordinal === null
          ? null
          : new Receipt(journal, connection, reply.id, ordinal, journal.prefix, journal.units);
      return last;
    },
    saved: ({ id, session, revision, delivered, digest, work, closing, context, save }) => {
      const receipt = last?.id === id ? last : null;
      last = null;
      if (receipt === null || !keepsSaves) return;
      const { journal } = receipt;
      const descriptor = journal.noted(() => ({
        kind: "save",
        receipt: { connection, id, ordinal: receipt.ordinal },
        session,
        witness: witnessed(journal, connection, session),
        revision,
        delivered,
        digest,
        work,
        closing,
      }));
      if (descriptor !== null)
        journal.noted(() => ({ kind: "savePayload", descriptor, context, save }));
    },
  };
}

/** Whether a recording's end `head` is the cut `link`, and it takes more rows. */
function atEnd(head: JournalHead, link: RecordingLink): boolean {
  return !head.stopped && head.ordinal === link.ordinal && head.prefix === link.prefix;
}

/** Whether `row`, read from a recording, is a successful reply whose result is the capture of the save `snapshotJson`. */
function captured(row: unknown, snapshotJson: string): boolean {
  if (!isRecord(row) || row["kind"] !== "reply" || !isRecord(row["reply"])) return false;
  const { ok, result } = row["reply"];
  return ok === true && isRecord(result) && result["snapshotJson"] === snapshotJson;
}

/** A recording in the page's memory, which ends with the page. */
function memoryRecording() {
  const rows: WireRow[] = [];
  return {
    add: (batch: readonly WireRow[], _head: JournalHead, thinned: readonly ThinnedRow[] = []) => {
      rows.push(...batch);
      for (const stub of thinned) rows[stub.ordinal - 1] = stub;
      return Promise.resolve();
    },
  };
}
