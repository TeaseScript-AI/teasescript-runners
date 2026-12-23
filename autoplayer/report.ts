// What a run found, for a reader: what it reached of the code a run can reach, each finding with the shortest way a
// player gets there, and what kept the rest closed.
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
function sameElsewhere(search: Search, steps: readonly Step[], finding: Finding): boolean {
  LIMITS.playOn = !LIMITS.playOn;
  try {
    return sameFinding(search.replay(steps), finding);
  } finally {
    LIMITS.playOn = !LIMITS.playOn;
  }
}

/** A session longer than this is worth a question to the script's creator. */
const LONG_MS = 24 * 3_600_000;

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
  readonly unreached: readonly string[];
  readonly missed: readonly string[];
  readonly contradictions: number;
  readonly curve: Search["curve"];
}

/** A finding as a reader gets it. `slow`: a freeze that ends after all; `long`: a session of days. */
interface Found {
  readonly kind: Finding["kind"] | "slow" | "long";
  readonly code: string;
  readonly at: string | null;
  readonly message: string;
  readonly seen: number;
  readonly replayed: boolean;
  /** For a crash no session got past: the share of the reachable code that lies behind it, in percent. */
  readonly behind: number;
  readonly way: readonly string[];
  /** The same way with every answer and every outcome of chance, for `Search.replay`. */
  readonly steps: readonly Witness[];
}

type Witness = Pick<Step, "input" | "draws">;

const witness = (steps: readonly Step[]): Witness[] =>
  steps.map(({ input, draws }) => ({ input, draws }));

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
    .filter(({ kind }) => kind === "frozen")
    .slice(6);
  const findings = [...search.findings.values()]
    .filter((finding) => !freezesSeen.includes(finding))
    .map((finding): Found => {
      const { steps, replayed, message: said } = shorten(search, finding, 1500);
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
      return {
        kind,
        code: finding.code,
        at: finding.instruction === null ? null : lineOf(script, finding.instruction),
        message,
        seen: finding.seen,
        replayed: replayed && (kind === "slow" || sameElsewhere(search, steps, finding)),
        behind: kind === "crash" ? shareBehind(search, finding.instruction) : 0,
        way: steps.map(({ input }) => input.key),
        steps: witness(steps),
      };
    });
  // One freeze per line: a loop without end before a long count, and of two the one that is told in fewer words.
  const freezes = new Map<string, (typeof findings)[number]>();
  const told = ({ way }: Found): number => way.join().length;
  for (const found of findings) {
    if (found.kind !== "frozen" && found.kind !== "slow") continue;
    const known = freezes.get(found.at!);
    if (
      known === undefined ||
      (known.kind === found.kind ? told(found) < told(known) : found.kind === "frozen")
    )
      freezes.set(found.at!, found);
  }
  const kept = findings.filter(
    (found) => !["frozen", "slow"].includes(found.kind) || freezes.get(found.at!) === found,
  );
  findings.splice(0, Infinity, ...kept);
  const { ms, path } = search.longest;
  if (ms > LONG_MS) {
    const steps = stepsOf(path);
    const last = steps.findLastIndex(({ input }) => input.do === "again");
    findings.push({
      kind: "long",
      code: "LONG",
      at: null,
      message: `A session took ${duration(ms)} to play. Is that intended?`,
      seen: 1,
      replayed: search.replay(steps)?.sceneMs === ms,
      behind: 0,
      way: steps.slice(last + 1).map(({ input }) => input.key),
      steps: witness(steps),
    });
  }
  const reachedLines = [...lines.values()].filter(Boolean).length;
  return {
    name: script.name,
    instructions: { reached, reachable: total, all: reach.length },
    lines: { reached: reachedLines, reachable: lines.size },
    percent: +((100 * reached) / total).toFixed(1),
    percentOfAll: +((100 * reached) / reach.length).toFixed(1),
    seconds: +search.seconds.toFixed(1),
    loadMs: Math.round(script.loadMs),
    steps: search.steps,
    stepsPerSecond: Math.round(search.steps / Math.max(0.001, search.seconds)),
    sessions: search.sessions,
    ends: search.ends,
    longestSessionHours: +(search.longest.ms / 3_600_000).toFixed(2),
    stoppedBy: search.stoppedBy,
    lastNews: { step: search.lastNews, seconds: search.curve.at(-1)?.seconds ?? 0 },
    findings,
    unreached: [...lines].filter(([, ran]) => !ran).map(([line]) => line),
    missed: search.missed.map((target) => missed(script, target)),
    contradictions,
    curve: search.curve,
  };
}

/** The report as text; `limit` caps each list. */
export function textOf(report: Report, limit = 12): string {
  const out = [
    `${report.name}: ${report.percent}% of the reachable code, ${report.percentOfAll}% of all (${report.instructions.reached} of ${report.instructions.reachable} of ${report.instructions.all} instructions, ${report.lines.reached} of ${report.lines.reachable} reachable lines)`,
    `  ${report.seconds} s, ${report.steps} steps (${report.stepsPerSecond}/s), ${report.sessions} sessions, ${report.ends} ended; stopped by ${report.stoppedBy}, last news at ${report.lastNews.seconds} s; longest session ${report.longestSessionHours} h`,
  ];
  if (report.contradictions > 0)
    out.push(`  ${report.contradictions} instructions ran that the control flow does not lead to`);
  for (const found of report.findings) {
    out.push(
      `  FOUND ${found.kind} ${found.code} at ${found.at ?? "?"} (${found.seen}x${found.replayed ? "" : ", NOT REPLAYED"}): ${found.message.slice(0, 200)}`,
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
