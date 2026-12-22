import type { RuntimeForegroundActionSnapshot } from "../../../src/runtime/actions/model.js";
import type {
  RuntimeMediaCueSnapshot,
  RuntimeMediaRepeatSnapshot,
  RuntimeMediaState,
} from "../../../src/runtime/background/media.js";

// The due step's test family (plan 2 of #4448 and #4464, "The test family"): generated tables over closed axes, each
// cell with its expected values from an oracle written from V30 §§20–22, 27–28, `docs/runtime/TIME-AND-MEDIA.md` and
// the design reports' sample rule. Three of its timeline rules were corrected after a first run (named where they are),
// and the held rows' order is round 1's public runs'. Media load at 10,000 ms, as the play reports them.

const LOADED_MS = 10_000;

/** A program the play runs under the due clock, and what it must give. */
export interface DueCell {
  readonly table: string;
  readonly key: readonly string[];
  readonly source: string;
  readonly persistent?: true;
  readonly presses?: "shown";
  readonly end?: { readonly answers: number; readonly sceneTimeMs: number };
  /** The time of each due observation, in order. */
  readonly samples: readonly number[];
  readonly unresolved: number;
  /** The says of `watch` in order, or `undefined` where the order is the runtime's alone. */
  readonly watch: readonly string[];
  readonly says: readonly string[] | undefined;
  /** Whether the says before the last may come in any order: blocks due at one time, which the runtime orders. */
  readonly tie?: true;
  /** How the play ends and how many answers it counted, when the cell decides it. */
  readonly ended?: readonly [string, number];
}

/** A cell of a table's product that no program reaches, with the reason. */
export interface ImpossibleCell {
  readonly table: string;
  readonly key: readonly string[];
  readonly reason: string;
}

export interface DueTable {
  readonly name: string;
  readonly axes: readonly (readonly string[])[];
  readonly cells: readonly DueCell[];
  readonly impossible: readonly ImpossibleCell[];
}

const block = (text: string): string => `{\n  say "${text}", instant\n}`;

/** The next double above a non-negative `value`, written apart from the chooser's own. */
function successor(value: number): number {
  const doubles = new Float64Array([value]);
  const bits = new BigUint64Array(doubles.buffer);
  bits[0]! += 1n;
  return doubles[0]!;
}

// Table 1: a block's source against competing work and the ask's own timeout; a shown button's press is not a source.

type Source = "timer" | "interiorCue" | "startCue" | "finish" | "press";
type Competing =
  | "none"
  | "plainEarlier"
  | "plainEqual"
  | "plainLater"
  | "blockEarlier"
  | "blockEqual"
  | "blockLater";
type Cutoff = "none" | "before" | "equal" | "after";

/** Each source's program line and its block's time: a start cue's departure at the first time after 0. */
const SOURCES: Record<
  Exclude<Source, "press">,
  { readonly line: string; readonly atMs: number }
> = {
  timer: { line: `timer async 3000 ms ${block("src")}`, atMs: 3000 },
  interiorCue: { line: 'playAudio async "a.mp3" {\n  at 4 s ' + block("src") + "\n}", atMs: 4000 },
  startCue: {
    line: 'playAudio async "a.mp3" {\n  at 0 ms ' + block("src") + "\n}",
    atMs: Number.MIN_VALUE,
  },
  finish: { line: 'playAudio async "a.mp3" {\n  finish ' + block("src") + "\n}", atMs: LOADED_MS },
};
const COMPETING: Record<Competing, number | null> = {
  none: null,
  plainEarlier: -1000,
  plainEqual: 0,
  plainLater: 1000,
  blockEarlier: -1000,
  blockEqual: 0,
  blockLater: 1000,
};
const CUTOFFS: Record<Cutoff, number | null> = { none: null, before: -500, equal: 0, after: 500 };

