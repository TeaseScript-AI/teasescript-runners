#!/usr/bin/env node
// What keeps the candidate route's function-place refusals, over a folder of packages (#4743, #2768): each liftable
// refusal (the check or diagnostic at a function's place without a written type, and the one taken from a function's
// transfers) by its holder, the function or root statement the per-call driver answers it at, with every reason the
// holder's own attempt gives, not only the first, and the driver's outcome apart (`coreScreenCensus`,
// `src/type-inference/core/backend.ts`). The attempt is the holder's screen, its applications' actuals, its closure's
// first failure and the screens of the callees that closure publishes. Outside what it counts: the climb to a caller,
// a build's proof and the closure's later failures. So the census bounds what a group of reasons can clear from above
// and says nothing of what it clears: that is the completed route's answer, `tools/refusal-count.mjs` at a change's
// base and head (ruling 51158 on #4751).
//
//   node tools/screen-census.mjs count --packages DIR [--shard I/N] [--tree DIR] [--deadline SECONDS]
//   node tools/screen-census.mjs summary ROWS...
//
// A package is a folder of DIR or a link to one; any other link, and a link inside a readable package, is a usage
// error before any row.
// `count` prints one JSON line per package (of shard I of N, 0-based, by name), each package in a child process (past
// `--deadline`, 300 s, or a crash, the row holds `cut`): `index` (the package's place among the folder's sorted
// names), `syntax` (the slice's syntax screen's refusals, `syntaxRefusals`, by sentence), `gates` (the route's other
// gates past that screen as `sentence (stage)`), `end` (what ended the gate list, `null` for its end), `sites` (each
// liftable refusal: `what`, A for the first sentence, B for the second; `holder`, its holder's index or `null`) and
// `holders` (each: `statement`, `outcome`, the driver's reason after its check pass or `null` where that pass answered
// it, and `reasons`, each `[why, detail]`); with `stopped: "allowance"` where the allowance ended the census before the
// holders, its sites have none. A package that stops before the analysis is `{index, reached: false}`, one whose
// compile throws `{index, error}` with the error's class. A package is a folder of the folder given, its project every
// `.tease` file below it, with no host globals. No row holds a package's name or text: a sentence's quoted name is
// `(name)`, and a detail is a kind of node, place, type or constraint, or a name the language fixes (`operationName` in
// `region/eligible.ts`). The options are these four, each at most once with a value that is not empty, I, N and SECONDS
// whole or decimal numbers; no other argument, `--` included.
// `summary` reads the rows of the files given and of every `.jsonl` file below a folder given, and prints: the totals;
// the outcomes apart (holders whose outcome is `null`, holders whose outcome is none of their own reasons); by the closed
// table `GROUPS` below (a reason no row of it names is printed as unclassed, its why and detail), each group with the
// holders, sites and packages whose reasons hold it, and the holders, sites and packages whose direct reasons it alone
// covers; each class whole; the groups added one by one, each the one that covers the most packages; and each reason
// with its holders. A group covers a holder's direct reasons when it holds every one of them, and a package's when it
// covers those of every holder of its sites and every site has a holder; the outcome takes no part in it.
// On the converted packages, whose names may not leave a job, run both commands in one queue job, as
// `tools/refusal-count.mjs`'s header says, and bring back the summary.
// A rows line is one `count` prints by its closed schema (`isRow`); a sentence, an outcome and a reason's why and detail
// are any text.
// Exit status: 0 printed; 2 a usage error (an option not of the four, one given twice, empty or out of its form, any
// other argument), a folder or rows path that cannot be read, a tree without its three exports, or a line of a rows file
// that is no row `count` prints, or an index two lines give (the message names its file and line, not its text).
import { fork } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = fileURLToPath(import.meta.url);
const root = resolve(here, "..", "..");
const usage = (message) => {
  console.error(`screen-census: ${message}`);
  process.exit(2);
};
const sentence = (what) => what.replace(/'[^']*'/g, "(name)");

