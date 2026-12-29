// Plays, through the job queue, what a newly converted set changed (README, "Newly converted Teases"):
//   node autoplayer/new-teases.ts NEW[@COMMIT] OLD[@COMMIT] --owner NAME [--size | --read] [--all] [--seconds 30]
// It runs without a build, so it imports only types from the modules beside it. What it prints holds no text of a Tease.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { Older, Played } from "./both-sets.js";
import type { About } from "./kinds-watch.js";

export const SETS = join(homedir(), "work/importer-corpus/sets");
/** A run's folder lies here: `set/`, what its jobs read, and a folder with the two lists of each campaign. */
export const RUNS = join(homedir(), "work/autoplayer-sets");
/** The Teases no agent plays: each bullet is one folder name in backticks. */
export const SET_ASIDE = join(homedir(), "work/evidence/teases-set-aside-2026-12-22/README.md");

/** Each package is played with these seeds in the new set, and once in the older one. */
export const SEEDS = [1, 2] as const;
const PLAYS = SEEDS.length + 1;
/** So few packages in a job that it stays under the ten minutes of a light one. */
const PER_JOB = 3;

/** Images that can hold tags, for which `playground/package-folder.ts` opens them. */
const TAGGED = /\.(?:jpe?g|jfif|png|gif|webp|tiff?)$/iu;
const OTHER_IMAGES = /\.(?:apng|avif|bmp|hei[cf]|ico|jxl|svg)$/iu;
const NO_TAGS =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>';

export const hashOf = (name: string): string =>
  createHash("sha256").update(name).digest("hex").slice(0, 12);

/** The files of a package, without what the converter keeps for itself in names that start with a dot. */
function filesOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((path) => !path.split("/").some((part) => part.startsWith(".")))
    .filter((path) => statSync(join(folder, path)).isFile())
    .sort();
}

export const scriptsOf = (folder: string): string[] =>
  filesOf(folder).filter((path) => path.endsWith(".tease"));

/** Changes with any script of the package. */
export function textOf(folder: string): string {
  const scripts = scriptsOf(folder).map((path) => [path, readFileSync(join(folder, path), "utf8")]);
  return createHash("sha256").update(JSON.stringify(scripts)).digest("hex");
}

