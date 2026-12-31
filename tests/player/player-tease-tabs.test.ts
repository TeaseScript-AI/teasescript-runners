import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { Entry, RoomPrepared } from "../../player/persistence/player-data/contract.js";
import type { Cut, Room } from "../../player/persistence/player-data/database.js";
import {
  type Choice,
  type Play,
  teaseTabs,
  type View,
} from "../../player/vue/src/parent/ownership.js";
import { cardOf } from "../../player/vue/src/parent/tab-message.js";
import { TabLocks } from "../helpers/player/tab-locks.js";

/*
 * The tabs of one Tease (docs/DATA-AND-API.md, "The parent's port"): only a tab's current operation changes its card
 * or acts, and late results of an ended one change nothing; a tab that holds the Tease keeps it while it answers (owner,
 * 87360 on #5456). Each tab runs `teaseTabs` over one lock manager of `TabLocks`, one client a tab, and its own
 * `BroadcastChannel`.
 */

const NAME = 'teasescript-tease:["local","tabs"]';
/** What the running test opened (tabs, channels), closed after it whatever its outcome. */
const opened = new Set<() => void>();

/**
 * A tab's Playroom as a test drives it: claims and frames counted, the kept revision `kept`, each frame answering its
 * welcome at once with `prepared` (`null`: never), its events kept, its begins counted; each removal settled as
 * `removals` says (by default at once).
 */
function play(claims: (() => Promise<number>)[] = [], shared = true) {
  let epochs = 0;
  interface Frame {
    epoch: number;
    room: Room;
    entry: Entry;
    kept: number;
    removed: boolean;
    begins: number;
  }
  const frames: Frame[] = [];
  // Each frame's events, by its index in `frames`.
  const events: Parameters<Play["mount"]>[3][] = [];
  /** When the next removals' writes under way end, then at once. */
  const removals: (() => Promise<void>)[] = [];
  /** When the next left rooms' last keeps end, then at once. */
  const leaves: (() => Promise<void>)[] = [];
  const prepared: { value: RoomPrepared | null } = { value: "ready" };
  const record = {
    claims: 0,
    frames,
    events,
    removals,
    leaves,
    kept: 0,
    /** The Playroom's saved revision; `continues`, whether its selected save continues (the hallway's rule). */
    saved: 0,
    continues: true,
    /** The Debug room's cut, which each copy into it moves on by one. */
    debugKept: 0,
    debugSaved: 0,
    /** Each copy committed into the Debug room: its epoch and the Playroom's cut it copied (`null`: saved data alone). */
    copies: new Array<{ epoch: number; source: Cut | null }>(),
    /** Each read of the Playroom's cut for a copy: which client held the play lock as it began. */
    sourceReads: new Array<string | undefined>(),
    /** Who holds the play lock (the test's lock manager), which a read of the source records. */
    holder: (): string | undefined => undefined,
    /** Whether the next copy fails in storage. */
    failCopy: false,
    /** The most frames live at once. */
    mostLive: 0,
    /** Each choice whose session its room refused, as the page was told. */
    refused: new Array<Choice>(),
    get prepared() {
      return prepared.value;
    },
    set prepared(value) {
      prepared.value = value;
    },
  };
  const playing: Play = {
    shared,
    claim() {
      record.claims += 1;
      return claims.shift()?.() ?? Promise.resolve((epochs += 1));
    },
    keptRevision: async (room) => (room === "debug" ? record.debugKept : record.kept),
    refused: (choice) => void record.refused.push(choice),
    sourceCut() {
      // Read as it begins, as the database's read transaction is ordered then.
      record.sourceReads.push(record.holder());
      const cut = record.continues ? { kept: record.kept, saved: record.saved } : null;
      return Promise.resolve(cut);
    },
    async copyToDebug(epoch, copy) {
      if (record.failCopy) {
        record.failCopy = false;
        throw new Error("The storage failed.");
      }
      // A copy of the saved data alone keeps no session, as `copyInto` does.
      if (copy === null) {
        record.copies.push({ epoch, source: null });
        return record.debugKept;
      }
      // As `copyInto`: only while current, with both rooms at their cuts.
      const { source, destination } = copy;
      if (
        !copy.current() ||
        source.kept !== record.kept ||
        source.saved !== record.saved ||
        destination.kept !== record.debugKept ||
        destination.saved !== record.debugSaved
      )
        return null;
      record.copies.push({ epoch, source });
      record.debugSaved += 1;
      return (record.debugKept += 1);
    },
    mount(epoch, { entry, kept, room = "normal" }, _live, heard) {
      const frame: Frame = { epoch, room, entry, kept, removed: false, begins: 0 };
      record.frames.push(frame);
      record.mostLive = Math.max(
        record.mostLive,
        record.frames.filter((each) => !each.removed).length,
      );
      record.events.push(heard);
      const answer = record.prepared;
      if (answer !== null) setTimeout(() => heard.prepared(answer), 0);
      const handle = {
        begin: () => void frame.begins++,
        leave: () => record.leaves.shift()?.() ?? Promise.resolve(),
        remove() {
          frame.removed = true;
          return removals.shift()?.() ?? Promise.resolve();
        },
      } satisfies ReturnType<Play["mount"]>;
      return handle;
    },
  };
  return { playing, record, live: () => record.frames.filter((frame) => !frame.removed) };
}

