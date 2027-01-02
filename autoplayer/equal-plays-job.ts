// A job of `equal-plays.ts`: plays its pairs, each on both checkouts, and compares the reports.
//   node equal-plays-job.js JOBS PACKS SET OUT BASE_CHECKOUT HEAD_CHECKOUT STEPS PART
// JOBS has a line of `HASH-SEED` for each job, and PACKS hold `SET/HASH`. OUT/pairs/HASH-SEED.json is a `Pair`, there as
// soon as that pair begins; what its plays left lies in OUT/plays, unless the reports are equal.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { commandOf, type Ended, isReport, outcomeOf, PLAY_SECONDS, runNode } from "./both-sets.js";
import type { Report } from "./report.js";
import { unpack } from "./new-teases.js";
import { publish } from "./runs.js";

/** No time passes for a play, so that none of its limits in time decides how far it goes or what it still tries. */
const STANDS_STILL = `data:text/javascript,${encodeURIComponent(
  "process.cpuUsage = () => ({ user: 0, system: 0 }); performance.now = () => 0;",
)}`;
/** So many of a pair's differences are kept, and so much of each value; the reports themselves have the rest. */
const KEPT = 20;
const LONGEST = 200;

interface Difference {
  /** The value's place in the report, as `findings[0].message`. */
  readonly path: string;
  /** Both values as JSON, cut short; `undefined` in words where a side has none. */
  readonly base: string;
  readonly head: string;
}

type Side = "base" | "head";
/** `refused`: the package does not compile. `failed`: the play did not end well, whatever it left. */
type End = "played" | "refused" | "failed";

/** Why a side failed. `overran`: its play was ended at the limit of processor time. `cut`: the job ended before it did. */
interface Failure {
  readonly kind: "ended" | "overran" | "cut";
  readonly why: string;
}

/** One package with one seed, played on both checkouts. */
export interface Pair {
  readonly base: End;
  readonly head: End;
  /** Of each side that failed; a result from before #9838 has none. */
  readonly failures?: Readonly<Partial<Record<Side, Failure>>>;
  /** Where both played: how many values differ in each field of the report, and the first of them. */
  readonly fields: Readonly<Record<string, number>>;
  readonly first: readonly Difference[];
}

const isParts = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;
const text = (value: unknown): string => (JSON.stringify(value) ?? "undefined").slice(0, LONGEST);

/** Every value at which two reports differ, those inside a list or an object each by itself. */
function* differencesOf(base: unknown, head: unknown, path = ""): Generator<Difference> {
  if (base === head) return;
  if (isParts(base) && isParts(head) && Array.isArray(base) === Array.isArray(head)) {
    for (const key of new Set([...Object.keys(base), ...Object.keys(head)])) {
      const below = Array.isArray(base) ? `${path}[${key}]` : path === "" ? key : `${path}.${key}`;
      yield* differencesOf(base[key], head[key], below);
    }
    return;
  }
  yield { path, base: text(base), head: text(head) };
}

/** How one side of a pair came out. */
interface Played {
  readonly end: End;
  readonly failure?: Failure;
  readonly report: Report | null;
}
const failed = (kind: Failure["kind"], why: string): Played => ({
  end: "failed",
  failure: { kind, why },
  report: null,
});
const PLAYING = failed("cut", "its job ended during the play");
const NOT_BEGUN = failed("cut", "not begun");

/** How a play without a sound end came to it; what it printed can hold text of the Tease, and stays in OUT/plays. */
const unsound = ({ status, signal }: Ended): Played =>
  signal === "SIGXCPU"
    ? failed("overran", `over ${PLAY_SECONDS} s of processor time`)
    : failed("ended", signal ?? (status === 0 ? "no report" : `exit ${status}`));

function pairOf(base: Played, head: Played): Pair {
  const fields: Record<string, number> = {};
  const first: Difference[] = [];
  if (base.report !== null && head.report !== null)
    for (const each of differencesOf(base.report, head.report)) {
      const [field] = each.path.split(/[.[]/u);
      fields[field!] = (fields[field!] ?? 0) + 1;
      if (first.length < KEPT) first.push(each);
    }
  const failures = {
    ...(base.failure && { base: base.failure }),
    ...(head.failure && { head: head.failure }),
  };
  const ends = { base: base.end, head: head.end, fields, first };
  return base.failure || head.failure ? { ...ends, failures } : ends;
}

/** Plays one pair and publishes what came of it: before each play what stands if the job ends during that. */
export function playPair(
  hash: string,
  seed: number,
  packages: string,
  out: string,
  checkouts: Readonly<Record<"base" | "head", string>>,
  options: readonly string[],
): Pair {
  const name = `${hash}-${seed}`;
  const left = join(out, "plays", name);
  const tell = (base: Played, head: Played): Pair => {
    const pair = pairOf(base, head);
    publish(out, "pairs", name, pair);
    return pair;
  };
  const play = (side: Side): Played => {
    const [path, to] = [join(packages, hash), join(left, side)];
    const given = commandOf(checkouts[side], path, to, [...options, "--seed", String(seed)]);
    const ended = runNode(["--import", STANDS_STILL, ...given]);
    const outcome = outcomeOf(path, to, ended);
    if (outcome === null) return unsound(ended);
    return isReport(outcome)
      ? { end: "played", report: outcome }
      : { end: "refused", report: null };
  };
  tell(PLAYING, NOT_BEGUN);
  const base = play("base");
  tell(base, PLAYING);
  const pair = tell(base, play("head"));
  if (pair.base === "played" && pair.head === "played" && pair.first.length === 0)
    rmSync(left, { recursive: true });
  return pair;
}

if (import.meta.main) {
  const [jobs, packs, set, out, base, head, steps, part] = process.argv.slice(2);
  const scratch = process.env.SX_SCRATCH ?? out!;
  const options = ["--steps", steps!, "--cache", join(scratch, "cache")];
  const names = readFileSync(jobs!, "utf8").split("\n")[Number(part)]!.split(" ");
  const checkouts = { base: base!, head: head! };
  const packages = join(scratch, "packages");
  const hashes = names.map((name) => name.split("-")[0]!);
  unpack(packs!, hashes, packages);
  for (const [index, name] of names.entries()) {
    const [, seed] = name.split("-");
    playPair(hashes[index]!, Number(seed), join(packages, set!), out!, checkouts, options);
  }
}