/** The folders of a set's packages by hash, without those that `list`, the text of the list, sets aside. */
export function packagesOf(set: string, list: string): Map<string, string> {
  const aside = new Set([...list.matchAll(/^- `([^`]+)`\s*$/gmu)].map(([, name]) => name));
  const bullets = [...list.matchAll(/^\s*[-*+] /gmu)].length;
  if (aside.size === 0 || aside.size !== bullets)
    throw new Error("The set-aside list has a bullet that is no name alone: its form changed.");
  return new Map(
    readdirSync(set, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !aside.has(entry.name))
      .map(({ name }) => [hashOf(name), join(set, name)] as const),
  );
}

/** The packages of the new set that are not in the older one, or have other scripts there. */
export function changed(
  now: ReadonlyMap<string, string>,
  before: ReadonlyMap<string, string>,
): string[] {
  return [...now.keys()].filter((hash) => {
    const older = before.get(hash);
    return older === undefined || textOf(older) !== textOf(now.get(hash)!);
  });
}

/**
 * Copies what a compile reads of a package: its scripts, and the names and tags of its images. An image without tags
 * is left empty, with a sidecar that says so, since an empty image alone counts as one whose tags are not known.
 */
export function copyForPlay(from: string, to: string, tagged: Map<number, boolean>): void {
  const files = new Set(filesOf(from));
  for (const path of files) {
    const reads = path.endsWith(".tease") || path.endsWith(".xmp");
    if (!reads && !TAGGED.test(path) && !OTHER_IMAGES.test(path)) continue;
    const [source, target] = [join(from, path), join(to, path)];
    mkdirSync(dirname(target), { recursive: true });
    let copied = reads;
    if (TAGGED.test(path) && !files.has(`${path}.xmp`)) {
      // Two sets share most images as one file.
      const { ino } = statSync(source);
      copied = tagged.get(ino) ?? readFileSync(source).includes("xmpmeta");
      tagged.set(ino, copied);
      if (!copied) writeFileSync(`${target}.xmp`, NO_TAGS);
    }
    if (copied) copyFileSync(source, target);
    else writeFileSync(target, "");
  }
}

// ---- The list.

/** The headings of the places that held several kinds, by whom they are about, for a play's report too; the last is no fault. */
export const KIND_HEADS: readonly (readonly [About, string])[] = [
  ["compiler", "Places where the compiler let another kind through"],
  ["unsure", "Places that held several kinds, not sure whose fault that is"],
  ["outside", "Places that take whatever comes from outside, with the kinds seen there"],
];
/** What the watch on kinds does not see, for whoever reads that it found nothing. README.md gives the reasons. */
export const KINDS_UNSEEN = [
  "a wrong value where no second kind ever comes",
  "one that no place keeps, that a function gives back or that goes into a save, until a place takes it",
  "an emptied value under another name",
  "a store into what a call gives back, but for a speaker",
  "a function's own variables more than 12 calls deep, or behind 200 newer calls or blocks",
  "other values from outside than came, and than those it put in itself",
  "whose fault it is where the way back of a value leads to one variable again, more than six steps deeper: it says not sure",
  "what the language allows: whole beside half numbers, null, and what comes out of a written union or object",
].join("; ");

/** `path:line` without the path, which can hold a title. */
function placeIn({ files }: Played, at: string): string {
  const [, path, line] = /^(.*):(\d+)$/u.exec(at)!;
  return files.length === 1 ? `line ${line}` : `file ${files.indexOf(path!) + 1}, line ${line}`;
}

const OLDER: Readonly<Record<Older, string>> = {
  same: "in the older set too",
  like: "the older set has one like it, on another line or by another way: look",
  gone: "not in the older set",
  unsure: "not seen in the older set, where its way could not be played",
  unclear: "not known whether the older set has it",
  unseen: "not seen in the older set",
  refused: "the older set does not compile",
  failed: "not known whether the older set has it: its play did not end",
  none: "the older set lacks the package",
};

function tell(each: Played, find: Played["finds"][number], full: boolean): string[] {
  const { kind, code, at, calledAt, seeds, replayed, older, message, way } = find;
  const where = at === null ? "" : ` at ${placeIn(each, at)}`;
  const called = calledAt === null ? "" : `, called at ${placeIn(each, calledAt)}`;
  const took =
    find.length === null ? "" : ` of ${find.length} (older set: ${find.olderLength ?? "none"})`;
  return [
    `- \`${each.hash}\` ${kind} ${code}${took}${where}${called}; seed ${seeds.join(" and ")}, ${way.length} inputs${replayed ? "" : ", NOT REPLAYED"}; ${OLDER[older]}`,
    ...(full ? [`  - ${message}`, `  - way: ${way.join(" > ") || "start"}`] : []),
  ];
}

/** A place that held several kinds, by the lines that brought them; its name is the script's. */
function tellPlace(each: Played, found: Played["kinds"][number], full: boolean): string[] {
  const { seen, written, seeds, older, place } = found;
  const lines = seen.map(({ kind, at, changed }) => {
    const by = at === null ? "stood there" : `at ${placeIn(each, at)}`;
    const after =
      changed === null
        ? ""
        : ` (after a ${changed.kind} was put into what ${placeIn(each, changed.at)} reads)`;
    return `${kind} ${by}${after}`;
  });
  const type = written === null ? "" : "against its written type, ";
  return [
    `- \`${each.hash}\` ${type}${lines.join(", ")}; seed ${seeds.join(" and ")}; ${OLDER[older]}`,
    ...(full
      ? [
          `  - place: ${place}${written === null ? "" : `, written as ${written}`}`,
          ...seen.map(
            ({ kind, way }) => `  - way to the ${kind}: ${way?.join(" > ") ?? "not known"}`,
          ),
        ]
      : []),
  ];
}

