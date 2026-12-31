// node tools/compiler-replay.mjs facts area <work record> --head <tree> (--base <tree> | --base-commit <sha>) --out <file>
//   [--memory <MB>] [--timeout <seconds>] [--within <seconds>]
// node tools/compiler-replay.mjs facts set <plans.jsonl> --head <tree> --base <tree> --out <file> [options]
// What a reader needs to class each source a replay job found differing (#2729, #2234). `submit` appends it to each
// area and set job, after the comparison. It reads the job's record: an area's work record with the `--out` file it
// names (`frames.mjs`), its differences being the lines holding `base`; or the set's `plans.jsonl`, a source differing
// where a mode is not `same`, its files from the corpus (`CASES_JSON`, `unitResolver`; without it, a record of the corpus,
// whose header's `cases` is the sha256 it read, is refused before anything runs, the message naming that sha256). For each differing source, once, in the
// record's order, it compiles with the candidate route (`compileProjectWithBackend` with `CORE_BACKEND`) in the
// compiler's default mode, each tree in a child of `--memory` MB of heap (2048
// unless given) with `--expose-gc`, as the runner's child has them (a run its oracle left unanswered for memory depends
// on both), and `--timeout` seconds (900 unless given):
// - on the head tree (`from: "head run"`) and the base tree (`from: "base recompile"`), the route's `{ plan,
//   diagnostics }` (whether it has a plan, its diagnostics in order, each `<code> <severity> <path>:<line>`), its
//   decline `{ declined: { what, site: { path, file, start, end }, limit } }`, or `{ threw }`. With `--base-commit` (a run against a stored base) the
//   tree is the queue's `$SX_TREE_base` (a job's command cannot make one: the trees are read-only there), outside a job
//   `sx-tree <sha>`'s, taken at the first differing source and never before, and `store` recomputes the
//   source's first differing run (its mode and check, with the base tree's oracle library and this checkout's
//   `run-results.mjs`) against its stored hash: `agrees`, `disagrees` (with `got`) or `failed` (with `error`); else
//   `store` is `null`.
// A child that passes its heap or time, or ends otherwise, is that tree's `{ failed }`. No child or `sx-tree` starts
// past `--within` seconds from the start (none unless given), and one that runs is ended then: a source not done by then is
// `{ skipped: "time" }`, as the step's time says nothing of it (#9638), and no failure of the job (`submit.mjs`'
// `resultEnding`); but one whose head failed or threw by itself keeps that, its base `{ failed }` for want of time. Each source is one JSON line of `--out`, `{ part, place, records, head, base, store }`,
// appended as it ends; `place` is `rowPlace`'s: an area's `[generator, case, key]`, the set's `[name, key]`, `key` the
// source's `sourceKey`, the sha256 of the JSON of its files' paths and texts, in order, and its globals, never of a
// text alone. With no differing source it writes nothing and takes no tree. An `--out` that exists, a link to nothing
// included, is refused, and the file is created only where none is: a file holds one record's facts, and several are
// collected by `cat`. Only `collect`'s tables and `sources` (`class-sources.mjs`, which selects by it) read the file:
// no verdict reads it.
// Exit status: 0 when every differing source has its line (failed facts included); 2 on a usage error, an `--out` that
// exists or a record it cannot read.
import { spawnSync } from "node:child_process";
import { appendFileSync, lstatSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { rowPlace } from "../../tests/families/coverage.mjs";
import { decode } from "../../tests/families/frames.mjs";
import { oracles } from "../../tests/families/run-child.mjs";
import { digest, hash, partHashes, refusalOf } from "../../tests/families/run-results.mjs";
import { sourceKey } from "../../tests/families/sources.mjs";
import { unitResolver } from "../../tests/families/units.mjs";
import { CORPUS_CASES, ROOT, Usage, usage } from "./common.mjs";

/** A compile's outcome: `{ plan, diagnostics }`, the route's decline, or what it threw. */
function outcomeOf(compile) {
  try {
    const result = compile();
    const diagnostics = result.diagnostics.map(
      (d) => `${d.code} ${d.severity} ${d.path}:${d.span.start.line}`,
    );
    return { plan: (result.plan ?? null) !== null, diagnostics };
  } catch (error) {
    if (error?.name === "CandidateOutsideSlice")
      return {
        declined: {
          what: error.what,
          site: { path: error.path, ...error.site },
          limit: error.limit === true,
        },
      };
    return { threw: `${error?.name}: ${error?.message}`.slice(0, 300) };
  }
}

/** One stored run again on a tree's oracle library, as `run-child.mjs` runs it: its 16-digit hash, or what it threw. */
async function rerun(root, { files, globals, mode, check }) {
  const library = await oracles(root);
  const at = library.MODES.find(
    (m) => `${m.reversed ? "rev" : "src"}-${m.unshared ? "off" : "on"}` === mode,
  );
  if (at === undefined) return { threw: `no mode ${mode} in the base's oracle library` };
  const allowance = check.startsWith("stops ") ? check.slice(6) : undefined;
  try {
    const value = digest(
      allowance === undefined
        ? partHashes(library, files, at, globals)
        : library.stopSet(files, at, globals, allowance === "natural" ? null : Number(allowance)),
    );
    return { got: value.hash.slice(0, 16) };
  } catch (error) {
    const thrown = String(error?.stack ?? error).slice(0, 2000);
    const refused = refusalOf({ thrown });
    return refused === undefined
      ? { threw: thrown.split("\n", 1)[0] }
      : { got: hash(refused).slice(0, 16) };
  }
}

/** The child (`facts-compile`): a task from stdin compiled on its tree, one JSON line on stdout. */
export async function factsCompile() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { tree, files, globals, run } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const load = (file) => import(pathToFileURL(path.join(tree, "dist", file)).href);
  const compiler = await load("src/compiler.js");
  const { CORE_BACKEND } = await load("src/type-inference/core/backend.js");
  const reply = {
    route: outcomeOf(() => compiler.compileProjectWithBackend(files, { globals }, CORE_BACKEND)),
    ...(run === null ? {} : { run: await rerun(tree, { files, globals, ...run }) }),
  };
  process.stdout.write(`${JSON.stringify(reply)}\n`);
  return 0;
}