function sourceTable(): DueTable {
  const cells: DueCell[] = [];
  const impossible: ImpossibleCell[] = [];
  const table = "block source";
  for (const source of keys<Source>({ timer: 0, interiorCue: 0, startCue: 0, finish: 0, press: 0 }))
    for (const competing of keys(COMPETING))
      for (const cutoff of keys(CUTOFFS)) {
        const key = [source, competing, cutoff];
        if (source === "press") {
          impossible.push({
            table,
            key,
            reason:
              "a shown button is pressed before the time choice (`#shownPress`); the held-time table's cells play it",
          });
          continue;
        }
        const { line, atMs } = SOURCES[source];
        const offset = COMPETING[competing];
        const cutOffset = CUTOFFS[cutoff];
        const otherMs = offset === null ? null : Math.round(atMs) + offset;
        const cutMs = cutOffset === null ? null : Math.round(atMs) + cutOffset;
        if (
          source === "startCue" &&
          ((otherMs !== null && otherMs <= 0) || (cutMs !== null && cutMs <= 0))
        ) {
          impossible.push({
            table,
            key,
            reason: "no time lies between the observed 0 and a start cue's first sample",
          });
          continue;
        }
        const blocks = competing.startsWith("block");
        const lines = [line];
        if (otherMs !== null)
          lines.push(`timer async ${otherMs} ms${blocks ? ` ${block("other")}` : ""}`);
        lines.push(
          cutMs === null ? 'let a = askText "?"' : `let e = showButton "Go", timeout: ${cutMs} ms`,
          'say "got", instant',
          "exit",
        );
        const candidates = [atMs, ...(blocks && otherMs !== null ? [otherMs] : [])].filter(
          (time) => cutMs === null || time < cutMs,
        );
        const sample = candidates.length === 0 ? null : Math.min(...candidates);
        const ran =
          sample === null
            ? []
            : [
                ...(atMs <= sample ? ["src"] : []),
                ...(blocks && otherMs! <= sample ? ["other"] : []),
              ];
        cells.push({
          table,
          key,
          source: lines.join("\n"),
          samples: sample === null ? [] : [sample],
          unresolved: 0,
          watch: ["src", "other", "got"],
          says: [...ran, "got"],
          ...(ran.length > 1 ? { tie: true as const } : {}),
        });
      }
  return {
    name: table,
    axes: [[...keys(SOURCES), "press"], keys(COMPETING), keys(CUTOFFS)],
    cells,
    impossible,
  };
}

// Table 2: a medium's cue kind and position, crossed with its cursor and its repeat kind.

type CueKind = RuntimeMediaCueSnapshot["kind"] | "compact";
type Position = "start" | "interior" | "end" | "outOfRange";
type Cursor =
  | "fresh"
  | "afterSeek"
  | "atWrap"
  | "resumed"
  | "pausedBefore"
  | "pausedAtReached"
  | "stopped"
  | "unloaded";
type Repeat = RuntimeMediaRepeatSnapshot["kind"];

/** Each position's cue point in the source: out of range lies past the end, or for `beforeEnd` before the start. */
const POINTS: Record<Position, number | null> = {
  start: 0,
  interior: 4000,
  end: LOADED_MS,
  outOfRange: null,
};
const CUE_HEADS: Record<CueKind, Record<Position, string | null>> = {
  at: { start: "at 0 ms", interior: "at 4 s", end: "at 10 s", outOfRange: "at 12 s" },
  beforeEnd: {
    start: "beforeEnd 10 s",
    interior: "beforeEnd 6 s",
    end: "beforeEnd 0 ms",
    outOfRange: "beforeEnd 12 s",
  },
  compact: { start: null, interior: null, end: "", outOfRange: null },
};
const REPEATS: Record<Repeat, string> = {
  once: "",
  indefinite: ", repeat: true",
  count: ", repeat: 2 times",
  budget: ", repeat: 15 s",
};
/** What the script does at 1 ms, after a `wait 1 ms` the play observes with progress 1, before the ask. */
const CURSORS: Record<
  Cursor,
  { readonly lines: string; readonly state: RuntimeMediaState | null }