/**
 * A mode's arguments by `parseArgs`, strict, each token walked: an option not of `options`, one twice or with an empty
 * value, the terminator `--`, and a positional where none is taken are refused.
 */
function argumentsOf(args, options, positionals) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      options,
      strict: true,
      allowPositionals: positionals,
      tokens: true,
    });
  } catch (error) {
    usage(error.message);
  }
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind === "positional" && positionals) continue;
    if (token.kind !== "option") usage(`an argument the mode does not take: ${token.kind}`);
    if (seen.has(token.name)) usage(`--${token.name} is given twice`);
    if (token.value === "") usage(`--${token.name} is empty`);
    seen.add(token.name);
  }
  return parsed;
}

/** `read` of a path, or a usage error naming the path where it cannot be read. */
function readOf(path, what, read) {
  try {
    return read(path);
  } catch {
    return usage(`${path}: no ${what} that can be read`);
  }
}

/**
 * The closed table of groups: a reason's class and group by its why (and, where given, its detail), the first row that
 * matches. The classes are #2768's (ruling 50413, point 2), each by its form: S, a form #4640's Scope names as still
 * refused; D, a default; 3b, lists, objects, their parts and recursion; 4, a store in the body; 5, a place that
 * outlives the call; U, the rest, each group named. Whether a default or a store depends on the call is not read.
 */
const GROUPS = [
  ["an actual that proves no fact", null, "S", "an actual that is no proved literal"],
  ["a widening the literals do not settle", null, "S", "an actual that is no proved literal"],
  ["a callee called more than once in its request", null, "S", "a callee called twice"],
  ["a shared callee whose calls widen a formal", null, "S", "a shared callee whose calls widen"],
  ["a shared callee no stub holds", null, "S", "a shared callee no stub holds"],
  [
    "a shared callee's demanded vectors that no one formal tells apart",
    null,
    "S",
    "vectors no formal tells apart",
  ],
  ["a call in a loop head", null, "S", "a loop head or a block"],
  ["a call in a block", null, "S", "a loop head or a block"],
  ["a block in its statement", null, "S", "a loop head or a block"],
  ["in a cycle of calls or a block's reach", /^a block's reach$/, "S", "a loop head or a block"],
  ["in a cycle of calls or a block's reach", /^recursion$/, "3b", "recursion"],
  [/ that receives a result$/, null, "S", "a statement kind"],
  ["a place outside its statement", /^let unwritten$/, "S", "an unwritten outer let"],
  ["a call in another function's default", null, "D", "a default"],
  ["several defaults", null, "D", "a default"],
  ["a default that is no literal and no earlier formal", null, "D", "a default"],
  ["a default of a written formal", null, "D", "a default"],
  ["an omitted widened formal", null, "D", "a default"],
  ["a written formal of no scalar type", null, "3b", "a structural value"],
  ["a type that is no scalar", /^(list|set|dict|object)$/, "3b", "a structural value"],
  ["an operation of the family method", null, "3b", "a structural operation"],
  ["an operation of the family member", null, "3b", "a structural operation"],
  ["an operation of the family listFunction", null, "3b", "a structural operation"],
  ["an operation of the family range", null, "3b", "a structural operation"],
  ["a project constraint", null, "3b", "a structural operation"],
  ["a get constraint", null, "3b", "a structural operation"],
  ["a mutate constraint", null, "3b", "a structural operation"],
  [
    "a store other than a local's initializer",
    /^\w+ into (cell|property|target|value)/,
    "3b",
    "a part store",
  ],
  [
    "a store other than a local's initializer",
    /^[\w ]+ into (let|parameter|loop)/,
    "4",
    "a body store",
  ],
  ["a assign constraint", /^(let|parameter|loop)/, "4", "a body store"],
  [
    "a store other than a local's initializer",
    /^[\w ]+ into (global|speakerProperty|storageKey|host)/,
    "5",
    "an outliving place written or loaded",
  ],
  ["a assign constraint", /^(global|host)/, "5", "an outliving place written or loaded"],
  ["a save constraint", null, "5", "an outliving place written or loaded"],
  ["a load constraint", null, "5", "an outliving place written or loaded"],
  ["a speakerStore constraint", null, "5", "an outliving place written or loaded"],
  [
    /^a place outside its (declaration|statement)$/,
    /^(global|storageKey|loadView|speakerProperty|host)/,
    "5",
    "an outer place",
  ],
  [/^a place outside its (declaration|statement)$/, null, "U", "an outer place, other"],
  ["an operation of the family logic", null, "U", "logic and unary operations"],
  ["an operation of the family unary", null, "U", "logic and unary operations"],
  [/^an operation of the family /, null, "U", "an operation family the table lacks"],
  ["a type that is no scalar", null, "U", "another non-scalar type"],
  ["a call of a function the request does not copy", null, "U", "a call the request does not copy"],
  [/^a \w+ constraint$/, null, "U", "a constraint kind the table lacks"],
  [
    /^(no flow region|no source call|no live call|a call the inventory misses|no call in its statement|a callee without a flow region|past the caps)$/,
    null,
    "U",
    "the driver's own",
  ],
];

const matches = (pattern, text) =>
  pattern === null || (typeof pattern === "string" ? pattern === text : pattern.test(text));

/** A reason's class and group, or `null` where no row of `GROUPS` names it. */
function groupOf([why, detail]) {
  const found = GROUPS.find(([w, d]) => matches(w, why) && matches(d, detail));
  return found === undefined ? null : { cls: found[2], group: found[3] };
}

function packageFiles(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".tease"))
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort()
    .map((path) => ({ path, source: readFileSync(join(folder, path), "utf8") }));
}

