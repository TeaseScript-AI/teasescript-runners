// A job of `equal-plays.ts`: plays its part of the pairs, each on both checkouts, and compares the reports.
//   node equal-plays-job.js PAIRS PACKS SET OUT BASE_CHECKOUT HEAD_CHECKOUT STEPS PART OF
// PAIRS has a line `HASH-SEED` for each, and PACKS hold `SET/HASH`. OUT/pairs/HASH-SEED.json is a `Pair`, there as soon as
// that pair has ended; what its plays left lies in OUT/plays, unless the reports are equal.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { commandOf, isReport, outcomeOf, runNode } from "./both-sets.js";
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

/** `refused`: the package does not compile. `failed`: the play did not end well, whatever it left. */
type End = "played" | "refused" | "failed";

/** One package with one seed, played on both checkouts. */
export interface Pair {
  readonly base: End;
  readonly head: End;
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

export function playPair(
  hash: string,
  seed: number,
  packages: string,
  out: string,
  checkouts: Readonly<Record<"base" | "head", string>>,
  options: readonly string[],
): Pair {
  const left = join(out, "plays", `${hash}-${seed}`);
  const [base, head] = (["base", "head"] as const).map((side) => {
    const [path, to] = [join(packages, hash), join(left, side)];
    const play = commandOf(checkouts[side], path, to, [...options, "--seed", String(seed)]);
    const outcome = outcomeOf(path, to, runNode(["--import", STANDS_STILL, ...play]));
    const end: End = isReport(outcome) ? "played" : outcome === null ? "failed" : "refused";
    return { end, report: isReport(outcome) ? outcome : null };
  });
  const fields: Record<string, number> = {};
  const first: Difference[] = [];
  if (base!.report !== null && head!.report !== null) {
    for (const each of differencesOf(base!.report, head!.report)) {
      const [field] = each.path.split(/[.[]/u);
      fields[field!] = (fields[field!] ?? 0) + 1;
      if (first.length < KEPT) first.push(each);
    }
    if (first.length === 0) rmSync(left, { recursive: true });
  }
  return { base: base!.end, head: head!.end, fields, first };
}

if (import.meta.main) {
  const [pairs, packs, set, out, base, head, steps, part, of] = process.argv.slice(2);
  const scratch = process.env.SX_SCRATCH ?? out!;
  const options = ["--steps", steps!, "--cache", join(scratch, "cache")];
  const all = readFileSync(pairs!, "utf8").trim().split("\n");
  // The pairs of one package stand together, so that a job mostly compiles it once.
  const from = (index: number): number => Math.floor((index * all.length) / Number(of));
  const checkouts = { base: base!, head: head! };
  const names = all.slice(from(Number(part)), from(Number(part) + 1));
  const packages = join(scratch, "packages");
  const hashes = names.map((name) => name.split("-")[0]!);
  unpack(packs!, hashes, packages);
  for (const [index, name] of names.entries()) {
    const [, seed] = name.split("-");
    publish(
      out!,
      "pairs",
      name,
      playPair(hashes[index]!, Number(seed), join(packages, set!), out!, checkouts, options),
    );
  }
}
