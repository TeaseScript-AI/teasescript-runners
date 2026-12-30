// After build:typescript, run node tests/type-core-production/checker.mjs.
// --push and --ready also use the independent checker built in SX_TREE_second.
import assert from "node:assert/strict";
import { readFileSync, appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { compileProjectWithBackend } from "../../dist/src/compiler.js";
import { generateJavaScript } from "../../dist/src/compiler/javascript/generate.js";
import { loadBuild } from "../../dist/src/runtime/chain/build.js";
import { checkerBackend } from "../../dist/src/type-inference/checker/index.js";
import { readCases, optionsOf } from "../../tools/probe/play-cases.mjs";
import { playerOf } from "../../tools/probe/play-session.mjs";
import { judge as promises } from "../../tools/probe/promises/judge.mjs";
import { laws } from "./checker-laws.mjs";
import { comparisons, established, matchMessages } from "./checker-random.mjs";
import { orders } from "./checker-orders.mjs";
import { growth } from "./checker-growth.mjs";

const play = await playerOf(resolve("dist/src"));

function compile(files, options) {
  let analysis;
  const result = compileProjectWithBackend(files, options, {
    name: checkerBackend.name,
    analyze(request) {
      const answer = checkerBackend.analyze(request);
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
      if (entry.on === "edge") assert.equal(entry.check.proved, true);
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

function needs(text, fallback = "TSV041") {
  if (!text || text === "nothing") return [];
  return text.split(", ").map((need) => {
    const [, severity, code, lines] =
      /^(error(?:\|warning)?|warning) (?:(TSV\d+) )?(\d+(?:\|\d+)*)$/.exec(need);
    return {
      severity,
      lines: lines.split("|").map(Number),
      code: code ?? (severity.includes("error") ? "TSV041" : fallback),
    };
  });
}

// TSV065 on an unreachable line cannot stand in for the type warning there.
function messages(diagnostics, must, may = "") {
  const { missing, rest } = matchMessages(needs(must), diagnostics);
  assert.deepEqual(missing, [], "Missing a required diagnostic");
  const { rest: extra } = matchMessages(needs(may, "*"), rest);
  assert.deepEqual(
    extra.filter((d) => d.severity === "error"),
    [],
  );
  return extra;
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
  const failures = lines.flatMap((line) => {
    if (!line.startsWith("RUNTIME FAILURE ")) return [];
    const failure = /^RUNTIME FAILURE (\S+) at (?:.*?:)?(\d+):(\d+):/.exec(line);
    assert.ok(failure, line);
    return [{ code: failure[1], line: Number(failure[2]), column: Number(failure[3]) }];
  });
  assert.deepEqual(
    failures.map((f) => f.line),
    expected.stops ? [expected.stops] : [],
  );
  if (expected.stops && expected.code) assert.equal(failures[0].code, expected.code);
  if (expected.column) assert.equal(failures[0].column, expected.column);
  assert.equal(live.end.startsWith("failed"), Boolean(expected.stops));
  return { said, failures, end: live.end };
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
  assert.deepEqual(messages(diagnostics, "warning 6"), []);
  await plays({ files, answers: [] }, plan, { said: ["2"] });
  await plays({ files, answers: [{ press: "Clear" }] }, plan, {
    said: [],
    stops: 6,
    code: "TSR027",
  });
  const harmless = [{ path: "main.tease", source: source.replace("wait 2 s", "") }];
  const safe = compile(harmless, {});
  assert.deepEqual(safe.diagnostics, []);
  await plays({ files: harmless, answers: [] }, safe.plan, { said: ["2"] });
  // A different key invalidates the proof even if the call cannot wait.
  const untested = harmless[0].source.replace("(xs[0])", "xs[1]");
  const other = [{ path: "main.tease", source: untested }];
  const skipped = compile(other, {});
  assert.deepEqual(messages(skipped.diagnostics, "warning 6"), []);
  await plays({ files: other, answers: [] }, skipped.plan, { said: [] });
  const nested = source
    .replace("if (xs", "function show {\nif (xs")
    .replace("\nexit", "\n}\nshow()\nexit");
  const called = [{ path: "main.tease", source: nested }];
  const helper = compile(called, {});
  assert.deepEqual(messages(helper.diagnostics, "warning 7"), []);
  await plays({ files: called, answers: [{ press: "Clear" }] }, helper.plan, {
    said: [],
    stops: 7,
    code: "TSR027",
  });
}

// ADR 0021 rule 5.1. The next iteration may see another value of the saved answer.
async function savedAnswer() {
  const source = `let best: integer? = 1
if askBoolean("Clear?") { best = null }
let ready = best != null
repeat 2 {
  if ready {
    let score: integer = best
    say score, instant
  }
  ready = true
}
exit`;
  const files = [{ path: "main.tease", source }];
  const { plan, diagnostics } = compile(files, {});
  assert.deepEqual(messages(diagnostics, "warning 6"), []);
  await plays({ files, answers: ["No"] }, plan, { said: ["1", "1"] });
  await plays({ files, answers: ["Yes"] }, plan, { said: [], stops: 6, code: "TSR058" });
}

// ADR 0021 rule 1.3. A test of fare cannot be a test of ticket.
async function copyAfterWait() {
  const script = `let fare: integer | string = 7
showPermanentButton "Waive" { fare = "free" }
wait 2 s
let ticket = fare
say ticket - 1, instant
say fare, instant
exit`;
  const filesOf = (source) => [{ path: "main.tease", source }];
  const untested = compile(filesOf(script), {});
  assert.deepEqual(messages(untested.diagnostics, "warning 5"), []);
  const files = filesOf(script);
  await plays({ files, answers: [] }, untested.plan, { said: ["6", "7"] });
  await plays({ files, answers: [{ press: "Waive" }] }, untested.plan, {
    said: [],
    stops: 5,
    code: "TSR027",
  });
  const before = script.replace("wait 2 s\nlet ticket = fare", "let ticket = fare\nwait 2 s");
  const display = script.replace("ticket - 1", "ticket");
  for (const [source, unchanged, waived] of [
    [before, "6", "6"],
    [display, "7", "free"],
  ]) {
    const files = filesOf(source);
    const { plan, diagnostics } = compile(files, {});
    assert.deepEqual(diagnostics, []);
    await plays({ files, answers: [] }, plan, { said: [unchanged, "7"] });
    await plays({ files, answers: [{ press: "Waive" }] }, plan, { said: [waived, "free"] });
  }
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
  assert.deepEqual(messages(diagnostics, "warning 3"), []);
  const set = { press: "Set" };
  await plays({ files, answers: [set] }, plan, { said: [], stops: 3, code: "TSR058" });
  await plays({ files, answers: [{ press: "Clear" }, set] }, plan, { said: ["[null]"] });
}

function playAnswer(expected) {
  const words = /^ PLAYS ((?:"(?:[^"\\]|\\.)*"(?:, )?)+)\./.exec(expected);
  const stops = /^ STOPS (?:(TSR\d+) )?(\d+)\./.exec(expected.slice(words?.[0].length ?? 0));
  return {
    said: JSON.parse("[" + (words?.[1] ?? "") + "]"),
    stops: stops ? Number(stops[2]) : null,
    code: stops?.[1] ?? "TSR058",
  };
}

export async function exercise(one, ordered = false) {
  const options = optionsOf(one);
  const { plan, diagnostics } = compile(one.files, options);
  const internal = ordered && orders(one.files[0].source, options, 42);
  const report = { name: one.name, diagnostics, extra: [] };
  try {
    const [expected] = one.expect;
    const ends = expected.startsWith("It ends,");
    if (internal) {
      const refusals = (rows) =>
        rows.filter((d) => d.code === "TSC014").map(({ message, span }) => [message, span]);
      assert.deepEqual(refusals(internal), refusals(diagnostics));
    }
    assert.ok(
      diagnostics.every(
        (d) => !/^TS[CP]/.test(d.code) || d.severity !== "error" || (ends && d.code === "TSC014"),
      ),
      "Refused",
    );
    assert.equal(
      plan === null,
      diagnostics.some((d) => d.severity === "error"),
    );
    if (ends) report.outcome = "ends";
    else if (expected.startsWith("OPEN ")) report.outcome = "open";
    else {
      const verdict = /^SAYS ([^.;]+)(?:; maybe ([^.]+))?\./.exec(expected);
      assert.ok(verdict, "Missing an expected answer");
      report.extra = messages(diagnostics, verdict[1], verdict[2]);
      if (plan === null) report.outcome = "error";
      else {
        const wanted = playAnswer(expected.slice(verdict[0].length));
        report.play = await plays(one, plan, wanted);
        report.outcome = wanted.stops ? "stop" : "play";
      }
    }
    return { report, plan };
  } catch (error) {
    error.report = report;
    console.error(
      one.name,
      one.expect,
      diagnostics.map((d) => [d.code, d.severity, d.span.start.line + 1, d.message]),
    );
    throw error;
  }
}

async function examples(cases, faults, ordered) {
  assert.deepEqual(faults, []);
  assert.equal(new Set(cases.map((c) => c.name)).size, cases.length);
  assert.equal(cases.length, 538);
  const counts = { play: 0, stop: 0, error: 0, ends: 0, open: 0, failed: 0, warnings: 0 };
  for (const one of cases) {
    try {
      const { report } = await exercise(one, ordered);
      counts[report.outcome]++;
      counts.warnings += report.extra.length;
      if (report.extra.length)
        console.log(
          one.name,
          "extra warnings",
          report.extra.map((d) => [d.code, d.span.start.line + 1]),
        );
      if (process.env.SX_OUT)
        appendFileSync(resolve(process.env.SX_OUT, "bar.jsonl"), JSON.stringify(report) + "\n");
    } catch (error) {
      console.error("✖ " + one.name, error);
      if (process.env.SX_OUT)
        appendFileSync(
          resolve(process.env.SX_OUT, "bar.jsonl"),
          JSON.stringify({ name: one.name, ...error.report, failed: error.message }) + "\n",
        );
      counts.failed++;
    }
  }
  console.log({ cases: cases.length, ...counts });
  assert.equal(counts.failed, 0);
}

async function playGenerated(source, answers, expected, globals) {
  const files = [{ path: "main.tease", source }];
  const one = { files, answers, globals };
  const { plan, diagnostics } = compile(files, optionsOf(one));
  if (expected === null) {
    assert.equal(plan, null);
    return null;
  }
  assert.ok(plan, JSON.stringify(diagnostics));
  return plays(one, plan, expected);
}

export async function run() {
  const ready = process.argv.includes("--ready");
  const push = ready || process.argv.includes("--push");
  const scale = ready ? 10 : 1;
  const seed = ready ? 90123 : 1482;
  const fixture = new URL("checker-cases.txt", import.meta.url);
  const { cases, faults } = readCases(readFileSync(fixture, "utf8"), fixture.pathname);
  /** @type {Array<() => void | Promise<void>>} */
  const sections = [
    () => laws(seed, 6000 * scale, 200 * scale),
    () => examples(cases, faults, push),
    copyAfterWait,
    capturedItem,
    interruptedItem,
    savedAnswer,
  ];
  if (push)
    sections.push(
      () => established(seed, 6000 * scale),
      () => comparisons(seed, 4000 * scale, playGenerated),
      () => growth(cases, process.argv.includes("--update")),
    );
  const failures = [];
  for (const section of sections) {
    try {
      await section();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Checker sections failed");
}

if (import.meta.main) await run();
