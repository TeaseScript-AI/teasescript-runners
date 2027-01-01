// What a run found, for a reader: what it reached of the code a run can reach, each finding with the shortest way a
// player gets there, and what kept the rest closed.
import { wordsOf } from "./acts.js";
import {
  askedAgain,
  byWay,
  type Changed,
  type Earlier,
  EVIDENCE,
  type Fault,
  faultOf,
  type Found,
  isFailure,
  isSameFault,
  isDoable,
  isSameWay,
  isStop,
  isTold,
  isWatched,
  LONG_MS,
  lookOf,
  NOT_THERE,
  type Outcome,
  outcomesOf,
  type Past,
  proofOf,
  WATCH_EVIDENCE,
  type Witness,
} from "./earlier.js";
import { kindOf, lineAt, lineOf, type Script } from "./engine.js";
import { changedAt, type Met, metAt, metIn } from "./faults.js";
import type { EntryFault } from "./enum-data.js";
import { Knowledge } from "./knowledge.js";
import type { KindSeen, KindsFound } from "./kinds-watch.js";
import { type NeverThere, neverThere, type Seen } from "./names-watch.js";
import {
  HOLDER_WORDS,
  KIND_HEADS,
  KINDS_UNSEEN,
  NAMES_ABOUT,
  NAMES_HEAD,
  NAMES_UNSEEN,
  putIn,
  VALUES_UNSEEN,
} from "./new-teases.js";
import type { SaveWatch } from "./save-watch.js";
import { amount, crashOf, type Finding, LONG, type Search, type Target } from "./search.js";
import { stepsOf, told } from "./ways.js";
import type { ValueWatch } from "./value-watch.js";
import { LIMITS, watchedBy, watchFor, type World } from "./world.js";

/** So many wrong values get their ways shortened: one fault of the compiler can show at hundreds of expressions. */
const SHORTENED = 12;
/** So many names that the same lines asked for are told by name. */
const NAMED = 3;

/** How long all finds of a play may be played again together, in processor time: a script that computes for long can need hours. */
const REPLAYS_S = 90;

/** What `world` met, where that is `finding` again, else `null`. */
function metAgain(search: Search, world: World | null, finding: Finding): Met | null {
  if (world === null) return null;
  const { kind, key } = finding;
  if (isWatched(kind)) {
    const met = world.faults.map((lost) => metAt(search.script, lost));
    return met.find((each) => each.key === key) ?? null;
  }
  const met = metIn(world);
  if (met === null || met.kind !== kind) return null;
  if (kind === "frozen" || kind === "broken" || met.key === key) return met;
  const isOneOfMany = key === `${crashOf(met)} by others` && !search.findings.has(met.key);
  return isOneOfMany ? { ...met, calledAt: null, caller: null } : null;
}

/** Plays `way` again, watched each time where a watch found `finding`; all that it finds is kept. */
const playedAgain = (search: Search, finding: Finding, way: readonly Witness[]): World | null =>
  watchedBy(
    { ...watchFor(search.script, finding.kind), collect: (world) => search.collect(world, 0) },
    () => search.replay(way),
  );

/**
 * Leaves out steps of a finding's way as long as the same finding returns, for at most `ms`. `steps` are those of the
 * last play that showed it, and `met` is what it met there, `null` where none did: the same crash names other values on
 * another way, and a freeze or a fault of a save can show at another line. What came only after GOD had put in another
 * value is not played again, since that value is not there then.
 */
export function shorten(
  search: Search,
  finding: Finding,
  ms: number,
): { readonly steps: Witness[]; readonly met: Met | null } {
  const isWhole = isWatched(finding.kind);
  let steps = told(search.script, finding.way, isWhole);
  let met: Met | null = null;
  const returns = (way: Witness[]): boolean => {
    const world = playedAgain(search, finding, way);
    const now = metAgain(search, world, finding);
    if (now === null) return false;
    steps = told(search.script, world!.way, isWhole);
    met = now;
    return true;
  };
  if (finding.changed !== undefined || !returns(steps)) return { steps, met };
  const until = performance.now() + ms;
  for (let size = Math.ceil(steps.length / 2); size >= 1;) {
    const { length } = steps;
    const mayGoOn = (): boolean => performance.now() < until && !LIMITS.isOver();
    for (let at = steps.length - size; at >= 0 && mayGoOn(); at -= size) {
      returns([...steps.slice(0, at), ...steps.slice(at + size)]);
    }
    // One step can become needless once a later one is gone, so single steps are tried until none goes.
    if (size > 1) size = Math.ceil(size / 2);
    else if (steps.length === length) size = 0;
  }
  return { steps, met };
}

