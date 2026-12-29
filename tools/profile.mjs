#!/usr/bin/env node
// Where the time of a piece of code goes, on one screen:
//
//   node tools/profile.mjs [--tree TREE] [--globals A,B] [--under NAME] [--grow] [--longest S] [--top N] SUBJECT...
//
// A SUBJECT is one of these:
// - a `.tease` file, a package's folder, or a `.json` file of cases (a list of `{ source }` or `{ files: [{ path, source
//   }] }`, each with `globals` where it needs them; `FILE.json:3` takes every third case, from the first): it is compiled
//   by TREE, a built tree (without it this checkout), with the host globals A and B where a case names none;
// - a `.mjs` whose default export is the function to measure (a design's prototype, one stage, the runtime), called with
//   `{ tree, size }`; `FILE.mjs:N` gives it the size N, else 1;
// - a `.cpuprofile` that a browser saved: its table alone.
//
// It prints the CPU time, the memory allocated in all (not what is held at once) and how the compiles ended; the parts of
// the source; the largest steps, each with all it calls; and the functions that cost most (`--top`, 20, of each), with:
//   own %, ms    its own time, in one run
//   whole %      with all it calls
//   calls        how often it is called in one run
//   ~MB          about what it allocates in one run; V8 may count a small function in the one that calls it
//   from         the caller that most of its own time comes by, and how much (`runCompileTask` left out: it calls all)
// `--under NAME` tells only what runs below the function NAME, without garbage collection and calls, which V8 does not
// tell by caller. `--grow` takes the subjects as one piece of work at growing sizes and prints the functions whose calls
// grow faster than it does; it does not go with `--under`. A first run that has not ended after `--longest` seconds (30)
// is stopped, and the tables tell what it did until then; a slow one that ends takes five runs in all.
//
// Whether a change made it faster or slower, this tool does not tell, also not run on one tree and then on the other: a
// worker that slowed down between two such runs turned a saving into a cost (#9201). `time-compile.mjs --base TREE
// --head TREE SUBJECT` tells it, by both trees in turn; it takes the same package, cases or `.mjs`.
//
// On the queue, with a pushed commit and a subject under `~/work`:
//
//   sx-job submit --owner O --checkout SHA --data SUBJECT --wait -- node tools/profile.mjs SUBJECT
//
// The time comes from runs without a profiler, and only the shares from samples, so that a busy machine does not count;
// the calls and the MB from runs of their own. A subject is named by its place on the command line, as a package's name
// is a creator's title.
//
// Exit status: 0 measured, also where a compile ends in an error (`ended: 1 TSV041`); 1 the first run was stopped, or the
// subject threw; 2 wrong usage, or a subject or built tree that is not there.
import { existsSync, readFileSync, writeSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { SourceMap } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { getHeapStatistics } from "node:v8";
import { isMainThread, Worker, workerData } from "node:worker_threads";
import { functionOf, median, projectsOf } from "./time-compile.mjs";

/** The time (ms) that the clean runs take at least, and the profiled ones about: a short subject runs again and again. */
const ENOUGH = 1000;
/** What calls the work here. */
const OWN = new Set([import.meta.url, "node:internal/process/task_queues"]);
/** What only hands on: named as no one's caller, as it calls everything. */
const HANDS_ON = /^(?:runCompileTask|compileChild) /u;

// (the processor's time, not the clock's: a worker of the queue is shared, and what others run there would count)
const cpu = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};
const add = (map, key, value) => map.set(key, (map.get(key) ?? 0) + value);
const largest = (map, count) => [...map].sort((a, b) => b[1] - a[1]).slice(0, count);

/** `subject` as the work of one run, which returns how its compiles ended, and its size. */
async function workOf(subject, tree, globals) {
  const own = await functionOf(subject, tree);
  if (own !== undefined) return { ...own, unit: "size" };
  const { compileProject } = await import(pathToFileURL(join(tree, "dist/src/compiler.js")).href);
  const projects = subject.endsWith(".tease")
    ? [{ files: [{ path: "main.tease", source: readFileSync(subject, "utf8") }] }]
    : projectsOf(subject);
  const run = () =>
    projects.map(({ files, globals: own = globals }) => {
      try {
        const { plan, diagnostics } = compileProject(files, { globals: own });
        return plan
          ? "plan"
          : (diagnostics.find(({ severity }) => severity === "error")?.code ?? "no plan");
      } catch (error) {
        return error.name;
      }
    });
  const sources = projects.flatMap(({ files }) => files.map(({ source }) => source));
  const lines = sources.reduce((sum, source) => sum + source.split("\n").length, 0);
  return { run, size: lines, unit: "lines of source" };
}

