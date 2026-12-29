// A job of `new-teases.ts`: plays every N-th package of a folder with `new/HASH` and `old/HASH`, and tells which finds
// the older one has too.
//   node both-sets.js FOLDER OUT NEW_CHECKOUT OLD_CHECKOUT PART OF SECONDS [all]
// OUT/played/HASH.json is a `Played`; the autoplayer's own reports lie beside it in OUT/new-SEED and OUT/old.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { faultOf, type Found, isFailure } from "./earlier.js";
import { scriptsOf, SEEDS, textOf } from "./new-teases.js";
import type { KindPlace, Report } from "./report.js";

/**
 * Whether the older set has a find of the new one. `like`: only one of that kind on another line or by another way.
 * `gone` and `unsure` as `Past` has them; `unseen`: a search of the older set did not come to it; `refused`, `failed`,
 * `none`: that does not compile, was not played to the end, or lacks the package.
 */
export type Older =
  "same" | "like" | "gone" | "unsure" | "unclear" | "unseen" | "refused" | "failed" | "none";

interface Find extends Pick<Found, "kind" | "code" | "at" | "message" | "way" | "replayed"> {
  readonly calledAt: string | null;
  readonly seeds: readonly number[];
  readonly older: Older;
  /** How long the session took, for a long one, and the older set's longest. */
  readonly length: string | null;
  readonly olderLength: string | null;
}

export interface Played {
  readonly hash: string;
  /** `unchanged`: both compile, with the same scripts. `failed`: the autoplayer brought no report. */
  readonly state: "played" | "refused" | "unchanged" | "failed";
  /** The paths of the scripts, in order. */
  readonly files: readonly string[];
  /** The first compile error. */
  readonly refusal: Refusal | null;
  readonly older: "played" | "refused" | "none" | "failed";
  /** The better seed's share of the reachable code. */
  readonly percent: number;
  readonly olderPercent: number | null;
  /** The lines that no seed reached. */
  readonly unreached: readonly string[];
  readonly finds: readonly Find[];
  /** The watches that were on, for each seed. */
  readonly watches: readonly Pick<
    Report["watches"][number],
    "name" | "waits" | "places" | "looks" | "lost"
  >[];
  /** The places that held several kinds, of all seeds together. */
  readonly kinds: readonly KindsPlayed[];
}

export interface KindsPlayed extends KindPlace {
  readonly seeds: readonly number[];
  readonly older: Older;
}

interface Refusal {
  readonly code: string;
  readonly at: string;
}

export type Outcome = Report | Refusal | null;

export const isReport = (outcome: Outcome | undefined): outcome is Report =>
  outcome !== null && outcome !== undefined && "findings" in outcome;
const isRefusal = (outcome: Outcome | undefined): outcome is Refusal =>
  outcome !== null && outcome !== undefined && "at" in outcome;

/** The arguments of Node for a play of one package with a checkout's autoplayer, which can be an older one. */
export const commandOf = (
  checkout: string,
  path: string,
  out: string,
  given: readonly string[],
): string[] => [join(checkout, "dist/autoplayer/play.js"), "--out", out, ...given, path];

/** The longest a play may last, in milliseconds. */
export const PLAY_MS = 240_000;

/** How the play of `path` into `out` ended, and what it printed. */
export interface Ended {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
}

export function outcomeOf(
  path: string,
  out: string,
  { stdout, stderr, status, signal }: Ended,
): Outcome {
  const [, code, at] = /does not compile: (\S+) (.*?:\d+): /u.exec(stdout) ?? [];
  if (code !== undefined && at !== undefined) return { code, at };
  const report = join(out, `${basename(path)}.json`);
  if (existsSync(report)) {
    // EVIDENCE: `play.js` writes this file, from a `Report`.
    return JSON.parse(readFileSync(report, "utf8")) as Report;
  }
  mkdirSync(out, { recursive: true });
  const end = `exit ${status}, signal ${signal}`;
  writeFileSync(join(out, `${basename(path)}.failed.txt`), `${end}\n${stdout}\n${stderr}`);
  return null;
}

