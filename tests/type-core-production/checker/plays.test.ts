/**
 * The new type checker (`src/type-inference/checker/`, ADR 0033) as the backend of a compile: what its plans play, live
 * and restored, and the two looks that are taken at what it proved. What the checker says by itself is held in
 * `checker.test.ts`, whose variables for a larger run count here too.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type { PlannedBodies, TypeAnalysisBackend } from "../../../src/type-inference/backend.js";
import { CHECKER_BACKEND } from "../../../src/type-inference/checker/index.js";
import { Judge } from "../../../src/type-inference/checker/judge.js";
import { isOwnFault } from "../../../src/runtime/errors.js";
import {
  type Compiled,
  compiled,
  faultsOfPlay,
  type Played,
  played,
  programOf,
} from "./compile-and-play.js";
import { onRandomScripts, randomFrom } from "./random-scripts.js";
import { type Answer, faultsOfMessages, scripts } from "./scripts.js";

test("each script with an answer gives its messages, and plays as written, live and restored", async () => {
  const faults: string[] = [];
  for (const script of scripts()) {
    const { name, source, globals, plays } = script;
    const own = compiled(source, globals);
    const found = [...faultsOfMessages(script, own.said)];
    if (own.plan !== null) {
      const program = await programOf(own.plan);
      const warned = own.said.flatMap(({ code, line }) => (code === "TSV041" ? [line] : []));
      for (const [i, play] of plays.entries())
        for (const isRestored of [false, true])
          for (const fault of faultsOfPlay(program, play, isRestored, warned))
            found.push(`play ${i + 1}${isRestored ? ", restored" : ""}: ${fault}`);
    }
    for (const fault of found) faults.push(`${name}: ${fault}`);
  }
  assert.deepEqual(faults, []);
});

const PAGES = [7, "p", null, 2.5, true] as const;
test("a random script stops only where a warning says so, never by our own fault, and a save changes nothing", () =>
  onRandomScripts(async (source, seed) => {
    const { said, plan } = compiled(source, ["page"]);
    if (plan === null) return [];
    const program = await programOf(plan);
    const warned = new Set(said.map(({ line }) => line));
    const faults: string[] = [];
    for (const turn of [0, 1]) {
      const globals = { page: PAGES[(seed + turn) % PAGES.length]! };
      const play = (isRestored: boolean): Played =>
        played(program, globals, someone(seed * 31 + turn), isRestored);
      const [live, restored] = [play(false), play(true)];
      if (live.end !== "loops" && JSON.stringify(live) !== JSON.stringify(restored))
        faults.push(`restored it plays otherwise: ${JSON.stringify([live.stop, restored.stop])}`);
      if (live.stop === null) continue;
      if (isOwnFault(live.stop))
        faults.push(`it stops by our own fault: ${live.stop.code} ${live.stop.message}`);
      else if (!warned.has(live.stop.line) && !isOfNoType(live.stop))
        faults.push(
          `it stops at line ${live.stop.line} without a warning: ${live.stop.code} ${live.stop.message}`,
        );
    }
    return faults;
  }));
/** A player who presses a button now and then, and says "No" more and more often, so that loops end. */
function someone(seed: number): (asks: boolean, buttons: readonly string[]) => Answer | null {
  const below = randomFrom(seed);
  let step = 0;
  return (asks, buttons) => {
    step += 1;
    if (buttons.length > 0 && step < 200 && below(3) === 0)
      return { press: buttons[below(buttons.length)]! };
    return asks ? (below(100) < 60 - step ? "Yes" : "No") : null;
  };
}
/**
 * The stops that no type foretells: an item past the end or of an empty list, a count below zero, a function read before
 * its variables have a value, a player who can do nothing more, and the engine's own limits.
 */
const OF_NO_TYPE = new Set([
  "TSR016",
  "TSR017",
  "TSR018",
  "TSR025",
  "TSR036",
  "TSR040",
  "TSR041",
  "TSR042",
  "TSR047",
  "TSR070",
  "TSR084",
  "TSR088",
]);
const isOfNoType = ({ code, message }: NonNullable<Played["stop"]>): boolean =>
  OF_NO_TYPE.has(code) ||
  (code === "TSR043" && /-\d/.test(message)) ||
  message.includes("is empty. Check");

test("a fault that one call brings into a function names that call, and not one that only hands it on", () => {
  const { said } = compiled(`tell("a")
tell([[1]])
function tell(word) { show(word) }
function show(word) { say "\${word}", instant }
exit
`);
  assert.deepEqual(
    said.map(({ severity, line }) => [severity, line]),
    [["error", 4]],
  );
  assert.match(said[0]!.message, /In the call on line 2 this is a list of a list/);
});