/**
 * One tab of the Tease: its views in order, its card's action, and its close. Its player presses `enters` in the hallway
 * at once each time it shows, unless it is `null`.
 */
function tab(locks: TabLocks, client: string, playroom = play(), enters: Entry | null = "start") {
  const views: View[] = [];
  const channel = new BroadcastChannel(NAME);
  let closed = false;
  let refusedPost: string | null = null;
  let wake: () => void = () => {};
  const shown = (view: View) => {
    views.push(view);
    if (view.kind === "hallway" && enters !== null)
      queueMicrotask(() => tabs.act({ entry: enters, kept: playroom.record.kept }));
  };
  playroom.record.holder = () => locks.holder(NAME);
  const tabs = teaseTabs(NAME, playroom.playing, shown, {
    locks: locks.client(client),
    // A closed tab's code runs no further: what it would still post goes nowhere. A post can be refused once.
    channel: {
      postMessage(message) {
        const kind =
          typeof message === "object" && message !== null && "kind" in message
            ? message.kind
            : null;
        if (kind === refusedPost) {
          refusedPost = null;
          throw new DOMException("The post was refused.", "DataCloneError");
        }
        return closed || channel.postMessage(message);
      },
      addEventListener: (type, listener) => channel.addEventListener(type, listener),
    },
    onWake: (listener) => (wake = listener),
  });
  const close = () => {
    if (closed) return;
    closed = true;
    channel.close();
    locks.close(client);
  };
  opened.add(close);
  return {
    ...playroom,
    views,
    /** Refuses the tab's next post of a message of `kind`. */
    refusePost: (kind: string) => void (refusedPost = kind),
    view: () => views.at(-1)?.kind,
    /** The card's button; in the hallway, the press of `entry`, offered at the kept revision `kept` (what is kept now). */
    act: (entry?: Entry, kept: number = playroom.record.kept) =>
      tabs.act(entry === undefined ? undefined : { entry, kept }),
    /** A card's Try again that returns to the hallway. */
    toHallway: () => tabs.act(null),
    /** Exit or Back from the room. */
    leave: () => tabs.leave(),
    /**
     * Debug on in the Playroom's lifetime of `epoch` (the last frame's), granted to replace the Debug room's cut
     * `destination` (what it keeps now).
     */
    debugOn: (
      destination: Cut = { kept: playroom.record.debugKept, saved: playroom.record.debugSaved },
      epoch: number = playroom.record.frames.at(-1)?.epoch ?? 0,
    ) => tabs.leave({ destination, epoch }),
    /** An import replaced what the tab plays (`replace`): a session import's Continue at what is kept now, or none. */
    replace: (continues = true) =>
      tabs.replace(continues ? { entry: "continue", kept: playroom.record.kept } : null),
    /** The tab shown again. */
    wake: () => wake(),
    /** The shown card's button, where it has one. */
    button: () => {
      const last = views.at(-1);
      return last === undefined ? undefined : cardOf(last)?.action;
    },
    close,
  };
}

/**
 * Virtual time for one test: timers and `Date` move only as `until`, `settle` and `elapse` move them, 5 ms at a time
 * with a turn of the event loop between, so that the test sets which deadline or lock event comes first.
 */
