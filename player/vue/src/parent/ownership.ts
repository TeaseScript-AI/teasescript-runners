import { randomUuid } from "../../../media/captured-media.js";
import type { Entry, RoomPrepared } from "../../../persistence/player-data/contract.js";
import type { Cut, Room } from "../../../persistence/player-data/database.js";

/*
 * One Tease plays in one tab (docs/DATA-AND-API.md, "The parent's port"): the tab whose tenure holds its play lock, with
 * a companion lock naming the tenure's token and storage mode, and no tab takes it from that tab (owner, 87360 on #5456).
 * Only the tab's current operation (a check or its tenure) changes its card or acts: a newer one ends the older, and a
 * late result of an ended one only gives back what it acquired.
 */

/** What a tab shows (the texts are `tab-message.ts`'s). */
export type View =
  /** `leaving`: the hallway shows again, its choices waiting for the last keep of the room the player left. */
  | { readonly kind: "opening" | "playing" | "leaving" | "ending" }
  | { readonly kind: "checking" | "silent" | "failed" | "closed" }
  | { readonly kind: "hallway" }
  /** Open in a tab that answers; `waits` while this tab waits for that tab to let it go, else its card asks again. */
  | { readonly kind: "elsewhere"; readonly waits: boolean };

/** What playing the Tease in this tab does: the parent page's database and frame. */
export interface Play {
  /** Whether the player data is the browser's shared database, as the companion lock's name says. */
  readonly shared: boolean;
  /** Claims the Tease's next epoch; rejects where the storage fails. Its transaction begins in the call. */
  claim(): Promise<number>;
  /**
   * Frames the room of the player's `choice` under `epoch`, welcomed only while `live()`; `events` report its lifetime.
   */
  mount(epoch: number, choice: Choice, live: () => boolean, events: FrameEvents): Mounted;
  /** The room refused `choice`'s session: while its kept revision and the build stay, the hallway offers Start, with why. */
  refused(choice: Choice): void;
  /** The kept revision of the Tease's `room` now (`PlayerData.revisions`). */
  keptRevision(room: Room): Promise<number>;
  /**
   * The Playroom's cut where its selected save continues (the hallway's Continue rule), else `null`; its read begins in
   * the call.
   */
  sourceCut(): Promise<Cut | null>;
  /**
   * Copies the Playroom into the Debug room under `epoch` (`PlayerData.copyInto`): its session and saved data, while
   * `copy` is current and both rooms are at its cuts; or with `copy` `null` its saved data alone, into a Debug room never
   * made. Resolves with the Debug room's kept revision after it, unchanged where `copy` is `null` and the room was made,
   * which copies nothing; `null` where `copy` was no longer current or a cut moved.
   */
  copyToDebug(
    epoch: number,
    copy: { source: Cut; destination: Cut; current: () => boolean } | null,
  ): Promise<number | null>;
}

/**
 * The player's choice in the hallway: its `room` (the Playroom where none is named), its `entry`, and the kept revision
 * the hallway offered it at, which its room opens only at (85146 on #5853, entry 1; 91351 clause 2); an import's
 * replacement, at its receipt's. `copied`: a copy of the Playroom's saved data, where the Debug room was never made.
 */
export interface Choice {
  readonly room?: Room;
  readonly entry: Entry;
  readonly kept: number;
  readonly copied?: "saved";
}

/**
 * One Debug on press (95473 on #6097): the Debug room's cut the creator consented to replace, and the epoch of the
 * Playroom's lifetime it was pressed in.
 */
export interface DebugOn {
  readonly destination: Cut;
  readonly epoch: number;
}

/** Its one attempt: the press, and the Playroom's cut read as that lifetime retired. */
interface Attempt extends DebugOn {
  readonly source: Promise<Cut | null>;
}

/** The tenure's choice while Debug on's copy is not yet committed; never replayed. */
const COPYING: Choice = { room: "debug", entry: "continue", kept: -1 };

/** The browser around the tabs: its lock manager, the Tease's channel, and when the tab is shown again. */
export interface TabHost {
  readonly locks: {
    request<T>(name: string, callback: (lock: Lock | null) => T): Promise<Awaited<T>>;
    request<T>(
      name: string,
      options: LockOptions,
      callback: (lock: Lock | null) => T,
    ): Promise<Awaited<T>>;
    query(): Promise<LockManagerSnapshot>;
  };
  readonly channel: {
    postMessage(message: unknown): void;
    addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  };
  onWake(wake: () => void): void;
}