function play(checkout: string, path: string, out: string, given: readonly string[]): Outcome {
  const ended = spawnSync(process.execPath, commandOf(checkout, path, out, given), {
    encoding: "utf8",
    timeout: PLAY_MS,
    maxBuffer: 2 ** 28,
  });
  return outcomeOf(path, out, ended);
}

const lengthOf = ({ kind, message }: Found): string | null =>
  kind === "long" ? (/took (.+) to play/u.exec(message)?.[1] ?? null) : null;

/**
 * What two checkouts both call one kind: a freeze is `slow` where a longer wait ended it, which hangs on the machine,
 * and `ours` is a `crash` to an older checkout.
 */
const kindOf = ({ kind, code }: Found): string =>
  `${kind === "slow" ? "frozen" : isFailure(kind) ? "crash" : kind} ${code}`;

/** The watches that were on in `report`; one of before there were any names none. */
const watchesOf = ({ watches = [] }: Partial<Report>): Report["watches"] => watches;
/** The places that held several kinds; a report of before there was that watch has none. */
export const kindsOf = ({ kinds = [] }: Partial<Report>): Report["kinds"] => kinds;

const hasWatch = (report: Report, wanted: string): boolean =>
  watchesOf(report).some(({ name }) => name === wanted);
/** Why an older outcome says nothing about a find, or `null` where it is a report. */
const noReport = (older: Outcome | undefined): Older | null =>
  older === undefined ? "none" : older === null ? "failed" : isReport(older) ? null : "refused";

/** Whether `steps` are some of those of `way`, in order: the same answers to the same questions. */
function isPartOf(steps: Found["steps"], way: Found["steps"]): boolean {
  const keys = (all: Found["steps"]): string[] =>
    all.map(({ input, line = "" }) => `${input.do === "start" ? "start" : input.key} ${line}`);
  const wanted = keys(steps);
  let met = 0;
  for (const key of keys(way)) if (key === wanted[met]) met += 1;
  return met === wanted.length;
}

/** Whether `older`, a play of the older set that began with the finds of the new one, shows `found`. */
export function inOlder(found: Found, older: Outcome | undefined): Older {
  if (!isReport(older)) return noReport(older)!;
  // An older autoplayer, or one with the watch off, does not see what a save loses.
  if (found.kind === "save" && !hasWatch(older, "save")) return "unclear";
  const alike = older.findings.filter((each) => kindOf(each) === kindOf(found));
  const where = ({ line, part = "", calledBy = "" }: Found): string =>
    JSON.stringify([line, part, calledBy]);
  // An older play can take another crash of this kind for the find, where that one's line is not in its script.
  const same = (each: Found): boolean =>
    found.kind === "long" ||
    (found.kind === "save" && faultOf(each) === faultOf(found)) ||
    (where(each) === where(found) && isPartOf(each.steps, found.steps));
  if (alike.some(same)) return "same";
  const past = older.earlier
    .filter((each) => faultOf(each) === faultOf(found))
    .map(({ state }) => state);
  if (past.includes("unsure")) return "unsure";
  if (past.includes("gone")) return "gone";
  return alike.length > 0 ? "like" : "unclear";
}

/** Whether the place `found` held the same kinds in `older`: another search, which can also have missed it. */
function kindsInOlder(found: KindPlace, older: Outcome | undefined): Older {
  if (!isReport(older)) return noReport(older)!;
  const held = ({ place, about, seen }: KindPlace): string =>
    JSON.stringify([place, about, [...new Set(seen.map(({ kind }) => kind))].sort()]);
  if (kindsOf(older).some((each) => held(each) === held(found))) return "same";
  return hasWatch(older, "kinds") ? "unseen" : "unclear";
}

