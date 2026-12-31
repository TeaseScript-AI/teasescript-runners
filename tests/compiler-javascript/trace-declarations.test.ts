import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest from "node:test";

import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { builtSites, declaredSites } from "../../src/compiler/javascript/trace-declarations.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { TRACE_CASES } from "../runtime/chain/value-trace/cases.js";
import { compiled } from "./literals.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The debug form's hooks against their declarations (`trace-declarations.ts`): a builder refuses a hook its row does
// not declare, so these tests require the other direction, every declared hook emitted by a source family, and the
// gate, a release form with no hook.

const lines = (...text: string[]) => text.join("\n");

/** Sources for the variants the value trace's own cases leave out. */
const MORE = [
  lines("function setIt {", "    x = 2", "}", "setIt()", "let x = 8", "exit"),
  lines(
    "function make(n: integer): integer { return n + 1 }",
    'let input = "bad"',
    "let converted = toInteger(input, default: make(5))",
    'let loaded = load "k", default: make(1)',
    'say "${converted} ${loaded}", instant',
    "exit",
  ),
  lines(
    "function pace {",
    "    return 1 s",
    "}",
    "let x = 7",
    "say x, pace()",
    'let m = say "a", instant',
    'm.text = "b"',
    "exit",
  ),
  lines(
    "let t = timer(duration: 1 s, async: true)",
    'let m = playAudio async "m.mp3"',
    "let view = showCamera stage",
    'let b = showPermanentButton "Go" {',
    '    say "go", instant',
    "}",
    "hideCamera",
    "exit",
  ),
  lines(
    'let file = fileFromBase64("aGk=", default: null)',
    'let locked = encryptText("A note", password: "p", publicKey: false, timeLock: false)',
    "exit",
  ),
  lines("let t = timer async 1 s", "timer async 5 ms {", "  t.stop()", "}", "wait 10 ms", "exit"),
  lines("enum E { a { n: 1 } }", "let n = E.a.n", "exit"),
  lines(
    "let rule: regex = /\\d+/i",
    "let span = 1 calendar month",
    "let x = 2",
    "let d = (x) s",
    "let h = (x) deg",
    "let s = set[1]",
    "let n = -x",
    'let images = findImages(any: ["a"])',
    "let y: integer? = 2",
    "let b = y is integer",
    "let enabled = debugMode",
    "let first = playerProfile.firstName",
    'say "${"a1".matches(rule)} ${span} ${d} ${h} ${n} ${b} ${images.length} ${debugMode}", instant',
    "exit",
  ),
  lines(
    "function pick(x) {",
    "    return x",
    "}",
    "let o = { l: [[1]] }",
    "let i = 0",
    "o.l[i].add(pick(1) + i)",
    "let v = o.l[pick(0) + i]",
    "o.l[pick(0)].add(2)",
    "function f {",
    "    let p = { l: [1, 2] }",
    "    let indices = [0]",
    "    say p.l[indices.removeAt(0)], instant",
    "}",
    "f()",
    "exit",
  ),
  lines(
    "let x = 2",
    "if x > 1 {",
    '    say "a ${1}", instant',
    "} else {",
    '    say "b", instant',
    "}",
    "exit",
  ),
];

/** The family: the value trace's cases, the sources above, and a load's repair. */
function family(): InstructionPlan[] {
  const repair = readFileSync(
    new URL(
      "../../../tests/helpers/generated-waiting/modules/storage-repair.tease",
      import.meta.url,
    ),
    "utf8",
  );
  return [...TRACE_CASES.map((item) => item.source), ...MORE, repair].map((source) => {
    const plan = compiled(source);
    assert.ok(plan !== null, source);
    return plan;
  });
}

test("the debug form builds every hook its declarations name, over the family", () => {
  const emitted = new Set<string>();
  for (const plan of family())
    for (const site of builtSites(() => generateJavaScript(plan, { form: "debug" })))
      emitted.add(site);
  assert.deepEqual(
    [...declaredSites()].filter((site) => !emitted.has(site)),
    [],
    "declared and never built",
  );
});

test("the release form builds no hook and names no trace", () => {
  for (const plan of family()) {
    const sites = builtSites(() => {
      const { module } = generateJavaScript(plan);
      assert.doesNotMatch(module, /\bt\.[a-zA-Z]+\(|\bd\?\.scope|\btrace\b/u);
    });
    assert.equal(sites.size, 0);
  }
});
