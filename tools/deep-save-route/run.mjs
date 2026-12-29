// Runs a save's deep-value and writer cases (`tests/runtime/save/deep-route-cases.ts`) in a module Worker of Chromium,
// Firefox and WebKit, one browser at a time, from a built checkout (`pnpm run build`, which writes `dist/`):
//
//   node tools/deep-save-route/run.mjs [--depth N] [--probe-limit N] [--engine NAME]... [--out FILE]
//
// --depth is the list's depth for the route case (default 1,000,000); --probe-limit the greatest depth at which it
// looks for the native writer's overflow for the writers' cases (default 1,000,000); --engine one of chromium, firefox,
// webkit, repeated (default all three); --out a file for the JSON report (each engine's version and the cases'
// outcomes, details and timings). It prints one line per case.
//
// Playwright is not a dependency of the repository: it is loaded from the package.json that PLAYWRIGHT_PACKAGE names,
// as on the queue's desktop worker. The Worker is bundled by the repository's Vite and served, with its page, on
// 127.0.0.1.
//
// Exit 0: in every engine the cases hold: the route kept the same bytes or was refused with a structured error, and
// the writers' cases kept the same bytes, under and over the native writer's overflow depth or, where it did not
// overflow up to the probe limit, at that limit. 1: a case did not hold (a raw error, other bytes, a refusal in a
// writers' case, or a case missing). 2: it cannot run here (usage, no Playwright, no build, a browser that does not
// start or a Worker that fails); that is no verdict.
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ENGINES = ["chromium", "firefox", "webkit"];
const CASES = "dist/tests/runtime/save/deep-route-cases.js";

/** Whether `report`, one engine's `runDeepRoute` result, holds; `problems` names each case that does not. */
export function judge(report) {
  const problems = [];
  const route = report.cases.filter((result) => result.name.startsWith("route "));
  const writers = report.cases.filter((result) => result.name.startsWith("writers "));
  if (route.length !== 1) problems.push("the route case did not run");
  const ran = writers.map((result) => result.name.slice(0, result.name.indexOf(":"))).sort();
  const expected =
    report.nativeOverflowDepth === null
      ? ["writers at the probe limit"]
      : ["writers over the overflow", "writers under the overflow"];
  if (ran.join("|") !== expected.join("|"))
    problems.push(`the writers' cases that ran are not ${expected.join(" and ")}`);
  for (const result of route)
    if (result.outcome !== "same bytes" && result.outcome !== "structured refusal")
      problems.push(`${result.name}: ${result.outcome}: ${result.detail}`);
  for (const result of writers)
    if (result.outcome !== "same bytes")
      problems.push(`${result.name}: ${result.outcome}: ${result.detail}`);
  return { holds: problems.length === 0, problems };
}

class CannotRun extends Error {}

function options(args) {
  const chosen = { depth: 1_000_000, probeLimit: 1_000_000, engines: [], out: null };
  for (let index = 0; index < args.length; index += 1) {
    const [flag, value] = [args[index], args[index + 1]];
    index += 1;
    if (flag === "--depth") chosen.depth = Number(value);
    else if (flag === "--probe-limit") chosen.probeLimit = Number(value);
    else if (flag === "--engine" && ENGINES.includes(value)) chosen.engines.push(value);
    else if (flag === "--out" && value !== undefined) chosen.out = value;
    else throw new CannotRun(`unknown or incomplete argument '${flag}'`);
  }
  for (const name of ["depth", "probeLimit"])
    if (!Number.isSafeInteger(chosen[name]) || chosen[name] < 1)
      throw new CannotRun(
        `--${name === "depth" ? "depth" : "probe-limit"} takes a positive whole number`,
      );
  if (chosen.engines.length === 0) chosen.engines = ENGINES;
  return chosen;
}

function playwright() {
  const manifest = process.env.PLAYWRIGHT_PACKAGE;
  if (!manifest) throw new CannotRun("PLAYWRIGHT_PACKAGE names no package.json with Playwright");
  try {
    return createRequire(manifest)("playwright");
  } catch (error) {
    throw new CannotRun(`Playwright does not load from ${manifest}: ${error.message}`);
  }
}

const PAGE = `<!doctype html><meta charset="utf-8"><script type="module">
const worker = new Worker("/worker.js" + location.search, { type: "module" });
globalThis.deepSaveRoute = new Promise((resolve) => {
  worker.onmessage = (event) => resolve(event.data);
  worker.onerror = (event) => resolve({ error: event.message || "the Worker failed without a message" });
});
</script>`;

/**
 * The Worker as one module: `worker.mjs` and the built cases with what they import, bundled by the repository's Vite,
 * since a Worker cannot resolve a package by its bare name (`re2js`).
 */
async function bundleWorker() {
  let build;
  try {
    ({ build } = await import("vite"));
  } catch (error) {
    throw new CannotRun(`Vite does not load: ${error.message}`);
  }
  const results = await build({
    configFile: false,
    logLevel: "silent",
    root,
    build: {
      write: false,
      minify: false,
      lib: {
        entry: path.join(root, "tools/deep-save-route/worker.mjs"),
        formats: ["es"],
        fileName: "worker",
      },
    },
  });
  const chunks = (Array.isArray(results) ? results : [results]).flatMap((result) => result.output);
  const entry = chunks.find((chunk) => chunk.type === "chunk" && chunk.isEntry);
  if (entry === undefined) throw new CannotRun("Vite wrote no entry chunk for the Worker");
  return entry.code;
}

/** Serves the page and the bundled Worker on a free port of 127.0.0.1. */
async function serve(worker) {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://127.0.0.1");
    if (pathname === "/") response.writeHead(200, { "content-type": "text/html" }).end(PAGE);
    else if (pathname === "/worker.js")
      response.writeHead(200, { "content-type": "text/javascript" }).end(worker);
    else response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

async function runEngine(browsers, engine, port, chosen) {
  let browser;
  try {
    browser = await browsers[engine].launch({ headless: true });
  } catch (error) {
    throw new CannotRun(`${engine} does not start: ${error.message}`);
  }
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30 * 60_000);
    await page.goto(
      `http://127.0.0.1:${port}/?depth=${chosen.depth}&probeLimit=${chosen.probeLimit}`,
    );
    const answer = await page.evaluate(() => globalThis.deepSaveRoute);
    if (answer.error !== undefined) throw new CannotRun(`${engine}: ${answer.error}`);
    return { engine, version: browser.version(), report: answer, ...judge(answer) };
  } finally {
    await browser.close().catch(() => {});
  }
}

async function main() {
  const chosen = options(process.argv.slice(2));
  const browsers = playwright();
  if (!existsSync(path.join(root, CASES)))
    throw new CannotRun(`${CASES} is missing: run pnpm run build first`);
  const server = await serve(await bundleWorker());
  const results = [];
  try {
    for (const engine of chosen.engines) {
      const result = await runEngine(browsers, engine, server.address().port, chosen);
      results.push(result);
      console.log(
        `${engine} ${result.version}: native overflow at ${result.report.nativeOverflowDepth ?? "none"}`,
      );
      for (const one of result.report.cases)
        console.log(`  ${one.name}: ${one.outcome} (${one.detail}); ms ${JSON.stringify(one.ms)}`);
      for (const problem of result.problems) console.log(`  NOT HELD: ${problem}`);
    }
  } finally {
    server.close();
  }
  if (chosen.out !== null) writeFileSync(chosen.out, `${JSON.stringify(results, null, 2)}\n`);
  return results.every((result) => result.holds) ? 0 : 1;
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    console.error(`deep-save-route cannot run: ${error.message}`);
    process.exitCode = 2;
  }
}