/** What the watches of `all` plays did together. */
export function watchesOf(all: Played["watches"]): string[] {
  const sum = (name: string, of: (each: (typeof all)[number]) => number | undefined): number =>
    all.reduce((total, each) => total + (each.name === name ? (of(each) ?? 0) : 0), 0);
  const words = [];
  if (all.some(({ name }) => name === "save"))
    words.push(
      `save looked at ${sum("save", ({ waits }) => waits?.looked)} of the ${sum("save", ({ waits }) => waits?.met)} waits play came to`,
    );
  const kinds = all.some(({ name }) => name === "kinds");
  if (kinds) {
    const [looks, lost] = [sum("kinds", ({ looks }) => looks), sum("kinds", ({ lost }) => lost)];
    words.push(
      `kinds looked at ${looks} of ${looks + lost} stores, into ${sum("kinds", ({ places }) => places?.filled)} places, ${sum("kinds", ({ places }) => places?.single)} of them filled by one line only`,
    );
  }
  return [
    `Watches: ${words.join("; ") || "none"}.`,
    ...(kinds ? [`The watch on kinds does not see: ${KINDS_UNSEEN}.`] : []),
  ];
}

/**
 * What a run brought, by hash, the news first; `full` adds what holds names and text of the Teases, and the codes of
 * the packages that compile in neither set.
 */
export function listOf(
  played: readonly Played[],
  expected: readonly string[],
  full = false,
): string {
  const state = (wanted: Played["state"]): Played[] =>
    played.filter((each) => each.state === wanted);
  const [ran, refused, failed] = [state("played"), state("refused"), state("failed")];
  const missing = expected.filter((hash) => !played.some((each) => each.hash === hash));
  const out = [
    `${expected.length} packages: ${ran.length} played, ${refused.length} do not compile, ${state("unchanged").length} unchanged and not played, ${failed.length} failed, ${missing.length} still to come.`,
  ];
  // Results kept from before there were watches have none.
  if (ran.length > 0) out.push(...watchesOf(ran.flatMap(({ watches = [] }) => watches)));
  const names = (hashes: readonly string[]): string =>
    hashes.map((hash) => `\`${hash}\``).join(", ");
  const lists: [string, readonly Played[], boolean][] = [
    [
      "Compiled in the older set, and no more",
      refused.filter(({ older }) => older === "played"),
      true,
    ],
    [
      "Not in the older set, and do not compile",
      refused.filter(({ older }) => older === "none"),
      true,
    ],
    [
      "Do not compile, and not known whether they did",
      refused.filter(({ older }) => older === "failed"),
      true,
    ],
    ["Compile in neither set", refused.filter(({ older }) => older === "refused"), full],
  ];
  for (const [title, some, codes] of lists)
    if (some.length > 0)
      out.push(
        `- ${title}: ${codes ? some.map((each) => `\`${each.hash}\` ${each.refusal!.code} at ${placeIn(each, each.refusal!.at)}`).join("; ") : `${some.length} packages`}`,
      );
  if (failed.length > 0)
    out.push(`- The play of the new set did not end: ${names(failed.map(({ hash }) => hash))}`);
  if (missing.length > 0) out.push(`- Still to come: ${names(missing)}`);
  const finds = ran.flatMap((each) => each.finds.map((find) => ({ each, find })));
  // A fault of the engine or the compiler is none of a Tease's, so it stands apart.
  const isOurs = ({ find }: (typeof finds)[number]): boolean =>
    find.kind === "ours" || find.kind === "broken" || find.kind === "save";
  const ours = finds.filter(isOurs);
  const theirs = finds.filter((each) => !isOurs(each));
  for (const [title, some] of [
    ...(ours.length > 0 ? [["Faults of the engine or the compiler", ours] as const] : []),
    ["New, or not known to be old", theirs.filter(({ find }) => find.older !== "same")],
    ["In the older set too", theirs.filter(({ find }) => find.older === "same")],
  ] as const) {
    out.push("", `**${title}: ${some.length}**`, "");
    for (const { each, find } of some) out.push(...tell(each, find, full));
  }
  // Results kept from before there was a watch on kinds have none.
  const places = ran.flatMap((each) => (each.kinds ?? []).map((found) => ({ each, found })));
  for (const [about, title] of KIND_HEADS) {
    const some = places.filter(({ found }) => found.about === about);
    if (some.length === 0) continue;
    out.push("", `**${title}: ${some.length}**`, "");
    for (const { each, found } of some) out.push(...tellPlace(each, found, full));
  }
  const share = ({ hash, percent, olderPercent, older }: Played): string =>
    `\`${hash}\` ${percent} (${olderPercent ?? (older === "failed" ? "did not end" : "none")})`;
  if (ran.length > 0)
    out.push(
      "",
      `**Percent of the reachable code reached,** and in the older set: ${ran.map(share).join(", ")}`,
    );
  if (out.some((line) => line.includes("at file ")))
    out.push(
      "",
      "File N is the N-th of a package's scripts, sorted by path; `ways.md` names them.",
    );
  if (full)
    for (const { hash, files, unreached } of ran)
      out.push(
        "",
        `\`${hash}\` files: ${files.map((file, index) => `${index + 1} ${file}`).join(", ")}`,
        `Never reached: ${unreached.join(", ") || "nothing"}`,
      );
  return `${out.join("\n")}\n`;
}

