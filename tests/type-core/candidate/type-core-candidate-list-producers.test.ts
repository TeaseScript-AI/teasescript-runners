// The lists text's `split` and `findAll` give on the candidate route (V30 §8, #4265): their element is text, proved,
// in each travel and read below that `NOT_HELD` does not name, so the read plans and runs as today's compiler does, or
// errs at today's site; read through the contract, also where they may hold none, they decide their holder (#4652).

import assert from "node:assert/strict";
import test from "node:test";
import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import {
  OPTIONS,
  answered,
  asToday,
  route,
  today,
} from "../../helpers/type-core/type-core-candidate-asks-setup.js";

const PRODUCERS = { split: '"a b".split(" ")', findAll: '"a1 b2".findAll(/[a-z]/)' } as const;

/** How the list reaches `xs`: a template of the producer `{P}` and the read `{R}`. */
const TRAVELS = {
  direct: "let xs = {P}\n{R}",
  copy: "let first = {P}\nlet xs = first\n{R}",
  fallback: "let none: string[]? = null\nlet xs = none otherwise {P}\n{R}",
  "get default": "let h = []\nlet xs = h.get(0, default: {P})\n{R}",
  "load default": 'let xs = load("k", default: {P})\n{R}',
  return: "function make {\n  return {P}\n}\nlet xs = make()\n{R}",
  parameter: "function use(xs) {\n{R}}\nuse({P})\n",
  "list holder": "let h = [{P}]\nlet xs = h[0]\n{R}",
  "object holder": "let o = {p: {P}}\nlet xs = o.p\n{R}",
  loop: "for xs in [{P}] {\n{R}}\n",
} as const;

/**
 * The read that observes the element, and V30's answer for an element of text: its compile error, or a plan. (A `say`
 * of the list is outside the route's slice: #4307.)
 */
const READS = {
  "store into an integer": { read: "let y: integer = xs.first\nsay y\n", answer: "TSV041" },
  "store into text": { read: "let y: string = xs.first\nsay y\n", answer: "plan" },
  "text and a number joined": { read: "say xs.first + 1\n", answer: "TSV043" },
  "the buttons of a choice": {
    read: "let selected = askChoice xs\nsay selected\n",
    answer: "plan",
  },
} as const;

/** The travels and reads this test does not hold the route to, by why. */
const NOT_HELD: ReadonlyMap<string, string> = new Map([
  ...["store into an integer", "store into text", "text and a number joined"].map(
    (read): [string, string] => [
      `parameter/${read}`,
      "refused at a parameter without a written type (the transfers gate)",
    ],
  ),
  ...["get default", "return"].map((travel): [string, string] => [
    `${travel}/text and a number joined`,
    "a warning and a check where the element read may be another or none (#4217, #4311)",
  ]),
]);

function source(producer: string, template: string, read: string): string {
  return `${template.replace("{P}", producer).replace("{R}", read)}exit\n`;
}

/** Today's error `code` of a source, and the route's in every mode, at today's site: the route publishing nothing. */
function erredAtTodaysSite(text: string, code: string): void {
  const site = today(text).diagnostics.find((found) => found.code === code);
  assert.ok(site?.severity === "error", `${text}: today`);
  for (const mode of HELD_MODES) {
    const own = mode.run(() =>
      compileProjectWithBackend([{ path: "main.tease", source: text }], OPTIONS, CORE_BACKEND),
    );
    const at = `${text} [${mode.name}]`;
    assert.equal(own.plan, null, at);
    assert.ok(
      own.diagnostics.some(
        (found) =>
          found.severity === "error" &&
          found.code === code &&
          found.span.start.offset === site.span.start.offset &&
          found.span.end.offset === site.span.end.offset,
      ),
      `${at}: ${own.diagnostics.map((found) => `${found.severity} ${found.code}@${found.span.start.offset}`).join(" ")}`,
    );
  }
}

for (const [name, producer] of Object.entries(PRODUCERS))
  test(`${name}'s list of text plans and errs as today's compiler on the held travels and reads`, () => {
    let held = 0;
    for (const [travel, template] of Object.entries(TRAVELS))
      for (const [read, { read: text, answer }] of Object.entries(READS)) {
        if (NOT_HELD.has(`${travel}/${read}`)) continue;
        held += 1;
        const body = source(producer, template, text);
        if (answer === "plan") asToday(body, [null]);
        else erredAtTodaysSite(body, answer);
      }
    // (every combination is held here or named in NOT_HELD)
    assert.equal(held + NOT_HELD.size, Object.keys(TRAVELS).length * Object.keys(READS).length);
  });

/**
 * The travels whose holder reads the list through the contract, not its store (#4652): its element type is the table's
 * also where the list may hold none (V30 §12); a return's `+ []` joins no other (V30 §16), one producer standing for
 * the join.
 */
const THROUGH_THE_CONTRACT = {
  return: TRAVELS.return,
  "a read in a loop": "let first = {P}\nrepeat 1 {\n  let xs = first\n{R}}\n",
  "a read in a called function": "let first = {P}\nfunction use {\n  let xs = first\n{R}}\nuse()\n",
} as const;
const JOINED = "function make {\n  return {P} + []\n}\nlet xs = make()\n{R}";

for (const [name, producer] of Object.entries(PRODUCERS))
  test(`${name}'s list read through the contract decides its holder: a later store of whole numbers errs as today`, () => {
    const templates = Object.values(THROUGH_THE_CONTRACT);
    for (const template of name === "findAll" ? [...templates, JOINED] : templates)
      erredAtTodaysSite(source(producer, template, "xs = [5]\nsay xs.length\n"), "TSV041");
  });

test("a value that does not reach the holder gives it no element type", () => {
  const findEmpty = 'function findEmpty {\n  return "".split("")\n}\n';
  // (`otherwise` gives its left side unless that is null, V30 §18; `get` its default only past the end, V30 §16)
  asToday(
    `${findEmpty}let base = null\nif hostValue is string {\n  base = []\n}\nif hostValue is string {\n` +
      '  let xs = base otherwise findEmpty()\n  xs = [9]\n  say xs.first\n  exit\n}\nsay "skip"\nexit\n',
    ["text", null],
  );
  asToday(
    `${findEmpty}function buckets {\n  return [[]]\n}\nlet xs = buckets().get(0, default: findEmpty())\n` +
      "xs = [9]\nsay xs.first\nexit\n",
    [null],
  );
  // (a present `null` is no empty list: V30 gives it and leaves the default unevaluated, so the store settles the
  // holder, V30 §12; today errs here)
  const presentNull =
    'function found {\n  return "thing".findAll(/q/)\n}\nfunction box {\n  return [null]\n}\n' +
    'let held = box().get(0, default: found())\nheld = [9]\nsay "done"\nexit\n';
  for (const mode of HELD_MODES) {
    const own = route(presentNull, mode);
    assert.ok("plan" in own && own.plan !== null, `${mode.name}: ${JSON.stringify(own)}`);
    assert.equal(answered(own.plan, null), "halted - after 0 [done]", mode.name);
  }
  // (the loop's copy takes the `null` the read sees, V30 §12; the later write runs after it)
  asToday(
    'let raw = null\nrepeat 1 {\n  let held = raw\n  held = [9]\n  say "done"\n}\nraw = "abc".findAll(/z/)\nexit\n',
    [null],
  );
});