> = {
  fresh: { lines: "", state: "running" },
  afterSeek: { lines: "m.position = 2 s\n", state: "running" },
  atWrap: { lines: "m.position = 10 s\n", state: "running" },
  resumed: { lines: "m.pause()\nm.resume()\n", state: "running" },
  pausedBefore: { lines: "m.pause()\n", state: "paused" },
  pausedAtReached: { lines: "m.position = 10 s\nm.pause()\n", state: "paused" },
  stopped: { lines: "m.stop()\n", state: "stopped" },
  unloaded: { lines: "", state: null },
};

function mediaTable(): DueTable {
  const cells: DueCell[] = [];
  const impossible: ImpossibleCell[] = [];
  const table = "media cursor";
  for (const kind of keys(CUE_HEADS))
    for (const position of keys(POINTS))
      for (const cursor of keys(CURSORS))
        for (const repeat of keys(REPEATS)) {
          const key = [kind, position, cursor, repeat];
          const head = CUE_HEADS[kind][position];
          if (head === null) {
            impossible.push({
              table,
              key,
              reason: "a compact block is a beforeEnd cue at offset zero: the end",
            });
            continue;
          }
          if (kind === "compact" && (cursor !== "fresh" || repeat !== "once")) {
            impossible.push({
              table,
              key,
              reason:
                "a compact block is a beforeEnd 0 ms cue: those rows carry its cursors and repeats",
            });
            continue;
          }
          if (cursor === "unloaded") {
            impossible.push({
              table,
              key,
              reason: "the play reports every load before it answers",
            });
            continue;
          }
          const body =
            head === "" ? '  say "cue", instant' : `  ${head} {\n    say "cue", instant\n  }`;
          const source = `let m = playAudio(file: "a.mp3", async: true${REPEATS[repeat]}) {\n${body}\n}\nwait 1 ms\n${CURSORS[cursor].lines}let a = askText "?"\nsay "got", instant\nexit`;
          const point = POINTS[position];
          const running = CURSORS[cursor].state === "running";
          const { sampleMs: sample, firedBefore } = running
            ? mediaSample(point, cursor, repeat)
            : { sampleMs: null, firedBefore: 0 };
          // A start cue departs at 0, during the wait, before the script moves the medium at 1 ms.
          const before = [
            ...(point === 0 ? ["cue"] : []),
            ...Array<string>(firedBefore).fill("cue"),
          ];
          cells.push({
            table,
            key,
            source,
            samples: sample === null ? [] : [sample],
            unresolved: 0,
            watch: ["cue", "got"],
            // Paused on the end it was moved to, the medium reaches it there, before the ask.
            says: [
              ...before,
              ...(cursor === "pausedAtReached" && point === LOADED_MS ? ["cue"] : []),
              ...(sample === null ? [] : ["cue"]),
              "got",
            ],
          });
        }
  return {
    name: table,
    axes: [keys(CUE_HEADS), keys(POINTS), keys(CURSORS), keys(REPEATS)],
    cells,
    impossible,
  };
}

/**
 * The first due sample of a running medium at the ask (observed 1 ms) under the 1× convention from its last sample
 * `(a, q)`: an unpublished arrival at progress `p` at `a + p − q`, a departure at the first time its report passes
 * `p`; `null` without a block. A block covered at the observed time is catch-up's: it fires before the ask (counted).
 */
