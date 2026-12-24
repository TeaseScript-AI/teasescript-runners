// A whole copy whose part a written type leaves open, meeting a place where another store definitely holds a part below
// it, is checked where the copy meets the place (V30 §12, #1749): an error where the contents are certain not to fit,
// refused by name where a possible `null` above leaves that unproved, else the warning and the check (an unfit run
// stops there); nothing where they fit, or come first unknown (#4262).

import assert from "node:assert/strict";
import test from "node:test";

import { Admission } from "../../../src/type-inference/core/admission.js";
import { leavesPartsOpen } from "../../../src/type-inference/core/admission/permitted.js";
import { coreGates, coreScreenCensus } from "../../../src/type-inference/core/backend.js";
import { writtenOf } from "../../../src/type-inference/core/contract/terms.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { narrowingPass } from "../../helpers/type-core/type-core-narrowing.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import {
  OPEN_PART_AXES,
  OPEN_PART_GLOBALS,
  OPEN_PART_ROWS,
  type OpenPartAnswer,
} from "../../helpers/type-core/families/open-parts.js";

test("the open-part family holds every origin, transfer and contents its claim admits (#1749)", () => {
  const names = new Set(OPEN_PART_ROWS.map(({ name }) => name));
  // (held apart: host contents a cell, a property or the place itself stores, #4248; a result of host data, refused; a
  // parameter's literal there, refused by name; the open-first control once, of the first origin)
  const whole = ["cell", "property", "root"];
  const missing: string[] = [];
  for (const origin of OPEN_PART_AXES.origins)
    for (const transfer of OPEN_PART_AXES.transfers)
      for (const contents of ["literal", "host"]) {
        const held =
          transfer === "open-first"
            ? origin !== OPEN_PART_AXES.origins[0]
            : (contents === "host" && (origin === "result" || whole.includes(transfer))) ||
              (origin === "parameter" && whole.includes(transfer));
        const name = `${origin}, ${transfer}, ${contents}`;
        if (!held && !names.has(name)) missing.push(name);
      }
  assert.deepEqual(missing, []);
});

const parameterRows: typeof OPEN_PART_ROWS = (["object", "list"] as const).map((kind) => {
  const initial = kind === "object" ? "{ v: 0 }" : "[0]";
  const host = (value: string | number) => ({
    hostValue:
      kind === "object" ? { kind, properties: [{ name: "v", value }] } : { kind, items: [value] },
  });
  return {
    name: `${kind} parameter copied into ${initial} (#6463)`,
    source: `let o = ${initial}\nfunction put(x: ${kind}) {\n    o = x\n}\nput(hostValue)\nexit\n`,
    store: "o = «x»",
    answers: ["check"],
    runs: [
      [host("bad"), "stops"],
      [host(2), "fits"],
    ],
  };
});

for (const row of [...OPEN_PART_ROWS, ...parameterRows])
  test(`an open part meets the place as V30 says: ${row.name} (#1749)`, () => {
    const files = [{ path: "main.tease", source: row.source }];
    const routes = MODES.map((mode) =>
      inMode(mode, () => publishedRoute(files, OPEN_PART_GLOBALS)),
    );
    // (one answer in the four modes)
    for (const route of routes) assert.equal(route.text, routes[0]!.text, row.source);
    const { plan } = routes[0]!;
    if (plan === "outside") {
      assert.ok(row.answers.includes("refused"), `refused in ${row.source}`);
      assert.match(routes[0]!.text, /a value that does not fit, below a value that may be null/);
      return;
    }
    const store = spanIn(row.source, row.store);
    const line = row.source.slice(0, store.start).split("\n").length;
    const atStore = routes[0]!.diagnostics.filter(
      ({ span }) => span.start.offset === store.start && span.end.offset === store.end,
    );
    const answer: OpenPartAnswer =
      plan === null
        ? "error"
        : planCheckList(plan).some((check) => check.line === line)
          ? "check"
          : "none";
    assert.ok(row.answers.includes(answer), `${answer} in ${row.source}`);
    if (answer === "error")
      assert.ok(atStore.some(({ severity, code }) => severity === "error" && code === "TSV041"));
    if (answer === "check")
      assert.ok(atStore.some(({ severity, code }) => severity === "warning" && code === "TSV041"));
    if (answer === "none") assert.deepEqual(atStore, []);
    if (plan === null) return;
    for (const [globals, result] of row.runs) {
      const ran = runGlobals(plan, globals);
      assert.deepEqual(
        { status: ran.status, failure: ran.failure },
        result === "fits"
          ? { status: "halted", failure: null }
          : { status: "failed", failure: `TSR058@${store.start}:${store.end}` },
        JSON.stringify(globals),
      );
    }
  });