interface FrameEvents {
  /** How the room prepared the player's choice (`FRAME_PREPARED`). */
  prepared(outcome: RoomPrepared): void;
  /**
   * The frame's lifetime is ending by itself, as a navigation or a removal of the frame ends it, or it was never
   * welcomed: it admits no further write.
   */
  retiring(): void;
  /** That lifetime ended, once the writes it submitted settled. */
  lost(): void;
}

/**
 * A mounted frame: its begin once ready; its leave, which hides it at once and settles once its last keep ended or took
 * too long; and its removal, which settles once the writes it had under way ended.
 */
export interface Mounted {
  begin(): void;
  leave(): Promise<void>;
  remove(): Promise<void>;
}

/** How long the holder has to answer a question. A proposal: the owner sets it. */
const ANSWER_MS = 2_000;

/** A browser operation the browser refused (`bound`). */
const REFUSED = Symbol("refused");
/** A browser operation whose own operation was over by its outcome (`bound`): neither outcome acts. */
const STALE = Symbol("stale");

/** A tenure's state in its answer; "saving" while its frame's lifetime ends and its last writes settle. */
type HolderState = "opening" | "playing" | "saving";
type Message =
  | { readonly kind: "question"; readonly id: string; readonly tenure: string }
  | {
      readonly kind: "answer";
      readonly id: string;
      readonly tenure: string;
      readonly state: HolderState;
      readonly shared: boolean;
    };

const isText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 64;

/**
 * `value` as a message of the tabs' channel, exactly, else `null`: any field more or less, or of another type, or a
 * kind this build does not know, such as a move's from an older build, which nothing then answers.
 */
function messageOf(value: unknown): Message | null {
  if (
    typeof value !== "object" ||
    value === null ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return null;
  const fields: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(value));
  const keys = Object.keys(fields).sort().join(" ");
  const { kind, id, tenure, state, shared } = fields;
  if (kind === "question" && keys === "id kind tenure" && isText(id) && isText(tenure))
    return { kind, id, tenure };
  if (
    kind === "answer" &&
    keys === "id kind shared state tenure" &&
    isText(id) &&
    isText(tenure) &&
    (state === "opening" || state === "playing" || state === "saving") &&
    typeof shared === "boolean"
  )
    return { kind, id, tenure, state, shared };
  return null;
}

/** One operation of the tab; it ends once, and what it set up goes with it. */
interface Operation {
  ended: boolean;
  readonly cleanups: (() => void)[];
}

/** A check of who plays the Tease, with the card it shows; `idle` once that card waits for the player. */
interface Check extends Operation {
  readonly kind: "check";
  /** The player's choice it plays, from a press; `null` for a look, which plays nothing. */
  readonly choice: Choice | null;
  idle: boolean;
  /** The tenure its grant made, which its operations then belong to as well. */
  tenure?: Tenure;
  /** Its request of the play lock, which settles once the lock it granted, if any, was given back. */
  taking?: Promise<void>;
  /** Debug on's attempt it takes for, which no other operation takes again. */
  copy?: Attempt;
}

/** This tab's tenure of the play lock, from the grant's callback. */
interface Tenure extends Operation {
  readonly kind: "tenure";
  readonly token: string;
  /** What the player chose in the hallway, which its frame begins with; an import's replacement continues. */
  choice: Choice;
  /** Debug on's attempt, until its copy committed. */
  copy: Attempt | null;
  state: HolderState;
  /** Its opening's claim and the epoch it gave, which that opening's frame mounts under: a replacement claims anew. */
  claim: Promise<number> | null;
  epoch: number | null;
  mounted: Mounted | null;
  /** Its current mount step (`mountIn`): a step's outcomes count only while it is the current one. */
  step: number;
  /** Whether its frame's lifetime is ending: the tab waits until it ended, then shows Try again. */
  frameEnding: boolean;
  /** The player left its room, which keeps its session once more before the tenure ends; `debugOn` as in `leave`. */
  leaving: { readonly debugOn: DebugOn | undefined } | null;
  /** Its frame's removal, settled once the writes it had under way ended: the lock waits for it. */
  removed: Promise<void>;
  /** Settles once its play lock was given back, after `removed` (its grant's `taking`). */
  released: Promise<void>;
  /** Settles once it ended, with what the tab shows next. */
  readonly outcome: Promise<View>;
  /** Ends the tenure: its lock callback returns, and the browser releases the lock. */
  readonly finish: (after: View) => void;
}

