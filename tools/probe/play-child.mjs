// The process that `probe.mjs --play` (`play.mjs`) plays its cases in: `node play-child.mjs TREE [LATER]`, the cases as
// JSON on standard input, LATER the built tree whose engine goes on with TREE's saves (--saves-from). It prints `{}` once
// the builds are loaded and a record per case (`play.mjs`' header) as each ends.
import { createHash } from "node:crypto";
import { join } from "node:path";
import { text } from "node:stream/consumers";

import { hostBuiltins } from "../probe-route.mjs";
import { optionsOf } from "./play-cases.mjs";
import { keptPlays } from "./play-kept.mjs";
import { engineOf, partsAt, playerOf } from "./play-session.mjs";
import { refusalReader } from "./play-refusal.mjs";
import { buildOf } from "../generated-comparison/load-build.mjs";
import { builtModule } from "./tree.mjs";

const [, , tree, later] = process.argv;
const dist = join(tree, "dist", "src");
const { compileProject } = await builtModule(dist, "index.js");
const { generateJavaScript } = await builtModule(dist, "compiler/javascript/generate.js");
const { loadBuild } = await builtModule(dist, "runtime/chain/build.js");
const engine = await engineOf(dist);
const play = playerOf(engine);
const second = later === undefined ? undefined : await secondOf(join(later, "dist", "src"));
const kept = second && keptPlays(play, engine, second.engine);
const cases = JSON.parse(await text(process.stdin));
console.log("{}");

for (const [index, one] of cases.entries()) {
  const began = performance.now();
  const record = await answer(one);
  const line = JSON.stringify({ index, ms: Math.round(performance.now() - began), ...record });
  // (written whole before the next case, which can hang or end this process: this case would lose its answer)
  await new Promise((done) => process.stdout.write(`${line}\n`, done));
}

async function answer(one) {
  const record = { diagnostics: [], plan: null, lines: [], end: "", stored: "" };
  const notes = [];
  let compiled;
  try {
    compiled = compile(one);
    if (one.globals === "auto") {
      const names = unknownNames(one.files, compiled.diagnostics);
      one.globals = Object.fromEntries(names.map((name) => [name, 4]));
      if (names.length > 0) {
        notes.push(`(declared as host globals with the value 4: ${names.join(", ")})`);
        compiled = compile(one);
      }
    }
    if (one.time) notes.push(`compile time, best of 3: ${bestOfThree(one)} ms`);
  } catch (error) {
    return { ...record, threw: `compiler: ${thrown(error)}` };
  }
  if (notes.length > 0) record.notes = notes;
  record.diagnostics = compiled.diagnostics.map((d) => [
    d.severity,
    d.code,
    placeOf(d.span, d.path),
    d.message,
  ]);
  if (compiled.diagnostics.some(({ code }) => code === "TSC014"))
    record.refusal = await refusalOf(one);
  if (compiled.plan === null || compiled.diagnostics.some(({ severity }) => severity === "error"))
    return record;
  record.plan = hash(JSON.stringify(compiled.plan));
  if (one.checks) record.checks = await checksOf(compiled.plan);
  const forms = {};
  try {
    forms.release = await generated(compiled.plan, "release");
    if (kept !== undefined) forms.debug = await generated(compiled.plan, "debug");
  } catch (error) {
    return { ...record, threw: `build: ${thrown(error)}` };
  }
  if (kept === undefined) return { ...record, ...playsOf(forms.release.build, one) };
  try {
    return { ...record, builds: kept(forms, one, hostBuiltins(one.hostFunctions)) };
  } catch (error) {
    return { ...record, threw: `play: ${thrown(error)}` };
  }
}

async function secondOf(folder) {
  const { loadBuild: load } = await builtModule(folder, "runtime/chain/build.js");
  return { loadBuild: load, engine: await engineOf(folder) };
}

/** The generated code of `plan` in `form`, loaded, and `later()`, the later engine's build of that same code. */
async function generated(plan, form) {
  const program = generateJavaScript(plan, form === "debug" ? { form } : {});
  const module = await import(
    `data:text/javascript;charset=utf-8,${encodeURIComponent(program.module)}`
  );
  const run = module.default;
  return {
    build: buildOf(loadBuild, plan, program, run),
    later: () => buildOf(second.loadBuild, plan, program, run),
  };
}

/** The live play, and where the one saved and restored at every wait differs from it. */
function playsOf(build, one) {
  const builtins = hostBuiltins(one.hostFunctions);
  let live;
  try {
    live = play(build, one, builtins, () => false);
    if (live.limited !== undefined) return live;
    const restored = play(build, one, builtins, () => true);
    if (restored.limited !== undefined)
      return { ...live, limited: `saved and restored at every wait, ${restored.limited}` };
    const at = partsAt(live, restored);
    if (at === null) return live;
    const where =
      at <= restored.lines.length
        ? `line ${at}: ${restored.lines[at - 1]}`
        : at <= live.lines.length
          ? `it stops after line ${restored.lines.length}`
          : `end: ${restored.end}; stored ${restored.stored || "nothing"}`;
    return { ...live, restore: where };
  } catch (error) {
    return { ...live, threw: `${live === undefined ? "play" : "restored play"}: ${thrown(error)}` };
  }
}

function compile(one) {
  return compileProject(one.files, optionsOf(one));
}

function bestOfThree(one) {
  let best = Infinity;
  for (let turn = 0; turn < 3; turn += 1) {
    const began = performance.now();
    compile(one);
    best = Math.min(best, performance.now() - began);
  }
  return Math.round(best);
}

/** The names the compile knows no declaration of (`TSV002`), each once. */
function unknownNames(files, diagnostics) {
  const names = new Set();
  for (const { code, span, path = "main.tease" } of diagnostics) {
    if (code !== "TSV002" || !span) continue;
    const source = files.find((file) => file.path === path)?.source ?? "";
    const name = source.slice(span.start.offset, span.end.offset);
    if (/^[A-Za-z_]\w*$/.test(name)) names.add(name);
  }
  return [...names];
}

async function refusalOf(one) {
  try {
    return (await refusalReader(tree))(one.files, optionsOf(one));
  } catch (error) {
    return [`why the type checker refused it could not be read: ${thrown(error)}`];
  }
}

async function checksOf(plan) {
  const { planCheckList } = await builtModule(join(tree, "dist/tests/helpers"), "plan-checks.js");
  return planCheckList(plan).map((check) => JSON.stringify(check));
}

function placeOf(span, path) {
  if (!span) return "?";
  const file = path && path !== "main.tease" ? `${path}:` : "";
  return `${file}${span.start.line + 1}:${span.start.column + 1}`;
}

function thrown(error) {
  const frame = error?.stack?.split("\n").find((line) => line.trim().startsWith("at ")) ?? "";
  return `${error?.name}: ${error?.message} ${frame.trim()}`.trim();
}

function hash(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}