function clock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  t.after(() => {
    for (const close of opened) close();
    opened.clear();
  });
  const step = async () => {
    t.mock.timers.tick(5);
    await new Promise((resolve) => setImmediate(resolve));
  };
  const until = async (condition: () => boolean, message: string, ms = 20_000) => {
    for (let spent = 0; !condition(); spent += 5) {
      if (spent > ms) assert.fail(`Timed out: ${message}`);
      await step();
    }
  };
  return {
    until,
    /** `promise`, once it settled while time moves. */
    async settle(promise: Promise<unknown>, message: string) {
      let settled = false;
      void promise.then(() => (settled = true));
      await until(() => settled, message);
    },
    async elapse(ms: number) {
      for (let spent = 0; spent < ms; spent += 5) await step();
    },
  };
}
type Clock = ReturnType<typeof clock>;

/** A plays the Tease, and B shows it is open there. */
async function playingAndAsked(time: Clock, locks: TabLocks, a = tab(locks, "A")) {
  await time.until(() => a.view() === "playing", "A plays");
  const b = tab(locks, "B");
  await time.until(() => b.view() === "elsewhere", "B shows A");
  return { a, b };
}

/** The messages on the Tease's channel from now on, as another tab of it hears them. */
function overheard() {
  const heard: Record<string, unknown>[] = [];
  const channel = new BroadcastChannel(NAME);
  opened.add(() => channel.close());
  channel.addEventListener("message", (event) => heard.push(event.data));
  return { heard, post: (message: unknown) => channel.postMessage(message) };
}

test("a second tab of a Tease whose first tab answers mounts no Playroom and offers nothing, its data in page memory too (#5809); the first plays on, and the second plays once the first closes", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const a = tab(locks, "A");
  await time.until(() => a.view() === "playing", "A plays");
  const b = tab(locks, "B", play([], false));
  await time.until(() => b.view() === "elsewhere", "B shows A");
  assert.equal(b.button(), undefined);
  await time.elapse(10_000);
  assert.equal(a.view(), "playing");
  assert.equal(b.view(), "elsewhere");
  assert.equal(a.live().length, 1);
  assert.equal(b.record.claims + b.record.frames.length, 0);
  b.wake();
  await time.until(() => b.view() === "elsewhere", "B shown again shows A again");
  a.close();
  await time.until(() => b.view() === "playing", "B plays once A closed");
  assert.equal(b.live().length, 1);
});

test("the messages of a move from an older build change nothing in the tab that plays: it answers none of them and plays on, one frame, one claim", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const tabs = overheard();
  const { a } = await playingAndAsked(time, locks);
  const answered = () => tabs.heard.find((message) => message["kind"] === "answer");
  await time.until(() => answered() !== undefined, "A's answer to B is heard");
  const answer = answered();
  if (answer === undefined) assert.fail("A answered B's question.");
  // An older build's tab reads `shared` to offer a move: false, so that it offers none.
  assert.equal(answer["shared"], false);
  const tenure = answer["tenure"];
  const before = tabs.heard.length;
  tabs.post({ kind: "move", tenure, attempt: "an-older-builds-move" });
  await time.elapse(10_000);
  assert.deepEqual(tabs.heard.slice(before), []);
  assert.equal(a.view(), "playing");
  assert.deepEqual(
    a.record.frames.map(({ removed }) => removed),
    [false],
  );
  assert.equal(a.record.claims, 1);
});

test("a first tab whose frame is ending keeps the Tease until its last writes settled: the second tab shows it open there, then plays", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const a = tab(locks, "A");
  await time.until(() => a.view() === "playing", "A plays");
  a.record.events[0]!.retiring();
  assert.equal(a.view(), "ending");
  const b = tab(locks, "B");
  await time.until(() => b.view() === "elsewhere", "B shows A");
  a.record.events[0]!.lost();
  await time.until(() => b.view() === "playing", "B plays once A's tenure ended");
  assert.equal(a.view(), "closed");
});

test("a first tab that holds the Tease and does not answer leaves the second on its card with Try again, which asks again", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const a = tab(locks, "A");
  await time.until(() => a.view() === "playing", "A plays");
  // A hangs: it holds its locks, and its posts go nowhere.
  a.refusePost("answer");
  const b = tab(locks, "B");
  await time.until(() => b.view() === "silent", "B shows A does not answer");
  assert.equal(b.button(), "Try again");
  b.act();
  await time.until(() => b.view() === "elsewhere", "B asks again, and A answers now");
  assert.equal(a.view(), "playing");
});