test("an add before a later property write keeps the check at another copy (#6463)", () => {
  const source =
    "let o = { v: 0 }\nlet os = []\nfunction put(x: object) {\n    o = x\n    os.add(x)\n}\nput(raw)\nos[0].v = 1\nexit\n";
  const { plan } = publishedRoute([{ path: "main.tease", source }], ["raw"]);
  assert.ok(plan !== null && plan !== "outside");
  const run = (value: string | number) =>
    runGlobals(plan, { raw: { kind: "object", properties: [{ name: "v", value }] } });
  const { start, end } = spanIn(source, "o = «x»");
  assert.equal(run("bad").failure, `TSR058@${start}:${end}`);
  assert.equal(run(2).status, "halted");
});

const openLoad = 'let v = load("k", default: [{ a: 1, n: null }, { a: 2 }])\n';

test("a fitting copy through an identity function before a later property write still plans, beside a default's open field too (#6463, #8305)", () => {
  const source =
    "function pass(w) {\n    return w\n}\nfunction put(x: object) {\n    let o = pass(x)\n    o.v = 1\n}\nput(raw)\nexit\n";
  const raw = { kind: "object" as const, properties: [{ name: "v", value: 2 }] };
  for (const text of [source, openLoad + source]) {
    const { plan } = publishedRoute([{ path: "main.tease", source: text }], ["raw"]);
    assert.ok(plan !== null && plan !== "outside", text);
    assert.equal(runGlobals(plan, { raw }).status, "halted", text);
  }
  const request = coreRequest([{ path: "main.tease", source }], ["raw"])!;
  const { gates, sites } = coreScreenCensus(request);
  const listed = coreGates(request).gates;
  assert.ok(listed.every((gate) => gate.lift !== undefined));
  assert.deepEqual(gates, []);
  assert.deepEqual(
    sites.map(({ refusal }) => refusal.site),
    listed.map(({ refusal }) => refusal.site),
  );
});

test("an outside value's part is checked also where a default's field is typed `null` (#8305)", () => {
  const source = `${openLoad}let t = 0\nt += v[0].n otherwise 0\nlet o = { v: 0 }\nfunction put(x: object) {\n    o = x\n}\nput(raw)\nexit\n`;
  const { plan } = publishedRoute([{ path: "main.tease", source }], ["raw"]);
  assert.ok(plan !== null && plan !== "outside");
  const raw = { kind: "object" as const, properties: [{ name: "v", value: "bad" }] };
  const { start, end } = spanIn(source, "o = «x»");
  assert.equal(runGlobals(plan, { raw }).failure, `TSR058@${start}:${end}`);
});

const fieldCopy =
  "let o = { a: { v: 0 } }\nfunction pass(w) {\n    return w\n}\nfunction put(x: object) {\n    o = { a: pass(x) }\n}\nput(raw)\nexit\n";

test("a field copy leaves an unrelated addition checked per call (#6463)", () => {
  const calls = 'function f(a, b) {\n    let s = a + b\n    say "done"\n}\nf(1, 2)\nf("x", "y")\n';
  const { plan, diagnostics } = publishedRoute(
    [{ path: "main.tease", source: calls + fieldCopy }],
    ["raw"],
  );
  assert.ok(plan !== null && plan !== "outside");
  assert.deepEqual(
    diagnostics.filter(({ span }) => span.start.offset < calls.length),
    [],
  );
});

test("the gate listing includes a field copy checked over all calls (#6463)", () => {
  const files = [{ path: "main.tease", source: fieldCopy }];
  const { plan } = publishedRoute(files, ["raw"]);
  assert.ok(plan !== null && plan !== "outside");
  const { start, end } = spanIn(fieldCopy, "o = «{ a: pass(x) }»");
  const raw = { kind: "object" as const, properties: [{ name: "v", value: "bad" }] };
  assert.equal(runGlobals(plan, { raw }).failure, `TSR058@${start}:${end}`);
  const request = coreRequest(files, ["raw"])!;
  const listed = coreGates(request).gates;
  assert.ok(listed.some(({ refusal }) => refusal.site.start >= start && refusal.site.end <= end));
});

test("each outside value in one stored literal gets a warning (#6463)", () => {
  const source =
    'let o = { first: { a: 1 }, second: { b: "s" } }\nfunction put(x: object, y: object) {\n' +
    "    o = { first: x, second: y }\n}\nput(raw, raw)\nexit\n";
  const { start } = spanIn(source, "o = «{ first: x, second: y }»");
  const { diagnostics } = publishedRoute([{ path: "main.tease", source }], ["raw"]);
  assert.deepEqual(
    diagnostics.filter(({ span }) => span.start.offset === start).map(({ code }) => code),
    ["TSV041", "TSV041"],
  );
});

