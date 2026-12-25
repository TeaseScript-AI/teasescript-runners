#!/usr/bin/env node
// long-comment -- a repository tool's header states its contract (IMPLEMENTATION-AND-REVIEW.md "Report what cost a wrong turn")
// What the walk's table of moments (`src/type-inference/core/moments/README.md`) answers at places that you name, in
// scripts of your own, on one or several versions of the walk, beside the kinds that a real run brings there (#8837). For
// the whole tables of two commits over many scripts: `run.mjs`.
//
//   node tools/moment-table/ask.mjs --cases FILE [--cases FILE]... --version [NAME=]SOURCE [--version [NAME=]SOURCE]...
//     [--only REGEX] [--out FILE]
//
// e.g. node tools/moment-table/ask.mjs --cases cards.json --version base=main --version head=HEAD+try.patch
//
// Run it as a background command with a limit of an hour: it puts small questions (`sx-ask`) and waits for the answers.
//
// --version, the first the one the others are set against, each SOURCE one of:
//   COMMIT         a branch, a tag or a SHA
//   COMMIT+PATCH   with a file that `git diff COMMIT` wrote
//   FOLDER         the first version with the `.ts` files of this folder as its whole `moments/`
// All run on the build of the first version's commit, their code below `src/` laid on it with its types unchecked. A
// commit where something else counts too (how the tests load a plan, or what is no `.ts` file below `src/`) runs on its
// own build. A commit that something runs on is a pushed one. Of a patch only the `.ts` files below `src/` count.
//
// --cases, one of:
//   FILE.json   a cases file of the probe (`tools/probe-route.mjs`' header) with an `ask` in each case. Of `inputs` only
//               `globals` is read, the host values of one run each; a case with stored values, answers or host functions is
//               refused
//   FILE.mjs    a module that exports the same list as `cases`, for scripts that code makes; each may also be `{ name,
//               script, files: { PATH: SOURCE }, ask }`, and an export `HOST` has host values for every run of them
// `ask` is a list of `[WHAT, NAME, PATH, KINDS]`: `now` is what the `let` of NAME is given, `ever` what the variable or
// parameter NAME may ever hold, `result` what the function NAME gives, the first where several have the name, which the
// line then says; PATH leads to a part of it, as `cards.element.name` (`""`: the whole; `element` is any element of a
// list, set or dict, a property called so is `'element`); KINDS, which may be left out, is what must be able to arrive, as
// `integer|null`, or `integer / string` where either will do (a mark of an answer in it, as `outside`, asks nothing). A
// case without `ask` is only held to its run. --only takes the cases whose name REGEX finds.
//
// It prints how many answers of each version are what, then a line for each question (of more than 60, only those with a
// word in capitals): the kinds that the run brought, and each version's answer. Of each version's answer it says:
//   WRONG          it leaves out a kind that the run brought there, or KINDS. So it says also of any other place of the
//                  script that the run came by, asked or not
//   LOST           not known, where a version before it knows one
//   NO SUCH VALUE  the script has no such `let`, variable, parameter or function
//   OTHER          known, with other kinds or marks than the first version that knows one
//   gained, known, open   known now alone; known and the same; not known yet
// and of a script, in capitals too, `no table`, where the walk made none, and NOT PLAYED, where it has no plan. The run is
// that of the tests' watch in this checkout, for every version (`tests/helpers/type-core/moment-watch.ts`; the walk's
// README says what it does not see, but a place of a written type is seen here): `no run shows it` where no value came by
// there. A script that the type checker refuses, or takes over a million steps for, runs without its checks: a WRONG in it
// can be the script's own type fault, and a place of a written type shows nothing that its run brought. --out writes the
// line of every question to FILE.
//
// It prints the names, places and paths of your scripts, so make none of them from a converted package.
//
// Exit 0 where nothing is WRONG, LOST or NO SUCH VALUE and each script has its table; 1 where that is not so; 2 on a usage
// error; 3 where an answer did not come.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { casesOf, compileOptionsFor } from "../probe/cases.mjs";
import { judged } from "./judge.mjs";
import { commitOf, headerOf, refuse, Usage } from "./run.mjs";

const USAGE =
  "usage: node tools/moment-table/ask.mjs --cases FILE... --version [NAME=]SOURCE... [--only REGEX] [--out FILE]; --help explains it";
const MOMENTS = "src/type-inference/core/moments";
const HELPERS = "tests/helpers/type-core";
/** What the watch takes from the tests of a version's build, on which `sx-ask` lays none. */
const EMITTED = `${HELPERS}/emitted-build.ts`;
/** How many scripts a question holds: it gets 150 s, of which 200 of #8833's took 20 (2026-12-25). */
const TOGETHER = 250;

const listed = (text) => text.split("\n").filter(Boolean);