test("an import's replacement whose claim is refused ends the tenure before a frame mounts: the end the replacement returned settles on the failed card, whose Try again continues what the import left", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const a = tab(
    locks,
    "A",
    play([() => Promise.resolve(1), () => Promise.reject(new Error("quota"))]),
  );
  await time.until(() => a.view() === "playing", "A plays");
  const ended = a.replace();
  if (ended === null) assert.fail("A has a tenure to replace.");
  await time.settle(ended, "the tenure ended");
  assert.equal(a.view(), "failed");
  assert.equal(a.live().length, 0);
  a.act();
  await time.until(() => a.view() === "playing", "Try again plays");
  assert.deepEqual(
    a.record.frames.map(({ entry }) => entry),
    ["start", "continue"],
  );
  a.close();
});

test("a check's late look changes nothing once its tab plays: no card over the frame", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const { a, b } = await playingAndAsked(time, locks);
  // B is shown again: its new check's look is held while A closes. The earlier check's watch, which would take play
  // once A's lock goes, ends with that check; the new check plays only after its own look.
  const look = locks.holdQuery("B");
  b.wake();
  await time.settle(look.reached, "B looks");
  a.close();
  await time.elapse(200);
  look.release();
  await time.until(() => b.view() === "playing", "B plays");
  await time.elapse(2_500);
  assert.equal(b.view(), "playing");
  assert.equal(b.live().length, 1);
  b.close();
});

/** The three requests of a take: its companion lock, the transition and the play lock. */
const TAKES = [
  {
    kind: "a companion lock",
    matches: (name: string, options: LockOptions) => name.includes(" holder ") && !options.signal,
  },
  { kind: "a transition", matches: (name: string) => name.endsWith(" transition") },
  { kind: "the play lock", matches: (name: string) => name === NAME },
] as const;

/*
 * Each kind of browser operation the tabs await, refused once: the operation settles its
 * current phase, and the player ends playing, on a card with an action, or on the card of a tab that answers while B still
 * waits for it. A refusal starts nothing by itself: where B plays in the end, an event after it (A's lock going) started
 * that.
 */
const refusals: readonly {
  readonly kind: string;
  readonly run: (time: Clock, locks: TabLocks) => Promise<void>;
}[] = [
  ...TAKES.map(({ kind, matches }) => ({
    kind: `${kind}, as B's hallway press takes the Tease A let go`,
    async run(time: Clock, locks: TabLocks) {
      const a = tab(locks, "A");
      await time.until(() => a.view() === "playing", "A plays");
      locks.refuseRequest("B", matches);
      const b = tab(locks, "B");
      await time.until(() => b.view() === "elsewhere", "B shows A");
      a.close();
      // B looks only while A plays: its first take is its press in the hallway, which the browser refuses.
      await time.until(() => b.view() === "failed", "B's press is refused");
      assert.equal(b.button(), "Try again");
      b.act();
      await time.until(() => b.view() === "playing", "B plays on Try again");
    },
  })),
  {
    kind: "B's wait for A's companion, whose card then asks again on a press",
    async run(time, locks) {
      const a = tab(locks, "A");
      await time.until(() => a.view() === "playing", "A plays");
      locks.refuseRequest("B", (name, options) => name.includes(" holder ") && !!options.signal);
      const b = tab(locks, "B");
      await time.until(() => b.button() === "Try again", "B shows A, with Try again");
      assert.equal(b.view(), "elsewhere");
      // While A answers, the press takes nothing: B shows A again and now waits for it.
      const pressed = b.views.length;
      b.act();
      await time.until(
        () => b.views.length > pressed && b.view() === "elsewhere" && b.button() === undefined,
        "B asks again and waits for A",
      );
      assert.equal(a.view(), "playing");
      assert.equal(b.live().length, 0);
      a.close();
      await time.until(() => b.view() === "playing", "B plays once A closed");
    },
  },
];

for (const { kind, run } of refusals)
  test(`a refused ${kind} ends playing or on a card with an action`, async (t) => {
    await run(clock(t), new TabLocks());
  });

for (const { kind, matches } of TAKES)
  test(`${kind} the browser refuses every time leaves a lone tab on Try again, and is not asked again by itself`, async (t) => {
    const time = clock(t);
    const locks = new TabLocks();
    const refusal = locks.refuseRequest("A", matches, true);
    const a = tab(locks, "A");
    await time.until(() => a.view() === "failed", "A shows it couldn't open");
    await time.elapse(10_000);
    assert.equal(a.view(), "failed");
    assert.equal(a.button(), "Try again");
    assert.equal(refusal.refused(), 1);
    assert.equal(a.live().length, 0);
  });