function mediaSample(
  point: number | null,
  cursor: Cursor,
  repeat: Repeat,
): { readonly sampleMs: number | null; readonly firedBefore: number } {
  const starts: Partial<Record<Cursor, number>> = {
    fresh: 0,
    afterSeek: 2000,
    atWrap: LOADED_MS,
    resumed: 1,
  };
  const start = starts[cursor];
  let firedBefore = 0;
  const result = (sampleMs: number | null) => ({ sampleMs, firedBefore });
  if (point === null || start === undefined) return result(null);
  const moved = cursor !== "fresh";
  const [a, q] = moved ? [1, 0] : [1, 1];
  const budgetEnd = 15_000 - (moved ? 1 : 0);
  let position = start;
  let progress = 0;
  let passes = 0;
  // A fresh medium's start cue already departed during the wait; a moved one stands on no cue unless seeked there.
  let pending = false;
  for (let step = 0; step < 8; step += 1) {
    if (pending && position < LOADED_MS) return result(departureSample(progress, a, q));
    pending = false;
    const target = position >= LOADED_MS ? LOADED_MS : point > position ? point : LOADED_MS;
    const arrival = progress + (target - position);
    if (repeat === "budget" && arrival > budgetEnd) return result(null);
    progress = arrival;
    position = target;
    if (position === point) {
      if (progress > q) return result(a + (progress - q));
      firedBefore += 1;
    }
    if (position < LOADED_MS) continue;
    passes += 1;
    const another =
      repeat === "indefinite" ||
      (repeat === "count" && passes < 2) ||
      (repeat === "budget" && progress < budgetEnd);
    if (!another) return result(null);
    position = 0;
    pending = point === 0;
  }
  throw new Error("The oracle's medium reached no block.");
}

/** The first double after the observed 1 ms whose 1× report from `(a, q)` passes progress `p`. */
function departureSample(p: number, a: number, q: number): number {
  let time = Math.max(1, a + (p - q));
  do time = successor(time);
  while (!(q + (time - a) > p));
  return time;
}

// Table F: the foreground action that waits, keyed by the code's union.

const FOREGROUND: Record<
  RuntimeForegroundActionSnapshot["kind"],
  { readonly lines: string; readonly due: boolean }
> = {
  interaction: { lines: 'let a = askText "?"', due: true },
  storageWrite: { lines: 'save 1 as "one"', due: true },
  capture: { lines: 'let p = takePhoto() otherwise ""', due: true },
  fileStore: { lines: 'let p = takePhoto() otherwise ""\nTIMER\nlet j = toJson([p])', due: true },
  lock: {
    lines: 'let l = encryptText("hello", password: "p", publicKey: false, timeLock: false)',
    due: true,
  },
  delay: { lines: "wait 2 s", due: false },
  chatPacingGate: { lines: 'say "read this first"', due: false },
  mediaPlayback: { lines: 'playAudio "a.mp3"', due: false },
};

function foregroundTable(): DueTable {
  const table = "foreground action";
  const timer = `timer async 1000 ms ${block("tick")}`;
  const cells = keys(FOREGROUND).map((kind): DueCell => {
    const { lines, due } = FOREGROUND[kind];
    const program = lines.includes("TIMER") ? lines.replace("TIMER", timer) : `${timer}\n${lines}`;
    return {
      table,
      key: [kind],
      source: `${program}\nsay "got", instant\nexit`,
      persistent: true,
      samples: due ? [1000] : [],
      unresolved: 0,
      watch: ["tick", "got"],
      says: ["tick", "got"],
    };
  });
  return { name: table, axes: [keys(FOREGROUND)], cells, impossible: [] };
}

// Table 3: time a persistent store holds behind a queued block, for a timer and for a medium.

type Selected = "sameWork" | "laterWork" | "atCutoff" | "repeated" | "stopped" | "none";
type HeldSource = "timer" | "medium";