// ---- The run.

interface Side {
  readonly set: string;
  readonly commit: string;
}

function sideOf(text: string): Side {
  const [set, commit] = text.split("@");
  if (!existsSync(join(SETS, set!))) throw new Error(`There is no set ${set} in ${SETS}.`);
  return { set: set!, commit: commitOf(commit ?? "HEAD") };
}

export function commitOf(name: string): string {
  const sha = execFileSync("git", ["rev-parse", "--verify", `${name}^{commit}`], {
    encoding: "utf8",
  });
  return sha.trim();
}

/** One direction: its run's folder, its campaign on the queue, and the folder and the first lines of its lists. */
export function directionOf(
  now: Side,
  before: Side,
  packages: Readonly<Record<"hashes" | "differing", readonly string[]>>,
  { all, seconds }: { readonly all: boolean; readonly seconds: string },
): Readonly<Record<"run" | "campaign" | "lists" | "head", string>> {
  const short = [now.set, before.set].map((set) => set.replace(/^converted-/u, "")).join("-");
  const content = hashOf(JSON.stringify([packages.hashes, packages.differing, short]));
  const run = join(RUNS, `${short}-${content}`);
  const campaign = `new-${short}-${now.commit.slice(0, 8)}${now.commit === before.commit ? "" : `-${before.commit.slice(0, 8)}`}${all ? "-all" : ""}${seconds === "30" ? "" : `-${seconds}s`}`;
  const head = `Searched: ${now.set} (${now.commit}), each package that is played with each of the seeds ${SEEDS.join(" and ")} and a limit of ${seconds} seconds of processor time.
Replayed: ${before.set} (${before.commit}), "the older set" below. Where it has such a package and compiles it, it gets the ways of those finds and then one search with the same limit; a find that only it has is not listed. For those, name the two the other way round.
No find means none within these seeds and seconds, not that none is possible.

`;
  // The two directions of one set share the run's folder, and not the campaign.
  return { run, campaign, lists: join(run, campaign), head };
}

/** Lays out what the jobs read in the run's folder, `set/SIDE/HASH`, once for each choice of packages. */
export function layOut(
  run: string,
  hashes: readonly string[],
  sides: Readonly<Record<string, ReadonlyMap<string, string>>>,
): void {
  if (existsSync(join(run, "set"))) return;
  const making = join(run, `making-${process.pid}`);
  const tagged = new Map<number, boolean>();
  for (const [side, packages] of Object.entries(sides)) {
    mkdirSync(join(making, side), { recursive: true });
    for (const hash of hashes) {
      const from = packages.get(hash);
      if (from !== undefined) copyForPlay(from, join(making, side, hash), tagged);
    }
  }
  try {
    renameSync(making, join(run, "set"));
  } catch (error) {
    // The comparison the other way round can run at the same time, and lays out the same.
    if (!existsSync(join(run, "set"))) throw error;
    rmSync(making, { recursive: true });
  }
}

/**
 * Queues `play` in so many jobs and waits for them; `play` finds the two checkouts by their names. While it waits, the
 * queue puts its jobs before those of others, unless `passive`.
 */