// The case of #6014 began with a move, which a second tab can no longer start.
test("an import that commits in the playing tab while a second tab shows it opens the first tab anew, continuing what the import left, and gives the second nothing (#6014)", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const { a, b } = await playingAndAsked(time, locks, tab(locks, "A", play(), "restart"));
  const ended = a.replace();
  assert.notEqual(ended, null);
  await time.until(() => a.view() === "playing" && a.record.claims === 2, "A plays anew");
  // The replaced frame's last callbacks count no more.
  a.record.events[0]!.retiring();
  a.record.events[0]!.lost();
  await time.elapse(10_000);
  assert.equal(a.view(), "playing");
  assert.deepEqual(
    a.live().map(({ epoch }) => epoch),
    [2],
  );
  assert.deepEqual(
    a.record.frames.map(({ entry }) => entry),
    ["restart", "continue"],
  );
  assert.equal(b.view(), "elsewhere");
  assert.equal(b.button(), undefined);
  assert.equal(b.record.claims + b.record.frames.length, 0);
});

/*
 * #5853: the player leaves a room for the hallway by Exit or Back, at once, as closing the browser would (92775): the
 * room is asked one last keep, and the Tease goes once the room's writes under way ended (92797 on #6099).
 */
test("Exit shows the hallway at once and removes the room once its last keep ended; the Tease goes once the room's writes under way ended, and a second tab that waited then shows the hallway, playing nothing; a second Exit changes nothing", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const a = tab(locks, "A", play(), null);
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  assert.equal(a.live().length, 0);
  a.act("continue");
  await time.until(() => a.view() === "playing", "A plays");
  assert.equal(a.record.frames[0]!.entry, "continue");
  const b = tab(locks, "B", play(), null);
  await time.until(() => b.view() === "elsewhere", "B shows A");
  let settle = () => {};
  a.record.removals.push(() => new Promise((resolve) => (settle = resolve)));
  let kept = () => {};
  a.record.leaves.push(() => new Promise((resolve) => (kept = resolve)));
  a.leave();
  // The room's last keep: the hallway's choices wait, and the room neither goes nor ends the tenure by itself.
  assert.equal(a.view(), "leaving");
  a.record.events[0]!.retiring();
  a.record.events[0]!.lost();
  a.leave();
  await time.elapse(200);
  assert.deepEqual([a.view(), a.live().length], ["leaving", 1]);
  kept();
  await time.until(() => a.view() === "hallway", "the last keep ended");
  assert.equal(a.live().length, 0);
  a.leave();
  await time.elapse(200);
  assert.equal(locks.holder(NAME), "A");
  assert.equal(b.view(), "elsewhere");
  settle();
  await time.until(() => locks.holder(NAME) === undefined, "A's lock went");
  await time.until(() => b.view() === "hallway", "B shows the hallway");
  assert.equal(b.record.claims + b.record.frames.length, 0);
  assert.equal(a.view(), "hallway");
});

test("Back while the press still takes the Tease cancels it: once the lock comes it is given back, no room mounts, and the hallway shows", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const a = tab(locks, "A", play(), null);
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  const grant = locks.holdGrant("A", NAME);
  a.act("start");
  await time.settle(grant.reached, "the play lock is A's, its callback held");
  a.leave();
  grant.release();
  await time.elapse(200);
  assert.equal(a.view(), "hallway");
  assert.equal(a.record.frames.length, 0);
  const b = tab(locks, "B", play(), null);
  await time.until(() => b.view() === "hallway", "B finds the Tease free");
});

test("a room is shown and begins only at its ready; Back before it is a cancellation: the room goes and the hallway shows", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const room = play();
  room.record.prepared = null;
  const a = tab(locks, "A", room, null);
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  a.act("continue");
  await time.until(() => a.record.frames.length === 1, "the room mounts");
  await time.elapse(200);
  assert.equal(a.view(), "opening");
  assert.equal(a.record.frames[0]!.begins, 0);
  a.leave();
  assert.equal(a.view(), "hallway");
  assert.equal(a.live().length, 0);
});

test("a room that answers changed or refused goes without beginning, and the tab shows the hallway; only of a refused one is the page told which choice it was", async (t) => {
  const time = clock(t);
  for (const outcome of ["changed", "refused"] as const) {
    const room = play();
    room.record.prepared = outcome;
    const a = tab(new TabLocks(), "A", room, null);
    await time.until(() => a.view() === "hallway", "A shows the hallway");
    a.act("continue");
    await time.until(
      () => a.record.frames.length === 1 && a.live().length === 0 && a.view() === "hallway",
      "A shows the hallway",
    );
    const { begins, entry, kept } = a.record.frames[0]!;
    assert.equal(begins, 0);
    assert.deepEqual(
      a.record.refused.map((choice) => [choice.entry, choice.kept]),
      outcome === "refused" ? [[entry, kept]] : [],
    );
  }
});