/**
 * What the same way brings of the finding when the autoplayer does each wait by itself, not through `playOn`; `null` where
 * it brings none, or play does something else.
 */
function metElsewhere(search: Search, steps: readonly Witness[], finding: Finding): Met | null {
  LIMITS.playOn = !LIMITS.playOn;
  try {
    const world = playedAgain(search, finding, steps);
    const met = metAgain(search, world, finding);
    if (met === null) return null;
    const now = told(search.script, world!.way, isWatched(finding.kind));
    return isSameWay(steps, now) ? met : null;
  } finally {
    LIMITS.playOn = !LIMITS.playOn;
  }
}

/** Whether a freeze outlasts a much larger fuel, which is this tool's own limit; also where no time is left to see it. */
function isEndless(search: Search, steps: readonly Witness[], finding: Finding): boolean {
  LIMITS.fuel *= 20;
  try {
    const world = search.replay(steps);
    return world === null || metAgain(search, world, finding) !== null;
  } finally {
    LIMITS.fuel /= 20;
  }
}

function duration(ms: number): string {
  const days = ms / 86_400_000;
  return days > 730 ? `${Math.round(days / 365)} years` : `${Math.round(days)} days`;
}

const shown = (value: unknown): string =>
  kindOf(value) === "duration" ? `${amount(value)! / 1000} s` : JSON.stringify(value).slice(0, 60);

function missed(script: Script, target: Target): string {
  const at = lineOf(script, script.placeInstruction[target.place]!);
  const best = Number.isFinite(target.best)
    ? `; came from ${target.first} to ${target.best} away`
    : "";
  return `${at}: \`${shown(target.left)} ${target.operator} ${shown(target.right)}\` was never ${target.want}${best}`;
}

export interface Report {
  readonly name: string;
  /**
   * `behindCrash`, where there are any: those of `reachable` that stand only behind a crash no session got past or a scene
   * that is not there yet.
   */
  readonly instructions: { reached: number; reachable: number; all: number; behindCrash?: number };
  /** Without those of `behindCrash`, as `percent`; `unreached` names them all. */
  readonly lines: { reached: number; reachable: number };
  readonly percent: number;
  /** Of all code, that no run can reach included. */
  readonly percentOfAll: number;
  readonly seconds: number;
  readonly loadMs: number;
  readonly steps: number;
  readonly stepsPerSecond: number;
  readonly sessions: number;
  readonly ends: number;
  /** By the script (`World.leastScriptMs`), rounded. */
  readonly longestSessionHours: number;
  readonly stoppedBy: string;
  readonly lastNews: { step: number; seconds: number };
  readonly findings: readonly Found[];
  /**
   * What earlier reports found and did not show this time, kept so that the next play tries it again; of a watch, also what
   * did show, where its look or its way is not the one that `findings` tells.
   */
  readonly earlier: readonly Past[];
  /** Set where the time for replays stopped one, so that it looked less far than a whole report. */
  readonly cutShort?: true;
  /** What became of each fault that earlier reports found and that did not show, or has open finds beside what did. */
  readonly outcomes: readonly Outcome[];
  /** What became of each earlier find of a watch that its report proves, by `proofOf`, whichever way `findings` tells now. */
  readonly answers: Readonly<Record<string, Past["state"]>>;
  /**
   * What playing the earlier finds again took, before the search, and how many instructions that alone reached. `shown`:
   * how many of their faults are among `findings` as known; `met`: how many others are, met another way.
   */
  readonly replayed: Search["replayed"] & { readonly shown: number; readonly met: number };
  /** By which version of `EVIDENCE` it judged the earlier finds. */
  readonly evidence: number;
  /** The same of `WATCH_EVIDENCE`, for those of a watch. */
  readonly watchEvidence: number;
  /** The script's lines (`Wording.prints`), by which a later play knows what is new since. */
  readonly prints: readonly string[];
  readonly unreached: readonly string[];
  readonly risks: RiskCount;
  readonly missed: readonly string[];
  readonly contradictions: number;
  readonly curve: Search["curve"];
  /**
   * The watches that were on, with how often each looked during the search and how long that took; without the looks at
   * the ways of finds, earlier or its own.
   */
  readonly watches: readonly Watched[];
  /** The places that held several kinds of value, by the watch on kinds. */
  readonly kinds: readonly KindPlace[];
  /** What the watch on names saw, where it was on. */
  readonly names?: Names;
  /** The mistakes in the data of enums, where there are any: worked out beside the plays, so none has a way. */
  readonly enums?: readonly EntryFault[];
}