export function onQueue(
  { owner, campaign }: Readonly<Record<"owner" | "campaign", string>>,
  checkouts: Readonly<Record<string, string>>,
  data: string,
  jobs: number,
  play: string,
  passive = false,
): void {
  // prettier-ignore
  execFileSync("sx-job", [
    "submit", "--owner", owner, "--campaign", campaign, "--class", "light", "--timeout", "10m", "--mem", "3G",
    ...Object.entries(checkouts).flatMap(([name, commit]) => ["--checkout", `${name}=${commit}`]), "--data", data,
    "--shards", String(jobs), "--", "bash", "-c", play,
  ], { stdio: ["ignore", "ignore", "inherit"] });
  // It says itself what is still running, or failed.
  const wait = ["wait", "--owner", owner, "--campaign", campaign, "--max", "50m"];
  spawnSync("sx-job", passive ? [...wait, "--passive"] : wait, {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/** The files that the jobs of `campaign` left in `folder` of their results, those of a later job last. */
export function filesFrom(owner: string, campaign: string, folder: string): string[] {
  const root = join(homedir(), "jobs/results", owner, campaign);
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .sort()
    .map((job) => join(root, job, "out", folder))
    .filter((path) => existsSync(path))
    .flatMap((path) => readdirSync(path).map((file) => join(path, file)));
}

function resultsOf(owner: string, campaign: string): Played[] {
  const played = filesFrom(owner, campaign, "played").map((file) => {
    // EVIDENCE: `both-sets.ts` alone writes these files, each from a `Played`.
    return JSON.parse(readFileSync(file, "utf8")) as Played;
  });
  // Of a package that was queued twice, the later job's.
  return [...new Map(played.map((each) => [each.hash, each])).values()];
}

function command(): void {
  const { values, positionals } = parseArgs({
    options: {
      owner: { type: "string" },
      seconds: { type: "string", default: "30" },
      size: { type: "boolean", default: false },
      read: { type: "boolean", default: false },
      all: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });
  const { owner } = values;
  if (positionals.length !== 2 || owner === undefined)
    throw new Error("Name the new set, the older one and --owner; the head of this file says how.");
  const [now, before] = [sideOf(positionals[0]!), sideOf(positionals[1]!)];
  const aside = readFileSync(SET_ASIDE, "utf8");
  const sides = {
    new: packagesOf(join(SETS, now.set), aside),
    old: packagesOf(join(SETS, before.set), aside),
  };
  const differing = changed(sides.new, sides.old);
  // Another compiler can make any package compile, so then the jobs look at each and play those that it did it for.
  const everyOne = values.all || now.commit !== before.commit;
  const hashes = (everyOne ? [...sides.new.keys()] : differing).sort();
  const minutes = Math.ceil((hashes.length * PLAYS * Number(values.seconds)) / 60);
  const jobs = Math.ceil(hashes.length / PER_JOB);
  const lost = [...sides.old.keys()].filter((hash) => !sides.new.has(hash));
  if (lost.length > 0) console.log(`Only in ${before.set}: ${lost.join(", ")}.`);
  console.log(
    `${now.set} against ${before.set}: ${differing.length} of ${sides.new.size} packages have other scripts; ${hashes.length} to play: at most ${minutes} minutes of play in ${jobs} jobs.`,
  );
  if (values.size || hashes.length === 0) return;
  const packages = { hashes, differing };
  const { run, campaign, lists, head } = directionOf(now, before, packages, values);
  if (!values.read) {
    layOut(run, hashes, sides);
    const play = `node "$SX_CHECKOUT_new/dist/autoplayer/both-sets.js" ${run}/set "$SX_OUT" "$SX_CHECKOUT_new" "$SX_CHECKOUT_old" {i} {n} ${values.seconds}${values.all ? " all" : ""}`;
    const commits = { new: now.commit, old: before.commit };
    onQueue({ owner, campaign }, commits, join(run, "set"), jobs, play);
  }
  const played = resultsOf(owner, campaign);
  if (played.length === 0)
    throw new Error(`There are no results of ${campaign}; a list of before stays in ${lists}.`);
  const list = head + listOf(played, hashes);
  mkdirSync(lists, { recursive: true });
  writeFileSync(join(lists, "ways.md"), head + listOf(played, hashes, true));
  writeFileSync(join(lists, "list.md"), list);
  console.log(
    `${list}In ${lists}: list.md, and ways.md with the ways. While jobs still run, the same command with --read lists what has come.`,
  );
}

if (import.meta.main) command();