test("a room that answers failed goes without beginning; Try again repeats the player's choice; after a room closed as it played, it shows the hallway and repeats no Restart", async (t) => {
  const time = clock(t);
  const locks = new TabLocks();
  const room = play();
  room.record.prepared = "failed";
  const a = tab(locks, "A", room, null);
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  a.act("restart");
  await time.until(() => a.view() === "failed", "the room did not open");
  assert.equal(a.live().length, 0);
  assert.equal(a.record.frames[0]!.begins, 0);
  room.record.prepared = "ready";
  a.act();
  await time.until(() => a.view() === "playing", "Try again plays");
  assert.deepEqual(
    a.record.frames.map(({ entry }) => entry),
    ["restart", "restart"],
  );
  assert.equal(a.record.frames[1]!.begins, 1);
  a.record.events[1]!.retiring();
  a.record.events[1]!.lost();
  await time.until(() => a.view() === "closed", "the room closed as it played");
  a.act();
  await time.until(() => a.view() === "hallway", "Try again shows the hallway");
  assert.equal(a.record.frames.length, 2);
});

/*
 * A choice is bound to the selection it was offered for (85146 on #5853, entry 1; 91351 clause 2). Its rows, each way it
 * could run again crossed with each choice and selection, are played as evidence (91398 on #6099); these are the cases
 * that each fail alone.
 */
async function offeredAt1(t: TestContext) {
  const time = clock(t);
  const room = play();
  room.record.kept = 1;
  const locks = new TabLocks();
  const a = tab(locks, "A", room, null);
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  return { time, room, a, locks };
}
const mounted = (a: { readonly record: ReturnType<typeof play>["record"] }) =>
  a.record.frames.map(({ entry, kept }) => `${entry}@${kept}`);

test("Try again after the room did not open repeats the same choice at its revision", async (t) => {
  const { time, room, a } = await offeredAt1(t);
  room.record.prepared = "failed";
  a.act("restart", 1);
  await time.until(() => a.view() === "failed", "the room did not open");
  room.record.prepared = "ready";
  a.act();
  await time.until(() => a.view() === "playing", "A plays");
  assert.deepEqual(mounted(a), ["restart@1", "restart@1"]);
});

test("Try again once another tab moved the selection opens no room: the hallway reads what is kept now (90632 on #6099)", async (t) => {
  const { time, room, a } = await offeredAt1(t);
  room.record.prepared = "failed";
  a.act("restart", 1);
  await time.until(() => a.view() === "failed", "the room did not open");
  room.record.kept = 2;
  room.record.prepared = "ready";
  a.act();
  await time.until(() => a.view() === "hallway", "the hallway shows");
  assert.deepEqual(mounted(a), ["restart@1"]);
});

test("Try again to the hallway after the room did not open, as on a build published since, repeats no choice (91624 on #6099)", async (t) => {
  const { time, room, a } = await offeredAt1(t);
  room.record.prepared = "failed";
  a.act("restart", 1);
  await time.until(() => a.view() === "failed", "the room did not open");
  room.record.prepared = "ready";
  a.toHallway();
  await time.until(() => a.view() === "hallway", "the hallway shows");
  assert.deepEqual(mounted(a), ["restart@1"]);
});

test("an import's replacement continues at the session import's receipt; a saved-data import's opens none, and the hallway shows (91351 on #5853, clause 4)", async (t) => {
  const { time, room, a } = await offeredAt1(t);
  a.act("restart", 1);
  await time.until(() => a.view() === "playing", "A plays");
  room.record.kept = 3;
  void a.replace();
  await time.until(
    () => a.record.frames.length === 2 && a.view() === "playing",
    "the replacement plays",
  );
  assert.deepEqual(mounted(a), ["restart@1", "continue@3"]);
  room.record.kept = 4;
  void a.replace(false);
  await time.until(() => a.view() === "hallway", "the hallway shows");
  assert.deepEqual(mounted(a), ["restart@1", "continue@3"]);
  assert.equal(a.live().length, 0);
});