test("an exit on a side of a test that no call takes ends nothing", () => {
  const finish = "function finish(x) { if x == null { exit } }\n";
  const later = "function later { finish(null) }\n";
  const nested = `function f(x, y) {\n  if x == null {\n    if y == null { exit }\n  }\n  say "a"\n}\n`;
  const askThen = (line: string): string => `while true { if askBoolean("Stop?") { ${line} } }`;
  const never = (end: number): readonly string[] => ["warning TSV066 1", `error TSV053 ${end}`];
  for (const [source, expected] of [
    [`${finish}${askThen('finish("Bye")')}`, never(2)],
    [`${finish}${askThen("finish(null)")}`, []],
    // (a call that nothing runs is no call that takes it)
    [`${finish}${later}${askThen('finish("Bye")')}`, never(3)],
    [`${finish}${later}${askThen("finish(null)")}`, []],
    [`${finish}finish("Bye")\nexit`, ["warning TSV066 1"]],
    [`${finish}finish("Bye")\nfinish(null)\nexit`, []],
    [
      `function last { exit }\nfunction finish(x) { if x == null { last() } }\n${askThen('finish("Bye")')}`,
      ["warning TSV065 2", "error TSV053 3"],
    ],
    // (what stands after two tests of which every call takes the same side)
    [`${nested}f(null, null)\nexit`, ["warning TSV065 5"]],
    [`${nested}f("a", null)\nexit`, ["warning TSV065 3"]],
    [`function f(x) { while x == null { say "a" } }\nf("a")\nexit`, ["warning TSV065 1"]],
    [
      `function f(x) {\n  while x == null { say "a" }\n  say "b"\n}\nf(null)\nexit`,
      ["warning TSV065 3"],
    ],
  ] as const)
    assert.deepEqual(
      compiled(`${source}\n`).said.map(({ severity, code, line }) => `${severity} ${code} ${line}`),
      expected,
      source,
    );
});

test("past the work limit the function that costs most is named, with its kinds of call", () => {
  const source = `f(1)\nf("a")\nf([1])\nfunction f(p) {\n${"  p = p\n".repeat(40)}}\nexit\n`;
  const { said, plan } = compiled(source, [], { workLimit: 400 });
  assert.equal(plan, null);
  assert.deepEqual(
    said.map(({ code, line }) => [code, line]),
    [["TSC012", 4]],
  );
  assert.match(said[0]!.message, /called with 3 different combinations of values/);
});

test("statements that nest too deep are refused at the function that holds them", () => {
  const nested = `${"if true {\n".repeat(257)}say "x"\n${"}\n".repeat(257)}`;
  const { said, plan } = compiled(`f()\nfunction f {\n${nested}}\nexit\n`, []);
  assert.equal(plan, null);
  assert.deepEqual(
    said.map(({ code, line }) => [code, line]),
    [["TSC012", 2]],
  );
});

test("a form that the checker does not take yet is refused by its name", () => {
  const { said, plan } = compiled("let day: date? = null\nlet area = 5 * 3\nexit\n");
  assert.equal(plan, null);
  assert.deepEqual(
    said.map(({ code, line }) => [code, line]),
    [
      ["TSC014", 1],
      ["TSC014", 2],
    ],
  );
  assert.match(said[0]!.message, /`date` as a written type/);
  assert.match(said[1]!.message, /`\*`/);
});

