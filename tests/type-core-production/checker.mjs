// Run from the checkout after build:typescript. One process, one backend, both ways to play.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileProjectWithBackend } from "../../dist/src/compiler.js";
import { generateJavaScript } from "../../dist/src/compiler/javascript/generate.js";
import { loadBuild } from "../../dist/src/runtime/chain/build.js";
import { checker } from "../../dist/src/type-inference/checker/index.js";
import { readCases, optionsOf } from "../../tools/probe/play-cases.mjs";
import { playerOf } from "../../tools/probe/play-session.mjs";
import { judge as promises } from "../../tools/probe/promises/judge.mjs";
import { laws } from "./checker-laws.mjs";
import { comparisons, established } from "./checker-random.mjs";
import { orders } from "./checker-orders.mjs";
import { growth } from "./checker-growth.mjs";

const ready = process.argv.includes("--ready");
const push = ready || process.argv.includes("--push");
const scale = ready ? 10 : 1;
const seed = ready ? 90123 : 1482;
laws(seed, 6000 * scale, 200 * scale);

const play = await playerOf(resolve("dist/src"));
const fixture = new URL("checker-cases.txt", import.meta.url);
const { cases, faults } = readCases(readFileSync(fixture, "utf8"), fixture.pathname);
assert.deepEqual(faults, []);
assert.equal(cases.length, 538);

function compile(files, options) {
  let analysis;
  const result = compileProjectWithBackend(files, options, {
    name: checker.name,
    analyze(request) {
      const answer = checker.analyze(request);
      analysis = { request, ...answer };
      return answer;
    },
  });
  if (result.plan) checkPromises(result, analysis);
  return result;
}

// The promise judge reads maps by syntax node. Check each body at a repeated place,
// keeping the other places present for promises made elsewhere in the script.
function checkPromises(result, { request, checked, facts }) {
  const plan = checked.coreChecks.checker;
  const owed = new Map();
  let count = 1;
  for (const body of [plan.root, ...plan.functions]) {
    for (const entry of body.checks) {
      if (entry.check.proved) continue;
      const checks = owed.get(entry.site) ?? [];
      checks.push(entry);
      owed.set(entry.site, checks);
      count = Math.max(count, checks.length);
    }
  }
  if (!owed.size && !result.diagnostics.some((d) => d.severity === "warning")) return;
  for (let i = 0; i < count; i++) {
    const runtimeChecks = new Map(),
      cellChecks = new Map();
    for (const [site, checks] of owed) {
      const entry = checks[i] ?? checks[0];
      (entry.on === "store" ? runtimeChecks : cellChecks).set(site, entry.check);
    }
    const findings = promises({
      request,
      result,
      facts,
      checked: { ...checked, runtimeChecks, coreChecks: { cellChecks } },
    });
    assert.deepEqual(
      findings.filter((f) => !f.verdict.endsWith(" ok")),
      [],
    );
  }
}

function matches(wanted, actual) {
  if (!wanted) return false;
  const [kind, line] = wanted.split(" ");
  return (
    kind.split("|").includes(actual.severity) &&
    line.split("|").includes(String(actual.span.start.line + 1))
  );
}

function messages(diagnostics, must, may = "") {
  const left = diagnostics.filter((d) => d.severity !== "info");
  for (const need of must === "nothing" ? [] : must.split(", ")) {
    const index = left.findIndex((d) => matches(need, d));
    assert.ok(index >= 0, "Missing " + need);
    left.splice(index, 1);
  }
  const extra = left.filter((d) => !may.split(", ").some((optional) => matches(optional, d)));
  assert.deepEqual(
    extra.filter((d) => d.severity === "error"),
    [],
  );
  return extra.length;
}

async function playBoth(one, plan) {
  const generated = generateJavaScript(plan);
  const module = await import(
    "data:text/javascript;charset=utf-8," + encodeURIComponent(generated.module)
  );
  const build = loadBuild(plan, JSON.parse(JSON.stringify(generated.table)), module.default);
  const live = play(build, one, undefined, false);
  const restored = play(build, one, undefined, true);
  assert.deepEqual(restored, live);
  assert.equal(live.limited, undefined);
  assert.match(live.end, /^(halted|failed)\b/);
  return live;
}

async function plays(one, plan, expected) {
  const live = await playBoth(one, plan);
  const { lines } = live;
  assert.ok(
    lines.every(
      (line) => !line.startsWith("not saved:") && !line.startsWith("RUNTIME FAILURE TSR103"),
    ),
  );
  const said = lines.flatMap((line, i) =>
    line.startsWith("say: ") && !lines[i + 1]?.startsWith("requested choice")
      ? [line.slice(5)]
      : [],
  );
  assert.deepEqual(said, expected.said);
  const failures = lines.flatMap((line) => /^RUNTIME FAILURE \S+ at (\d+):/.exec(line)?.[1] ?? []);
  assert.deepEqual(failures, expected.stops ? [String(expected.stops)] : []);
  assert.equal(live.end.startsWith("failed"), Boolean(expected.stops));
}