test("a press another tab's play kept waiting is not repeated once that tab lets go: the hallway shows", async (t) => {
  const { time, room, a, locks } = await offeredAt1(t);
  const b = tab(locks, "B", play(), null);
  await time.until(() => b.view() === "hallway", "B shows the hallway");
  b.act("continue");
  await time.until(() => b.view() === "playing", "B plays");
  a.act("continue", 1);
  await time.until(() => a.view() === "elsewhere", "A waits for B");
  room.record.kept = 2;
  b.leave();
  await time.until(() => locks.holder(NAME) === undefined, "B's lock went");
  a.wake();
  await time.until(() => a.view() === "hallway", "the hallway shows");
  assert.deepEqual(mounted(a), []);
});

/*
 * #6097: the Playroom and the Debug room under the Tease's one lock and epoch. Debug on leaves as Back does, then takes
 * the Tease once for the copy (95473 on #6097; cases A1-A7 of 95296 and D1-D14 of design round 1, answers first).
 */

/** Tab A plays the Playroom (Continue) and keeps it at kept revision `kept`. */
async function playing(t: TestContext, room = play(), kept = 4) {
  const time = clock(t);
  const locks = new TabLocks();
  const a = tab(locks, "A", room, null);
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  a.act("continue");
  await time.until(() => a.view() === "playing", "A plays the Playroom");
  a.record.kept = kept;
  return { time, locks, a };
}

test("Debug on leaves as Back does and reads the Playroom's cut once the last keep ended; it claims and copies under the next epoch only once the room's writes under way ended, however long they take, and continues in the Debug room, one frame at a time and the hallway not shown between; Exit and the Playroom's Continue lead back (A1, A2, A3, A7)", async (t) => {
  const { time, locks, a } = await playing(t);
  let settle = () => {};
  a.record.removals.push(() => new Promise((resolve) => (settle = resolve)));
  const shownBefore = a.views.length;
  a.debugOn();
  assert.equal(a.view(), "opening");
  await time.until(() => a.live().length === 0, "the room goes once its last keep ended");
  assert.deepEqual(a.record.sourceReads, ["A"]);
  await time.elapse(60_000);
  assert.equal(a.view(), "opening");
  assert.equal(locks.holder(NAME), "A");
  assert.deepEqual([a.record.claims, a.record.copies.length], [1, 0]);
  settle();
  await time.until(
    () => a.view() === "playing" && a.record.frames.length === 2,
    "A plays the Debug room",
  );
  const debugRoom = a.record.frames[1]!;
  assert.deepEqual(
    { room: debugRoom.room, entry: debugRoom.entry, kept: debugRoom.kept, epoch: debugRoom.epoch },
    { room: "debug", entry: "continue", kept: 1, epoch: 2 },
  );
  assert.deepEqual(a.record.copies, [{ epoch: 2, source: { kept: 4, saved: 0 } }]);
  assert.ok(!a.views.slice(shownBefore).some((view) => view.kind === "hallway"));
  assert.equal(a.record.mostLive, 1);
  a.leave();
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  a.act("continue");
  await time.until(() => a.record.frames.length === 3, "A plays the Playroom again");
  const back = a.record.frames[2]!;
  assert.deepEqual({ room: back.room, kept: back.kept }, { room: "normal", kept: 4 });
});

test("Debug on where another client took the Tease once this tab let it go takes once: a card for it, then the hallway once it is free or the tab wakes, and nothing claimed or copied", async (t) => {
  const { time, locks, a } = await playing(t);
  let settle = () => {};
  a.record.removals.push(() => new Promise((resolve) => (settle = resolve)));
  a.debugOn();
  await time.until(() => a.live().length === 0, "the room goes");
  // Another client's request, queued while A still holds the lock, is granted when A gives it back.
  let free = () => {};
  const other = locks
    .client("C")
    .request(NAME, () => new Promise<void>((resolve) => (free = resolve)));
  settle();
  await time.until(() => locks.holder(NAME) === "C", "C holds the Tease");
  await time.until(() => cardOf(a.views.at(-1)!) !== null, "A shows a card");
  a.wake();
  await time.elapse(200);
  free();
  await other;
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  await time.elapse(200);
  assert.deepEqual([a.record.claims, a.record.copies.length, a.record.frames.length], [1, 0, 1]);
});