/** The names of functions and files in the source, by the source maps of the compiled ones. */
class Places {
  #maps = new Map();
  #names = new Map();

  /** A file of no built tree is named from the folder `base`. */
  constructor(base) {
    this.base = base;
  }

  nameOf({ url, functionName, lineNumber, columnNumber }) {
    if (url === "") return functionName || "(native)";
    const key = `${url}:${lineNumber}:${columnNumber}`;
    if (!this.#names.has(key)) {
      const { file, line, column } = this.#at(url, lineNumber, columnNumber);
      // (several functions without a name may stand on one line)
      const name =
        functionName === ""
          ? `(anonymous)  ${file}:${line}:${column}`
          : `${functionName}  ${file}:${line}`;
      this.#names.set(key, name);
    }
    return this.#names.get(key);
  }

  fileOf({ url, functionName }) {
    return url === "" ? functionName || "(native)" : this.#at(url, 0, 0).file;
  }

  #at(url, lineNumber, columnNumber) {
    const [, compiled] = /^file:.*\/dist\/(.*)$/u.exec(url) ?? [];
    const here = { line: lineNumber + 1, column: columnNumber + 1 };
    if (compiled === undefined)
      return {
        file: url.startsWith("file:") ? relative(this.base, fileURLToPath(url)) : url,
        ...here,
      };
    if (!this.#maps.has(url)) this.#maps.set(url, mapOf(url));
    const map = this.#maps.get(url);
    if (map === null) return { file: compiled, ...here };
    const { originalLine: line = NaN, originalColumn: column = NaN } = map.findEntry(
      lineNumber,
      columnNumber,
    );
    return { file: compiled.replace(/js$/u, "ts"), line: line + 1, column: column + 1 };
  }
}

function mapOf(url) {
  try {
    return new SourceMap(JSON.parse(readFileSync(`${fileURLToPath(url)}.map`, "utf8")));
  } catch {
    return null;
  }
}

/**
 * How much of the samples' time in `profile` falls in each function (`own`), in it or what it calls (`whole`), in each
 * file, and in each function by its caller. A sample counts for its time, but at most twice the usual one: a longer one is
 * another program that had the processor. They do not all count alike, as V8 adds bursts of samples, some 15 µs apart,
 * where it compiles a running loop anew: a function of 0.2 % once showed as 11.9 %.
 */
function sharesOf({ nodes, samples, timeDeltas }, places, under) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const above = new Map(
    nodes.flatMap(({ id, children = [] }) => children.map((child) => [child, id])),
  );
  const seen = new Map();
  const most = 2 * median(timeDeltas);
  for (const [at, id] of samples.entries())
    add(seen, id, Math.min(Math.max(timeDeltas[at], 0), most));
  const shares = {
    own: new Map(),
    whole: new Map(),
    files: new Map(),
    callers: new Map(),
    onward: new Map(),
    total: 0,
    all: 0,
  };
  for (const [id, count] of seen) {
    let stack = [];
    for (let at = id; at !== undefined; at = above.get(at)) {
      const { callFrame } = byId.get(at);
      if (!OWN.has(callFrame.url)) stack.push(callFrame);
    }
    if (stack.some(({ url }) => url.startsWith("node:inspector"))) continue;
    if (stack.length === 0) continue;
    const file = places.fileOf(stack[0]);
    stack = stack.map((frame) => places.nameOf(frame));
    if (/^\((?:idle|program|root)\)$/u.test(stack[0])) continue;
    shares.all += count;
    if (under !== undefined)
      stack.length = stack.findLastIndex((name) => name.startsWith(`${under} `)) + 1;
    if (stack.length === 0) continue;
    shares.total += count;
    add(shares.own, stack[0], count);
    add(shares.files, file, count);
    const met = new Set();
    for (const [at, name] of stack.entries()) {
      if (met.has(name)) continue;
      met.add(name);
      add(shares.whole, name, count);
      if (at === 0) continue;
      if (!shares.onward.has(name)) shares.onward.set(name, new Map());
      add(shares.onward.get(name), stack[at - 1], count);
    }
    const caller = stack.slice(1).find((name) => !HANDS_ON.test(name) && name !== stack[0]);
    if (!shares.callers.has(stack[0])) shares.callers.set(stack[0], new Map());
    if (caller !== undefined) add(shares.callers.get(stack[0]), caller, count);
  }
  return shares;
}