/** What the script asked for that no play held, and what they did hold, by which another run's names are judged. */
interface Names extends Seen {
  readonly never: readonly NeverThere[];
  /** The lines with a read of JSON that needed its default every time. */
  readonly defaultedJson: readonly string[];
}

interface Watched {
  readonly name: "save" | "kinds" | "values" | "names";
  /**
   * For `kinds` the stores, and for `values` the values that expressions left; those of the plays with a changed value
   * from outside among them, as in `lost`. For `names` the reads that found nothing under their name.
   */
  readonly looks: number;
  /** For `save`: how many waits play came to, and at how many of them it looked. */
  readonly waits?: SaveWatch["waits"];
  /**
   * For `kinds`: the places it saw filled, those that a single line filled, the stores it could not look at because it
   * did not know the call, and the plays in which GOD gave a value from outside another kind.
   */
  readonly places?: { readonly filled: number; readonly single: number };
  /** For `names` those of its looks whose name it could not keep. */
  readonly lost?: number;
  readonly changed?: { readonly plays: number; readonly left: number };
  /** For `values`: how many expressions left them, by whether there was something to hold them against. */
  readonly expressions?: Omit<ValueWatch["counts"], "values">;
  /** For `names`: how many lines have a read of JSON that needed its default every time. */
  readonly defaultedJson?: number;
  /** For `kinds` only those plays: a store is too small to time. A value is too, so `values` has none. */
  readonly seconds?: number;
}

/** A place that held several kinds; `KindsFound` says what each field is. */
export interface KindPlace extends Omit<KindsFound, "seen"> {
  readonly seen: readonly (Pick<KindSeen, "kind" | "visits" | "plays"> & {
    /** The line that brought it, or `null` where only the value standing there was seen. */
    readonly at: string | null;
    /** The inputs on the way play first took there; `null` where that is not known. */
    readonly way: readonly string[] | null;
    /** What GOD had put in from outside, where it came only after that. */
    readonly changed: Changed | null;
  })[];
}

/** The places where a value can break the script, and what play made of them. */
export interface RiskCount {
  readonly places: number;
  readonly crashed: number;
  /** Those that ran and did not crash, each with how near a value came to breaking it, where that can be measured. */
  readonly tried: readonly string[];
  /** Those that never ran. */
  readonly never: readonly string[];
}

function countRisks({ script, seen, came, broken, targets }: Search): RiskCount {
  const { risks } = script;
  const tried: string[] = [];
  const never: string[] = [];
  let crashed = 0;
  // One that the plan calls safe counts once it broke all the same.
  const list = risks.list.filter(({ id, safe, applies, instruction }) => {
    if (broken[id] === 1) return true;
    // What ran and never came was another kind of thing, as a list where a dict can break.
    return !safe && !(applies !== null && came[id] === 0 && seen[instruction] === 1);
  });
  for (const risk of list) {
    const { id, instruction, what, tests } = risk;
    const at = `${lineOf(script, instruction)}: ${what}`;
    if (broken[id] === 1) crashed += 1;
    else if (came[id] === 0) never.push(at);
    else {
      const best = Math.min(
        ...tests.map((_, n) => targets.get(risks.placeOf(risk, n))?.best ?? Infinity),
      );
      tried.push(Number.isFinite(best) ? `${at}; came no nearer than ${+best.toFixed(3)}` : at);
    }
  }
  return { places: list.length, crashed, tried, never };
}

/** What the player did in `steps`, without the luck. */
const wayOf = (steps: readonly Pick<Witness, "act" | "edits">[]): string[] =>
  steps.flatMap(({ act, edits }) =>
    act === undefined || act.act === "start" ? [] : [wordsOf({ act, ...(edits && { edits }) })],
  );

/** Whether `finding` is known: one of a watch where an earlier report had it, another where the way of one led to it. */
const isKnown = ({ known, showed }: Search, finding: Finding): boolean =>
  isWatched(finding.kind)
    ? known.some((then) => isSameFault(then, finding))
    : showed.has(finding.key);