test("Debug on whose take another client let go of while this tab looked does not take again: the hallway, nothing copied", async (t) => {
  const { time, locks, a } = await playing(t);
  let settle = () => {};
  a.record.removals.push(() => new Promise((resolve) => (settle = resolve)));
  a.debugOn();
  await time.until(() => a.live().length === 0, "the room goes");
  const from = a.views.length;
  // C holds the lock at A's take, with a companion of its own; it answers nothing and lets both go while A waits.
  let free = () => {};
  const gone = new Promise<void>((resolve) => (free = resolve));
  const c = locks.client("C");
  const other = c.request(`${NAME} holder c memory`, () => c.request(NAME, () => gone));
  settle();
  await time.until(
    () => a.views.slice(from).some((view) => view.kind === "checking"),
    "A's take was not granted",
  );
  free();
  await time.settle(other, "C took the Tease and let it go");
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  await time.elapse(200);
  assert.deepEqual(
    a.views.slice(from).map((view) => view.kind),
    ["checking", "hallway"],
  );
  assert.deepEqual([a.record.claims, a.record.copies.length, a.record.frames.length], [1, 0, 1]);
});

test("Debug on whose claim is not the next epoch after the Playroom's, as another tab played between, copies nothing: the hallway", async (t) => {
  const room = play([() => Promise.resolve(1), () => Promise.resolve(3)]);
  const { time, a } = await playing(t, room);
  a.debugOn(undefined, 1);
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  assert.deepEqual([a.record.claims, a.record.copies.length, a.record.frames.length], [2, 0, 1]);
});

test("Debug on where the Debug room's cut moved since the question, or the Playroom keeps nothing that continues, copies nothing: the hallway", async (t) => {
  const { time, a } = await playing(t);
  const consented = { kept: a.record.debugKept, saved: a.record.debugSaved };
  // Another tab kept a Debug session meanwhile.
  a.record.debugKept += 1;
  a.debugOn(consented);
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  assert.deepEqual(a.record.copies, []);
  a.act("continue");
  await time.until(() => a.view() === "playing", "A plays the Playroom again");
  a.record.continues = false;
  a.debugOn();
  await time.until(() => a.view() === "hallway", "A shows the hallway again");
  assert.deepEqual(a.record.copies, []);
  assert.equal(a.record.frames.filter((frame) => frame.room === "debug").length, 0);
});

test("Debug on whose copy fails in storage shows the card, whose Try again reads the hallway and copies nothing; a Debug room that fails to open after its copy continues there on Try again", async (t) => {
  const { time, a } = await playing(t);
  a.record.failCopy = true;
  a.debugOn();
  await time.until(() => a.view() === "failed", "A shows the card");
  a.act();
  await time.until(() => a.view() === "hallway", "Try again reads the hallway");
  assert.deepEqual([a.record.claims, a.record.copies.length], [2, 0]);
  a.act("continue");
  await time.until(() => a.view() === "playing", "A plays the Playroom again");
  a.record.prepared = "failed";
  a.debugOn();
  await time.until(() => a.view() === "failed", "the Debug room did not open");
  assert.equal(a.record.copies.length, 1);
  a.record.prepared = "ready";
  a.act();
  await time.until(() => a.view() === "playing", "Try again continues the Debug room");
  const last = a.record.frames.at(-1)!;
  assert.deepEqual(
    { room: last.room, entry: last.entry, kept: last.kept },
    { room: "debug", entry: "continue", kept: 1 },
  );
  assert.equal(a.record.copies.length, 1);
});

test("Back while Debug on waits for the room's last keep or for the lock it gave back cancels the copy, and a Debug on of another lifetime grants nothing", async (t) => {
  const { time, a } = await playing(t);
  a.debugOn(undefined, 99);
  await time.elapse(200);
  assert.deepEqual([a.view(), a.live().length], ["playing", 1]);
  let settle = () => {};
  a.record.leaves.push(() => new Promise((resolve) => (settle = resolve)));
  a.debugOn();
  a.leave();
  assert.equal(a.view(), "leaving");
  settle();
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  await time.elapse(200);
  assert.deepEqual([a.record.claims, a.record.copies.length, a.record.frames.length], [1, 0, 1]);
  a.act("continue");
  await time.until(() => a.view() === "playing", "A plays the Playroom again");
  a.record.removals.push(() => new Promise((resolve) => (settle = resolve)));
  a.debugOn();
  await time.until(() => a.live().length === 0, "the room goes");
  a.leave();
  settle();
  await time.until(() => a.view() === "hallway", "A shows the hallway");
  await time.elapse(200);
  assert.equal(a.view(), "hallway");
  assert.deepEqual([a.record.claims, a.record.copies.length, a.record.frames.length], [2, 0, 2]);
});