/** One question of a case, checked. */
function questionOf(asked, refused) {
  const [what, name, path = "", kinds, ...more] = Array.isArray(asked) ? asked : [];
  const texts = [name, path, kinds ?? ""].every((each) => typeof each === "string");
  if (!["now", "ever", "result"].includes(what) || !texts || more.length > 0)
    refused(`${JSON.stringify(asked)} is no ["now" | "ever" | "result", NAME, PATH, KINDS]`);
  return {
    what,
    name,
    path: path === "" ? [] : path.split("."),
    text: `${what} ${name}${path === "" ? "" : `.${path}`}`,
    expected: kinds ? kinds.split(" / ").map((each) => each.split("|")) : null,
  };
}

/** The cases of a file, as `play.mjs` takes them, each with its name. */
async function casesAt(file) {
  const refused = (message) => refuse(`${file}: ${message.replace(/^--cases: /u, "")}`);
  let given;
  let host = {};
  try {
    if (file.endsWith(".mjs"))
      ({ cases: given, HOST: host = {} } = await import(pathToFileURL(resolve(file)).href));
    else given = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    refused(error?.message ?? String(error));
  }
  const probed = Array.isArray(given)
    ? given.map((each) => {
        if (typeof each?.script !== "string") return each;
        const { script, files = {}, ...own } = each;
        const others = Object.entries(files).map(([path, source]) => ({ path, source }));
        return { ...own, files: [{ path: "main.tease", source: script }, ...others] };
      })
    : given;
  return casesOf(probed, refused).map((each, index) => {
    const { ask = [] } = probed[index];
    const own = each.inputs?.length > 0 ? each.inputs : [{}];
    const inputs = own.map((input) => ({ ...input, globals: { ...host, ...input.globals } }));
    const at = (message) => refused(`case ${index}: ${message}`);
    const beyond = inputs.some((input) =>
      ["storage", "answers", "hostFunctions"].some((field) => field in input),
    );
    if (beyond || each.hostFunctions !== undefined)
      at("its run would need stored values, answers or host functions, which the watch has not");
    if (!Array.isArray(ask)) at("ask is a list of questions");
    return {
      name: each.name,
      files: each.files,
      options: compileOptionsFor(each, inputs, [], undefined),
      runs: inputs.map(({ globals }) => globals),
      ask: ask.map((asked) => questionOf(asked, at)),
    };
  });
}

