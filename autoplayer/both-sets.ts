// A job of `new-teases.ts`: plays every N-th package of PACKS, which hold `SET/HASH` for both sets, and tells which finds
// the older one has too.
//   node both-sets.js PACKS OUT NEW_CHECKOUT OLD_CHECKOUT NEW_SET OLD_SET PART OF SECONDS [all]
// OUT/played/HASH.json is a `Played`; the autoplayer's own reports lie beside it in OUT/new-SEED and OUT/old.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  byWay,
  EVIDENCE,
  faultOf,
  type Found,
  isWatched,
  kindOfFault,
  proofOf,
  WATCH_EVIDENCE,
  WATCH_OF,
} from "./earlier.js";
import { packagesIn, scriptsOf, SEEDS, textOf, unpack } from "./new-teases.js";
import { type NeverThere, neverThere } from "./names-watch.js";
import { type KindPlace, percentWithAll, type Report } from "./report.js";
import { publish } from "./runs.js";

/**
 * Whether the older set has a find of the new one. `like`: only one of that kind on another line or by another way.
 * `gone` and `unsure` as `Past` has them; `unseen`: a search of the older set did not come to it; `refused`, `failed`,
 * `none`: that does not compile, was not played to the end, or lacks the package.
 */
export type Older =
  "same" | "like" | "gone" | "unsure" | "unclear" | "unseen" | "refused" | "failed" | "none";

interface Find extends Pick<
  Found,
  "kind" | "code" | "at" | "message" | "way" | "replayed" | "changed"
> {
  readonly calledAt: string | null;
  /** `faultOf`. */
  readonly fault: string;
  readonly seeds: readonly number[];
  readonly older: Older;
  /** How long the session took, for a long one, and the older set's longest. */
  readonly length: string | null;
  readonly olderLength: string | null;
}

export interface Played {
  readonly hash: string;
  /** `unchanged`: both compile, with the same scripts. `failed`: no seed of the new set brought a report. */
  readonly state: "played" | "refused" | "unchanged" | "failed";
  /** The plays that did not end well, in words; what they would have found may lack here. */
  readonly failed: readonly string[];
  /** The paths of the scripts, in order. */
  readonly files: readonly string[];
  /** The first compile error. */
  readonly refusal: Refusal | null;
  readonly older: "played" | "refused" | "none" | "failed";
  /** `Report.percent` of the seed that reached most. */
  readonly percent: number;
  readonly olderPercent: number | null;
  /** The same by `percentWithAll`, which the reports from before #9339 have too. */
  readonly withAll: number;
  readonly olderWithAll: number | null;
  /** The lines that no seed reached. */
  readonly unreached: readonly string[];
  readonly finds: readonly Find[];
  /** The watches that were on, for each seed. */
  readonly watches: readonly Pick<
    Report["watches"][number],
    "name" | "waits" | "places" | "looks" | "lost" | "expressions" | "defaultedJson"
  >[];
  /** The places that held several kinds, of all seeds together. */
  readonly kinds: readonly KindsPlayed[];
  /** The names that a seed asked for and that none held. */
  readonly names: readonly NamePlayed[];
  /** How many more a seed asked for, where another held more names than it kept, so that it may have held them. */
  readonly namesUnsure: number;
}

export interface KindsPlayed extends KindPlace {
  readonly seeds: readonly number[];
  readonly older: Older;
}

interface NamePlayed extends Pick<NeverThere, "holder" | "name" | "at" | "near"> {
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

/** The most time that a play may take, in seconds. */
export const PLAY_SECONDS = 240;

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
  // A play writes its report before its last step, so that one which failed can have left a whole one. One that ended
  // well and wrote a report compiled, whatever that report says.
  if (status === 0) {
    const report = join(out, `${basename(path)}.json`);
    if (existsSync(report)) {
      // EVIDENCE: `play.js` writes this file, from a `Report`.
      return JSON.parse(readFileSync(report, "utf8")) as Report;
    }
    const [, code, at] = /does not compile: (\S+) (.*?:\d+): /u.exec(stdout) ?? [];
    if (code !== undefined && at !== undefined) return { code, at };
  }
  mkdirSync(out, { recursive: true });
  const end = `exit ${status}, signal ${signal}`;
  writeFileSync(join(out, `${basename(path)}.failed.txt`), `${end}\n${stdout}\n${stderr}`);
  return null;
}

/**
 * Runs Node with `command`, and ends it where it took more processor time than `seconds`. What it waits for a processor
 * on a full machine does not count, so that a slow package fails there no sooner. The signal is then `SIGXCPU`, which
 * nothing else sends.
 */
