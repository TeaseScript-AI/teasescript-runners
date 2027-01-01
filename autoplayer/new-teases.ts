// Plays, through the job queue, what a newly converted set changed (README, "Newly converted Teases"):
//   node autoplayer/new-teases.ts NEW[@COMMIT] OLD[@COMMIT] --owner NAME [--size | --read] [--all] [--seconds 30]
//     [--only HASH,... [--finds ID,...]]
// It runs without a build, so it imports its module by the ending it has. What it prints holds no text of a Tease.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { parseArgs } from "node:util";
import type { Older, Played } from "./both-sets.js";
import type { Changed } from "./earlier.js";
import type { About } from "./kinds-watch.js";
import type { NeverThere } from "./names-watch.js";
import type { Came, Run } from "./runs.js";

// Node runs this file as it stands, and then the module beside it is a `.ts` too.
const beside = `./runs${extname(import.meta.url)}`;
// EVIDENCE: `beside` is that module, by the ending it has here.
const { collect, lastRun, newest, newRun, questionOf, standOf, submit, tellRun, waitFor } =
  (await import(beside)) as typeof import("./runs.js");

export const SETS = join(homedir(), "work/importer-corpus/sets");
/** A folder for each choice of packages: `packs/`, what the jobs read, and `reports/OWNER/`, what each run brought. */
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

/** The name of a find in the lists: of `fault`, by `faultOf` or `faultOfPlace`, in the package `hash`. */
export const idOf = (hash: string, fault: string): string => hashOf(`${hash} ${fault}`).slice(0, 8);
export const faultOfPlace = (id: string): string => `kinds ${id}`;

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
 * `images` keeps the copy of each image that was read, by its inode, or null for one without tags.
 */