/** The built tree's modules the census reads; `null` where one is missing or lacks the export it reads. */
async function treeOf(tree) {
  const load = (file) => import(pathToFileURL(join(tree, "dist", "src", file)).href);
  try {
    const [compiler, backend, slice] = await Promise.all([
      load("compiler.js"),
      load("type-inference/core/backend.js"),
      load("type-inference/core/slice-syntax.js"),
    ]);
    const found =
      typeof compiler.compileProjectWithBackend === "function" &&
      typeof backend.coreScreenCensus === "function" &&
      typeof slice.syntaxRefusals === "function";
    return found ? { compiler, backend, slice } : null;
  } catch {
    return null;
  }
}

/** One package's row, in the child: the census of the request its compile hands the analysis. */
async function row({ compiler, backend, slice }, folder) {
  let census;
  let syntax;
  const stop = new Error("counted");
  try {
    compiler.compileProjectWithBackend(
      packageFiles(folder),
      { globals: [] },
      {
        name: "core",
        analyze(received) {
          census = backend.coreScreenCensus(received);
          syntax = [...slice.syntaxRefusals(received.files, new Set())].map(({ what }) =>
            sentence(what),
          );
          throw stop;
        },
      },
    );
  } catch (error) {
    if (error !== stop) return { error: error?.constructor?.name ?? typeof error };
  }
  if (census === undefined) return { reached: false };
  const LIFTED =
    "a check or a diagnostic at a function's parameter or result without a written type";
  return {
    syntax,
    gates: census.gates.map(({ refusal, stage }) => `${sentence(refusal.what)} (${stage})`),
    end: census.end,
    sites: census.sites.map(({ refusal, holder }) => ({
      what: refusal.what === LIFTED ? "A" : "B",
      holder,
    })),
    holders: census.holders.map(({ statement, outcome, reasons }) => ({
      statement,
      outcome: outcome === null ? null : sentence(outcome),
      reasons: reasons.map(({ why, detail }) => [sentence(why), detail]),
    })),
    ...(census.stopped === null ? {} : { stopped: census.stopped }),
  };
}

