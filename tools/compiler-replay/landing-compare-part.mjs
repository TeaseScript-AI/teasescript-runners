// A thread of `landing-compare.mjs`: for each message it reads one recorded landing replay (`{ folder, into }`), or the
// made-up reports of one seed (`{ seed, count }`), by the two trees of its `workerData`, and posts what it found.
import { spawnSync } from "node:child_process";
import { on } from "node:events";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { SAID, reportsOf } from "./landing-reports.mjs";

const { base, head, root, env } = workerData;
const load = async (tree) => {
  const script = path.join(tree, "tools", "compiler-replay.mjs");
  const { parse } = await import(script);
  const landing = await import(path.join(tree, "tools", "compiler-replay", "landing.mjs"));
  return { script, parse, ...landing };
};
const trees = { base: await load(base), head: await load(head) };

/** Where two texts first differ: `{ at, base, head }`, or undefined. */
function firstApart(was, now) {
  if (was === now) return undefined;
  const [a, b] = [was, now].map((text) => text.split("\n"));
  const n = a.findIndex((line, i) => line !== b[i]);
  const at = n === -1 ? a.length : n;
  return { at: `line ${at + 1}`, base: a[at], head: b[at] };
}

/** `landing-read`'s options for the ledgers that the reading `lines` names, but for those it found by itself (`beside`). */
function optionsOf(lines) {
  const options = { ledger: [], "packages-ledger": [], notes: [], "no-difference": [] };
  const from = lines.indexOf("Ledgers:") + 1;
  for (const line of lines.slice(from, lines.indexOf("", from))) {
    const match =
      /^#(\d+): (?:no difference expected|replay (.*?); packages (.*?)); markdown ledger (.*)$/u.exec(
        line,
      );
    if (match === null) throw new Error(`its reading names a ledger in an unknown form: ${line}`);
    const [, pull, ledger, packages, notes] = match;
    if (ledger === undefined) options["no-difference"].push(`#${pull}`);
    else {
      if (ledger !== "none" && !ledger.endsWith(" (its packages ledger's)"))
        options.ledger.push(`#${pull}=${ledger}`);
      if (packages !== "none" && !packages.endsWith(" (its ledger's)"))
        options["packages-ledger"].push(`#${pull}=${packages}`);
    }
    if (notes !== "not named") options.notes.push(`#${pull}=${notes}`);
  }
  return options;
}

/** What `args` ask of a tree's `script`, as its own `parse` reads them, the options in one order; else it throws. */
function requestOf({ script, parse }, [asked, step, ...argv]) {
  if (path.resolve(asked) !== script) throw new Error(`${asked} is not ${script}`);
  const { positional, options } = parse(step, argv);
  const named = Object.keys(options).sort();
  return { step, positional, options: Object.fromEntries(named.map((n) => [n, options[n]])) };
}

/** A report step's run as `folder` keeps its report: copied to `to`, with the status it holds; else it throws. */
function keptReport(folder, to) {
  const kept = path.join(folder, path.basename(to));
  if (!existsSync(kept)) throw new Error("no such report kept");
  const { status } = JSON.parse(readFileSync(kept, "utf8"));
  if (typeof status !== "number") throw new Error("the report kept names no status");
  copyFileSync(kept, to);
  return { status, stdout: "", stderr: "" };
}

async function readRecorded({ folder, into }) {
  let options;
  try {
    options = optionsOf(JSON.parse(readFileSync(path.join(folder, "reading.json"), "utf8")).lines);
  } catch (error) {
    return { refused: error.message };
  }
  // (one answer of the queue to both trees where they ask the same, as a job can end between the two)
  const answers = new Map();
  const real = (command, args) => {
    const asked = JSON.stringify([command, args]);
    if (!answers.has(asked))
      answers.set(asked, spawnSync(command, args, { env, encoding: "utf8", maxBuffer: 1 << 28 }));
    return answers.get(asked);
  };
  const texts = {};
  let refused;
  for (const [name, tree] of Object.entries(trees)) {
    const to = path.join(into, name);
    mkdirSync(to, { recursive: true });
    copyFileSync(path.join(folder, "landing-replay.json"), path.join(to, "landing-replay.json"));
    let text = "";
    const out = { write: (part) => void (text += part) };
    // (the reports it asks for are part of what is compared: a kept one answers no other request)
    const asked = [];
    const run = (command, args) => {
      if (command !== process.execPath) return real(command, args);
      try {
        const request = requestOf(tree, args);
        asked.push(`asked: ${JSON.stringify(request)}`);
        return keptReport(folder, request.options.json);
      } catch (error) {
        return { status: 2, stdout: "", stderr: error.message.split("\n")[0] };
      }
    };
    const ctx = { env: { ...env, CASES_JSON: undefined }, root, run, out };
    let ended;
    try {
      ended = `exit ${await tree.landingRead({ positional: [to], options }, ctx)}`;
    } catch (error) {
      ended = `${error.constructor.name}: ${error.message}`;
    }
    const json = path.join(to, "reading.json");
    const reading = existsSync(json) ? readFileSync(json, "utf8") : undefined;
    const parts = [`${text}${ended}`, reading ?? "no reading.json", ...asked.sort()];
    texts[name] = parts.join("\n").replaceAll(to, folder);
    if (reading === undefined) refused = texts[name].split("\n")[0];
  }
  const apart = firstApart(texts.base, texts.head);
  return apart === undefined ? { refused } : { apart, texts };
}

function readMadeUp({ seed, count }) {
  const next = reportsOf(seed);
  const said = new Set();
  let differ = 0;
  let apart;
  for (let n = 1; n <= count; n += 1) {
    const report = next();
    const [was, now] = Object.values(trees).map(({ readOut }) =>
      JSON.stringify(readOut(structuredClone(report)), null, 1),
    );
    for (const words of SAID)
      if (!said.has(words) && (was.includes(words) || now.includes(words))) said.add(words);
    if (was === now) continue;
    differ += 1;
    apart ??= { ...firstApart(was, now), at: `report ${n}` };
  }
  return { differ, apart, said: [...said] };
}

for await (const [task] of on(parentPort, "message"))
  parentPort.postMessage(await (task.folder === undefined ? readMadeUp(task) : readRecorded(task)));