const EVERY_FORM = `global g = 1
let v = (g) + 2
let xs = [v, (3), f(v)]
v += 1
function f(p, q: integer = 4 - 1) {
  return p + q
}
function r(p: integer): integer { return p }
v = f(f(1), (v))
if v == null { say "no" } else if v < 2 { say "x\${v} y \${f(2)}", instant }
if null != v { say "yes" }
if (askBoolean("Q\${v}")) { wait 1 s }
while v > 5 { v -= 1 }
repeat xs[0] - 1 { say xs[f(1)] }
for x in xs { say x }
wait v s
showPermanentButton "B\${v}" { v = 3 }
say r(1) + f(2)
let w = [[f(1)], [f(2)]]
exit
`;
/** The plan of a script, with the look that is taken at it. */
function planWithLook(
  source: string,
  change: (bodies: PlannedBodies) => void = () => {},
): { readonly plan: InstructionPlan; readonly look: (plan: InstructionPlan) => void } {
  let look: ((plan: InstructionPlan) => void) | undefined;
  const backend: TypeAnalysisBackend = {
    ...CHECKER_BACKEND,
    analyze: (request) => {
      const outcome = CHECKER_BACKEND.analyze(request);
      if (outcome.bodies !== undefined) change(outcome.bodies);
      look = outcome.bodies?.holdAgainst;
      return outcome;
    },
  };
  const { plan, said }: Compiled = compiled(source, [], { backend });
  assert.ok(
    plan !== null && look !== undefined,
    said.map(({ line, message }) => `${line}: ${message}`).join("\n"),
  );
  return { plan, look };
}
type Path = readonly (string | number)[];
/** The same with another value at one place; what is not on the way to it stays the same object. */
function changed<T>(whole: T, [step, ...rest]: Path, value: unknown): T {
  // EVIDENCE: fixture: a path is found by walking the very object that it is used on.
  const copy = (Array.isArray(whole) ? [...whole] : { ...whole }) as Record<
    string | number,
    unknown
  >;
  copy[step!] = rest.length === 0 ? value : changed(copy[step!], rest, value);
  // EVIDENCE: fixture: as above, and a test may put there what the type does not allow.
  return copy as T;
}
/** Everything in the plan's instructions that is an object, with the way to it. */
function partsOf(
  whole: unknown,
  path: Path,
): readonly { readonly path: Path; readonly part: Readonly<Record<string, unknown>> }[] {
  if (typeof whole !== "object" || whole === null) return [];
  const inside = Object.entries(whole).flatMap(([step, each]) =>
    step.toLowerCase().endsWith("span") ? [] : partsOf(each, [...path, step]),
  );
  return [{ path, part: { ...whole } }, ...inside];
}

test("the look at the plan finds a value taken from elsewhere, a check that is lost or another one, and a wrong function", () => {
  const { plan, look } = planWithLook(EVERY_FORM);
  const parts = partsOf(plan.instructions, ["instructions"]);
  const names = [
    ...new Set(parts.flatMap(({ part }) => (part["kind"] === "identifier" ? [part["name"]] : []))),
  ];
  const slips: { readonly what: string; readonly made: InstructionPlan }[] = [];
  const slip = (what: string, path: Path, value: unknown): void =>
    void slips.push({ what, made: changed(plan, path, value) });
  for (const { path, part } of parts) {
    if (part["kind"] === "identifier")
      for (const name of names)
        if (name !== part["name"])
          slip(`${String(name)} for ${String(part["name"])}`, [...path, "name"], name);
    if (part["kind"] === "binary") {
      if (part["operator"] !== "==" && part["operator"] !== "!=")
        slip("the right side for the left", [...path, "left"], part["right"]);
      for (const side of ["left", "right"] as const)
        if (isNullIn(part[side])) slip("a 0 for the null of a test", [...path, side, "value"], 0);
    }
    const texts = part["parts"];
    if (part["kind"] === "template" && Array.isArray(texts) && texts.length > 1)
      slip("the parts of a text the other way round", [...path, "parts"], texts.toReversed());
    for (const own of ["typeCheck", "cellCheck"]) {
      if (part[own] === undefined) continue;
      slip(`no ${own} of ${String(part["kind"])}`, [...path, own], undefined);
      slip(`another ${own} of ${String(part["kind"])}`, [...path, own], {
        type: { kind: "boolean" },
        place: "x",
      });
    }
    if (part["kind"] === "callFunction") {
      for (const { id } of plan.functions)
        if (id !== part["functionId"]) slip("another function", [...path, "functionId"], id);
      const taken = part["arguments"];
      if (Array.isArray(taken) && taken.length > 1)
        slip("the first argument twice", [...path, "arguments", 1, "value"], taken[0].value);
    }
  }
  // (a line whose instruction does nothing any more)
  for (const [at, { kind, span }] of plan.instructions.entries())
    if (kind === "declareBinding" || kind === "returnValue" || kind === "callFunction")
      slip(`no ${kind}`, ["instructions", at], { kind: "jump", target: at + 1, span });
  look(plan);
  const missed = slips.filter(({ made }) => {
    try {
      look(made);
      return true;
    } catch {
      return false;
    }
  });
  assert.deepEqual(
    missed.map(({ what }) => what),
    [],
  );
  const checked = new Set(slips.flatMap(({ what }) => (what.startsWith("no ") ? [what] : [])));
  for (const what of [
    "typeCheck of declareGlobal",
    "typeCheck of declareBinding",
    "typeCheck of assign",
    "typeCheck of bindDefaultParameter",
    "typeCheck of returnValue",
  ])
    assert.ok(checked.has(`no ${what}`), what);
});