/** `finding` as a reader gets it, by the shortest way that leads to it again which `ms` are enough to find. */
function foundOf(search: Search, finding: Finding, ms: number, behind: Behind): Found {
  const { steps, met } = shorten(search, finding, ms);
  const { way: _way, seen, ...own } = finding;
  const { key, instruction, ...fault } = met ?? own;
  const isSlow = met?.kind === "frozen" && !isEndless(search, steps, finding);
  const elsewhere = met === null || isSlow ? null : metElsewhere(search, steps, finding);
  const replayed = isSlow ? isDoable(steps) : elsewhere !== null;
  // Both plays must have seen it at one look, and that must be known.
  const look = lookOf(met?.look);
  const isProof = !isWatched(fault.kind) || (look !== null && look === lookOf(elsewhere?.look));
  return {
    ...fault,
    ...(isSlow && {
      kind: "slow",
      message: "The script runs very long here before it waits for the player or the clock.",
    }),
    seen,
    earlier: isKnown(search, finding),
    proofs: search.again.get(key) ?? [],
    replayed,
    ...(replayed &&
      isTold(steps) &&
      isProof && { evidence: isWatched(fault.kind) ? WATCH_EVIDENCE : EVIDENCE }),
    behind: isStop(fault.kind) ? (behind.get(instruction) ?? 0) : 0,
    way: wayOf(steps),
    steps,
  };
}

/** One freeze per line: a loop without end before a long count, and of two the one that is told in fewer words. */
function oncePerLine(findings: readonly Found[]): Found[] {
  const freezes = new Map<string, Found>();
  for (const found of findings) {
    if (found.kind !== "frozen" && found.kind !== "slow") continue;
    const known = freezes.get(found.at!);
    const better =
      known === undefined ||
      (known.kind === found.kind ? byWay(found, known) < 0 : found.kind === "frozen");
    const earlier = found.earlier === true || known?.earlier === true;
    const proofs = [...found.proofs!, ...(known?.proofs ?? [])];
    freezes.set(found.at!, { ...(better ? found : known), earlier, proofs });
  }
  const others = findings.filter(({ kind }) => kind !== "frozen" && kind !== "slow");
  return [...others, ...freezes.values()];
}

/** The longest session, where it took days. */
function longFound(search: Search): Found[] {
  const { script } = search;
  const { ms, way: longest } = search.longest;
  if (longest === null || ms <= LONG_MS) return [];
  const all = told(script, longest);
  // The visits before it are told only where the session needs what they stored.
  const last = all.slice(all.findLastIndex(({ input }) => input.do === "again") + 1);
  const alone = search.replay(last);
  const end = alone?.leastScriptMs === ms ? alone : search.replay(all);
  const steps = end === null ? all : told(script, end.way);
  const replayed = end?.leastScriptMs === ms && isDoable(steps);
  return [
    {
      kind: "long",
      code: "LONG",
      at: null,
      ...end?.site,
      message: `The script alone took about ${duration(ms)} to play. Is that intended?`,
      seen: search.long,
      earlier: search.showed.has(LONG),
      proofs: search.again.get(LONG) ?? [],
      replayed,
      ...(replayed && isTold(steps) && { evidence: EVIDENCE }),
      behind: 0,
      way: wayOf(steps),
      steps,
    },
  ];
}

/** `all` without each find that took a value of GOD's own, where it shows without that too. */
function withoutNeedless(all: readonly Found[]): Found[] {
  const faults = new Set(all.map(faultOf));
  return all.filter(({ changed, ...own }) => changed === undefined || !faults.has(faultOf(own)));
}

/** What `replays` gives, which plays ways again, and whether that was cut short once `REPLAYS_S` were over. */
function withinTime<T>(search: Search, replays: () => T): readonly [T, boolean] {
  const until = search.seconds + REPLAYS_S;
  const { isOver } = LIMITS;
  let cutShort = false;
  // Who asks and hears that it is over leaves something out.
  LIMITS.isOver = () => (cutShort ||= search.seconds >= until);
  try {
    const result = replays();
    return [result, cutShort];
  } finally {
    LIMITS.isOver = isOver;
  }
}

/** How much a play reached of all reachable code, in percent, with that of `behindCrash`. */
export const percentWithAll = ({ instructions }: Pick<Report, "instructions">): number =>
  +((100 * instructions.reached) / instructions.reachable).toFixed(1);