export const runNode = (command: readonly string[], seconds = PLAY_SECONDS): Ended =>
  spawnSync(
    "prlimit",
    [`--cpu=${seconds}:${seconds + 5}`, "--core=0", process.execPath, ...command],
    { encoding: "utf8", maxBuffer: 2 ** 28 },
  );

function play(checkout: string, path: string, out: string, given: readonly string[]): Outcome {
  return outcomeOf(path, out, runNode(commandOf(checkout, path, out, given)));
}

const lengthOf = ({ kind, message }: Found): string | null =>
  kind === "long" ? (/took (?:about )?(.+) to play/u.exec(message)?.[1] ?? null) : null;

/** The watches that were on in `report`; one of before there were any names none. */
const watchesOf = ({ watches = [] }: Partial<Report>): Report["watches"] => watches;
/** The places that held several kinds; a report of before there was that watch has none. */
export const kindsOf = ({ kinds = [] }: Partial<Report>): Report["kinds"] => kinds;

const hasWatch = (report: Report, wanted: string): boolean =>
  watchesOf(report).some(({ name }) => name === wanted);
/** Why an older outcome says nothing about a find, or `null` where it is a report. */
const noReport = (older: Outcome | undefined): Older | null =>
  older === undefined ? "none" : older === null ? "failed" : isReport(older) ? null : "refused";