/** The tab that holds the play lock, by its companion lock: its token, its storage mode and the lock's name. */
interface Holder {
  readonly token: string;
  readonly shared: boolean;
  readonly lock: string;
}

/**
 * The play lock: free, held by a tab whose companion names it, or held by a client with no companion seen; or not known,
 * where the browser refused the look.
 */
type HolderNow =
  | { readonly kind: "free" }
  | { readonly kind: "unknown" }
  | { readonly kind: "refused" }
  | { readonly kind: "held"; readonly holder: Holder };

/** What a check found: the play lock free, its holder unknown or the look refused, or a holder with its answer or none. */
type Observed =
  | { readonly kind: "free" }
  | { readonly kind: "unknown" }
  | { readonly kind: "refused" }
  | { readonly kind: "silent"; readonly holder: Holder }
  | { readonly kind: "answered"; readonly holder: Holder };

/**
 * Runs the Tease's tabs in this one: it shows the hallway when its lock is free, else that another tab has it, and the
 * hallway once that tab lets it go; the hallway's press plays it here. `act` is the shown card's or the hallway's button;
 * `leave` takes the player from the room back to the hallway at once.
 */
export function teaseTabs(
  name: string,
  play: Play,
  show: (view: View) => void,
  host: TabHost,
): {
  /** The shown state's action: the hallway's with the player's choice; a card's Try again, with `null` its hallway. */
  readonly act: (choice?: Choice | null) => void;
  /** Exit or Back; with `debugOn`, Debug on in the Playroom, which takes the Tease again for its copy (`leave`). */
  readonly leave: (debugOn?: DebugOn) => void;
  readonly replace: (choice: Choice | null) => Promise<void> | null;
} {
  const { locks, channel } = host;
  const companionPrefix = `${name} holder `;
  const companionLock = (token: string) =>
    `${companionPrefix}${token} ${play.shared ? "shared" : "memory"}`;
  /**
   * Both outcomes of one browser operation, through one check of the operation it belongs to (`owns`): its value, or
   * `REFUSED` where the browser refused it, whose handler (`refused`) runs here with nothing awaited after that check;
   * `STALE` for either once `owns()` no longer holds, and what a stale success acquired goes back through `giveBack`.
   */
  async function bound<T>(
    owns: () => boolean,
    work: () => Promise<T>,
    {
      refused,
      giveBack,
    }: { refused?: (() => void) | undefined; giveBack?: (value: T) => void } = {},
  ): Promise<T | typeof REFUSED | typeof STALE> {
    let outcome: T | typeof REFUSED;
    try {
      outcome = await work();
    } catch {
      outcome = REFUSED;
    }
    if (owns()) {
      if (outcome === REFUSED) refused?.();
      return outcome;
    }
    if (outcome !== REFUSED) giveBack?.(outcome);
    return STALE;
  }
  /** Runs `work` under the transition lock, for the operation `owns` names. */
  const transition = <T>(owns: () => boolean, work: () => Promise<T>, refused?: () => void) =>
    bound(owns, () => locks.request(`${name} transition`, () => work()), { refused });
  /** The lock manager's snapshot, for the operation `owns` names. */
  const snapshot = (owns: () => boolean, refused?: () => void) =>
    bound(owns, () => locks.query(), { refused });
  // A message the browser refuses to post is lost as an unanswered one is: each wait for it has its own deadline.
  const post = (message: Message) => {
    try {
      channel.postMessage(message);
    } catch {
      // Nothing to do: the deadline settles it.
    }
  };
  const listeners = new Set<(message: Message) => void>();
  // The tab's current operation, and its card's action.
  let current: Check | Tenure = {
    kind: "check",
    choice: null,
    ended: true,
    cleanups: [],
    idle: false,
  };
  let action: ((choice?: Choice | null) => void) | null = null;
  let view: View = { kind: "opening" };
  // Each companion lock is given back before the next is asked for, so a client holds one at a time.
  let companionsGone: Promise<unknown> = Promise.resolve();

  const isCurrent = (op: Operation) => current === op && !op.ended;
  /** Whether `requester`, or the tenure its own grant made, is the current operation: what its lock calls belong to. */
  const ownsFor = (requester: Check) => () =>
    isCurrent(requester) || (requester.tenure !== undefined && isCurrent(requester.tenure));
  function end(op: Operation) {
    if (op.ended) return;
    op.ended = true;
    for (const cleanup of op.cleanups.splice(0).reverse()) cleanup();
  }
  /** Makes `op` the current operation, ending the one before. */
  function begin<T extends Check | Tenure>(op: T): T {
    const before = current;
    current = op;
    end(before);
    return op;
  }
  const newCheck = (choice: Choice | null = null): Check => ({
    kind: "check",
    choice,
    ended: false,
    cleanups: [],
    idle: false,
  });
  /** Shows `next` for `op` while it is current, with the card's action. */
  function publish(
    op: Operation,
    next: View,
    act: ((choice?: Choice | null) => void) | null = null,
  ) {
    if (!isCurrent(op)) return;
    action = act;
    view = next;
    show(next);
  }

  channel.addEventListener("message", (event) => {
    const message = messageOf(event.data);
    if (message === null) return;
    if (current.kind === "tenure" && !current.ended) hold(current, message);
    for (const listener of listeners) listener(message);
  });

  /** The first message `accept` takes within `ms` while `op` lasts, else `null`. */
  function heard<T>(op: Operation, accept: (message: Message) => T | null, ms: number) {
    return new Promise<T | null>((resolve) => {
      const done = (found: T | null) => {
        clearTimeout(timer);
        listeners.delete(listen);
        resolve(found);
      };
      const listen = (message: Message) => {
        const found = accept(message);
        if (found !== null) done(found);
      };
      const timer = setTimeout(() => done(null), ms);
      listeners.add(listen);
      op.cleanups.push(() => done(null));
    });
  }

  /** Who holds the play lock now, by the companion lock its browser client holds. */
  async function holderNow(op: Operation): Promise<HolderNow | typeof STALE> {
    const seen = await snapshot(() => isCurrent(op));
    if (seen === STALE) return STALE;
    return seen === REFUSED ? { kind: "refused" } : holderIn(seen);
  }

  /** Who holds the play lock in `seen`, a snapshot of the lock manager. */
  function holderIn(seen: LockManagerSnapshot): HolderNow {
    const { held = [] } = seen;
    const playing = held.find((lock) => lock.name === name);
    if (playing === undefined) return { kind: "free" };
    for (const lock of held) {
      if (lock.clientId !== playing.clientId || !lock.name?.startsWith(companionPrefix)) continue;
      const [token, mode] = lock.name.slice(companionPrefix.length).split(" ");
      if (isText(token) && (mode === "shared" || mode === "memory"))
        return { kind: "held", holder: { token, shared: mode === "shared", lock: lock.name } };
    }
    return { kind: "unknown" };
  }

  /**
   * Asks the holder for `op`, and checks after its answer that the same tenure holds the lock; a different holder is
   * asked once more. `null` once `op` is no longer current.
   */
  async function observe(op: Operation, again = true): Promise<Observed | null> {
    const found = await holderNow(op);
    if (found === STALE) return null;
    if (found.kind !== "held") return found;
    const { holder } = found;
    const id = randomUuid();
    const reply = heard(
      op,
      (message) =>
        message.kind === "answer" && message.id === id && message.tenure === holder.token
          ? message
          : null,
      ANSWER_MS,
    );
    post({ kind: "question", id, tenure: holder.token });
    const answer = await reply;
    if (!isCurrent(op)) return null;
    const after = await holderNow(op);
    if (after === STALE) return null;
    if (after.kind === "refused") return after;
    if (after.kind === "held" && after.holder.token === holder.token)
      return { kind: answer === null ? "silent" : "answered", holder };
    if (again) return observe(op, false);
    return after.kind === "held" ? { kind: "silent", holder: after.holder } : after;
  }

  /**
   * Holds the companion lock of `token`, once the one before is given back, until the function it gives is called;
   * rejects where the browser refuses it.
   */
  function companion(token: string): Promise<() => void> {
    const before = companionsGone;
    let release: () => void = () => {};
    const done = new Promise<void>((settle) => (release = settle));
    let gone: () => void = () => {};
    companionsGone = new Promise<void>((settle) => (gone = settle));
    return before.then(
      () =>
        new Promise((held, refused) => {
          void locks
            .request(companionLock(token), () => {
              held(release);
              return done;
            })
            .catch(refused)
            .finally(gone);
        }),
    );
  }

  /**
   * Requests the play lock for `requester` under `token` if it is free, its companion `releaseCompanion` given up after
   * it: `true` once granted while `requester` is current (its tenure begins); `"refused"` where refused for it; else
   * `false`, the lock held or a grant for an ended requester only given back. Called under the transition lock.
   */
  function requestPlay(
    requester: Check,
    token: string,
    choice: Choice,
    releaseCompanion: () => void,
    copy: Attempt | undefined,
  ) {
    return new Promise<boolean | "refused">((granted) => {
      let ended: View | null = null;
      let tenure: Tenure | null = null;
      // The grant checks its requester itself, as the lock is its own only inside the callback; a refusal grants
      // nothing either way.
      requester.taking = bound(ownsFor(requester), () =>
        locks.request(name, { ifAvailable: true }, async (lock) => {
          if (lock === null || !isCurrent(requester)) return granted(false);
          tenure = run(token, choice, copy ?? null);
          requester.tenure = tenure;
          tenure.released = requester.taking ?? Promise.resolve();
          granted(true);
          ended = await tenure.outcome;
          // The writes its frame had under way end first: those the lock's next holder reads.
          await tenure.removed;
        }),
      ).then((outcome) => {
        granted(outcome === REFUSED ? "refused" : false);
        // The companion goes after the play lock, so that a tab waiting on it finds the play lock passed on.
        releaseCompanion();
        // What the tab does next is the ended tenure's to start, unless another operation began meanwhile.
        if (ended === null || current !== tenure) return;
        // The tenure's own choice: an import's replacement continued; a copy not committed, none.
        afterwards(ended, tenure?.copy ? null : (tenure?.choice ?? choice));
      });
    });
  }

  /**
   * Takes the play lock now for `requester` if it is free, under the transition lock: `"refused"` where the browser
   * refused its companion, the transition or the play lock, which the caller never answers by asking again itself.
   */
  async function acquire(
    requester: Check,
    choice: Choice,
    copy?: Attempt,
  ): Promise<"taken" | "unavailable" | "refused"> {
    const owns = ownsFor(requester);
    const token = randomUuid();
    const releaseCompanion = await bound(owns, () => companion(token), {
      giveBack: (release) => release(),
    });
    if (releaseCompanion === REFUSED) return "refused";
    if (releaseCompanion === STALE) return "unavailable";
    // The companion goes with the request, or back here where the transition never handed it over.
    let handed = false;
    const taken = await transition(owns, async () => {
      if (!isCurrent(requester)) return false;
      handed = true;
      return requestPlay(requester, token, choice, releaseCompanion, copy);
    });
    if (!handed) releaseCompanion();
    if (taken === true) return "taken";
    // The transition's refusal, or the play lock's own.
    if (taken === REFUSED || taken === "refused") return "refused";
    return "unavailable";
  }

  /**
   * The card a tenure for `choice` ended on, as a new check's: where the room did not open, Try again enters again with
   * the same choice, bound to the same kept revision; where it closed after it played, its card's Try again checks again
   * with no choice, which shows the hallway and so never repeats a Restart; the hallway's press enters with the player's
   * choice. Try again with `null`, or after a `choice` of `null`, checks with no choice.
   */
  function afterwards(after: View, choice: Choice | null) {
    const op = begin(newCheck());
    op.idle = true;
    const again = (chosen?: Choice | null) =>
      void check(
        after.kind === "failed" && chosen !== null
          ? choice
          : after.kind === "hallway"
            ? (chosen ?? null)
            : null,
      );
    publish(op, after, again);
  }

  /** One tenure, from its grant's callback (which calls this synchronously) to its end. */
  function run(token: string, choice: Choice, copy: Attempt | null): Tenure {
    let settle: (ended: View) => void = () => {};
    const outcome = new Promise<View>((resolve) => (settle = resolve));
    const holder: Tenure = {
      kind: "tenure",
      ended: false,
      cleanups: [],
      token,
      choice,
      copy,
      state: "opening",
      claim: null,
      epoch: null,
      mounted: null,
      step: 0,
      frameEnding: false,
      leaving: null,
      removed: Promise.resolve(),
      released: Promise.resolve(),
      outcome,
      finish(after) {
        if (holder.ended) return;
        // A failure of a tenure whose room was ready closed the Tease here; else it did not open.
        const shown =
          after.kind === "failed" && holder.state !== "opening"
            ? { kind: "closed" as const }
            : after;
        // Ended first, so that nothing the frame's removal sets off acts for it.
        end(holder);
        const mounted = holder.mounted;
        holder.mounted = null;
        if (mounted !== null) holder.removed = mounted.remove();
        settle(shown);
      },
    };
    begin(holder);
    publish(holder, { kind: "opening" });
    void mountIn(holder);
    return holder;
  }

  /** The holder's side of the channel, for `holder`, the current tenure: it answers a question about it. */
  function hold(holder: Tenure, message: Message) {
    if (message.kind === "question" && message.tenure === holder.token) {
      const { state, token } = holder;
      // `shared` is read only by a tab of an older build: `false` takes its offer to move the Tease away, whatever
      // either tab's storage mode.
      post({ kind: "answer", id: message.id, tenure: token, state, shared: false });
    }
  }

  /**
   * Claims and mounts in `holder`, its one opening operation across both transition calls: at most one claim, begun
   * under the transition lock while `holder` is current; every frame mounts under its epoch, under the transition lock,
   * while the tenure is current and not ending. A claim refused while current ends the tenure.
   */
  async function mountIn(holder: Tenure) {
    // This step's outcomes count while it is the tenure's current mount step and no frame mounted since; a refusal
    // then ends the tenure, as a refused claim does: the card offers Try again.
    const step = (holder.step += 1);
    const owns = () => isCurrent(holder) && holder.step === step && holder.mounted === null;
    const refused = () => holder.finish({ kind: "failed" });
    if (holder.claim === null) {
      const begun = await transition(
        owns,
        async () => {
          if (owns() && holder.claim === null && !holder.frameEnding) holder.claim = play.claim();
        },
        refused,
      );
      if (begun === REFUSED || begun === STALE) return;
    }
    const claim = holder.claim;
    if (claim === null) return;
    const epoch = await bound(owns, () => claim, { refused });
    if (epoch === STALE || epoch === REFUSED) return;
    holder.epoch = epoch;
    const { copy } = holder;
    if (copy !== null) {
      // Debug on's copy (95473 on #6097): only under the epoch right after the Playroom's it was pressed in, of a source
      // that continues; else the hallway, both rooms as they are. A storage failure shows the card.
      if (epoch !== copy.epoch + 1) return holder.finish({ kind: "hallway" });
      const source = await bound(owns, () => copy.source, { refused });
      if (source === STALE || source === REFUSED) return;
      if (source === null) return holder.finish({ kind: "hallway" });
      const copied = await bound(
        owns,
        () => play.copyToDebug(epoch, { source, destination: copy.destination, current: owns }),
        { refused },
      );
      if (copied === STALE || copied === REFUSED) return;
      if (copied === null) return holder.finish({ kind: "hallway" });
      holder.copy = null;
      holder.choice = { room: "debug", entry: "continue", kept: copied };
      return mountFrame(holder, epoch, owns, refused);
    }
    // A choice bound to a kept revision that moved since (another tab played meanwhile) opens no room: the hallway shows
    // what is kept now. A read refused opens none either: the card offers Try again with the same choice.
    const { copied } = holder.choice;
    const now = await bound(owns, () => play.keptRevision(holder.choice.room ?? "normal"), {
      refused,
    });
    if (now === STALE || now === REFUSED) return;
    if (now !== holder.choice.kept) return holder.finish({ kind: "hallway" });
    if (copied !== undefined) {
      // Under the new epoch, before the Debug room mounts: a Debug room never made takes a copy of the Playroom's saved
      // data, not its session, in that copy's own commit.
      const kept = await bound(owns, () => play.copyToDebug(epoch, null), { refused });
      if (kept === STALE || kept === REFUSED) return;
      if (kept === null) return holder.finish({ kind: "hallway" });
      holder.choice = { room: "debug", entry: holder.choice.entry, kept };
    }
    await mountFrame(holder, epoch, owns, refused);
  }

  /** Frames `holder`'s choice under `epoch` while `owns()`, under the transition lock (`mountIn`). */
  async function mountFrame(
    holder: Tenure,
    epoch: number,
    owns: () => boolean,
    refused: () => void,
  ) {
    await transition(
      owns,
      async () => {
        if (!owns() || holder.frameEnding) return;
        // Each frame's events count only while it is the tenure's frame, not after a replacement.
        let mounted: Mounted | null = null;
        const own = () => mounted !== null && isCurrent(holder) && holder.mounted === mounted;
        mounted = holder.mounted = play.mount(epoch, holder.choice, own, {
          prepared(outcome) {
            if (!own() || holder.state !== "opening" || holder.frameEnding) return;
            // Only an accepted `ready` lets the room begin; before it, nothing of the session changed.
            if (outcome === "ready") {
              holder.state = "playing";
              publish(holder, { kind: "playing" });
              return mounted?.begin();
            }
            if (outcome === "refused") play.refused(holder.choice);
            holder.finish(outcome === "failed" ? { kind: "failed" } : { kind: "hallway" });
          },
          retiring() {
            // A frame whose lifetime ends plays no more: the tab waits until the writes it submitted settled (`lost`).
            if (!own()) return;
            holder.frameEnding = true;
            // The hallway shows already where the player left.
            if (holder.state === "opening" || holder.leaving !== null) return;
            holder.state = "saving";
            publish(holder, { kind: "ending" });
          },
          lost() {
            // Left already: `leave` goes on.
            if (own() && holder.leaving === null) holder.finish({ kind: "failed" });
          },
        });
      },
      refused,
    );
  }

  /**
   * In a new check: with the player's `choice`, plays the Tease when its lock is free now; else shows the hallway when
   * it is free, or that another tab has it. A step the browser refused is not asked again by the refusal: the tab shows
   * what it found (no other tab: Try again), and asks again on a press, an event, or once when a wait already running
   * ends. With Debug on's `copy` it takes once for it and, not granted, shows what it found with no choice.
   */
  async function check(choice: Choice | null = null, copy?: Attempt): Promise<void> {
    const op = begin(newCheck(choice));
    if (copy !== undefined) op.copy = copy;
    const taken =
      copy !== undefined
        ? await acquire(op, COPYING, copy)
        : choice === null
          ? "unavailable"
          : await acquire(op, choice);
    if (taken === "taken") return;
    if (!isCurrent(op)) return;
    publish(op, { kind: "checking" });
    const seen = await observe(op);
    if (seen === null || !isCurrent(op)) return;
    shown(op, seen, taken === "refused", choice);
  }

  /**
   * Shows in the check `op` the card for what it found (`seen`), and waits for what would change it: free after the
   * player's `choice` was not granted, it tries that choice again; free otherwise, or once a wait ends, the hallway
   * shows. Where this tab's take was `refused`, the refusal starts nothing.
   */
  function shown(op: Check, seen: Observed, refused: boolean, choice: Choice | null) {
    op.idle = true;
    if (seen.kind === "refused" || (seen.kind === "free" && refused))
      return publish(op, { kind: "failed" }, () => void check(choice));
    // Free without a choice: the hallway. Free after a take the lock manager did not grant: another tab let it go.
    if (seen.kind === "free")
      return choice === null
        ? publish(op, { kind: "hallway" }, (chosen) => void check(chosen ?? null))
        : void check(choice);
    if (seen.kind === "unknown") {
      // A client holds the lock with no companion seen: this tab can only wait or try again.
      publish(op, { kind: "silent" }, () => void check());
      return watch(op, null);
    }
    if (seen.kind === "silent") {
      publish(op, { kind: "silent" }, () => void check());
      return watch(op, seen.holder.lock);
    }
    // The tab that answers keeps the Tease, whatever it answered: the card offers nothing here.
    publish(op, { kind: "elsewhere", waits: true });
    // A wait the browser refused leaves the card's press to ask again (the look, 89891 on #6043).
    watch(op, seen.holder.lock, () =>
      publish(op, { kind: "elsewhere", waits: false }, () => void check()),
    );
  }

  /**
   * Waits for the holder's companion `lock` to go (`null`: for the answer window), then checks again while `op` is
   * current, which shows the hallway if it is free then. A wait the browser refuses starts nothing by itself: it runs
   * `refused`, and the tab checks again on the card's press or when shown again.
   */
  function watch(op: Operation, lock: string | null, refused?: () => void) {
    const again = () => {
      if (isCurrent(op)) void check();
    };
    if (lock === null) {
      const timer = setTimeout(again, ANSWER_MS);
      return void op.cleanups.push(() => clearTimeout(timer));
    }
    const controller = new AbortController();
    op.cleanups.push(() => controller.abort());
    void bound(
      () => isCurrent(op),
      () => locks.request(lock, { signal: controller.signal }, () => {}),
      { refused },
    ).then((outcome) => {
      if (outcome !== REFUSED && outcome !== STALE) again();
    });
  }

  // A tab shown again checks first, from a card that waits for the player: what it showed may be stale after it was
  // hidden or frozen.
  host.onWake(() => {
    if (current.kind !== "check" || !current.idle) return;
    if (view.kind !== "failed" && view.kind !== "closed") void check();
  });

  /**
   * Takes the player back to the hallway at once (92775 on #5853), whose choices wait while the hidden room keeps its
   * session once more (150999 on #7789); a press still taking the Tease, or a room not yet ready, is cancelled. The
   * lock goes once the room's writes ended. Debug on (`debugOn`) then takes it once for the Debug room's copy, no
   * hallway shown; not granted, the tab shows what it found and copies nothing (95473 on #6097).
   */
  function leave(debugOn?: DebugOn): void {
    const holder = current;
    if (
      holder.kind === "check" &&
      !holder.ended &&
      (holder.choice !== null || holder.copy !== undefined) &&
      !holder.idle
    ) {
      // The press's take, once granted, only gives the lock back (`requestPlay`); the look waits for that, so that it
      // does not find this tab's own grant.
      const op = begin(newCheck());
      publish(op, { kind: "checking" });
      void (holder.taking ?? Promise.resolve()).then(() => {
        if (isCurrent(op)) void check();
      });
      return;
    }
    if (holder.kind !== "tenure" || !isCurrent(holder)) return;
    if (holder.leaving !== null) {
      // A Back while Debug on's last keep runs cancels the copy.
      if (debugOn !== undefined || holder.leaving.debugOn === undefined) return;
      holder.leaving = { debugOn: undefined };
      publish(holder, { kind: "leaving" });
      return;
    }
    if (holder.frameEnding) return;
    // A Debug on pressed in another lifetime than this tenure's grants nothing (95473 on #6097).
    if (debugOn !== undefined && debugOn.epoch !== holder.epoch) return;
    if (holder.state !== "playing" || holder.mounted === null) return left(holder, debugOn);
    holder.leaving = { debugOn };
    holder.state = "saving";
    publish(holder, { kind: debugOn === undefined ? "leaving" : "opening" });
    void holder.mounted.leave().then(() => {
      if (isCurrent(holder)) left(holder, holder.leaving?.debugOn);
    });
  }

  /** Ends the tenure of a room the player left, its last keep made: the hallway, or Debug on's copy (`leave`). */
  function left(holder: Tenure, debugOn: DebugOn | undefined): void {
    holder.finish({ kind: "hallway" });
    if (debugOn !== undefined) {
      // The Playroom's cut is read as its lifetime retires, behind the writes already in their transaction.
      const copy: Attempt = { ...debugOn, source: play.sourceCut().catch(() => null) };
      // A take of its own, which waits for the lock it gives back: a Back meanwhile waits for that too (above).
      const op = begin(newCheck());
      op.copy = copy;
      op.taking = holder.released;
      publish(op, { kind: "opening" });
      void holder.released.then(() => {
        if (isCurrent(op)) void check(null, copy);
      });
      return;
    }
    // The hallway's own check, as after a tenure that ended (`afterwards`).
    const op = begin(newCheck());
    op.idle = true;
    publish(op, { kind: "hallway" }, (chosen) => void check(chosen ?? null));
  }

  /**
   * An import into the Tease this tab plays ended its frame's epoch. With the `choice` it left (a session import's
   * Continue at its receipt), the Playroom opens anew under a new claim; with none (saved data imported, or an epoch
   * ended without a receipt here), the tenure ends and the hallway reads afresh. Not where the frame is ending. Returns
   * the tenure's end, settled once it ended, a new frame mounted or not; `null` without a tenure.
   */
  function replace(choice: Choice | null): Promise<void> | null {
    const holder = current;
    if (holder.kind !== "tenure" || !isCurrent(holder)) return null;
    const ended = holder.outcome.then(() => {});
    if (holder.mounted === null || holder.frameEnding) return ended;
    if (choice === null) {
      holder.finish({ kind: "hallway" });
      return ended;
    }
    const mounted = holder.mounted;
    holder.mounted = null;
    holder.claim = null;
    holder.state = "opening";
    holder.choice = choice;
    publish(holder, { kind: "opening" });
    // Its writes under way are of the epoch the import ended: the new frame claims anew, past them.
    void mounted.remove();
    void mountIn(holder);
    return ended;
  }

  void check();
  return { act: (choice) => action?.(choice), leave, replace };
}