const HELD: Record<Selected, Record<HeldSource, string>> = {
  sameWork: {
    timer: `timer async 100 ms ${block("ran")}\n`,
    medium: `playAudio async "m.mp3" {\n  at 100 ms ${block("ran")}\n}\n`,
  },
  laterWork: {
    timer: `timer async 100 ms ${block("ran")}\ntimer async 300 ms ${block("late")}\n`,
    medium: `playAudio async "m.mp3" {\n  at 100 ms ${block("ran")}\n  at 300 ms ${block("late")}\n}\n`,
  },
  atCutoff: {
    timer: `timer async 1000 ms ${block("late")}\n`,
    medium: `playAudio async "m.mp3" {\n  at 1 s ${block("late")}\n}\n`,
  },
  repeated: {
    timer: `let t = timer(duration: 100 ms, async: true, display: "hidden", repeat: true) ${block("ran")}\n`,
    medium: `playAudio(file: "m.mp3", async: true, endAt: 100 ms, repeat: true) {\n  say "ran", instant\n}\n`,
  },
  stopped: {
    timer: `let t = timer async 100 ms ${block("ran")}\n`,
    medium: `let m = playAudio async "m.mp3" {\n  at 100 ms ${block("ran")}\n}\n`,
  },
  none: { timer: "", medium: 'playAudio async "m.mp3"\n' },
};
/** What A's block does between its saves: a row's work observed during the first save is stopped before the second. */
const BETWEEN_SAVES: Partial<Record<Selected, Record<HeldSource, string>>> = {
  stopped: { timer: "  t.stop()\n", medium: "  m.stop()\n" },
};
/** The says and the due samples of each row: what the timer rows of round 1 showed, the same for a medium. */
const HELD_EXPECTED: Record<
  Selected,
  { readonly says: readonly string[]; readonly samples: readonly number[] }
> = {
  sameWork: { says: ["A returned", "B ran", "ran", "in time"], samples: [100] },
  laterWork: { says: ["A returned", "B ran", "ran", "late", "in time"], samples: [100, 300] },
  atCutoff: { says: ["A returned", "B ran", "in time"], samples: [] },
  repeated: { says: ["A returned", "B ran", "ran", "ran", "in time"], samples: [100, 200] },
  stopped: { says: ["A returned", "B ran", "in time"], samples: [100] },
  none: { says: ["A returned", "B ran", "in time"], samples: [] },
};

function heldTable(): DueTable {
  const table = "held time";
  const cells: DueCell[] = [];
  for (const selected of keys(HELD))
    for (const source of keys<HeldSource>({ timer: 0, medium: 0 })) {
      const work = HELD[selected][source];
      const between = BETWEEN_SAVES[selected]?.[source] ?? "";
      cells.push({
        table,
        key: [selected, source],
        source: `${work}showPermanentButton "A" {\n  save 1 as "one"\n${between}  save 2 as "two"\n  say "A returned", instant\n}\nshowPermanentButton "B" ${block("B ran")}\nlet elapsed = showButton "Outer", timeout: 1 s\nif elapsed < 1 s {\n  say "in time", instant\n}\nexit`,
        persistent: true,
        presses: "shown",
        samples: HELD_EXPECTED[selected].samples,
        unresolved: 0,
        watch: ["A returned", "B ran", "ran", "late", "in time"],
        says: HELD_EXPECTED[selected].says,
        // A medium's load ends the wait of its `playAudio`, one more answer.
        ended: ["halted", source === "medium" ? 4 : 3],
      });
    }
  return { name: table, axes: [keys(HELD), ["timer", "medium"]], cells, impossible: [] };
}

// Table 4: the presented and the parked ask's timeouts, for each timed ask: alone, with block time accrued before the
// parked ask's due step, and with the presented ask's own timeout earlier than the parked one's.

type Ask = "button" | "formSubmit" | "formCancel";
type Place = "presented" | "parked" | "parkedAfterAWait" | "parkedUnderItsOwn";
type Due = "beforeInner" | "beforeCutoff" | "atCutoff" | "withinAccrued" | "afterCutoff";