/** Whether the reachable instruction `index` is behind the crashes that leave `open`: what ran never is. */
const isLost = (seen: Uint8Array, open: Uint8Array, index: number): boolean =>
  seen[index] === 0 && open[index] === 0;

/** By a stop that no session got past, the share of the reachable code, in percent, that no run gets to for it alone. */
type Behind = ReadonlyMap<number | null, number>;

/**
 * What a run can reach, by instruction, where none gets past the stops that no session did nor past a scene that the
 * script names and that is not there yet, whether play came to it or not; and what is behind each stop that play met.
 */
function behindStops({ passed, script, seen, stops }: Search): {
  open: Uint8Array;
  behind: Behind;
} {
  const { build, flow, knowledge, plan } = script;
  const met = new Set([...stops].filter((stop) => passed[stop] === 0));
  const all = new Set(met);
  for (const [index, each] of plan.instructions.entries())
    if (each.kind === "transfer" && "missing" in each.destination) all.add(index);
  const past = (stops: ReadonlySet<number>): Uint8Array =>
    new Knowledge(plan, flow, build.calls, stops).reachable;
  const open = all.size === 0 ? knowledge.reachable : past(all);
  const shareOf = (stop: number): number => {
    const left = all.size === 1 ? open : past(new Set([stop]));
    let code = 0;
    let lost = 0;
    knowledge.reachable.forEach((isReachable, index) => {
      if (isReachable === 0 && seen[index] === 0) return;
      code += 1;
      if (isLost(seen, left, index)) lost += 1;
    });
    return +((100 * lost) / code).toFixed(1);
  };
  return { open, behind: new Map([...met].map((stop) => [stop, shareOf(stop)])) };
}

