// What a run found, for a reader: what it reached of the code a run can reach, each finding with the shortest way a
// player gets there, and what kept the rest closed.
import { faultOf, type Found, isFailure, LONG_MS, type Past, type Witness } from "./earlier.js";
import { kindOf, lineOf, type Script } from "./engine.js";
import { Knowledge } from "./knowledge.js";
import type { KindSeen, KindsFound } from "./kinds-watch.js";
import { KIND_HEADS, KINDS_UNSEEN } from "./new-teases.js";
import { SaveWatch } from "./save-watch.js";
import {
  amount,
  callerOf,
  crashKey,
  type Finding,
  partOf,
  type Search,
  type Step,
  stepsOf,
  type Target,
} from "./search.js";
import { LIMITS, watching, type World } from "./world.js";

function sameFinding(search: Search, world: World | null, finding: Finding): boolean {
  if (world === null) return false;
  const { stop } = world;
  if (finding.kind === "save") return world.faults.some(({ what }) => what === finding.what);
  if (isFailure(finding.kind)) {
    if (stop.kind !== "failed") return false;
    const crash = crashKey(world);
    const key = `${crash} by ${callerOf(world)}`;
    return finding.caller === -1
      ? finding.key === `${crash} by others` && !search.findings.has(key)
      : finding.key === key;
  }
  if (finding.kind === "frozen") return stop.kind === "frozen";
  if (finding.kind === "stuck")
    return stop.kind === "stuck" && finding.key === `stuck@${world.view.place}`;
  return stop.kind === "broken";
}

/** Plays `way` again, with the watch at every wait where that found `finding`. */
function playedAgain(search: Search, finding: Finding, way: readonly Witness[]): World | null {
  watching.save = finding.kind === "save" ? new SaveWatch(true) : null;
  try {
    return search.replay(way);
  } finally {
    watching.save = null;
  }
}

/**
 * Leaves out steps of a finding's way as long as the same finding returns, for at most `ms`. `message` is what the
 * finding says at the end of that way, since the same crash names other values on another way.
 */
export function shorten(
  search: Search,
  finding: Finding,
  ms: number,
): { steps: Step[]; replayed: boolean; message: string } {
  let steps = stepsOf(finding.path);
  let { message } = finding;
  const returns = (way: Step[]): boolean => {
    const world = playedAgain(search, finding, way);
    if (!sameFinding(search, world, finding)) return false;
    steps = way;
    if (finding.kind === "save")
      ({ message } = world!.faults.find(({ what }) => what === finding.what)!);
    else if (world?.stop.kind === "failed") ({ message } = world.stop.failure);
    return true;
  };
  if (!returns(steps)) return { steps, replayed: false, message };
  const until = performance.now() + ms;
  for (let size = Math.ceil(steps.length / 2); size >= 1;) {
    const { length } = steps;
    for (let at = steps.length - size; at >= 0 && performance.now() < until; at -= size) {
      returns([...steps.slice(0, at), ...steps.slice(at + size)]);
    }
    // One step can become needless once a later one is gone, so single steps are tried until none goes.
    if (size > 1) size = Math.ceil(size / 2);
    else if (steps.length === length) size = 0;
  }
  return { steps, replayed: true, message };
}