const ASKS: Record<Ask, string> = {
  button: 'let e = showButton "Go", timeout: 2 s',
  formSubmit: 'let f = askForm("Q", fields: { n: 1 }, timeout: 2 s, onTimeout: "submit")',
  formCancel: 'let f = askForm("Q", fields: { n: 1 }, timeout: 2 s, onTimeout: "cancel")',
};
const DUES: Record<Due, number> = {
  beforeInner: 400,
  beforeCutoff: 1000,
  atCutoff: 2000,
  withinAccrued: 2100,
  afterCutoff: 3000,
};
/** The block at 100 ms that parks the outer ask: two asks, the second's due step seeing the outer ask parked. */
const PARKING: Record<Exclude<Place, "presented">, string> = {
  parked: 'let v = askText "first?"\n  let w = askText "inner?"',
  // The wait accrues 200 ms of block time: the parked ask's timeout moves to 2,200 ms.
  parkedAfterAWait: 'wait 200 ms\n  let v = askText "first?"\n  let w = askText "inner?"',
  // The second ask's own timeout, at 600 ms, comes before the parked one's.
  parkedUnderItsOwn: 'let v = askText "first?"\n  let w = showButton "inner?", timeout: 500 ms',
};

/** The due samples of a cell: the block at 100, then the timer at `atMs` where its first admitting step comes. */
function cutoffSamples(place: Place, atMs: number): readonly number[] {
  // The outer ask, presented at 0, times out at 2,000 ms plus the block time it stood still.
  if (place === "presented") return atMs < 2000 ? [atMs] : [];
  const parkedCutoff = place === "parkedAfterAWait" ? 2200 : 2000;
  const innerCutoff = place === "parkedUnderItsOwn" ? 600 : parkedCutoff;
  // Inside the block; else after it returned at 100 ms (or 300 ms after the wait), under the outer ask's 2,000 ms plus
  // what the block stood it still.
  if (atMs < innerCutoff) return [100, atMs];
  const outerCutoff = place === "parkedAfterAWait" ? 2200 : 2000;
  return atMs < outerCutoff ? [100, atMs] : [100];
}

function cutoffTable(): DueTable {
  const table = "cutoffs";
  const cells: DueCell[] = [];
  for (const ask of keys(ASKS))
    for (const place of keys<Place>({
      presented: 0,
      parked: 0,
      parkedAfterAWait: 0,
      parkedUnderItsOwn: 0,
    }))
      for (const due of keys(DUES)) {
        const atMs = DUES[due];
        const inner =
          place === "presented"
            ? ""
            : `timer async 100 ms {\n  ${PARKING[place]}\n  say "inner", instant\n}\n`;
        const samples = cutoffSamples(place, atMs);
        cells.push({
          table,
          key: [ask, place, due],
          source: `${inner}timer async ${atMs} ms ${block("blk")}\n${ASKS[ask]}\nsay "got", instant\nexit`,
          samples,
          unresolved: 0,
          watch: ["inner", "blk", "got"],
          says: [
            ...(place === "presented" ? [] : ["inner"]),
            ...(samples.includes(atMs) ? ["blk"] : []),
            "got",
          ],
        });
      }
  return {
    name: table,
    axes: [
      keys(ASKS),
      ["presented", "parked", "parkedAfterAWait", "parkedUnderItsOwn"],
      keys(DUES),
    ],
    cells,
    impossible: [],
  };
}

// Tables 5 and 6: plain work only, and the quota and bounds.