function copyForPlay(from: string, to: string, images: Map<number, string | null>): void {
  const files = new Set(filesOf(from));
  for (const path of files) {
    const reads = path.endsWith(".tease") || path.endsWith(".xmp");
    if (!reads && !TAGGED.test(path) && !OTHER_IMAGES.test(path)) continue;
    const [source, target] = [join(from, path), join(to, path)];
    mkdirSync(dirname(target), { recursive: true });
    if (reads) {
      copyFileSync(source, target);
      continue;
    }
    if (!TAGGED.test(path) || files.has(`${path}.xmp`)) {
      writeFileSync(target, "");
      continue;
    }
    // Two sets share most images as one file, which stays one here.
    const { ino } = statSync(source);
    const copy = images.get(ino);
    if (typeof copy === "string") linkSync(copy, target);
    else if (copy === undefined && readFileSync(source).includes("xmpmeta")) {
      copyFileSync(source, target);
      images.set(ino, target);
    } else {
      writeFileSync(target, "");
      writeFileSync(`${target}.xmp`, NO_TAGS);
      images.set(ino, null);
    }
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
/** Likewise for the watch on values. */
export const VALUES_UNSEEN = [
  "a wrong value of the right kind",
  "what the compiler does not know the kind of, as data from outside",
  "some paths through a key of a dict or a worked-out number in a list that the script tests with `is`, `case is` or a comparison with `null`, at each read of the same path",
  "what the compiler made for itself",
  "what leaves no value of its own in the program, as a literal or what `+=` leaves in a variable, until an expression reads it",
  "some rounds of a loop, for a value's parts and for a value such as a duration or a date",
  "parts of a value past the first 500",
  "and what the autoplayer's README.md names beside these",
].join("; ");

/** The heading of the names that no play held, for a play's report too, and what that says. */
export const NAMES_HEAD = "Names that the script asked for and that no play ever held";
export const NAMES_ABOUT =
  "The script asked for these names and never supplied them in the plays that GOD tried. GOD ignores keys that it added to a save itself. Another path, an older save or a website may supply them.";
/** Likewise for the watch on names. */
export const NAMES_UNSEEN = [
  "a wrong name that is right in another dict, or in another object",
  "whether a name that no play held is wrong: a rare way that no play took, a player's older save, or data from outside can hold it",
  "a name that no play asked for",
  "names longer than 200 characters, or more than 1,000 asked for or 5,000 held",
].join("; ");
/** What held a name, or would have. */
export const HOLDER_WORDS: Readonly<Record<NeverThere["holder"], string>> = {
  save: "the save",
  dict: "a dict",
  object: "an object",
};
/**
 * What GOD had put in from outside, by which a player can do it again; a GOD of before tells no `part`, which is "" for
 * the whole, and no `value`. For the forge `where` is the line without its path and `isFull` false: a part can have a
 * name of the script's.
 */
export function putIn(changed: Changed, where = changed.at, isFull = true): string {
  const { kind, part = "", value = `a ${kind}` } = changed;
  const of = part === "" ? "" : isFull ? `\`${part}\` of ` : "a part of ";
  return `GOD put ${value} into ${of}what ${where} reads`;
}

/** `path:line` without the path, which can hold a title. */
function placeIn({ files }: Played, at: string): string {
  const [, path, line] = /^(.*):(\d+)$/u.exec(at)!;
  return files.length === 1 ? `line ${line}` : `file ${files.indexOf(path!) + 1}, line ${line}`;
}

const OLDER: Readonly<Record<Older, string>> = {
  same: "in the older set too",
  like: "the older set has one like it, on another line or by another way: look",
  gone: "its way does not lead to it in the older set",
  unsure: "not seen in the older set, where its way could not be played",
  unclear: "not known whether the older set has it",
  unseen: "not seen in the older set",
  refused: "the older set does not compile",
  failed: "not known whether the older set has it: its play did not end",
  none: "the older set lacks the package",
};

function tell(each: Played, find: Played["finds"][number], full: boolean): string[] {
  const { kind, code, at, calledAt, seeds, replayed, older, message, way, changed = null } = find;
  const where = at === null ? "" : ` at ${placeIn(each, at)}`;
  const called = calledAt === null ? "" : `, called at ${placeIn(each, calledAt)}`;
  const took =
    find.length === null ? "" : ` of ${find.length} (older set: ${find.olderLength ?? "none"})`;
  return [
    `- \`${each.hash}\` ${kind} ${code}${took}${where}${called}${afterIn(each, changed, full)}; seed ${seeds.join(" and ")}, ${way.length} inputs${replayed ? "" : ", NOT REPLAYED"}; ${OLDER[older]}`,
    ...(full ? [`  - ${message}`, `  - way: ${way.join(" > ") || "start"}`] : []),
  ];
}

/** After what GOD had put into a value from outside something came, or "". */
const afterIn = (each: Played, changed: Changed | null, full: boolean): string =>
  changed === null ? "" : ` (after ${putIn(changed, placeIn(each, changed.at), full)})`;

/** A place that held several kinds, by the lines that brought them; its name is the script's. */
function tellPlace(each: Played, found: Played["kinds"][number], full: boolean): string[] {
  const { seen, written, seeds, older, place } = found;
  const lines = seen.map(({ kind, at, changed }) => {
    const by = at === null ? "stood there" : `at ${placeIn(each, at)}`;
    return `${kind} ${by}${afterIn(each, changed, full)}`;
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

/** Each find that was `named` by its ID, with what the list says of it; a search can miss one that another came to. */
function tellNamed(ran: readonly Played[], named: readonly string[], full: boolean): string[] {
  const rows = new Map(
    ran.flatMap((each) => [
      ...each.finds.map((find) => [idOf(each.hash, find.fault), tell(each, find, full)] as const),
      ...each.kinds.map(
        (found) => [idOf(each.hash, faultOfPlace(found.id)), tellPlace(each, found, full)] as const,
      ),
    ]),
  );
  return named.flatMap((id) => {
    const [row, ...more] = rows.get(id) ?? ["- this search did not find it, so not known"];
    return [`- ${id}: ${row!.slice(2)}`, ...more];
  });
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
  const values = all.some(({ name }) => name === "values");
  if (values) {
    const expressions = (of: "held" | "made" | "unknown"): number =>
      sum("values", (each) => each.expressions?.[of]);
    const [held, made, unknown] = [
      expressions("held"),
      expressions("made"),
      expressions("unknown"),
    ];
    words.push(
      `values looked at ${sum("values", ({ looks }) => looks)} values of ${held + made + unknown} expressions, ${made} of them the compiler's own and ${unknown} of a kind it does not know`,
    );
  }
  const names = all.some(({ name }) => name === "names");
  if (names)
    words.push(
      `names counted ${sum("names", ({ looks }) => looks)} reads that found nothing under their name, and could not keep the name of ${sum("names", ({ lost }) => lost)}; each seed by itself, JSON needed its default every time at ${sum("names", ({ defaultedJson }) => defaultedJson)} lines`,
    );
  return [
    `Watches: ${words.join("; ") || "none"}.`,
    ...(kinds ? [`The watch on kinds does not see: ${KINDS_UNSEEN}.`] : []),
    ...(values ? [`The watch on values does not see: ${VALUES_UNSEEN}.`] : []),
    ...(names ? [`The watch on names does not see: ${NAMES_UNSEEN}.`] : []),
  ];
}

/**
 * What the packages that were `played` brought, by hash, the finds that were `named` and then the news first; `full` adds
 * what holds names and text of the Teases, and the codes of the packages that compile in neither set.
 */
export function listOf(
  played: readonly Played[],
  full = false,
  named: readonly string[] = [],
): string {
  const state = (wanted: Played["state"]): Played[] =>
    played.filter((each) => each.state === wanted);
  const whole = (some: readonly Played[]): number =>
    some.filter(({ failed }) => failed.length === 0).length;
  const [ran, refused] = [state("played"), state("refused")];
  const out = [
    `Without a failure: ${whole(ran)} played, ${whole(refused)} that do not compile, ${whole(state("unchanged"))} unchanged and not played.`,
  ];
  // Results kept from before there were watches have none.
  if (ran.length > 0) out.push(...watchesOf(ran.flatMap(({ watches = [] }) => watches)));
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
  if (named.length > 0)
    out.push("", `**The finds you named: ${named.length}**`, "", ...tellNamed(ran, named, full));
  const finds = ran.flatMap((each) => each.finds.map((find) => ({ each, find })));
  // A fault of the engine or the compiler is none of a Tease's, so it stands apart.
  const isOurs = ({ find }: (typeof finds)[number]): boolean =>
    find.kind === "ours" || find.kind === "broken" || find.kind === "save" || find.kind === "value";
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
  // Results kept from before there was a watch on names have none.
  const never = ran.flatMap((each) => (each.names ?? []).map((found) => ({ each, found })));
  const unsure = ran.reduce((sum, { namesUnsure = 0 }) => sum + namesUnsure, 0);
  if (never.length + unsure > 0)
    out.push("", `**${NAMES_HEAD}: ${never.length}**`, "", NAMES_ABOUT);
  if (unsure > 0)
    out.push(
      `Left out: ${unsure} that one seed asked for, where the other held more names than GOD keeps and may have held them.`,
    );
  if (never.length > 0) out.push("");
  for (const [, some] of Map.groupBy(never, ({ each, found: { at, holder, older, seeds } }) =>
    [each.hash, holder, older, seeds.join(), at.join()].join(" "),
  )) {
    const { each, found } = some[0]!;
    const { holder, at, seeds, older } = found;
    const lines = at.map((line) => placeIn(each, line)).join(" and ");
    out.push(
      `- \`${each.hash}\` ${some.length} in ${HOLDER_WORDS[holder]}, asked at ${lines}; seed ${seeds.join(" and ")}; ${OLDER[older]}`,
      ...(full
        ? [
            `  - ${some.map(({ found: { name, near } }) => `${JSON.stringify(name)}${near === null ? "" : ` (there was a ${JSON.stringify(near)})`}`).join(", ")}`,
          ]
        : []),
    );
  }
  // Results kept from before #9339 have one figure.
  const share = (each: Played): string => {
    const { hash, percent, olderPercent, withAll = percent, olderWithAll = olderPercent } = each;
    const none = each.older === "failed" ? "did not end" : "none";
    const isApart = withAll !== percent || olderWithAll !== olderPercent;
    return `\`${hash}\` ${percent} (${olderPercent ?? none})${isApart ? `, with all ${withAll} (${olderWithAll ?? none})` : ""}`;
  };
  if (ran.length > 0) {
    const shares = ran.map(share);
    out.push(
      "",
      `**Percent of the reachable code reached,** and in the older set: ${shares.join(", ")}`,
      "",
      "Since #9339 a default that no call leaves out does not count as reachable, so a percent can differ from one by an older commit though GOD played the same (#9565 lists the packages). GOD keeps what it cannot rule out: it takes each call of a file to come back, even of one that always crashes or exits (#9579).",
    );
    if (shares.some((each) => each.includes("with all")))
      out.push(
        "",
        'The percent leaves out code that stands only behind a crash no session got past, but not in a play by a commit from before #9339. "With all" counts every reachable instruction on both sides. Equal percentages can come from different plays: compare the finds and reports before attributing a difference to the measure alone.',
      );
  }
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

/** The yardstick of #9137: the six Teases that the autoplayer reaches least of. */
const HARD = [
  "827e33568641",
  "ac128be9a2ba",
  "b5e2319c0367",
  "7c6c0234c61e",
  "388113510975",
  "4a6df5f8edf2",
];

export const listed = (text: string): string[] => text.split(",").filter((each) => each !== "");

/** Where the runs over these packages lie, by their hashes and the names of their sets: a named set never changes. */
const folderOf = (sets: readonly string[], hashes: readonly string[]): string => {
  const names = sets.map((set) => set.replace(/^converted-/u, "")).join("-");
  return join(RUNS, `${names}-${hashOf(JSON.stringify([sets, hashes]))}`);
};

/** The packages that were `named`, each once and in order; `packages` are those of `set` that may be played. */
function namedIn(
  set: string,
  packages: ReadonlyMap<string, string>,
  named: readonly string[],
): string[] {
  const lacking = named.filter((hash) => !packages.has(hash));
  if (lacking.length > 0) throw new Error(`Not in ${set}, or set aside: ${lacking.join(", ")}.`);
  return [...new Set(named)].sort();
}

/** The packages of `set` that are asked for, all of them if none are named, and the folder of the runs over them. */
export function chosenFrom(
  set: string,
  { hard, only }: { readonly hard: boolean; readonly only?: string | undefined },
): {
  readonly packages: ReadonlyMap<string, string>;
  readonly hashes: readonly string[];
  readonly folder: string;
} {
  const packages = packagesOf(join(SETS, set), readFileSync(SET_ASIDE, "utf8"));
  const named = hard ? HARD : only === undefined ? [...packages.keys()] : listed(only);
  const hashes = namedIn(set, packages, named);
  return { packages, hashes, folder: folderOf([set], hashes) };
}

/** Which side was searched, and what no find means. */
export const searchedOf = (now: Side, before: Side, seconds: string): string =>
  `Searched: ${now.set} (${now.commit}), each package that is played with each of the seeds ${SEEDS.join(" and ")} and a limit of ${seconds} seconds of processor time.
Replayed: ${before.set} (${before.commit}), "the older set" below. Where it has such a package and compiles it, it gets the ways of those finds and then one search with the same limit; a find that only it has is not listed. For those, name the two the other way round.
No find means none within these seeds and seconds, not that none is possible.
`;

/**
 * Lays out what the jobs read of the `sets`, their packages by name, once for each choice of packages, and gives its
 * folder: a `HASH.tar` for each, with `SET/HASH`, where a file that two sets share stands once. The queue copies all of it
 * to each worker before a job starts there, which takes far longer for many files than for few.
 */
export function layOut(
  folder: string,
  hashes: readonly string[],
  sets: Readonly<Record<string, ReadonlyMap<string, string>>>,
): string {
  const packs = join(folder, "packs");
  if (existsSync(packs)) return packs;
  const making = join(folder, `making-${process.pid}`);
  const [files, made] = [join(making, "files"), join(making, "packs")];
  mkdirSync(made, { recursive: true });
  const images = new Map<number, string | null>();
  for (const hash of hashes) {
    const held = Object.keys(sets).filter((set) => sets[set]!.has(hash));
    for (const set of held) copyForPlay(sets[set]!.get(hash)!, join(files, set, hash), images);
    const paths = held.map((set) => join(set, hash));
    execFileSync("tar", ["-cf", join(made, `${hash}.tar`), "-C", files, ...paths]);
  }
  try {
    renameSync(made, packs);
  } catch (error) {
    // The comparison the other way round can run at the same time, and lays out the same.
    if (!existsSync(packs)) throw error;
  }
  rmSync(making, { recursive: true });
  return packs;
}

/** The packages that `packs`, a folder of `layOut`, holds. */
export const packagesIn = (packs: string): string[] =>
  readdirSync(packs)
    .map((name) => basename(name, ".tar"))
    .sort();

/** Unpacks these packages in a job, each as `to/SET/HASH`. */
export function unpack(packs: string, hashes: readonly string[], to: string): void {
  mkdirSync(to, { recursive: true });
  for (const hash of new Set(hashes))
    execFileSync("tar", ["-xf", join(packs, `${hash}.tar`), "-C", to]);
  // A damaged image reads as one that is still being written for the first two seconds (`playground/package-folder.ts`).
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2_100);
}

/** Tells and keeps the lists of what came; `about` says what was asked for, and `named` which finds. */
function tellWhatCame(
  run: Run | null,
  came: Came<Played>,
  about: string,
  named: readonly string[],
): void {
  const played = newest(came);
  const failed = [...played.values()]
    .filter((each) => each.failed.length > 0)
    .map((each) => `\`${each.hash}\` (${each.failed.join(", ")})`);
  const missing = [...came.keys()].filter((hash) => !played.has(hash));
  const { text, isWhole } = standOf(run, "packages", came.size, failed, missing);
  const [list, ways] = [false, true].map(
    (full) => `${text}\n${about}\n${listOf([...played.values()], full, named)}`,
  );
  tellRun(run, list!, { "list.md": list!, "ways.md": ways! }, isWhole);
}

function command(): void {
  const { values, positionals } = parseArgs({
    options: {
      owner: { type: "string" },
      seconds: { type: "string", default: "30" },
      size: { type: "boolean", default: false },
      read: { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      only: { type: "string" },
      finds: { type: "string" },
    },
    allowPositionals: true,
  });
  const { owner, only, finds, seconds } = values;
  // Those named are played whatever their scripts, as all are with --all.
  const all = values.all || only !== undefined;
  if (positionals.length !== 2 || owner === undefined)
    throw new Error("Name the new set, the older one and --owner; the head of this file says how.");
  if (finds !== undefined && only === undefined)
    throw new Error("Name the packages of these finds with --only.");
  const [now, before] = [sideOf(positionals[0]!), sideOf(positionals[1]!)];
  const aside = readFileSync(SET_ASIDE, "utf8");
  const sides = {
    new: packagesOf(join(SETS, now.set), aside),
    old: packagesOf(join(SETS, before.set), aside),
  };
  const differing = changed(sides.new, sides.old);
  // Another compiler can make any package compile, so then the jobs look at each and play those that it did it for.
  const everyOne = all || now.commit !== before.commit;
  const hashes =
    only === undefined
      ? (everyOne ? [...sides.new.keys()] : differing).sort()
      : namedIn(now.set, sides.new, listed(only));
  const minutes = Math.ceil((hashes.length * PLAYS * Number(seconds)) / 60);
  // Named ones are often the slowest of a set: up to four minutes for one play.
  const jobs = only === undefined ? Math.ceil(hashes.length / PER_JOB) : hashes.length;
  const lost = [...sides.old.keys()].filter((hash) => !sides.new.has(hash));
  const size = [
    `${now.set} against ${before.set}: ${differing.length} of ${sides.new.size} packages have other scripts; ${hashes.length} to play: at most ${minutes} minutes of play in ${jobs} jobs.`,
    ...(lost.length > 0 ? [`Only in ${before.set}: ${lost.join(", ")}.`] : []),
  ].join("\n");
  if (values.size || hashes.length === 0) {
    console.log(size);
    return;
  }
  const commits = { new: now.commit, old: before.commit, tool: commitOf("HEAD") };
  const sets = [now.set, before.set];
  const folder = folderOf(sets, hashes);
  // Named packages are cut into other jobs.
  const isNamed = only !== undefined && { isNamed: true };
  const asked = {
    sets,
    new: now.commit,
    old: before.commit,
    hashes,
    differing,
    all,
    seconds,
    ...isNamed,
  };
  const question = questionOf(folder, owner, "new-teases", asked);
  const run = values.read ? lastRun(question, commits.tool) : newRun(question, commits.tool);
  if (run !== null && !values.read) {
    // The comparison the other way round reads the same, so that the queue copies it once for both.
    const both = folderOf([...new Set(sets)].sort(), hashes);
    const packs = layOut(both, hashes, { [now.set]: sides.new, [before.set]: sides.old });
    const play = `node "$SX_CHECKOUT_tool/dist/autoplayer/both-sets.js" ${packs} "$SX_OUT" "$SX_CHECKOUT_new" "$SX_CHECKOUT_old" ${now.set} ${before.set} {i} {n} ${seconds}${all ? " all" : ""}`;
    waitFor(submit(run, commits, packs, jobs, play));
  }
  const about = `${size}\n${searchedOf(now, before, seconds)}`;
  tellWhatCame(run, collect<Played>(run, "played", hashes), about, listed(finds ?? ""));
}

if (import.meta.main) command();