test("a compile takes that look at its own plan", () => {
  const backend: TypeAnalysisBackend = {
    ...CHECKER_BACKEND,
    analyze(request) {
      const { bodies, ...outcome } = CHECKER_BACKEND.analyze(request);
      const holdAgainst = (): never => {
        throw new Error("Another plan.");
      };
      return { ...outcome, bodies: { ...bodies!, holdAgainst } };
    },
  };
  assert.throws(() => compiled("exit\n", [], { backend }), /Another plan\./);
});

test("the look at the plan asks for the check of a written type also where what was checked leaves it out", (t) => {
  const { of } = Judge.prototype;
  t.mock.method(Judge.prototype, "of", function (this: Judge, ...[asked, kind]) {
    const isLeftOut = asked.kind === "parameter" || asked.span.start.line === 1;
    return isLeftOut ? { faults: [], checks: [], notTaken: null } : of.call(this, asked, kind);
  } satisfies typeof of);
  for (const source of [
    "let m = 1\nlet n: integer = 2",
    // (a type that no one wrote, and what a function gives)
    "let m = 1\nlet n = 2",
    "function f: integer {\nreturn 1 }\nlet n = f()",
    "let n: integer = 1\nn = 2",
    'let n: integer = 1\nshowPermanentButton "B" { n = 2 }',
    "function f(p: integer) {}\nf(1)",
    "function f(p: integer) {\np = 2 }\nf(1)",
    // (a name in two functions stands for two places)
    "function f(n: integer) {\nn = 2 }\nfunction g(n) { n = 3 }\nf(1)\ng(1)",
    "function f(p: integer = 1) {}\nf()",
  ])
    assert.throws(
      () => compiled(`${source}\nexit\n`),
      /goes into a place of type \{"kind":"integer"\}, and the plan asks nothing/,
      source,
    );
});

test("a plan holds the bodies of a function one after the other, no body of a block, and a proof only as one", () => {
  const { plan } = compiled(`f(1)\nf("a")\nfunction f(p) {\n  let q = p\n}\nexit\n`);
  assert.deepEqual(
    plan!.functions.map(({ name, body }) => [name, body]),
    [
      ["f", undefined],
      ["f", 2],
    ],
  );
  const at = plan!.instructions.findIndex(({ kind }) => kind === "declareBinding");
  const refusals = (made: unknown): readonly string[] =>
    validateInstructionPlan(JSON.parse(JSON.stringify(made))).errors.map(({ path }) => path);
  assert.deepEqual(refusals(plan), []);
  assert.deepEqual(refusals(changed(plan!, ["functions", 1, "body"], 3)), ["$.functions[1]"]);
  const shown = compiled(`showPermanentButton "B" { say "x" }\nexit\n`).plan!;
  assert.deepEqual(refusals(changed(shown, ["functions", 0, "body"], 2)), ["$.functions[0]"]);
  assert.deepEqual(refusals(changed(plan!, ["instructions", at, "typeCheck", "proved"], false)), [
    `$.instructions[${at}].typeCheck.proved`,
  ]);
});

test("a value that the compiler proved could not come stops the Tease, live and restored (ADR 0033, decision 7)", async () => {
  const store = `let n = 5\nwait 1 s\nlet m = n\nsay "\${m}", instant\nexit\n`;
  const side = `tell("a")\nfunction tell(p) {\n  if p == null { say "none" }\n  say p + "b", instant\n}\nexit\n`;
  // The checker is made to err as a wrong rule of it would: it settles that `m` holds a text and proves that one comes,
  // and it proves that `p` is null, so that this call takes the first side. No look at the plan can find that where no
  // type is written, since the plan asks just what was settled.
  for (const [source, taker, kind] of [
    [store, "store", "string"],
    [side, "tested", "null"],
  ] as const) {
    const { plan } = planWithLook(source, ({ files, functions }) => {
      const bodies = [...files, ...[...functions.values()].flat()];
      const { check } = bodies
        .flatMap(({ checks }) => checks)
        .find(({ place }) => place.kind === taker && place.node.span.start.line === 2)!;
      assert.equal(check.proved, true);
      Object.assign(check, { type: { kind } });
      for (const body of bodies)
        if ("asks" in body && Array.isArray(body.asks))
          for (const asked of body.asks)
            if (asked.check === check && asked.owes !== null)
              Object.assign(asked, { owes: { kind } });
    });
    const program = await programOf(plan);
    for (const isRestored of [false, true]) {
      const { says, stop } = played(program, {}, () => null, isRestored);
      assert.deepEqual([says, stop?.code, stop?.line], [[], "TSR103", 3], taker);
    }
  }
});
const isNullIn = (side: unknown): boolean =>
  typeof side === "object" && side !== null && "value" in side && side.value === null;
