import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import type { Instruction, InstructionPlan } from "../../src/plan/model.js";
import { occupiedCallDestinations } from "../../src/plan/occupied-destinations.js";
import { type StoredSet, StoredTemporaries } from "../../src/plan/temporary-runs.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { withValidationTestStatistics } from "../../src/validation-testing.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A call the analysis reports is reached on a path that leaves its destination set, and plan validation refuses it
// there. Compiled plans give no such call, so the reported cases are compiled plans with clears taken out or
// instructions replaced in place.

function compiled(source: string | Readonly<Record<string, string>>): InstructionPlan {
  const files =
    typeof source === "string"
      ? [{ path: "main.tease", source }]
      : Object.entries(source).map(([path, text]) => ({ path, source: text }));
  const result = compileProject(files, { globals: ["hostValue"], images: [] });
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
  );
  return result.plan!;
}

const reported = (plan: InstructionPlan): number[] =>
  occupiedCallDestinations(plan).map((call) => call.instruction);

/**
 * The plan with instructions replaced in place, so that no index moves; validation refuses exactly its reported calls.
 */
function changed(
  plan: InstructionPlan,
  changes: ReadonlyMap<number, (original: Instruction) => Instruction>,
): InstructionPlan {
  const instructions = plan.instructions.map(
    (instruction, index) => changes.get(index)?.(instruction) ?? instruction,
  );
  // One temporary more, which the taken-out clears clear instead (`clearsTakenOut`).
  const result: InstructionPlan = {
    ...plan,
    temporaryCount: plan.temporaryCount + 1,
    instructions,
  };
  assert.deepEqual(
    validateInstructionPlan(result).errors.map(({ path, message }) => [path, message]),
    reported(result).map((call) => [
      `$.instructions[${call}].destinationTemporary`,
      "A call's destination is set where some path reaches the call.",
    ]),
  );
  return result;
}

const clear =
  (temporaryId: number) =>
  (original: Instruction): Instruction => ({
    kind: "clearTemporary",
    temporaryId,
    span: original.span,
  });
const store =
  (temporaryId: number) =>
  (original: Instruction): Instruction => ({
    kind: "storeTemporary",
    temporaryId,
    value: { kind: "literal", value: 5, span: original.span },
    expectBoolean: false,
    span: original.span,
  });

/**
 * Every clear of temporary `id` in `plan`, as the changes that take it out: each clears instead the temporary that
 * `changed` adds, `plan.temporaryCount + 1` (IDs run from 1 to the count), so that a clear stays where only cleanup may
 * stand (after a parameter default's binding).
 */
function clearsTakenOut(
  plan: InstructionPlan,
  id: number,
): Map<number, (original: Instruction) => Instruction> {
  const spare = plan.temporaryCount + 1;
  const changes = new Map<number, (original: Instruction) => Instruction>();
  plan.instructions.forEach((instruction, index) => {
    if (instruction.kind === "clearTemporary" && instruction.temporaryId === id)
      changes.set(index, clear(spare));
    if (instruction.kind === "clearTemporaries" && instruction.temporaryIds.includes(id))
      changes.set(index, () => ({
        ...instruction,
        temporaryIds: instruction.temporaryIds.map((each) => (each === id ? spare : each)),
      }));
  });
  return changes;
}

/** The indexes of the instructions of `kind` in `main.tease`'s root region, in plan order. */
function inMain(plan: InstructionPlan, kind: Instruction["kind"]): number[] {
  const main = plan.files[0]!;
  const found: number[] = [];
  for (let index = main.startInstruction; index < main.rootEndInstruction; index += 1)
    if (plan.instructions[index]!.kind === kind) found.push(index);
  return found;
}

function destination(plan: InstructionPlan, at: number): number {
  const instruction = plan.instructions[at]!;
  assert.ok(instruction.kind === "callFunction");
  return instruction.destinationTemporary;
}

/** Each compiles, and no call is reported: compiled shapes are accepted. */
const accepted: Readonly<Record<string, string | Readonly<Record<string, string>>>> = {
  "nested call results": 'function f(a) { return a + 1 }\nlet r = f(1) + f(f(2))\nsay "${r}"\nexit',
  "a while whose condition calls, with continue and break":
    "function more(n) { return n < 3 }\nlet i = 0\nwhile more(i) { i += 1\nif i == 1 { continue }\nif i == 5 { break } }\nexit",
  "a repeat whose count calls": "function n { return 3 }\nrepeat n() { let x = n() }\nexit",
  "a for loop over a call's list":
    "function items { return [1, 2] }\nfor a in items() { for b in items() { let c = items() } }\nexit",
  "a chain of and over calls": "function f { return true }\nif f() and f() and f() { exit }\nexit",
  "a recursive call":
    "function fib(n) { if n < 2 { return n }\nreturn fib(n - 1) + fib(n - 2) }\nlet r = fib(5)\nexit",
  "a call beside an ask":
    "function val { return 2 }\nlet a: list[integer | string] = [val(), askText]\nexit",
};

test("no call is reported in compiled shapes", () => {
  for (const [name, source] of Object.entries(accepted))
    assert.deepEqual(reported(compiled(source)), [], name);
});

