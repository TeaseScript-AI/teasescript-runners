// Plays each PATH, a package folder or one .tease file, and reports what it found:
//   node dist/autoplayer/play.js [--seconds 20] [--steps N] [--each-wait] [--seed 1] [--patience 20000] [--jobs 1] [--out DIR] [--earlier DIR]... [--off save,drive] PATH...
// --jobs N: N processes side by side. --out: each report is kept as DIR/<name>.json. What that file and those in each
// --earlier DIR found is played again first; not with --off earlier. --off save: without the watch on what a save keeps.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { DoesNotCompile, loadScript } from "./engine.js";
import { readEarlier } from "./earlier.js";
import { type Report, reportOf, textOf } from "./report.js";
import { type Options, Search } from "./search.js";
import { LIMITS } from "./world.js";

/**
 * Plays the script at `path` and reports; `cache` is the folder compilations are kept in, and `earlier` holds the
 * folders of earlier reports.
 */
export async function playScript(
  path: string,
  cache: string,
  options: Options,
  earlier: readonly string[] = [],
): Promise<Report> {
  const script = await loadScript(path, cache);
  const finds = readEarlier(earlier, script.name, script.wording);
  const search = new Search(script, { earlier: finds, ...options });
  search.run();
  return reportOf(search);
}

/** Plays `path` in a process of its own with the arguments `given`, and prints what it printed. */
function playApart(path: string, given: readonly string[]): Promise<void> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [
      ...process.execArgv,
      fileURLToPath(import.meta.url),
      ...given,
      path,
    ]);
    let text = "";
    child.stdout.on("data", (data) => (text += data));
    child.stderr.on("data", (data) => (text += data));
    child.on("exit", (code) => {
      console.log(text.trimEnd() + (code === 0 ? "" : `\n${path}: exit ${code}`));
      done();
    });
  });
}

async function command(): Promise<void> {
  const { values, positionals } = parseArgs({
    options: {
      seconds: { type: "string", default: "20" },
      steps: { type: "string", default: "Infinity" },
      seed: { type: "string", default: "1" },
      "each-wait": { type: "boolean", default: false },
      patience: { type: "string", default: "20000" },
      jobs: { type: "string", default: "1" },
      // (one for each user, who may not be able to write to another's)
      cache: { type: "string", default: `/tmp/autoplayer-cache-${userInfo().username}` },
      out: { type: "string" },
      earlier: { type: "string", multiple: true, default: [] },
      off: { type: "string", default: "" },
      limit: { type: "string", default: "12" },
    },
    allowPositionals: true,
  });
  const [path] = positionals;
  if (path === undefined) throw new Error("Name a package folder or a .tease file to play.");
  if (positionals.length > 1) {
    const queue = [...positionals];
    const given = process.argv.slice(2).filter((argument) => !positionals.includes(argument));
    const work = async (): Promise<void> => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift())
        await playApart(next, given);
    };
    await Promise.all(Array.from({ length: Math.max(1, Number(values.jobs)) }, work));
    return;
  }
  LIMITS.playOn = !values["each-wait"];
  try {
    const options = {
      seconds: Number(values.seconds),
      steps: Number(values.steps),
      seed: Number(values.seed),
      patience: Number(values.patience),
      off: new Set(values.off.split(",")),
    };
    const folders = [...values.earlier, ...(values.out === undefined ? [] : [values.out])];
    const report = await playScript(path, values.cache, options, folders);
    if (values.out !== undefined) {
      mkdirSync(values.out, { recursive: true });
      writeFileSync(join(values.out, `${report.name}.json`), JSON.stringify(report));
    }
    console.log(textOf(report, Number(values.limit)));
  } catch (error) {
    if (!(error instanceof DoesNotCompile)) throw error;
    console.log(`${path}: does not compile: ${error.message}`);
  }
}

if (import.meta.main) await command();