test("one warning at the copy keeps both property checks, including a later null (#6463)", () => {
  const source = 'let x: object = raw\nlet o = x\no.a = 1\no.a = null\no.b = "s"\nexit\n';
  const { start, end } = spanIn(source, "let o = «x»");
  const { plan, diagnostics } = publishedRoute([{ path: "main.tease", source }], ["raw"]);
  assert.ok(plan !== null && plan !== "outside");
  assert.deepEqual(
    diagnostics.filter(({ span }) => span.start.offset === start).map(({ code }) => code),
    ["TSV041"],
  );
  const run = (a: number | string | null, b: string | boolean) =>
    runGlobals(plan, {
      raw: {
        kind: "object",
        properties: [
          { name: "a", value: a },
          { name: "b", value: b },
        ],
      },
    });
  assert.equal(run(null, "s").status, "halted");
  assert.equal(run("bad", "s").failure, `TSR058@${start}:${end}`);
  assert.equal(run(null, false).failure, `TSR058@${start}:${end}`);
});

const holding = (v: string | number) => ({
  kind: "object" as const,
  properties: [{ name: "v", value: v }],
});

test("each of two equal copies keeps its warning and property check, and so do other variables' copies (#8076)", () => {
  const source =
    "let w: object = raw\nlet a = w\na = { v: 1 }\nw = later\nlet o = w\nw = last\no = w\no = w\no = { v: 1 }\nexit\n";
  const { plan, diagnostics } = publishedRoute(
    [{ path: "main.tease", source }],
    ["raw", "later", "last"],
  );
  assert.ok(plan !== null && plan !== "outside");
  const copies = ["let a = «w»", "let o = «w»", "w = last\no = «w»", "o = w\no = «w»"].map((at) =>
    spanIn(source, at),
  );
  for (const { start } of copies)
    assert.deepEqual(
      diagnostics.filter(({ span }) => span.start.offset === start).map(({ code }) => code),
      ["TSV041"],
    );
  const run = (raw: string | number, later: string | number, last: string | number) =>
    runGlobals(plan, { raw: holding(raw), later: holding(later), last: holding(last) });
  assert.equal(run(2, 2, 2).status, "halted");
  assert.equal(run("bad", 2, 2).failure, `TSR058@${copies[0]!.start}:${copies[0]!.end}`);
  assert.equal(run(2, "bad", 2).failure, `TSR058@${copies[1]!.start}:${copies[1]!.end}`);
  assert.equal(run(2, 2, "bad").failure, `TSR058@${copies[2]!.start}:${copies[2]!.end}`);
});

test("equal copies where no store carries a property check never play a wrong value on (#8076)", () => {
  for (const source of [
    "let w: object = good\nlet xs = []\nrepeat 2 {\n    xs.add(w)\n    xs.add(w)\n    xs.add({ v: 1 })\n    w = bad\n}\nexit\n",
    "let w: object = bad\nfunction f(p) {\n    p = w\n    p = w\n    p = { v: 1 }\n}\nf(null)\nexit\n",
    "let w: object = bad\nfunction r(flag) {\n    if flag == 1 {\n        return w\n    }\n    if flag == 2 {\n        return w\n    }\n    return { v: 1 }\n}\nlet kept = r(1)\nexit\n",
  ]) {
    const { plan } = publishedRoute([{ path: "main.tease", source }], ["good", "bad"]);
    if (plan === "outside") continue;
    assert.ok(plan !== null, source);
    const { failure } = runGlobals(plan, { good: holding(2), bad: holding("word") });
    assert.match(String(failure), /^TSR058@/, source);
  }
});

test("an open part found early is charged as the whole written union it queued (#1749)", () => {
  // (the walk takes the last member first, the `object`, and ends there: the union and both members it queued count)
  const request = coreRequest([
    { path: "main.tease", source: "let w: integer | object = 1\nexit\n" },
  ]);
  assert.ok(request !== null);
  const pass = narrowingPass(request);
  const admission = new Admission(
    pass,
    { run: (work) => pass.solver.run(work) },
    new Map(),
    new Set(),
  );
  const term = pass.program.ownPlaces
    .map(({ kind }) => writtenOf(kind))
    .find((written) => written?.kind === "union");
  assert.ok(term !== undefined && term !== null);
  const steps = (): number => admission.work.counts().get("indexSteps") ?? 0;
  const before = steps();
  assert.equal(leavesPartsOpen(admission, term), true);
  assert.equal(steps() - before, 3);
});