export function playPackage(
  hash: string,
  folder: string,
  out: string,
  checkouts: Readonly<Record<"new" | "old", string>>,
  options: readonly string[],
  all = false,
): Played {
  const [now, before] = [join(folder, "new", hash), join(folder, "old", hash)];
  const files = scriptsOf(now);
  const has = existsSync(before);
  const newOut = (seed: number): string => join(out, `new-${seed}`);
  // To see only whether a script compiles; the last `--steps` counts.
  const oneStep = [...options, "--steps", "1"];
  const told = (state: Played["state"], older: Outcome | undefined): Played => ({
    hash,
    state,
    files,
    refusal: null,
    older:
      older === undefined
        ? "none"
        : older === null
          ? "failed"
          : isReport(older)
            ? "played"
            : "refused",
    percent: 0,
    olderPercent: isReport(older) ? older.percent : null,
    unreached: [],
    finds: [],
    watches: [],
    kinds: [],
  });
  if (has && !all && textOf(now) === textOf(before)) {
    const compile = (side: "new" | "old", path: string): Outcome =>
      play(checkouts[side], path, join(out, `compiles-${side}`), oneStep);
    const older = compile("old", before);
    if (isReport(older) && isReport(compile("new", now))) return told("unchanged", older);
  }
  const plays = [];
  for (const seed of SEEDS) {
    const outcome = play(checkouts.new, now, newOut(seed), [...options, "--seed", String(seed)]);
    plays.push({ seed, outcome });
    if (isRefusal(outcome)) break;
  }
  const refusal = plays.map(({ outcome }) => outcome).find(isRefusal) ?? null;
  const earlier = SEEDS.flatMap((seed) => ["--earlier", newOut(seed)]);
  const older = has
    ? play(checkouts.old, before, join(out, "old"), [
        ...(refusal === null ? options : oneStep),
        ...earlier,
      ])
    : undefined;
  if (refusal !== null) return { ...told("refused", older), refusal };
  const reports = plays.flatMap(({ seed, outcome }) =>
    isReport(outcome) ? [{ seed, report: outcome }] : [],
  );
  if (reports.length < SEEDS.length) return told("failed", older);
  const finds = new Map<string, Find>();
  for (const { seed, report } of reports)
    for (const found of report.findings) {
      const { kind, code, at, calledAt = null, message, way, replayed } = found;
      const known = finds.get(faultOf(found));
      const shorter = known !== undefined && known.way.length <= way.length ? known : null;
      const there = isReport(older) ? older.findings.map(lengthOf).find(Boolean) : null;
      finds.set(faultOf(found), {
        ...(shorter ?? {
          kind,
          code,
          at,
          calledAt,
          message,
          way,
          replayed,
          length: lengthOf(found),
        }),
        seeds: [...(known?.seeds ?? []), seed],
        older: known?.older === "same" ? "same" : inOlder(found, older),
        olderLength: kind === "long" ? (there ?? null) : null,
      });
    }
  const kinds = new Map<string, KindsPlayed>();
  for (const { seed, report } of reports)
    for (const found of kindsOf(report)) {
      const known = kinds.get(found.id);
      const seen = [...(known?.seen ?? [])];
      for (const each of found.seen)
        if (!seen.some(({ at, kind }) => at === each.at && kind === each.kind)) seen.push(each);
      const all = { ...found, seen };
      const seeds = [...(known?.seeds ?? []), seed];
      kinds.set(found.id, { ...all, seeds, older: kindsInOlder(all, older) });
    }
  const [first, ...others] = reports.map(({ report }) => report);
  return {
    ...told("played", older),
    percent: Math.max(...reports.map(({ report }) => report.percent)),
    unreached: first!.unreached.filter((line) =>
      others.every(({ unreached }) => unreached.includes(line)),
    ),
    finds: [...finds.values()],
    watches: reports.flatMap(({ report }) => watchesOf(report)),
    kinds: [...kinds.values()],
  };
}

if (import.meta.main) {
  const [folder, out, now, old, part, of, seconds, all] = process.argv.slice(2);
  const options = ["--seconds", seconds!, "--cache", join(process.env.SX_SCRATCH ?? out!, "cache")];
  mkdirSync(join(out!, "played"), { recursive: true });
  readdirSync(join(folder!, "new"))
    .sort()
    .filter((_, index) => index % Number(of) === Number(part))
    .forEach((hash) => {
      const checkouts = { new: now!, old: old! };
      const played = playPackage(hash, folder!, out!, checkouts, options, all === "all");
      writeFileSync(join(out!, "played", `${hash}.json`), JSON.stringify(played));
    });
}