/** Why a child ended without its line: its time, its heap, or its exit. */
function failure(ran, { memory, seconds }) {
  if (ran.error?.code === "ETIMEDOUT") return `time limit of ${seconds} s`;
  if (/heap out of memory|Reached heap limit/u.test(ran.stderr ?? ""))
    return `heap of ${memory} MB`;
  const last = (ran.stderr ?? "").trim().split("\n").at(-1) ?? "";
  return `${ran.signal ?? `exit ${ran.status}`}${last === "" ? "" : `: ${last.slice(0, 200)}`}`;
}

/**
 * A task compiled on `tree` in a child of the step's heap and time, `left` seconds of it: its reply, or `{ failed }` for
 * each part asked, or undefined where the step's time ended it.
 */
function compiled(task, limits, left) {
  const seconds = Math.min(limits.timeout, left);
  const entry = path.join(ROOT, "tools", "compiler-replay.mjs");
  const ran = spawnSync(
    process.execPath,
    [`--max-old-space-size=${limits.memory}`, "--expose-gc", entry, "facts-compile"],
    { input: JSON.stringify(task), encoding: "utf8", timeout: seconds * 1000, maxBuffer: 1 << 26 },
  );
  const line =
    ran.status === 0 ? ran.stdout.split("\n").findLast((l) => l.startsWith("{")) : undefined;
  if (line !== undefined) return JSON.parse(line);
  if (ran.error?.code === "ETIMEDOUT" && seconds < limits.timeout) return undefined;
  const failed = { failed: failure(ran, { memory: limits.memory, seconds }) };
  return { route: failed, run: failed };
}

/** The differing sources of a job's record (`decode`d): each `{ place, records, files, globals, first }`, in order. */
async function differingOf(kind, part, read, head) {
  const sources = new Map();
  const add = (place, fields) => {
    const at = sources.get(place) ?? { place, records: 0, ...fields };
    at.records += 1;
    sources.set(place, at);
  };
  if (kind === "area")
    for (const d of read.sidecar ?? [])
      if (d.base !== undefined)
        add(rowPlace(part, { ...d, key: sourceKey(d) }), {
          files: d.files,
          globals: d.globals,
          first: { mode: d.mode, check: d.check, stored: d.base },
        });
  if (kind === "set") {
    const unitOf = unitResolver(head);
    for (const row of read.rows)
      for (const m of row.modes ?? [])
        if (!m.same) {
          const { unit } = await unitOf({ set: read.header.set, name: row.name, key: row.key });
          if (unit === undefined)
            throw new Usage(`facts: the set holds no unit ${row.name} of key ${row.key}`);
          add(rowPlace("set", row), { files: unit.files, globals: unit.globals, first: null });
        }
  }
  return [...sources.values()];
}