const session = new Session();
if (isMainThread) session.connect();

async function profiled(work) {
  await session.post("Profiler.enable");
  await session.post("Profiler.setSamplingInterval", { interval: 250 });
  // (the coverage throws away the code that V8 made faster before: that gives its caller the time of a function put into
  // it, or of one made faster while it ran. In one go with the start: V8 soon makes it anew, right once a profile runs)
  const steps = ["start", "startPreciseCoverage", "stopPreciseCoverage"];
  await Promise.all(steps.map((step) => session.post(`Profiler.${step}`)));
  await work();
  const { profile } = await session.post("Profiler.stop");
  await session.post("Profiler.disable");
  return profile;
}

/** How often `work` calls each function. */
async function callsOf(work, places) {
  await session.post("Profiler.enable");
  await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
  await session.post("Profiler.takePreciseCoverage");
  work();
  const { result } = await session.post("Profiler.takePreciseCoverage");
  await session.post("Profiler.stopPreciseCoverage");
  await session.post("Profiler.disable");
  const calls = new Map();
  for (const { url, functions } of result) {
    if (!url.startsWith("file:")) continue;
    const source = readFileSync(fileURLToPath(url), "utf8");
    const starts = [0, ...[...source.matchAll(/\n/gu)].map(({ index }) => index + 1)];
    for (const { functionName, ranges } of functions) {
      const [{ startOffset, count }] = ranges;
      if (count === 0) continue;
      // (a profile places a function at its parameters, the coverage at its first word)
      const head = /^(?:(?:static|async|get|set|function)\b\s*)*\*?\s*(?:[#\w$]+\s*)?(?=\()/u;
      const at =
        startOffset + (head.exec(source.slice(startOffset, startOffset + 200))?.[0].length ?? 0);
      const line = starts.findLastIndex((start) => start <= at);
      add(
        calls,
        places.nameOf({ url, functionName, lineNumber: line, columnNumber: at - starts[line] }),
        count,
      );
    }
  }
  return calls;
}

/** The bytes that `work` allocates in each function, or below `under` alone, those freed meanwhile with them. */
async function bytesOf(work, places, under) {
  await session.post("HeapProfiler.startSampling", {
    samplingInterval: 32_768,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  work();
  const { profile } = await session.post("HeapProfiler.stopSampling");
  const bytes = new Map();
  const walk = ({ callFrame, selfSize, children }, counts) => {
    const name = places.nameOf(callFrame);
    const here = counts || name.startsWith(`${under} `);
    if (here) add(bytes, name, selfSize);
    for (const child of children) walk(child, here);
  };
  walk(profile.head, under === undefined);
  return bytes;
}

/** The folders and files that hold at least `least` of `files`, each below its folder: `parser.ts` counts in `parser`. */
function partsOf(files, least, depth = 0) {
  const parts = new Map();
  for (const [file, count] of files) {
    const [first, ...rest] = file.split("/");
    const name = first.replace(/\.ts$/u, "");
    const part = parts.get(name) ?? { name, count: 0, depth, files: new Map() };
    part.count += count;
    if (rest.length > 0) add(part.files, rest.join("/"), count);
    parts.set(name, part);
  }
  return [...parts.values()]
    .filter(({ count }) => count >= least)
    .sort((a, b) => b.count - a.count)
    .flatMap((part) => {
      const inner = partsOf(part.files, least, depth + 1);
      if (inner.length === 0 || inner[0].count < part.count) return [part, ...inner];
      // (a folder with nothing beside its one part is one line with it)
      return inner.map((each, at) => ({
        ...each,
        name: at === 0 ? `${part.name}/${each.name}` : each.name,
        depth: each.depth - 1,
      }));
    });
}

/** In a thread of its own, as the first run may keep the main one busy without end: its tables after `longest` s. */
async function watch({ at, base, how }) {
  setInterval(() => {}, 1000); // (an answer that a session waits for does not keep a thread going)
  const wait = (seconds) => new Promise((done) => setTimeout(done, seconds * 1000));
  await wait(2);
  session.connectToMainThread();
  const shares = sharesOf(await profiled(() => wait(how.longest - 2)), new Places(base), how.under);
  const text = tables(shares, { calls: new Map(), bytes: new Map() }, how);
  writeSync(
    1,
    `subject ${at}: NOT FINISHED after ${how.longest} s, stopped; what it did until then:\n${text}\n`,
  );
  await session.post("Runtime.evaluate", { expression: "process.exit(1)" });
}

/** The tables of `shares`; `warm` is the time of a run, not known of a profile from elsewhere, nor its `calls` and `bytes`. */
function tables(
  { own, whole, files, callers, onward, total, all },
  { warm, calls, bytes },
  { under, top },
) {
  const share = (count, width = 6) => ((100 * count) / total).toFixed(1).padStart(width);
  const ms = (count) =>
    warm === undefined ? "" : ((count / all) * warm).toFixed(warm < 100 ? 2 : 0);
  const lines =
    under === undefined
      ? []
      : [
          `\nbelow ${under}: ${((100 * total) / all).toFixed(1)} % of the time, ${ms(total)} ms; each % below is of that part`,
        ];
  lines.push("", "  own %  part of the source");
  for (const { name, count, depth } of partsOf(files, 0.025 * total))
    lines.push(`${share(count, 7)}  ${"  ".repeat(depth)}${name}`);
  lines.push("", "whole %      calls  the largest steps");
  // (one that hands nearly all of its time on to one other says no more than that other)
  const handsOn = (name, count) =>
    largest(onward.get(name) ?? [], 1).some(([, part]) => part > 0.95 * count);
  const steps = [...whole].filter(
    ([name, count]) =>
      / (?!node:)\S+:/u.test(name) && !HANDS_ON.test(name) && !handsOn(name, count),
  );
  for (const [name, count] of largest(steps, top))
    lines.push(`${share(count, 7)} ${String(calls.get(name) ?? "").padStart(10)}  ${name}`);
  lines.push("", "  own %      ms whole %      calls    ~MB  the functions that cost most");
  for (const [name, count] of largest(own, top)) {
    const mb = bytes.has(name) ? (bytes.get(name) / 1e6).toFixed(1) : "";
    const [[from, by] = []] = largest(callers.get(name), 1);
    lines.push(
      `${share(count, 7)} ${ms(count).padStart(7)} ${share(whole.get(name), 7)} ${String(calls.get(name) ?? "").padStart(10)} ${mb.padStart(6)}  ${name}` +
        (from === undefined || name.startsWith("(")
          ? ""
          : `   from ${from.replace(/  (?:.*\/)?/u, " ")} ${((100 * by) / count).toFixed(0)} %`),
    );
  }
  return lines.join("\n");
}

async function measured(work, places, how, at) {
  const { under, top } = how;
  const watcher = new Worker(new URL(import.meta.url), {
    workerData: { at, base: places.base, how },
  });
  await new Promise((done) => watcher.once("online", done));
  const first = cpu();
  work();
  const cold = cpu() - first;
  await watcher.terminate();
  if (cold > 5000)
    console.error(
      `subject ${at}: the first run took ${Math.round(cold / 1000)} s; at least four more follow`,
    );
  const rounds = [];
  let ends = [];
  let again = 0;
  const until = performance.now() + ENOUGH;
  const before = getHeapStatistics().total_allocated_bytes;
  do {
    // (the processor's clock may tick once in 10 ms, so short runs are timed together, for 50 ms)
    const enough = performance.now() + 50;
    const from = cpu();
    let runs = 0;
    do {
      ends = work();
      runs += 1;
    } while (performance.now() < enough);
    rounds.push((cpu() - from) / runs);
    again += runs;
  } while (performance.now() < until);
  const mb = (getHeapStatistics().total_allocated_bytes - before) / 1e6 / again;
  const warm = median(rounds);
  const many = (times) => {
    for (let run = 0; run < times; run += 1) work();
  };
  // (each in runs of its own, after those timed: each instrument slows the code or allocates, which another would measure)
  const calls = await callsOf(work, places);
  const profile = await profiled(() => many(again));
  const bytes = await bytesOf(() => many(again), places, under);
  for (const [name, count] of bytes) bytes.set(name, count / again);
  const ended = new Map();
  const digits = warm < 10 ? 3 : 0;
  for (const end of ends) add(ended, end, 1);
  const head =
    `${warm.toFixed(digits)} ms of CPU a run (${Math.min(...rounds).toFixed(digits)} to ` +
    `${Math.max(...rounds).toFixed(digits)}; the first ${cold.toFixed(digits)}), ${mb.toFixed(1)} MB allocated in all` +
    (ends.length === 0
      ? ""
      : `; ended: ${largest(ended, 5)
          .map(([end, count]) => `${count} ${end}`)
          .join(", ")}`);
  const seen = { warm, calls: under === undefined ? calls : new Map(), bytes };
  const shares = sharesOf(profile, places, under);
  const whole = new Map(
    [...shares.whole].map(([name, count]) => [name, (100 * count) / shares.total]),
  );
  return { head, calls, whole, text: tables(shares, seen, { under, top }) };
}

/** The functions whose calls grow faster than the subject from the last size but one to the last, the costliest first. */
function growing(sizes) {
  const [small, large] = sizes.slice(-2);
  const size = large.size / small.size;
  const rows = [...large.calls]
    .map(([name, count]) => [name, count, count / (small.calls.get(name) ?? 0)])
    .filter(
      ([name, , times]) =>
        (large.whole.get(name) ?? 0) >= 1 && times > size * 1.25 && !HANDS_ON.test(name),
    )
    .sort(([a], [b]) => large.whole.get(b) - large.whole.get(a))
    .slice(0, 15);
  const head = `\nCalls that grow over 1.25 times as fast as the subject (×${size.toFixed(1)} to the last), of functions with 1 % of the time or more:`;
  if (rows.length === 0) return `${head} none`;
  return [
    head,
    "whole %   times  calls at each size",
    ...rows.map(
      ([name, , times]) =>
        `${large.whole.get(name).toFixed(1).padStart(7)} ${(times === Infinity ? "new" : `×${times.toFixed(1)}`).padStart(7)}  ${sizes.map(({ calls }) => calls.get(name) ?? 0).join(" → ")}  ${name}`,
    ),
  ].join("\n");
}

/** This file's header, which is its help. */
function help() {
  const [, ...lines] = readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
  return lines
    .slice(
      0,
      lines.findIndex((line) => !line.startsWith("//")),
    )
    .map((line) => line.slice(3))
    .join("\n");
}

/** What of `subject` or of the built tree that compiles it is not there. */
function missing(subject, tree) {
  const file = subject.replace(/(?<=\.(?:json|mjs)):[1-9]\d*$/u, "");
  if (!existsSync(file)) return `no such file or folder: ${file}`;
  const compiler = join(tree, "dist/src/compiler.js");
  if (/\.(?:mjs|cpuprofile)$/u.test(file) || existsSync(compiler)) return undefined;
  return `no built tree, as there is no ${compiler}: build it, or name another with --tree`;
}

function refuse(why) {
  console.error(`profile: ${why}`);
  process.exit(2);
}

function argumentsOf(options) {
  try {
    return parseArgs({ allowPositionals: true, options });
  } catch (error) {
    return refuse(error.message);
  }
}

if (!isMainThread) await watch(workerData);
else if (import.meta.main) {
  const { values, positionals } = argumentsOf({
    tree: { type: "string", default: fileURLToPath(new URL("..", import.meta.url)) },
    globals: { type: "string", default: "" },
    under: { type: "string" },
    grow: { type: "boolean", default: false },
    longest: { type: "string", default: "30" },
    top: { type: "string", default: "20" },
    help: { type: "boolean" },
  });
  if (values.help || positionals.length === 0) {
    console.log(help());
    process.exit(values.help ? 0 : 2);
  }
  if (values.grow && values.under !== undefined)
    refuse("--grow counts the calls of the whole run: use it without --under");
  for (const subject of positionals) {
    const lacks = missing(subject, resolve(values.tree));
    if (lacks !== undefined) refuse(lacks);
  }
  const how = { under: values.under, top: Number(values.top), longest: Number(values.longest) };
  const sizes = [];
  for (const [at, subject] of positionals.entries()) {
    const places = new Places(dirname(resolve(subject)));
    if (subject.endsWith(".cpuprofile")) {
      const shares = sharesOf(JSON.parse(readFileSync(subject, "utf8")), places, how.under);
      console.log(
        `subject ${at + 1}:${tables(shares, { calls: new Map(), bytes: new Map() }, how)}`,
      );
      continue;
    }
    const { run, size, unit } = await workOf(
      subject,
      resolve(values.tree),
      values.globals.split(",").filter(Boolean),
    );
    const { head, calls, whole, text } = await measured(run, places, how, at + 1);
    console.log(`${at === 0 ? "" : "\n"}subject ${at + 1}, ${unit} ${size}: ${head}`);
    if (!values.grow || at === positionals.length - 1) console.log(text);
    sizes.push({ calls, whole, size });
  }
  if (values.grow && sizes.length > 1) console.log(growing(sizes));
}