export function reportOf(search: Search): Report {
  const { script, seen } = search;
  const names = search.options.off.has("names") ? null : namesOf(script);
  const reach = script.knowledge.reachable;
  const { open, behind } = behindStops(search);
  const lines = new Map<string, boolean>();
  const openLines = new Set<string>();
  let reached = 0;
  let total = 0;
  let behindCrash = 0;
  let contradictions = 0;
  for (let index = 0; index < reach.length; index += 1) {
    if (reach[index] === 0) {
      if (seen[index] === 1) contradictions += 1;
      else continue;
    }
    total += 1;
    reached += seen[index]!;
    const line = lineOf(script, index);
    lines.set(line, (lines.get(line) ?? false) || seen[index] === 1);
    if (isLost(seen, open, index)) behindCrash += 1;
    else openLines.add(line);
  }
  const freezesSeen = [...search.findings.values()]
    .filter((found) => found.kind === "frozen" && !isKnown(search, found))
    .slice(6);
  const { size } = search.findings;
  const all: Found[] = [];
  const [long, cutShort] = withinTime(search, () => {
    let [count, wrongValues] = [0, 0];
    // What a watch finds while the report plays these again comes behind them, with the way that showed it and no shorter one.
    for (const finding of search.findings.values()) {
      count += 1;
      if (finding.kind === "value") wrongValues += 1;
      const isOneOfMany = finding.kind === "value" && wrongValues > SHORTENED;
      if (!freezesSeen.includes(finding))
        all.push(foundOf(search, finding, count > size || isOneOfMany ? 0 : 1500, behind));
    }
    return longFound(search);
  });
  const told = withoutNeedless(all);
  const findings = [...oncePerLine(told), ...long];
  // Any play may have met by another way what the earlier one no longer leads to.
  const isMet = (then: Fault): boolean => [...told, ...long].some((now) => isSameFault(then, now));
  const others = search.past.filter((past) => !isWatched(past.kind) && !isMet(past));
  const isShown = (then: Earlier): boolean =>
    isWatched(then.kind) ? isMet(then) : search.shown.has(then);
  const isMetElse = (then: Earlier): boolean => isMet(then) && !isShown(then);
  const faults = new Set(findings.map(faultOf));
  // No way proves a find that takes a value of GOD's own: it is there again where a play with one shows it.
  const watched = search.past.filter(
    (past) => isWatched(past.kind) && (past.changed === undefined || !faults.has(faultOf(past))),
  );
  const outcomes = outcomesOf([...others, ...watched]).filter(
    ({ fault, open }) => open > 0 || !faults.has(fault),
  );
  const reachedLines = [...lines.values()].filter(Boolean).length;
  return {
    name: script.name,
    instructions: {
      reached,
      reachable: total,
      all: reach.length,
      ...(behindCrash > 0 && { behindCrash }),
    },
    lines: { reached: reachedLines, reachable: openLines.size },
    percent: +((100 * reached) / (total - behindCrash)).toFixed(1),
    percentOfAll: +((100 * reached) / reach.length).toFixed(1),
    seconds: +search.seconds.toFixed(1),
    loadMs: Math.round(script.loadMs),
    steps: search.steps - search.replayed.steps,
    stepsPerSecond: Math.round(
      (search.steps - search.replayed.steps) / Math.max(0.001, search.seconds),
    ),
    sessions: search.sessions,
    ends: search.ends,
    longestSessionHours: +(search.longest.ms / 3_600_000).toFixed(2),
    stoppedBy: search.stoppedBy,
    lastNews: {
      step: search.lastNews,
      seconds: search.curve.findLast(({ step }) => step <= search.lastNews)?.seconds ?? 0,
    },
    findings,
    earlier: [...others, ...askedAgain(watched, findings)],
    ...(cutShort && { cutShort }),
    outcomes,
    answers: Object.fromEntries(
      watched.flatMap((past) => {
        const proof = proofOf(past);
        return proof === null ? [] : [[proof, past.state]];
      }),
    ),
    replayed: {
      ...search.replayed,
      shown: search.known.filter(isShown).length,
      met: search.known.filter(isMetElse).length,
    },
    evidence: EVIDENCE,
    watchEvidence: WATCH_EVIDENCE,
    prints: script.wording.prints(),
    unreached: [...lines].filter(([, ran]) => !ran).map(([line]) => line),
    risks: countRisks(search),
    missed: search.missed.map((target) => missed(script, target)),
    contradictions,
    curve: search.curve,
    watches: [
      ...(search.saves === null
        ? []
        : [
            {
              name: "save" as const,
              looks: search.saves.looks,
              waits: search.saves.waits,
              seconds: +(search.saves.ms / 1000).toFixed(2),
            },
          ]),
      ...(search.options.off.has("kinds")
        ? []
        : [
            {
              name: "kinds" as const,
              looks: script.kinds.looks,
              places: script.kinds.places,
              lost: script.kinds.lost,
              changed: { plays: search.changed.plays, left: search.changed.left },
              seconds: search.changed.seconds,
            },
          ]),
      ...(search.values === null ? [] : [valuesWatched(search.values)]),
      ...(names === null
        ? []
        : [
            {
              name: "names" as const,
              looks: script.names.looks,
              lost: script.names.lost,
              defaultedJson: names.defaultedJson.length,
            },
          ]),
    ],
    kinds: search.kinds.map((found) => ({
      ...found,
      seen: found.seen.map(({ kind, visits, plays, instruction, way, change }) => ({
        kind,
        visits,
        plays,
        at: instruction === null ? null : lineOf(script, instruction),
        way: way === undefined ? null : wayOf(stepsOf(way)),
        changed: change && changedAt(script, change),
      })),
    })),
    ...(names !== null && { names }),
    ...(script.entryFaults.length > 0 && { enums: script.entryFaults }),
  };
}

function namesOf(script: Script): Names {
  const at = (place: number): string => lineAt(script, place);
  const seen = script.names.seen(at);
  return {
    ...seen,
    never: neverThere([seen]).never,
    defaultedJson: [...new Set(script.names.defaultedJson().map(at))],
  };
}

function valuesWatched({ counts }: ValueWatch): Watched {
  const { values: looks, ...expressions } = counts;
  return { name: "values", looks, expressions };
}

/** What a watch did, in words. */
function watchedText(watched: Watched): string {
  const { name, looks, waits, places, lost, changed, seconds, expressions } = watched;
  if (waits !== undefined)
    return `${name} (looked ${looks} times, at ${waits.looked} of ${waits.met} waits, ${seconds} s)`;
  if (expressions !== undefined) {
    const { held, made, unknown } = expressions;
    return `${name} (looked at ${looks} values of ${held + made + unknown} expressions, ${made} of them the compiler's own and ${unknown} of a kind it does not know)`;
  }
  if (places === undefined)
    return `${name} (${looks} reads found nothing under their name, and of ${lost} it could not keep the name)`;
  return `${name} (looked at ${looks} stores into ${places.filled} places, ${places.single} of them filled by one line only, and could not at ${lost} more; ${changed!.plays} plays with another value from outside, ${changed!.left} left to try, ${seconds} s)`;
}