async function count(args) {
  const { values } = argumentsOf(
    args,
    {
      packages: { type: "string" },
      shard: { type: "string", default: "0/1" },
      tree: { type: "string" },
      deadline: { type: "string", default: "300" },
    },
    false,
  );
  if (values.packages === undefined) usage("count takes --packages DIR");
  const entries = readOf(values.packages, "folder of packages", (path) =>
    readdirSync(path, { withFileTypes: true }),
  );
  const shard = /^(0|[1-9]\d{0,8})\/([1-9]\d{0,8})$/.exec(values.shard);
  if (shard === null || !(Number(shard[1]) < Number(shard[2]))) usage("--shard is I/N, 0 <= I < N");
  const [at, of] = [Number(shard[1]), Number(shard[2])];
  const seconds = /^(0|[1-9]\d{0,6})(\.\d{1,3})?$/.test(values.deadline)
    ? Number(values.deadline)
    : 0;
  if (!(seconds > 0 && seconds <= 2147483)) usage("--deadline is seconds above 0, at most 2147483");
  const tree = resolve(values.tree ?? root);
  if ((await treeOf(tree)) === null)
    usage(
      `${tree}: no built tree with the exports compileProjectWithBackend, coreScreenCensus and syntaxRefusals (a tree before #4743?)`,
    );
  // (links as `tools/refusal-count.mjs` takes them, refused before any row; the messages name no package)
  const names = entries
    .filter((entry) => {
      if (!entry.isSymbolicLink()) return entry.isDirectory();
      let target = null;
      try {
        target = statSync(join(values.packages, entry.name));
      } catch {
        // (a broken link: refused below)
      }
      if (target?.isDirectory() !== true)
        usage(
          `${values.packages}: a package is a symbolic link to ${target === null ? "nothing" : "no folder"}: a package is a folder or a link to one`,
        );
      return true;
    })
    .map((entry) => entry.name)
    .sort();
  for (const name of names) {
    let tree = [];
    try {
      tree = readdirSync(join(values.packages, name), { recursive: true, withFileTypes: true });
    } catch {
      // (a package that cannot be read is its own child's to report, in its shard's row, as before)
    }
    if (tree.some((entry) => entry.isSymbolicLink()))
      usage(
        `a package of ${values.packages} holds a symbolic link: link the package's folder, not a file or folder in it`,
      );
  }
  for (const [index, name] of names.entries()) {
    if (index % of !== at) continue;
    const got = await new Promise((done) => {
      let message = null;
      const child = fork(here, ["child", tree, join(values.packages, name)], {
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
      child.on("message", (sent) => (message = sent));
      child.on("exit", (code, signal) => {
        clearTimeout(timer);
        done(message ?? { cut: signal === "SIGKILL" ? "deadline" : `exit ${code ?? signal}` });
      });
    });
    process.stdout.write(`${JSON.stringify({ index, ...got })}\n`);
  }
}

function rowsOf(paths) {
  const files = paths.flatMap((path) =>
    readOf(path, "rows file or folder", statSync).isDirectory()
      ? readOf(path, "rows folder", (folder) =>
          readdirSync(folder, { recursive: true, withFileTypes: true }),
        )
          .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
          .map((entry) => join(entry.parentPath, entry.name))
      : [path],
  );
  const indexes = new Set();
  return files.flatMap((file) =>
    readOf(file, "rows file", (path) => readFileSync(path, "utf8"))
      .split("\n")
      .flatMap((line, at) => {
        if (line.trim() === "") return [];
        let parsed;
        try {
          parsed = JSON.parse(line);
        } catch {
          parsed = null;
        }
        if (!isRow(parsed)) usage(`${file}:${at + 1}: a line that is no row count prints`);
        if (indexes.has(parsed.index)) usage(`${file}:${at + 1}: an index an earlier line gives`);
        indexes.add(parsed.index);
        return [parsed];
      }),
  );
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
/** An object with exactly these keys, each value passing its test. */
const shaped = (value, tests) =>
  isObject(value) &&
  Object.keys(value).length === Object.keys(tests).length &&
  Object.entries(tests).every(([key, test]) => Object.hasOwn(value, key) && test(value[key]));
const isIndex = (value) => Number.isSafeInteger(value) && value >= 0;
const isText = (value) => typeof value === "string";
const isTexts = (value) => Array.isArray(value) && value.every(isText);
const isGate = (value) =>
  isText(value) &&
  / \((capture|answers|publication|outside data|copy cycles|literal cells|stores)\)$/.test(value);
const isReason = (value) => Array.isArray(value) && value.length === 2 && value.every(isText);
const isHolder = (value) =>
  shaped(value, {
    statement: (one) => typeof one === "boolean",
    outcome: (one) => one === null || isText(one),
    reasons: (one) => Array.isArray(one) && one.every(isReason),
  });

/**
 * A row `count` prints, by its one closed schema: stopped before the analysis, cut, failed, or a census, whose sites
 * number their holders in the order they first name them, each holder named, and which, where the allowance stopped it,
 * has sites and no holder.
 */
function isRow(row) {
  if (shaped(row, { index: isIndex, reached: (one) => one === false })) return true;
  if (
    shaped(row, {
      index: isIndex,
      cut: (one) => isText(one) && /^(deadline|exit (0|[1-9]\d*|SIG[A-Z0-9]+))$/.test(one),
    })
  )
    return true;
  if (shaped(row, { index: isIndex, error: isText })) return true;
  const census = {
    index: isIndex,
    syntax: isTexts,
    gates: (one) => Array.isArray(one) && one.every(isGate),
    end: (one) => one === null || one === "gate" || one === "allowance",
    sites: (one) =>
      Array.isArray(one) &&
      one.every((site) =>
        shaped(site, {
          what: (what) => what === "A" || what === "B",
          holder: (h) => h === null || isIndex(h),
        }),
      ),
    holders: (one) => Array.isArray(one) && one.every(isHolder),
  };
  const stopped = Object.hasOwn(row ?? {}, "stopped");
  if (!shaped(row, stopped ? { ...census, stopped: (one) => one === "allowance" } : census))
    return false;
  let next = 0;
  for (const { holder } of row.sites)
    if (holder === next) next += 1;
    else if (holder !== null && holder > next) return false;
  if (stopped) return row.sites.length > 0 && next === 0 && row.holders.length === 0;
  return next === row.holders.length;
}

/** The packages with sites: each held site's holder, with its sites, its reasons' groups and how its outcome stands. */
function packagesOf(rows) {
  return rows
    .filter((row) => Array.isArray(row.sites) && row.sites.length > 0)
    .map((row) => {
      const counts = new Map();
      for (const site of row.sites)
        if (site.holder !== null) counts.set(site.holder, (counts.get(site.holder) ?? 0) + 1);
      return {
        held: row.sites.every((site) => site.holder !== null),
        alone: row.end === null && row.gates.length === 0 && row.syntax.length === 0,
        holders: [...counts].map(([holder, sites]) => {
          const { outcome, reasons } = row.holders[holder];
          return {
            sites,
            keys: new Set(reasons.map(keyOf)),
            unanswered: outcome !== null,
            apart: outcome !== null && !reasons.some(([why]) => why === outcome),
          };
        }),
      };
    });
}
const keyOf = (reason) => {
  const found = groupOf(reason);
  return found === null ? `unclassed: ${reason[0]}: ${reason[1]}` : `${found.cls}: ${found.group}`;
};
const classOf = (key) => key.slice(0, key.indexOf(":"));

/** The holders, sites and packages whose direct reasons the groups `holds` admits cover. */
function covered(packages, holds) {
  let holders = 0;
  let sites = 0;
  let all = 0;
  for (const one of packages) {
    let whole = one.held;
    for (const holder of one.holders)
      if ([...holder.keys].every(holds)) {
        holders += 1;
        sites += holder.sites;
      } else whole = false;
    if (whole) all += 1;
  }
  return [holders, sites, all];
}

function summary(args) {
  const { positionals } = argumentsOf(args, {}, true);
  if (positionals.length === 0) usage("summary takes rows files or folders");
  const rows = rowsOf(positionals);
  const packages = packagesOf(rows);
  const line = (cells) => console.log(`| ${cells.join(" | ")} |`);
  const holders = packages.flatMap((one) => one.holders);
  const sites = holders.reduce((n, holder) => n + holder.sites, 0);
  console.log(
    `packages ${rows.length}; with function-place sites ${packages.length}, of which ${packages.filter((one) => one.alone).length} with no other gate or syntax refusal; holders ${holders.length}; sites with a holder ${sites}; rows without a census ${rows.filter((one) => !Array.isArray(one.sites)).length}; censuses the allowance stopped ${rows.filter((one) => one.stopped !== undefined).length}`,
  );
  console.log(
    `outcomes, the driver's after its check pass: null ${holders.filter((one) => !one.unanswered).length}; none of the holder's own reasons ${holders.filter((one) => one.apart).length}`,
  );
  const groups = new Map();
  for (const one of packages)
    for (const holder of one.holders)
      for (const key of holder.keys) {
        const entry = groups.get(key) ?? { holders: 0, sites: 0, packages: new Set() };
        entry.holders += 1;
        entry.sites += holder.sites;
        entry.packages.add(one);
        groups.set(key, entry);
      }
  const COVERED = ["Holders covered", "Sites covered", "Packages covered"];
  console.log("\n## Each group: what holds it, and whose direct reasons it alone covers\n");
  line(["Group", "Holders with it", "Sites with it", "Packages with it", ...COVERED]);
  line(Array(7).fill("---"));
  line(["none", "", "", "", ...covered(packages, () => false)]);
  for (const [key, entry] of [...groups].sort((a, b) => b[1].sites - a[1].sites))
    line([
      key,
      entry.holders,
      entry.sites,
      entry.packages.size,
      ...covered(packages, (k) => k === key),
    ]);
  console.log("\n## Each class whole: whose direct reasons its groups cover\n");
  line(["Class", ...COVERED]);
  line(Array(4).fill("---"));
  const classes = [...new Set([...groups.keys()].map(classOf))].sort();
  for (const cls of classes) line([cls, ...covered(packages, (k) => classOf(k) === cls)]);
  line(["every class", ...covered(packages, () => true)]);
  console.log(
    "\n## Groups added one by one, each the one that covers the most packages' direct reasons, then the most sites'\n",
  );
  line(["Step", "Group added", ...COVERED]);
  line(Array(5).fill("---"));
  const chosen = new Set();
  const left = new Set(groups.keys());
  for (let step = 1; left.size > 0; step += 1) {
    let best = null;
    let bestFigures = null;
    for (const key of left) {
      const figures = covered(packages, (k) => chosen.has(k) || k === key);
      if (
        bestFigures === null ||
        figures[2] > bestFigures[2] ||
        (figures[2] === bestFigures[2] && figures[1] > bestFigures[1])
      ) {
        best = key;
        bestFigures = figures;
      }
    }
    chosen.add(best);
    left.delete(best);
    line([step, best, ...bestFigures]);
  }
  console.log("\n## Each reason\n");
  const reasons = new Map();
  for (const row of rows)
    for (const holder of row.holders ?? [])
      for (const reason of new Set(holder.reasons.map((r) => JSON.stringify(r))))
        reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  line(["Why", "Detail", "Group", "Holders"]);
  line(Array(4).fill("---"));
  for (const [reason, n] of [...reasons].sort((a, b) => b[1] - a[1])) {
    const parsed = JSON.parse(reason);
    line([parsed[0], parsed[1], keyOf(parsed), n]);
  }
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "child") {
  const [tree, folder] = rest;
  try {
    const got = await row(await treeOf(tree), folder);
    await new Promise((sent) => process.send(got, sent));
    process.exit(0);
  } catch (error) {
    // (no message: it may quote a package)
    console.error(`screen-census: a package: ${error?.constructor?.name}`);
    process.exit(3);
  }
} else if (mode === "count") await count(rest);
else if (mode === "summary") summary(rest);
else usage("the mode is count or summary (see the header)");