/** Runs git in the repository's own folder, its new objects and its index in `folder`; what it prints. */
function gitIn(folder) {
  const own = (...args) => {
    const { status, stdout, stderr } = spawnSync("git", args, { encoding: "utf8" });
    return status === 0 ? stdout.trim() : refuse(stderr.trim());
  };
  const cwd = own("rev-parse", "--show-toplevel");
  const env = {
    ...process.env,
    GIT_INDEX_FILE: join(folder, "index"),
    GIT_OBJECT_DIRECTORY: join(folder, "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: resolve(own("rev-parse", "--git-path", "objects")),
  };
  mkdirSync(env.GIT_OBJECT_DIRECTORY);
  return (args, input) => {
    const { status, stdout, stderr } = spawnSync("git", args, {
      cwd,
      env,
      input,
      encoding: "utf8",
      maxBuffer: 2 ** 28,
    });
    return status === 0 ? stdout : refuse(`git ${args[0]}: ${stderr.trim()}`);
  };
}

/** What `source` names (the header): `{ commit, tree }`, the tree git's own with the patch or the folder in it. */
function versionOf(source, first, git) {
  if (statSync(source, { throwIfNoEntry: false })?.isDirectory()) {
    if (first === undefined)
      refuse(`${source}: the first version is a commit, with a patch or without`);
    const names = readdirSync(source).filter((name) => name.endsWith(".ts"));
    if (!names.includes("moments.ts"))
      refuse(`${source} is no moments/ folder: it has no moments.ts`);
    git(["read-tree", first.tree]);
    git(["rm", "--cached", "--quiet", "--", `${MOMENTS}/*.ts`]);
    for (const name of names) {
      const blob = git(["hash-object", "-w", "--stdin"], readFileSync(join(source, name)));
      git(["update-index", "--add", "--cacheinfo", `100644,${blob.trim()},${MOMENTS}/${name}`]);
    }
    return { commit: first.commit, tree: git(["write-tree"]).trim() };
  }
  const [, name, patch] =
    /^([^+]+)(?:\+(.+))?$/su.exec(source) ?? refuse(`${source} is no version`);
  const commit = commitOf(name);
  git(["read-tree", commit]);
  if (patch !== undefined) git(["apply", "--cached", "-"], readFileSync(patch));
  return { commit, tree: git(["write-tree"]).trim() };
}

/** The version's `{ on, patch }`: the commit whose build it runs on, and the file with what is laid on that, or null. */
function laid({ commit, tree }, first, git, file) {
  const other = git(["diff", "--name-only", first.commit, commit, "--", "src", EMITTED]);
  const same = listed(other).every((path) => /^src\/.*\.(ts|md)$/u.test(path));
  const on = same ? first.commit : commit;
  const patch = git(["diff", "--binary", "--no-ext-diff", on, tree, "--", "src/*.ts"]);
  if (patch === "") return { on, patch: null };
  writeFileSync(file, patch);
  return { on, patch: file };
}

/** The rows of every version, by its place in `versions`, or null where an answer lacks (its reason printed). */
function answered(versions, cases, folder) {
  const parts = Array.from({ length: Math.ceil(cases.length / TOGETHER) }, (_, part) => {
    const file = join(folder, `cases-${part}.json`);
    writeFileSync(file, JSON.stringify(cases.slice(part * TOGETHER, (part + 1) * TOGETHER)));
    return file;
  });
  const watch = `${HELPERS}/moment-watch.ts`;
  const tools = ["play.mjs", "table.mjs", `../../${watch}`].map((path) =>
    fileURLToPath(new URL(path, import.meta.url)),
  );
  const questions = versions.flatMap(({ on, patch }, version) =>
    parts.map((file, part) => [
      ["node", ...tools, file, "--on", on, "--patch", patch ?? "none"],
      ["--", basename(file), basename(watch), version, part],
    ]),
  );
  const words = questions.flatMap((question, at) => [
    ...(at === 0 ? [] : ["and"]),
    ...question.flat(),
  ]);
  const { status, stdout, error } = spawnSync("sx-ask", words.map(String), {
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    maxBuffer: 2 ** 28,
  });
  if (error) throw error;
  // (`sx-ask` names the folder of what each question wrote)
  const made = [...stdout.matchAll(/^Files in (.+) \(kept .*\): /gmu)].map(([, kept]) =>
    JSON.parse(readFileSync(join(kept, "rows.json"), "utf8")),
  );
  const word = made.find(({ refused }) => refused !== undefined)?.refused;
  if (word !== undefined) {
    const has = ({ expected }) => expected?.flat().includes(word);
    refuse(`${cases.find(({ ask }) => ask.some(has)).name}: ${word} is no kind of value`);
  }
  const sides = versions.map((_, version) =>
    parts.flatMap(
      (_, part) => made.find((each) => each.version === version && each.part === part)?.rows ?? [],
    ),
  );
  if (status === 0 && sides.every((rows) => rows.length === cases.length)) return sides;
  process.stderr.write(`${stdout}INCOMPLETE: not every version answered\n`);
  return null;
}

async function main(args) {
  const text = { type: "string" };
  const list = { ...text, multiple: true, default: [] };
  let options;
  try {
    options = parseArgs({
      args,
      options: { cases: list, version: list, only: text, out: text, help: { type: "boolean" } },
    }).values;
  } catch (error) {
    refuse(error.message);
  }
  if (options.help) {
    process.stdout.write(headerOf(import.meta.filename));
    return 0;
  }
  if (options.cases.length === 0 || options.version.length === 0) refuse(USAGE);
  let only;
  try {
    only = new RegExp(options.only ?? "", "u");
  } catch (error) {
    refuse(`--only: ${error.message}`);
  }
  const cases = [];
  for (const file of options.cases)
    cases.push(...(await casesAt(file)).filter(({ name }) => only.test(name)));
  if (cases.length === 0) refuse("no case to ask");
  const folder = mkdtempSync(join(tmpdir(), "moment-table-"));
  try {
    const git = gitIn(folder);
    const versions = [];
    for (const [at, given] of options.version.entries()) {
      const [, name, source] = /^(?:([\w.-]+)=)?(.+)$/su.exec(given) ?? refuse(USAGE);
      const version = versionOf(source, versions[0], git);
      if (versions.some((each) => each.name === (name ?? source)))
        refuse(`two versions are called ${name ?? source}`);
      const file = join(folder, `version-${at}.patch`);
      const own = { name: name ?? source, ...version };
      versions.push({ ...own, ...laid(own, versions[0] ?? own, git, file) });
    }
    const sides = answered(versions, cases, folder);
    if (sides === null) return 3;
    const names = versions.map(({ name }) => name);
    const { lines, clean, all } = judged(cases, names, sides);
    const of = versions.map(
      ({ name, on, patch }) =>
        `${name}: on ${on.slice(0, 10)}${patch === null ? "" : " with a change laid on it"}`,
    );
    process.stdout.write(`${[...of, ...lines].join("\n")}\n`);
    if (options.out !== undefined) writeFileSync(options.out, `${all.join("\n")}\n`);
    return clean ? 0 : 1;
  } finally {
    rmSync(folder, { recursive: true });
  }
}

if (import.meta.main)
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Usage) && error.code !== "ENOENT") throw error;
    process.stderr.write(`moment-table: ${error.message}\n`);
    process.exitCode = 2;
  }