/** `way` for a reader: its first and last steps where it is long. */
function wayText(way: readonly string[]): string {
  const shown =
    way.length > 14
      ? [...way.slice(0, 7), `... ${way.length - 14} more ...`, ...way.slice(-7)]
      : way;
  return shown.join(" > ") || "start";
}

/** After what GOD had put into a value from outside something came, or "". */
const afterText = (changed: Changed | null = null): string =>
  changed === null ? "" : `, after ${putIn(changed)}`;

function kindsText({ kinds, watches }: Report): string[] {
  if (!watches.some(({ name }) => name === "kinds")) return [];
  const out: string[] = [];
  for (const [about, title] of KIND_HEADS) {
    const some = kinds.filter((each) => each.about === about);
    if (some.length > 0) out.push(`  ${title}: ${some.length}`);
    for (const { place, written, seen } of some) {
      out.push(`    ${place}${written === null ? "" : `, written as ${written}`}`);
      for (const { kind, at, visits, plays, way, changed } of seen) {
        const by = at === null ? "stood there" : `by ${at}, ${visits}x in ${plays} plays`;
        const reached = way === null ? "" : `; way: ${wayText(way)}`;
        out.push(`      ${kind} ${by}${afterText(changed)}${reached}`);
      }
    }
  }
  return [...out, `  The watch on kinds does not see: ${KINDS_UNSEEN}.`];
}

/** `all` as a list that says how many it leaves out past `limit`. */
const listed = (all: readonly string[], limit: number): string =>
  `${all.slice(0, limit).join(", ")}${all.length > limit ? ` and ${all.length - limit} more` : ""}`;

/** The names that no play held; of those that the same lines asked for, as `"room${n}"` does, the first few. */
function namesText({ names, watches }: Report, limit: number): string[] {
  if (names === undefined) return [];
  const { never, defaultedJson } = names;
  const lost = watches.find(({ name }) => name === "names")?.lost ?? 0;
  const groups = Map.groupBy(never, ({ holder, at }) => `${holder} ${at.join()}`);
  const out = never.length === 0 ? [] : [`  ${NAMES_HEAD}: ${never.length}`, `    ${NAMES_ABOUT}`];
  for (const some of [...groups.values()].slice(0, limit)) {
    const { holder, at } = some[0]!;
    const told = some.map(
      ({ name, times, near }) =>
        `${JSON.stringify(name)} ${times === 1 ? "once" : `${times} times`}${near === null ? "" : ` (there was a ${JSON.stringify(near)})`}`,
    );
    out.push(
      `    in ${HOLDER_WORDS[holder]}, asked by ${listed(at, limit)}: ${listed(told, NAMED)}`,
    );
  }
  if (groups.size > limit) out.push(`    ... from ${groups.size - limit} more places`);
  if (lost > 0)
    out.push(
      `  Some names are missing here: ${lost} ${lost === 1 ? "read" : "reads"} asked for a name that was too long, or one too many, for GOD to keep. The counts and the lists of lines may be incomplete`,
    );
  if (defaultedJson.length > 0)
    out.push(
      `  A read of JSON needed its default every time at ${listed(defaultedJson, limit)}: a name that only the right data holds counts as never there`,
    );
  return [...out, `  The watch on names does not see: ${NAMES_UNSEEN}.`];
}