/** Whether the finding returns when the autoplayer does each wait by itself, not through the session's `playOn`. */
function sameElsewhere(search: Search, steps: readonly Witness[], finding: Finding): boolean {
  LIMITS.playOn = !LIMITS.playOn;
  try {
    return sameFinding(search, playedAgain(search, finding, steps), finding);
  } finally {
    LIMITS.playOn = !LIMITS.playOn;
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
  readonly instructions: { reached: number; reachable: number; all: number };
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
  readonly longestSessionHours: number;
  readonly stoppedBy: string;
  readonly lastNews: { step: number; seconds: number };
  readonly findings: readonly Found[];
  /** What earlier reports found and did not show this time, kept so that the next play tries it again. */
  readonly earlier: readonly Past[];
  /** What playing the earlier finds again took, before the search, and how many instructions that alone reached. */
  readonly replayed: Search["replayed"];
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
}

interface Watched {
  readonly name: "save" | "kinds";
  /** For `kinds` the stores, those of the plays with a changed value from outside among them, as in `lost`. */
  readonly looks: number;
  /** For `save`: how many waits play came to, and at how many of them it looked. */
  readonly waits?: SaveWatch["waits"];
  /**
   * For `kinds`: the places it saw filled, those that a single line filled, the stores it could not look at because it
   * did not know the call, and the plays in which GOD gave a value from outside another kind.
   */
  readonly places?: { readonly filled: number; readonly single: number };
  readonly lost?: number;
  readonly changed?: { readonly plays: number; readonly left: number };
  /** For `kinds` only those plays: a store is too small to time. */
  readonly seconds: number;
}

/** A place that held several kinds; `KindsFound` says what each field is. */
export interface KindPlace extends Omit<KindsFound, "seen"> {
  readonly seen: readonly (Pick<KindSeen, "kind" | "visits" | "plays"> & {
    /** The line that brought it, or `null` where only the value standing there was seen. */
    readonly at: string | null;
    /** The inputs on the way play first took there; `null` where that is not known. */
    readonly way: readonly string[] | null;
    /** What GOD had put into which line's value from outside, where it came only after that. */
    readonly changed: { readonly at: string; readonly kind: string } | null;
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

/** `steps` as a report keeps them, and what the player does in them. */
function told(search: Search, path: readonly Step[]): { steps: Witness[]; way: string[] } {
  const steps: Witness[] = [];
  search.replay(path, steps);
  return { steps, way: steps.flatMap(({ input }) => (input.do === "start" ? [] : [input.key])) };
}

export function reportOf(search: Search): Report {
  const { script, seen } = search;
  const reach = script.knowledge.reachable;
  const lines = new Map<string, boolean>();
  let reached = 0;
  let total = 0;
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
  }
  const freezesSeen = [...search.findings.values()]
    .filter(({ kind, earlier }) => kind === "frozen" && !earlier)
    .slice(6);
  const findings = [...search.findings.values()]
    .filter((finding) => !freezesSeen.includes(finding))
    .map((finding): Found => {
      const { steps: path, replayed, message: said } = shorten(search, finding, 1500);
      const { steps, way } = told(search, path);
      let kind: Found["kind"] = finding.kind;
      let message = said;
      if (kind === "frozen" && replayed) {
        // The fuel is this tool's own limit, so a freeze must outlast a much larger one.
        LIMITS.fuel *= 20;
        if (!sameFinding(search, search.replay(steps), finding)) {
          kind = "slow";
          message = "The script runs very long here before it waits for the player or the clock.";
        }
        LIMITS.fuel /= 20;
      }
      const at = finding.instruction === null ? null : lineOf(script, finding.instruction);
      const { caller = null } = finding;
      const calledAt = caller === null || caller < 0 ? null : lineOf(script, caller);
      const end = isFailure(kind) ? search.replay(steps) : null;
      return {
        kind,
        code: finding.code,
        at,
        ...standing(script, finding.instruction),
        ...(end === null ? {} : { part: partOf(end) }),
        ...(finding.what === undefined ? {} : { part: finding.what }),
        ...(calledAt === null ? {} : { calledAt, calledBy: script.wording.at(calledAt) }),
        message,
        seen: finding.seen,
        earlier: finding.earlier,
        replayed: replayed && (kind === "slow" || sameElsewhere(search, steps, finding)),
        behind: isFailure(kind) ? shareBehind(search, finding.instruction) : 0,
        way,
        steps,
      };
    });
  // One freeze per line: a loop without end before a long count, and of two the one that is told in fewer words.
  const freezes = new Map<string, (typeof findings)[number]>();
  const words = ({ way }: Found): number => way.join().length;
  for (const found of findings) {
    if (found.kind !== "frozen" && found.kind !== "slow") continue;
    const known = freezes.get(found.at!);
    const better =
      known === undefined ||
      (known.kind === found.kind ? words(found) < words(known) : found.kind === "frozen");
    const earlier = found.earlier === true || known?.earlier === true;
    freezes.set(found.at!, { ...(better ? found : known), earlier });
  }
  const others = findings.filter(({ kind }) => kind !== "frozen" && kind !== "slow");
  findings.splice(0, Infinity, ...others, ...freezes.values());
  const { ms, path } = search.longest;
  if (ms > LONG_MS) {
    const { steps, way } = told(search, stepsOf(path));
    const last = steps.findLastIndex(({ input }) => input.do === "again");
    const end = search.replay(steps);
    findings.push({
      kind: "long",
      code: "LONG",
      at: null,
      ...standing(script, end === null ? null : Math.floor(end.place / 2)),
      message: `A session took ${duration(ms)} to play. Is that intended?`,
      seen: search.long,
      earlier: search.longAgain,
      replayed: end?.sceneMs === ms,
      behind: 0,
      way: last < 0 ? way : steps.slice(last + 1).map(({ input }) => input.key),
      steps,
    });
  }
  // The search may have met by another way what the earlier one no longer leads to.
  const met = new Set(
    findings.flatMap((found) => {
      const { part: _part, calledBy: _calledBy, ...older } = found;
      return [found, { ...found, line: null }, older, { ...older, line: null }].map(faultOf);
    }),
  );
  const reachedLines = [...lines.values()].filter(Boolean).length;
  return {
    name: script.name,
    instructions: { reached, reachable: total, all: reach.length },
    lines: { reached: reachedLines, reachable: lines.size },
    percent: +((100 * reached) / total).toFixed(1),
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
    earlier: search.past.filter((past) => !met.has(faultOf(past))),
    replayed: search.replayed,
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
    ],
    kinds: search.kinds.map((found) => ({
      ...found,
      seen: found.seen.map(({ kind, visits, plays, instruction, way, change }) => ({
        kind,
        visits,
        plays,
        at: instruction === null ? null : lineOf(script, instruction),
        way:
          way === undefined
            ? null
            : stepsOf(way).flatMap(({ input }) => (input.do === "start" ? [] : [input.key])),
        changed: change === null ? null : { at: lineOf(script, change.at), kind: change.kind },
      })),
    })),
  };
}

/** What a watch did, in words. */
function watchedText({ name, looks, waits, places, lost, changed, seconds }: Watched): string {
  if (waits !== undefined)
    return `${name} (looked ${looks} times, at ${waits.looked} of ${waits.met} waits, ${seconds} s)`;
  return `${name} (looked at ${looks} stores into ${places!.filled} places, ${places!.single} of them filled by one line only, and could not at ${lost} more; ${changed!.plays} plays with another value from outside, ${changed!.left} left to try, ${seconds} s)`;
}

/** `way` for a reader: its first and last steps where it is long. */
function wayText(way: readonly string[]): string {
  const shown =
    way.length > 14
      ? [...way.slice(0, 7), `... ${way.length - 14} more ...`, ...way.slice(-7)]
      : way;
  return shown.join(" > ") || "start";
}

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
        const after =
          changed === null ? "" : `, after GOD put a ${changed.kind} into what ${changed.at} reads`;
        const reached = way === null ? "" : `; way: ${wayText(way)}`;
        out.push(`      ${kind} ${by}${after}${reached}`);
      }
    }
  }
  return [...out, `  The watch on kinds does not see: ${KINDS_UNSEEN}.`];
}