/** Whether `older`, a play of the older set that began with the finds of the new one, shows `found`. */
export function inOlder(found: Found, older: Outcome | undefined): Older {
  if (!isReport(older)) return noReport(older)!;
  // An autoplayer without this watch, or with it off, does not see what that finds.
  if (isWatched(found.kind) && !hasWatch(older, WATCH_OF[found.kind])) return "unclear";
  // Only of this very find, by a way that it played as it was, does the older set say anything.
  const isAble = isWatched(found.kind)
    ? older.watchEvidence === WATCH_EVIDENCE
    : older.evidence === EVIDENCE;
  const proof = isAble ? proofOf(found) : null;
  const answer = proof === null || !isWatched(found.kind) ? null : older.answers[proof];
  if (answer === "same" || answer === "gone") return answer;
  const isProved = ({ proofs = [] }: Found): boolean => proof !== null && proofs.includes(proof);
  const alike = older.findings.filter((each) => kindOfFault(each) === kindOfFault(found));
  if (alike.some(isProved)) return "same";
  if (older.earlier.some((each) => isProved(each) && each.state === "gone")) return "gone";
  if (alike.some(({ line }) => line === found.line)) return "like";
  if (older.earlier.some((each) => faultOf(each) === faultOf(found) && each.state === "unsure"))
    return "unsure";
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

type Seeded = Readonly<{ seed: number; report: Report }>;

/** Each fault that `reports` found, by the way to it that is worth most. */
function findsIn(reports: readonly Seeded[], older: Outcome | undefined): Find[] {
  const finds = new Map<string, { readonly found: Found; readonly seeds: readonly number[] }>();
  for (const { seed, report } of reports)
    for (const found of report.findings) {
      const known = finds.get(faultOf(found));
      const seeds = [...(known?.seeds ?? []), seed];
      const isKept = known !== undefined && byWay(known.found, found) <= 0;
      finds.set(faultOf(found), { found: isKept ? known.found : found, seeds });
    }
  const there = isReport(older) ? older.findings.map(lengthOf).find(Boolean) : null;
  return [...finds].map(([fault, { found, seeds }]) => {
    const { kind, code, at, calledAt = null, message, way, replayed, changed } = found;
    return {
      kind,
      code,
      at,
      calledAt,
      fault,
      message,
      way,
      replayed,
      ...(changed && { changed }),
      length: lengthOf(found),
      // What the older set says is of the way that is told, not of another seed's.
      older: inOlder(found, older),
      olderLength: kind === "long" ? (there ?? null) : null,
      seeds,
    };
  });
}

/** The places that held several kinds, likewise. */
function kindsIn(reports: readonly Seeded[], older: Outcome | undefined): KindsPlayed[] {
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
  return [...kinds.values()];
}

/** The names that no seed held; `older` says whether they were asked for and never there in the older set too. */
function namesIn(
  reports: readonly Seeded[],
  older: Outcome | undefined,
): Pick<Played, "names" | "namesUnsure"> {
  const runs = reports.flatMap(({ seed, report: { names } }) => (names ? [{ seed, names }] : []));
  const { never, unsure } = neverThere(runs.map(({ names }) => names));
  return {
    names: never.map(({ holder, name, at, near, by }) => ({
      holder,
      name,
      at,
      near,
      seeds: by.map((run) => runs[run]!.seed),
      older: nameInOlder(holder, name, older),
    })),
    namesUnsure: unsure,
  };
}

function nameInOlder(
  holder: NamePlayed["holder"],
  name: string,
  older: Outcome | undefined,
): Older {
  if (!isReport(older)) return noReport(older)!;
  if (older.names === undefined) return "unclear";
  const isThere = older.names.never.some((each) => each.holder === holder && each.name === name);
  return isThere ? "same" : "unseen";
}

export function playPackage(
  hash: string,
  folders: Readonly<Record<"new" | "old", string>>,
  out: string,
  checkouts: Readonly<Record<"new" | "old", string>>,
  options: readonly string[],
  all = false,
): Played {
  const [now, before] = [join(folders.new, hash), join(folders.old, hash)];
  const files = scriptsOf(now);
  const has = existsSync(before);
  const newOut = (seed: number): string => join(out, `new-${seed}`);
  const failed: string[] = [];
  const run = (
    name: string,
    side: "new" | "old",
    to: string,
    given: readonly string[],
  ): Outcome => {
    const outcome = play(checkouts[side], side === "new" ? now : before, to, given);
    if (outcome === null) failed.push(name);
    return outcome;
  };
  // To see only whether a script compiles; the last `--steps` counts.
  const oneStep = [...options, "--steps", "1"];
  const told = (state: Played["state"], older: Outcome | undefined): Played => ({
    hash,
    state,
    failed,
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
    withAll: 0,
    olderWithAll: isReport(older) ? percentWithAll(older) : null,
    unreached: [],
    finds: [],
    watches: [],
    kinds: [],
    names: [],
    namesUnsure: 0,
  });
  if (has && !all && textOf(now) === textOf(before)) {
    const compile = (side: "new" | "old"): Outcome =>
      run(
        `whether the ${side}${side === "old" ? "er" : ""} set compiles`,
        side,
        join(out, `compiles-${side}`),
        oneStep,
      );
    const older = compile("old");
    if (isReport(older) && isReport(compile("new"))) return told("unchanged", older);
  }
  const plays = [];
  for (const seed of SEEDS) {
    const given = [...options, "--seed", String(seed)];
    const outcome = run(`the new set with seed ${seed}`, "new", newOut(seed), given);
    plays.push({ seed, outcome });
    if (isRefusal(outcome)) break;
  }
  const refusal = plays.map(({ outcome }) => outcome).find(isRefusal) ?? null;
  const reports = plays.flatMap(({ seed, outcome }) =>
    isReport(outcome) ? [{ seed, report: outcome }] : [],
  );
  const earlier = reports.flatMap(({ seed }) => ["--earlier", newOut(seed)]);
  const older = has
    ? run("the older set", "old", join(out, "old"), [
        ...(refusal === null ? options : oneStep),
        ...earlier,
      ])
    : undefined;
  if (refusal !== null) return { ...told("refused", older), refusal };
  if (reports.length === 0) return told("failed", older);
  const [first, ...others] = reports.map(({ report }) => report);
  const reachedOf = ({ instructions }: Report): number => instructions.reached;
  const best = others.reduce((a, b) => (reachedOf(b) > reachedOf(a) ? b : a), first!);
  return {
    ...told("played", older),
    percent: best.percent,
    withAll: percentWithAll(best),
    unreached: first!.unreached.filter((line) =>
      others.every(({ unreached }) => unreached.includes(line)),
    ),
    finds: findsIn(reports, older),
    watches: reports.flatMap(({ report }) => watchesOf(report)),
    kinds: kindsIn(reports, older),
    ...namesIn(reports, older),
  };
}

if (import.meta.main) {
  const [packs, out, now, old, newSet, oldSet, part, of, seconds, all] = process.argv.slice(2);
  const scratch = process.env.SX_SCRATCH ?? out!;
  const options = ["--seconds", seconds!, "--cache", join(scratch, "cache")];
  const hashes = packagesIn(packs!).filter((_, index) => index % Number(of) === Number(part));
  const packages = join(scratch, "packages");
  unpack(packs!, hashes, packages);
  const folders = { new: join(packages, newSet!), old: join(packages, oldSet!) };
  const checkouts = { new: now!, old: old! };
  for (const hash of hashes) {
    const played = playPackage(hash, folders, out!, checkouts, options, all === "all");
    publish(out!, "played", hash, played);
  }
}