function plainAndBoundsTable(): DueTable {
  const table = "plain and bounds";
  const ask = 'let a = askText "?"\nsay "got", instant\nexit';
  const atTheLimit =
    'playAudio(file: "a.mp3", async: true, repeat: 9007199254740990 times) {\n  finish {\n    say "finish", instant\n  }\n}';
  const rows: Record<string, Omit<DueCell, "table" | "key">> = {
    plainTimer: {
      source: `timer async 1 s\n${ask}`,
      samples: [],
      unresolved: 0,
      watch: ["got"],
      says: ["got"],
    },
    plainMedium: {
      source: `playAudio async "a.mp3"\n${ask}`,
      samples: [],
      unresolved: 0,
      watch: ["got"],
      says: ["got"],
    },
    silentRepeat: {
      source: `playAudio async repeat "a.mp3"\n${ask}`,
      samples: [],
      unresolved: 0,
      watch: ["got"],
      says: ["got"],
    },
    // A count repeat finishes in the pass it counts: at `MAX_SAFE_INTEGER - 1` the read gives no time (#4487).
    countAtThePassLimit: {
      source: `${atTheLimit}\n${ask}`,
      samples: [],
      unresolved: 1,
      watch: ["finish", "got"],
      says: ["got"],
    },
    countBelowThePassLimit: {
      source: `playAudio(file: "a.mp3", async: true, repeat: 9007199254740989 times) {\n  finish ${block("finish")}\n}\n${ask}`,
      samples: [],
      unresolved: 0,
      watch: ["finish", "got"],
      says: ["got"],
    },
    // Such a medium withholds other work's samples while it runs, each counted: a timer's, another medium's cue.
    timerBesideThePassLimit: {
      source: `${atTheLimit}\ntimer async 100 ms ${block("timer")}\n${ask}`,
      samples: [],
      unresolved: 2,
      watch: ["finish", "timer", "got"],
      says: ["got"],
    },
    timerBesideTwoAtThePassLimit: {
      source: `${atTheLimit}\n${atTheLimit.replace("a.mp3", "b.mp3")}\ntimer async 100 ms ${block("timer")}\n${ask}`,
      samples: [],
      unresolved: 3,
      watch: ["finish", "timer", "got"],
      says: ["got"],
    },
    cueBesideThePassLimit: {
      source: `${atTheLimit}\nplayAudio async "b.mp3" { at 200 ms ${block("cue")} }\n${ask}`,
      samples: [],
      unresolved: 2,
      watch: ["finish", "cue", "got"],
      says: ["got"],
    },
    ownTimeout: {
      source: `timer async 2 s ${block("late")}\nlet e = showButton "Go", timeout: 1 s\nsay "after", instant\nexit`,
      samples: [],
      unresolved: 0,
      watch: ["late", "after"],
      says: ["after"],
      ended: ["halted", 1],
    },
    quota: {
      source: `let t = timer(duration: 100 ms, async: true, display: "hidden", repeat: true, persist: true) ${block("beat")}\nlabel top\nlet v = askText "q"\nif v == "stop" {\n  exit\n}\ngoto top`,
      end: { answers: 2, sceneTimeMs: 60_000 },
      samples: [100, 200],
      unresolved: 0,
      watch: ["beat"],
      says: ["beat", "beat"],
      ended: ["bound", 2],
    },
    blockAsks: {
      source: `timer async 1 s {\n  let w = askText "inner?"\n  say "inner done", instant\n}\nlet v = askText "outer?"\nsay "outer done", instant\nexit`,
      samples: [1000],
      unresolved: 0,
      watch: ["inner done", "outer done"],
      says: ["inner done", "outer done"],
      ended: ["halted", 2],
    },
    sceneBound: {
      source: `timer async 90 s ${block("late")}\n${ask}`,
      end: { answers: 10, sceneTimeMs: 60_000 },
      samples: [],
      unresolved: 0,
      watch: ["late", "got"],
      says: ["got"],
    },
  };
  const cells = keys(rows).map((name): DueCell => ({ table, key: [name], ...rows[name]! }));
  return { name: table, axes: [keys(rows)], cells, impossible: [] };
}

/** Every table of the family. */
export function dueFamily(): readonly DueTable[] {
  return [
    sourceTable(),
    mediaTable(),
    foregroundTable(),
    heldTable(),
    cutoffTable(),
    plainAndBoundsTable(),
  ];
}

function keys<K extends string>(record: Partial<Record<K, unknown>>): K[] {
  // EVIDENCE: a record's own keys are its key type's members.
  return Object.keys(record) as K[];
}