/** What a report says of the line of `instruction`, by which a later play finds it in a script that changed. */
function standing(
  script: Script,
  instruction: number | null,
): Pick<Found, "line" | "count" | "twins" | "does"> {
  if (instruction === null) return { line: null };
  const { plan, wording } = script;
  const at = lineOf(script, instruction);
  const line = wording.at(at);
  const twins = wording.linesOf(line).length;
  return {
    line,
    count: wording.count(at),
    twins,
    does: plan.instructions[instruction]?.kind ?? null,
  };
}

/** The report as text; `limit` caps each list but those of the finds, of this play and of earlier ones. */
export function textOf(report: Report, limit = 12): string {
  const { places, crashed, tried, never } = report.risks;
  const out = [
    `${report.name}: ${report.percent}% of the reachable code, ${report.percentOfAll}% of all (${report.instructions.reached} of ${report.instructions.reachable} of ${report.instructions.all} instructions, ${report.lines.reached} of ${report.lines.reachable} reachable lines)`,
    `  ${report.seconds} s, ${report.steps} steps (${report.stepsPerSecond}/s), ${report.sessions} sessions, ${report.ends} ended; stopped by ${report.stoppedBy}, last news at ${report.lastNews.seconds} s; longest session ${report.longestSessionHours} h`,
    `  places of the kinds it checks where a value can crash the script: ${places}; ${crashed} crashed, ${tried.length} ran without a crash, ${never.length} never ran`,
    `  watches: ${report.watches.map(watchedText).join(", ") || "none"}`,
  ];
  const { finds, shown: again, steps, seconds } = report.replayed;
  const past = new Map<string, Past>();
  for (const each of report.earlier)
    if (past.get(faultOf(each))?.state !== "unsure") past.set(faultOf(each), each);
  if (finds > 0) {
    const gone = [...past.values()].filter(({ state }) => state === "gone").length;
    const searched = finds - again - past.size;
    out.push(
      `  ${finds} earlier finds played again first (${steps} steps, ${seconds.toFixed(1)} s): ${again} shown again, ${searched > 0 ? `${searched} met by the search alone, ` : ""}${gone} gone, ${past.size - gone} unsure`,
    );
  }
  if (report.contradictions > 0)
    out.push(`  ${report.contradictions} instructions ran that the control flow does not lead to`);
  for (const found of report.findings) {
    out.push(
      `  FOUND ${found.kind} ${found.code} at ${found.at ?? "?"}${typeof found.calledAt === "string" ? `, called at ${found.calledAt}` : ""} (${found.earlier === true ? "known, " : ""}${found.seen}x${found.replayed ? "" : ", NOT REPLAYED"}): ${found.message.slice(0, 200)}`,
    );
    if (isFailure(found.kind) && found.part && !found.message.includes(found.part))
      out.push(`    in: ${found.part.replaceAll(/\s+/gu, " ")}`);
    out.push(`    way: ${wayText(found.way)}`);
    if (found.behind > 0)
      out.push(`    no session got past it: ${found.behind}% of the reachable code lies behind it`);
  }
  for (const { state, kind, code, at, calledAt, message, why } of past.values())
    out.push(
      `  ${state === "gone" ? "GONE" : "UNSURE"} ${kind} ${code}, last seen at ${at ?? "?"}${typeof calledAt === "string" ? `, called at ${calledAt}` : ""}: ${message.slice(0, 200)}`,
      state === "gone"
        ? `    the same answers and the same luck no longer lead to it: ${why}`
        : `    its way could not be played as it was: ${why}`,
    );
  out.push(...kindsText(report));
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

/**
 * The share of the reachable code, in percent, that no run gets to because each session that came to `instruction` ended
 * there; 0 where one went on.
 */
function shareBehind({ seen, script }: Search, instruction: number | null): number {
  const { flow, knowledge, plan } = script;
  if (instruction === null) return 0;
  const went = flow.successors(instruction);
  // A `goto` to a computed place names no target here, so whether one went on is not known.
  if (went.some(({ edge, target }) => edge.kind === "computed" || seen[target ?? -1] === 1))
    return 0;
  // A `return` goes on where its function was called.
  const inside = flow.functionOf(instruction)?.id;
  const returns = went.some(({ edge }) => edge.kind === "return");
  const wentBack = plan.instructions.some(
    (each) =>
      each.kind === "callFunction" &&
      each.functionId === inside &&
      seen[each.returnInstruction] === 1,
  );
  if (returns && wentBack) return 0;
  const without = new Knowledge(plan, flow, new Set([instruction])).reachable;
  const reachable = knowledge.reachable.reduce((sum, each) => sum + each, 0);
  const left = without.reduce((sum, each) => sum + each, 0);
  return +((100 * (reachable - left)) / reachable).toFixed(1);
}