/** What stands in place of the say on one of an `if`'s ways before the call: itself, a store of the destination, a clear. */
type Way = "say" | "store" | "clear";

test("a family of changed rounds: reported exactly when a way to the call leaves its destination set", () => {
  // The axes: the call in straight code or in a repeat round; each of the two ways of an `if` before the call as it is,
  // storing the destination or clearing it; and the destination's clear after its use kept or taken out in a round.
  // Both rounds take one way, so the call meets its destination set after a way that stores it, or in a round without
  // the clear after one that leaves it as the round before did.
  const ways: readonly Way[] = ["say", "store", "clear"];
  const seen = new Set<string>();
  let reports = 0;
  const body =
    'if hostValue == "1" { say "a", instant } else { say "b", instant }\nlet x = f()\nsay x, instant';
  for (const round of [false, true]) {
    const plan = compiled(
      `function f { return 1 }\n${round ? `repeat 2 {\n${body}\n}` : body}\nexit`,
    );
    for (const whenTrue of ways)
      for (const whenFalse of ways)
        // In straight code the call runs once, so its clear after the use cannot matter there.
        for (const keepsClear of round ? [true, false] : [true]) {
          const [call] = inMain(plan, "callFunction");
          const id = destination(plan, call!);
          const [a, b] = inMain(plan, "say");
          const changes = keepsClear ? new Map() : clearsTakenOut(plan, id);
          for (const [at, way] of [
            [a!, whenTrue],
            [b!, whenFalse],
          ] as const)
            if (way !== "say") changes.set(at, way === "store" ? store(id) : clear(id));
          const name = `${round ? "round" : "straight"}, ${whenTrue}/${whenFalse}, ${keepsClear ? "kept" : "taken out"}`;
          const subject = changed(plan, changes);
          const expected = [whenTrue, whenFalse].some(
            (way) => way === "store" || (round && !keepsClear && way === "say"),
          );
          assert.deepEqual(reported(subject), expected ? [call] : [], name);
          if (expected) reports += 1;
          seen.add(name);
        }
  }
  assert.equal(seen.size, 3 * 3 + 3 * 3 * 2);
  assert.ok(reports > 0 && reports < seen.size, `${reports} of ${seen.size}`);
});

test("a run that sets the destination before its call: reported exactly when its last setter or clear stores and a path reaches it", () => {
  // The two instructions right before the call share its straight run, so the run's own marks decide, not its entry:
  // each as it is, storing the destination or clearing it, in both orders.
  const ways: readonly Way[] = ["say", "store", "clear"];
  const plan = compiled(
    'function f { return 1 }\nsay "a", instant\nsay "b", instant\nlet x = f()\nsay x, instant\nexit',
  );
  const [call] = inMain(plan, "callFunction");
  const id = destination(plan, call!);
  let reports = 0;
  for (const first of ways)
    for (const second of ways) {
      const changes = new Map<number, (original: Instruction) => Instruction>();
      for (const [at, way] of [
        [call! - 2, first],
        [call! - 1, second],
      ] as const) {
        assert.equal(plan.instructions[at]!.kind, "say");
        if (way !== "say") changes.set(at, way === "store" ? store(id) : clear(id));
      }
      const subject = changed(plan, changes);
      const last = second !== "say" ? second : first;
      const expected = last === "store";
      assert.deepEqual(reported(subject), expected ? [call] : [], `${first}/${second}`);
      if (expected) reports += 1;
    }
  assert.equal(reports, 4);
  // An `exit` before the store: no path reaches the call, so it is not reported though its run sets its destination.
  const unreached = changed(
    plan,
    new Map<number, (original: Instruction) => Instruction>([
      [call! - 2, (original) => ({ kind: "exit", span: original.span })],
      [call! - 1, store(id)],
    ]),
  );
  assert.deepEqual(reported(unreached), []);
});

test("a block's frame starts with no destination set, and a call its own run sets the destination of is reported", () => {
  const plan = compiled(
    'function val { return 2 }\ntimer async 1 s {\nsay "b", instant\nlet a = val()\nsay a, instant\n}\nwait 5 s\nexit',
  );
  const call = plan.instructions.findIndex((instruction) => instruction.kind === "callFunction");
  assert.equal(plan.instructions[call - 1]!.kind, "say");
  const subject = changed(plan, new Map([[call - 1, store(destination(plan, call))]]));
  assert.deepEqual(reported(subject), [call]);
  assert.deepEqual(reported(plan), []);
});

test("a file call's return gives the caller's set destination back", () => {
  const plan = compiled({
    "main.tease": 'function v { return 1 }\nrepeat 2 { let a = v()\ncall "b.tease" }\nexit',
    "b.tease": 'say "b", instant\nend',
  });
  assert.deepEqual(reported(plan), []);
  const [call] = inMain(plan, "callFunction");
  const subject = changed(plan, clearsTakenOut(plan, destination(plan, call!)));
  assert.deepEqual(reported(subject), [call]);
});

