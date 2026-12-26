// What a run found, for a reader: what it reached of the code a run can reach, each finding with the shortest way a
// player gets there, and what kept the rest closed.
import { faultOf, type Found, LONG_MS, type Past, type Witness } from "./earlier.js";
import { kindOf, lineOf, type Script } from "./engine.js";
import { Knowledge } from "./knowledge.js";
import {
  amount,
  crashKey,
  type Finding,
  type Search,
  type Step,
  stepsOf,
  type Target,
} from "./search.js";
import { LIMITS, type World } from "./world.js";

function sameFinding(world: World | null, finding: Finding): boolean {
  if (world === null) return false;
  const { stop } = world;
  if (finding.kind === "crash") return stop.kind === "failed" && finding.key === crashKey(world);
  if (finding.kind === "frozen") return stop.kind === "frozen";
  if (finding.kind === "stuck")
    return stop.kind === "stuck" && finding.key === `stuck@${world.view.place}`;
  return stop.kind === "broken";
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
    const world = search.replay(way);
    if (!sameFinding(world, finding)) return false;
    steps = way;
    if (world?.stop.kind === "failed") ({ message } = world.stop.failure);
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
    return sameFinding(search.replay(steps), finding);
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
  readonly missed: readonly string[];
  readonly contradictions: number;
  readonly curve: Search["curve"];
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
        if (!sameFinding(search.replay(steps), finding)) {
          kind = "slow";
          message = "The script runs very long here before it waits for the player or the clock.";
        }
        LIMITS.fuel /= 20;
      }
      const at = finding.instruction === null ? null : lineOf(script, finding.instruction);
      return {
        kind,
        code: finding.code,
        at,
        ...standing(script, finding.instruction),
        message,
        seen: finding.seen,
        earlier: finding.earlier,
        replayed: replayed && (kind === "slow" || sameElsewhere(search, steps, finding)),
        behind: kind === "crash" ? shareBehind(search, finding.instruction) : 0,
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
  const met = new Set(findings.flatMap((found) => [found, { ...found, line: null }]).map(faultOf));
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
    lastNews: { step: search.lastNews, seconds: search.curve.at(-1)?.seconds ?? 0 },
    findings,
    earlier: search.past.filter((past) => !met.has(faultOf(past))),
    replayed: search.replayed,
    prints: script.wording.prints(),
    unreached: [...lines].filter(([, ran]) => !ran).map(([line]) => line),
    missed: search.missed.map((target) => missed(script, target)),
    contradictions,
    curve: search.curve,
  };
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

/** The report as text; `limit` caps each list. */
export function textOf(report: Report, limit = 12): string {
  const out = [
    `${report.name}: ${report.percent}% of the reachable code, ${report.percentOfAll}% of all (${report.instructions.reached} of ${report.instructions.reachable} of ${report.instructions.all} instructions, ${report.lines.reached} of ${report.lines.reachable} reachable lines)`,
    `  ${report.seconds} s, ${report.steps} steps (${report.stepsPerSecond}/s), ${report.sessions} sessions, ${report.ends} ended; stopped by ${report.stoppedBy}, last news at ${report.lastNews.seconds} s; longest session ${report.longestSessionHours} h`,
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
      `  FOUND ${found.kind} ${found.code} at ${found.at ?? "?"} (${found.earlier === true ? "known, " : ""}${found.seen}x${found.replayed ? "" : ", NOT REPLAYED"}): ${found.message.slice(0, 200)}`,
    );
    const way =
      found.way.length > 14
        ? [
            ...found.way.slice(0, 7),
            `... ${found.way.length - 14} more ...`,
            ...found.way.slice(-7),
          ]
        : found.way;
    out.push(`    way: ${way.join(" > ") || "start"}`);
    if (found.behind > 0)
      out.push(`    no session got past it: ${found.behind}% of the reachable code lies behind it`);
  }
  for (const { state, kind, code, at, message, why } of past.values())
    out.push(
      `  ${state === "gone" ? "GONE" : "UNSURE"} ${kind} ${code}, last seen at ${at ?? "?"}: ${message.slice(0, 200)}`,
      state === "gone"
        ? `    the same answers and the same luck no longer lead to it: ${why}`
        : `    its way could not be played as it was: ${why}`,
    );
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
  const without = new Knowledge(plan, flow, new Set([instruction])).reachable;
  const reachable = knowledge.reachable.reduce((sum, each) => sum + each, 0);
  const left = without.reduce((sum, each) => sum + each, 0);
  return +((100 * (reachable - left)) / reachable).toFixed(1);
}