/** The step (`facts`), its arguments parsed by the entry; `baseTree(sha, ms)` gives a stored base's tree (`sxTree`). */
export async function facts({ positional: [kind, record], options }, baseTree = sxTree) {
  const { head, out, base, "base-commit": commit } = options;
  const limits = {
    memory: Number(options.memory ?? 2048),
    timeout: Number(options.timeout ?? 900),
  };
  const within = Number(options.within ?? Infinity);
  const until = Date.now() + within * 1000;
  if (
    Number.isNaN(within) ||
    !["area", "set"].includes(kind) ||
    [record, head, out].includes(undefined) ||
    (base === undefined) === (commit === undefined) ||
    (kind === "set" && base === undefined) ||
    !(limits.memory > 0 && limits.timeout > 0)
  )
    throw usage("facts");
  const taken = new Usage(
    `facts: --out ${out} exists: give each record its own --out, and collect several with cat`,
  );
  try {
    lstatSync(out);
    throw taken;
  } catch (error) {
    if (error === taken) throw error;
    if (error.code !== "ENOENT") throw new Usage(`facts: --out ${out}: ${error.message}`);
  }
  const read = decode(record, kind === "area" ? "work" : "set");
  if (read.fault !== undefined) throw new Usage(`facts: ${read.why}`);
  if (kind === "set" && typeof read.header.cases === "string" && !process.env.CASES_JSON)
    throw new Usage(
      `facts: CASES_JSON is unset: set it to the cases file this record read, of sha256 ${read.header.cases}; the corpus's is ${CORPUS_CASES} (tests/families/README.md)`,
    );
  const part = kind === "set" ? "set" : path.basename(read.header.area);
  const sources = await differingOf(kind, part, read, head);
  if (sources.length === 0) return 0;
  try {
    writeFileSync(out, "", { flag: "wx" });
  } catch (error) {
    throw error.code === "EEXIST" ? taken : error;
  }
  const late = { failed: "no time left within --within" };
  let tree = base;
  // (the whole seconds left within `--within`: none starts a child, nor `sx-tree`)
  const left = () => Math.floor((until - Date.now()) / 1000);
  for (const source of sources) {
    const line = { part, place: source.place, records: source.records };
    const task = { files: source.files, globals: source.globals ?? ["hostValue"] };
    const h = left() > 0 ? compiled({ ...task, tree: head, run: null }, limits, left()) : undefined;
    if (h !== undefined && tree === undefined && left() > 0) tree = baseTree(commit, left() * 1000);
    const stored = commit !== undefined;
    const run = stored ? { mode: source.first.mode, check: source.first.check } : null;
    let b;
    if (h !== undefined && typeof tree === "object") b = { route: tree, run: tree };
    else if (h !== undefined && tree !== undefined && left() > 0)
      b = compiled({ ...task, tree, run }, limits, left());
    // (the head's own failure stands without a base: no time left takes it away)
    if (b === undefined && h !== undefined && (h.route.failed ?? h.route.threw) !== undefined)
      b = { route: late, run: late };
    if (b === undefined) {
      appendFileSync(out, `${JSON.stringify({ ...line, skipped: "time" })}\n`);
      continue;
    }
    const result =
      b.run?.got === undefined
        ? "failed"
        : b.run.got === source.first?.stored
          ? "agrees"
          : "disagrees";
    appendFileSync(
      out,
      `${JSON.stringify({
        ...line,
        head: { from: "head run", route: h.route },
        base: { from: "base recompile", route: b.route },
        store: !stored
          ? null
          : {
              run,
              stored: source.first.stored,
              result,
              ...(result === "disagrees" ? { got: b.run.got } : {}),
              ...(result === "failed" ? { error: b.run.threw ?? b.run.failed } : {}),
            },
      })}\n`,
    );
  }
  return 0;
}

/** A stored base's tree: the job's `$SX_TREE_base`, else `sx-tree <sha>`'s folder, `{ failed }`, or undefined after `ms` milliseconds. */
function sxTree(commit, ms) {
  if (process.env.SX_TREE_base) return process.env.SX_TREE_base;
  const ran = spawnSync("sx-tree", [commit], {
    encoding: "utf8",
    timeout: Math.min(ms, 2 ** 31 - 1),
  });
  if (ran.status === 0 && ran.stdout.trim() !== "") return ran.stdout.trim().split("\n").at(-1);
  if (ran.error?.code === "ETIMEDOUT") return undefined;
  return {
    failed: `sx-tree ${commit}: ${ran.error?.message ?? `exit ${ran.status}: ${ran.stderr.trim().split("\n").at(-1)}`}`,
  };
}