test("a function's frame and a goto start with no destination set", () => {
  // Without any clear of the default's call, each call of `f` is a frame of its own; a `goto` starts the activation's
  // temporaries afresh.
  const cases = {
    "a parameter default's call":
      "function d { return 5 }\nfunction f(a, b = d()) { return a + b }\nrepeat 2 { let r = f(1) }\nexit",
    "a goto back over a call":
      "global c = 0\nfunction f { return 1 }\nlabel top\nlet n = f()\nc = c + 1\nif c < 2 { goto top }\nexit",
  };
  for (const [name, source] of Object.entries(cases)) {
    const plan = compiled(source);
    const [outer] = inMain(plan, "callFunction");
    const changes = new Map<number, (original: Instruction) => Instruction>();
    plan.instructions.forEach((instruction, at) => {
      // In the default's case the call in the round keeps its clear: the claim is about the default's call.
      if (instruction.kind !== "callFunction" || (name.includes("default") && at === outer)) return;
      for (const [index, change] of clearsTakenOut(plan, instruction.destinationTemporary))
        changes.set(index, change);
    });
    const subject = changed(plan, changes);
    assert.deepEqual(reported(subject), [], name);
  }
});

/** The analysis's work per instruction on the plan of `source`, by its test counters. */
function workPerInstruction(source: string): number {
  const plan = compiled(source);
  const counts = withValidationTestStatistics((finish) => {
    assert.deepEqual(reported(plan), []);
    return finish().counts;
  });
  // A measure of nothing would pass every bound below.
  assert.ok((counts.occupiedDestinationVisits ?? 0) > 0, "no visit counted");
  const work =
    (counts.occupiedDestinationVisits ?? 0) +
    (counts.occupiedDestinationCrossing ?? 0) +
    (counts.occupiedDestinationTrieNodes ?? 0) +
    (counts.occupiedDestinationTrieReads ?? 0);
  return work / plan.instructions.length;
}

test("the worklist visits and the trie nodes made and read per instruction grow by at most a half per doubling", () => {
  // docs/TESTING.md, Scaling diagnostics. The counters are the solver's visits, the destinations that cross runs and
  // the trie nodes allocated and read. Each crossing destination costs the trie's logarithmic step per visit and read,
  // which alone raises the ratio by up to a third per doubling. Comparisons of the shared tries are not counted: that a
  // transfer copies no set is the persistent trie's (`StoredTemporaries.with`).
  const shapes: Readonly<Record<string, readonly [(size: number) => string, readonly number[]]>> = {
    "a round of calls": [
      (size) =>
        `function f { return 1 }\nrepeat 2 { let l = [${Array(size).fill("f()").join(", ")}] }\nexit`,
      [125, 250, 500, 1_000],
    ],
    "a chain of and over calls in a round": [
      (size) =>
        `function f { return true }\nrepeat 2 { if ${Array(size).fill("f()").join(" and ")} { say "x", instant } }\nexit`,
      [125, 250, 500, 1_000],
    ],
    "a nest of repeat loops that call": [
      (size) =>
        `function f { return 1 }\n${"repeat f() {\n".repeat(size)}say "x", instant\n${"}\n".repeat(size)}exit`,
      [8, 16, 32, 64],
    ],
  };
  for (const [name, [source, sizes]] of Object.entries(shapes)) {
    const work = sizes.map((size) => workPerInstruction(source(size)));
    for (let index = 1; index < work.length; index += 1)
      assert.ok(work[index]! <= work[index - 1]! * 1.5, `${name}: ${work.join(", ")}`);
  }
});

test("the state a path starts with, every destination unset, is the one storing each in turn gives", () => {
  // [the trie's width, from its count; the IDs below which the set holds]: none, one, a power of two, one more, and
  // fewer than the width holds.
  for (const [count, below] of [
    [0, 0],
    [1, 1],
    [8, 8],
    [9, 9],
    [16, 5],
  ] as const) {
    const trie = new StoredTemporaries(count);
    let stored: StoredSet = { root: null };
    for (let id = 0; id < below; id += 1) stored = trie.with(stored, id, true);
    assert.deepEqual(trie.below(below), stored, `${below} of ${count}`);
  }
});

test("the trie nodes made and read for calls one after another grow at most as the calls do", () => {
  const shapes: Readonly<Record<string, (size: number) => string>> = {
    "calls in a row": (size) => `function f { return 1 }\n${"f()\n".repeat(size)}exit`,
    "a list of calls": (size) =>
      `function f { return 1 }\nlet l = [${Array(size).fill("f()").join(", ")}]\nexit`,
  };
  for (const [name, source] of Object.entries(shapes)) {
    const work = [256, 512, 1_024, 2_048].map((size) => {
      const plan = compiled(source(size));
      return withValidationTestStatistics((finish) => {
        assert.deepEqual(reported(plan), []);
        const { counts } = finish();
        return (
          (counts.occupiedDestinationTrieNodes ?? 0) + (counts.occupiedDestinationTrieReads ?? 0)
        );
      });
    });
    for (let index = 1; index < work.length; index += 1)
      assert.ok(work[index]! <= work[index - 1]! * 2, `${name}: ${work.join(", ")}`);
  }
});