/** The report as text; `limit` caps each list but those of the finds, of this play and of earlier ones. */
export function textOf(report: Report, limit = 12): string {
  // The name of a scene is never cut.
  const saidBy = ({ code, message }: Pick<Found, "code" | "message">): string =>
    code === NOT_THERE ? message : message.slice(0, 200);
  const { places, crashed, tried, never } = report.risks;
  const { reached, reachable, all, behindCrash = 0 } = report.instructions;
  const out = [
    `${report.name}: ${report.percent}% of the reachable code, ${report.percentOfAll}% of all (${reached} of ${reachable - behindCrash} of ${all} instructions, ${report.lines.reached} of ${report.lines.reachable} reachable lines)`,
    ...(behindCrash === 0
      ? []
      : [
          `  left out: ${behindCrash} instructions that stand only behind a crash no session got past or a scene that is not there yet; with them it is ${percentWithAll(report)}%`,
        ]),
    `  ${report.seconds} s, ${report.steps} steps (${report.stepsPerSecond}/s), ${report.sessions} sessions, ${report.ends} ended; stopped by ${report.stoppedBy}, last news at ${report.lastNews.seconds} s; longest session about ${report.longestSessionHours} h by the script`,
    `  places of the kinds it checks where a value can crash the script: ${places}; ${crashed} crashed, ${tried.length} ran without a crash, ${never.length} never ran`,
    `  watches: ${report.watches.map(watchedText).join(", ") || "none"}`,
  ];
  const { finds, shown: again, met, steps, seconds } = report.replayed;
  const faults = new Set(report.findings.map(faultOf));
  const past = report.outcomes.filter(({ fault }) => !faults.has(fault));
  if (finds > 0) {
    const gone = past.filter(({ state }) => state === "gone").length;
    out.push(
      `  ${finds} earlier finds played again first (${steps} steps, ${seconds.toFixed(1)} s): ${again} shown again, ${met > 0 ? `${met} met another way, ` : ""}${gone} gone, ${past.length - gone} unsure`,
    );
  }
  if (report.contradictions > 0)
    out.push(`  ${report.contradictions} instructions ran that the control flow does not lead to`);
  if (report.cutShort) {
    const open = report.findings.filter(({ replayed }) => !replayed).length;
    out.push(
      `  CUT SHORT: playing the finds again took longer than its ${REPLAYS_S} s. Not replayed: ${open} of ${report.findings.length}. What reads GONE may still show by another way.`,
    );
  }
  const scenes = report.findings.filter(({ kind }) => kind === "scene");
  for (const found of [...report.findings.filter(({ kind }) => kind !== "scene"), ...scenes]) {
    const head =
      found.kind === "scene" ? "SCENE NOT THERE YET" : `FOUND ${found.kind} ${found.code}`;
    out.push(
      `  ${head} at ${found.at ?? "?"}${typeof found.calledAt === "string" ? `, called at ${found.calledAt}` : ""}${afterText(found.changed)} (${found.earlier === true ? "known, " : ""}${found.seen}x${found.replayed ? "" : ", NOT REPLAYED"}): ${saidBy(found)}`,
    );
    if (isFailure(found.kind) && found.part && !found.message.includes(found.part))
      out.push(`    in: ${found.part.replaceAll(/\s+/gu, " ")}`);
    out.push(`    way: ${wayText(found.way)}`);
    const open = report.outcomes.find(({ fault }) => fault === faultOf(found));
    if (open !== undefined)
      out.push(
        `    it shows, but of ${open.open} earlier finds of it nothing is known, as at ${open.at ?? "?"}: ${open.why}`,
      );
    if (found.behind > 0)
      out.push(`    no session got past it: ${found.behind}% of the reachable code lies behind it`);
  }
  for (const { entry, at, code, message } of report.enums ?? [])
    out.push(`  FOUND enum ${code} at ${at}, which stops each play that uses ${entry}: ${message}`);
  for (const { state, kind, code, at, calledAt, changed, message, why } of past)
    out.push(
      `  ${state === "gone" ? "GONE" : "UNSURE"} ${kind} ${code}, last seen at ${at ?? "?"}${typeof calledAt === "string" ? `, called at ${calledAt}` : ""}${afterText(changed)}: ${saidBy({ code, message })}`,
      state === "gone"
        ? `    the same answers and the same luck no longer lead to it: ${why}`
        : `    its way could not be played as it was: ${why}`,
    );
  out.push(...kindsText(report), ...namesText(report, limit));
  if (report.watches.some(({ name }) => name === "values"))
    out.push(`  The watch on values does not see: ${VALUES_UNSEEN}.`);
  for (const [list, words] of [
    [never, "never ran"],
    [tried, "ran without a crash"],
  ] as const) {
    for (const place of list.slice(0, limit)) out.push(`  ${words} ${place}`);
    if (list.length > limit) out.push(`  ... ${list.length - limit} more ${words}`);
  }
  for (const line of report.missed.slice(0, limit)) out.push(`  missed ${line}`);
  if (report.missed.length > limit)
    out.push(`  ... ${report.missed.length - limit} more missed comparisons`);
  if (report.unreached.length > 0)
    out.push(
      `  not reached: ${report.unreached.slice(0, limit).join(", ")}${report.unreached.length > limit ? ` and ${report.unreached.length - limit} more` : ""}`,
    );
  return out.join("\n");
}