// V30 §13. A call may wait while a button undoes the test of one item.
async function interruptedItem() {
  const source = `let xs: integer?[] = [1, null]
function pause { wait 2 s }
showPermanentButton "Clear" { xs = [null] }
if (xs[0]) != null {
  pause()
  say xs[0] + 1, instant
}
exit`;
  const files = [{ path: "main.tease", source }];
  const { plan, diagnostics } = compile(files, {});
  assert.equal(messages(diagnostics, "warning 6"), 0);
  await plays({ files, answers: [] }, plan, { said: ["2"] });
  await plays({ files, answers: [{ press: "Clear" }] }, plan, { said: [], stops: 6 });
  const untested = source.replace("(xs[0])", "xs[1]");
  messages(compile([{ path: "main.tease", source: untested }], {}).diagnostics, "error 6");
}

// V30 §13. The literal copies a captured value. Only a press of Clear makes its item fit.
async function capturedItem() {
  const source = `let x = [1]
showPermanentButton "Clear" { x = null }
showPermanentButton "Set" { x = [x] }
wait 1 s
say x, instant
exit`;
  const files = [{ path: "main.tease", source }];
  const { plan, diagnostics } = compile(files, {});
  assert.deepEqual(
    diagnostics.map((d) => [d.severity, d.span.start.line + 1]),
    [["warning", 3]],
  );
  const set = { press: "Set" };
  await plays({ files, answers: [set] }, plan, { said: [], stops: 3 });
  await plays({ files, answers: [{ press: "Clear" }, set] }, plan, { said: ["[null]"] });
}

// ADR 0033 §7. A false proof must stop a restored run on the same line as the live run.
async function wrongProof() {
  const files = [
    {
      path: "main.tease",
      source: 'let go = askBoolean("Go?")\nlet score = 1\nsay score, instant\nexit',
    },
  ];
  const { plan } = compileProjectWithBackend(
    files,
    {},
    {
      name: checker.name,
      analyze(request) {
        const result = checker.analyze(request);
        const store = result.checked.coreChecks.checker.root.checks.find(
          (entry) => entry.on === "store" && entry.site.name?.name === "score",
        );
        assert.equal(store.check.proved, true);
        store.check.type = { kind: "string" };
        return result;
      },
    },
  );
  assert.ok(plan);
  const { lines, end } = await playBoth({ files, answers: ["Yes"] }, plan);
  assert.match(end, /^failed\b/);
  assert.ok(
    lines.some((line) => line.startsWith("RUNTIME FAILURE TSR103 at 2:")),
    JSON.stringify(lines),
  );
  assert.ok(!lines.includes("say: 1"));
}

function playAnswer(expected) {
  const words = /^ PLAYS ((?:"(?:[^"\\]|\\.)*"(?:, )?)+)\./.exec(expected);
  const stops = /^ STOPS (\d+)\./.exec(expected.slice(words?.[0].length ?? 0));
  return {
    said: JSON.parse("[" + (words?.[1] ?? "") + "]"),
    stops: stops ? Number(stops[1]) : null,
  };
}

let warnings = 0,
  failed = 0,
  played = 0,
  ends = 0;
for (const one of cases) {
  let diagnostics;
  try {
    const result = compile(one.files, optionsOf(one));
    diagnostics = result.diagnostics;
    if (push) orders(one.files[0].source, optionsOf(one), 42);
    assert.ok(
      diagnostics.every((d) => d.code !== "TSC014" && d.code !== "TSC012"),
      "Refused",
    );
    const verdict = /^SAYS ([^.;]+)(?:; maybe ([^.]+))?\./.exec(one.expect[0]);
    if (!verdict) {
      assert.match(one.expect[0], /^It ends,/);
      ends++;
      continue;
    }
    warnings += messages(diagnostics, verdict[1], verdict[2]);
    assert.equal(
      result.plan === null,
      diagnostics.some((d) => d.severity === "error"),
    );
    if (result.plan !== null) {
      await plays(one, result.plan, playAnswer(one.expect[0].slice(verdict[0].length)));
      played++;
    }
  } catch (error) {
    console.error("✖ " + one.name);
    console.error(
      one.expect[0],
      diagnostics?.map((d) => [d.severity, d.span.start.line + 1, d.message]),
      error,
    );
    failed++;
  }
}
console.log({ cases: cases.length, played, ends, warnings, failed });
await capturedItem();
await interruptedItem();
try {
  await wrongProof();
} catch (error) {
  console.error("✖ wrongProof");
  throw error;
}
if (push) {
  growth(cases, process.argv.includes("--update"));
  established(seed, 6000 * scale);
  await comparisons(seed, 4000 * scale, async (source, answers, expected) => {
    const files = [{ path: "main.tease", source }];
    const { plan, diagnostics } = compile(files, {});
    assert.ok(plan, JSON.stringify(diagnostics));
    await plays({ files, answers }, plan, expected);
  });
}
assert.equal(failed, 0);
