import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import type { Instruction, InstructionPlan } from "../../src/plan/model.js";
import { unsetTemporaryReads } from "../../src/plan/temporary-initialization.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { withValidationTestStatistics } from "../../src/validation-testing.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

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

const reads = (plan: InstructionPlan): (readonly [number, number, string])[] =>
  unsetTemporaryReads(plan).map((read) => [read.instruction, read.temporaryId, read.fact] as const);

/** Each compiles, and no read is reported: compiled shapes are accepted. */
const accepted: Readonly<Record<string, string | Readonly<Record<string, string>>>> = {
  // An inner loop that an outer round reaches again reads its expression afresh, after its own clears.
  "an inner repeat re-entered by an outer round":
    'function n { return 2 }\nrepeat 2 { repeat n() { say "x", instant } }\nexit',
  "nested for loops over a call's list":
    'function items { return [1, 2] }\nrepeat 2 { for a in items() { for b in items() { say "${a}${b}", instant } } }\nexit',
  "a while whose condition calls, with continue and break":
    "function more(n) { return n < 3 }\nlet i = 0\nwhile more(i) { i += 1\nif i == 1 { continue }\nif i == 5 { break } }\nexit",
  "a repeat whose count calls, with continue and break":
    "function n { return 3 }\nlet i = 0\nrepeat n() { i += 1\nif i == 1 { continue }\nif i == 2 { break } }\nexit",
  "a nest of repeat loops": `function f { return 1 }\n${"repeat f() {\n".repeat(3)}say "x", instant\n${"}\n".repeat(3)}exit`,
  "a lazy default as instructions":
    'let v = toInteger(hostValue, default: askInteger "n?")\nsay "${v}"\nexit',
  "an otherwise whose fallback asks": 'let v = hostValue otherwise askText "t?"\nsay "${v}"\nexit',
  "a chain of and": "function f { return true }\nif f() and f() and f() and f() { exit }\nexit",
  "call results": 'function f(a) { return a + 1 }\nlet r = f(1) + f(f(2))\nsay "${r}"\nexit',
  "a parameter default that calls":
    'function d { return 5 }\nfunction f(a, b = d()) { return a + b }\nlet r = f(1)\nsay "${r}"\nexit',
  "a temporary held across an ask in the root":
    "function val { return 2 }\nlet a: list[integer | string] = [val(), askText]\nexit",
  "a temporary held across an ask in a function":
    "function val { return 2 }\nfunction f { return [val(), askInteger] }\nlet a = f()\nexit",
  "a temporary held across an ask in a timer block":
    "function val { return 2 }\nif true { let x = 1\ntimer async 1 s { let a = [val(), askInteger]\nsay x, instant } }\nwait 5 s\nexit",
  "a caller's temporary parked while its callee asks":
    "function val { return 2 }\nfunction f { return askInteger }\nlet a = [val(), f()]\nexit",
  "a file store's default": 'let f = fileFromBase64(hostValue, default: "x")\nexit',
  "a lock's default": 'let t = decryptText(hostValue, password: "p", default: "none")\nsay t\nexit',
  "a goto back to a label":
    "function f { return 1 }\nlabel top\nlet n = [f(), f()]\nif hostValue { goto top }\nexit",
};

test("no read is reported in compiled shapes", () => {
  for (const [name, source] of Object.entries(accepted))
    assert.deepEqual(reads(compiled(source)), [], name);
});

type Change = (original: Instruction, all: readonly Instruction[]) => Instruction;

/** The plan with instructions replaced in place, so that no index moves. */
function changed(
  plan: InstructionPlan,
  changes: Readonly<Record<number, readonly [Instruction["kind"], Change]>>,
  temporaryCount = plan.temporaryCount,
): InstructionPlan {
  const instructions = plan.instructions.map((instruction, index) => {
    const change = changes[index];
    if (change === undefined) return instruction;
    assert.equal(instruction.kind, change[0], `instruction ${index}`);
    return change[1](instruction, plan.instructions);
  });
  const result: InstructionPlan = { ...plan, temporaryCount, instructions };
  // Plan validation refuses exactly the reads the analysis reports.
  assert.deepEqual(
    validateInstructionPlan(result).errors.map(({ path, message }) => [path, message]),
    unsetTemporaryReads(result).map(({ instruction }) => [
      `$.instructions[${instruction}]`,
      "A temporary is read where some path leaves it unset.",
    ]),
  );
  return result;
}

/** An instruction that reads and writes no temporary, in place of a producer. */
const nothing: Change = (original) => ({
  kind: "evaluate",
  expression: { kind: "literal", value: null, span: original.span },
  span: original.span,
});
const clear =
  (temporaryId: number): Change =>
  (original) => ({ kind: "clearTemporary", temporaryId, span: original.span });
const store =
  (temporaryId: number): Change =>
  (original) => ({
    kind: "storeTemporary",
    temporaryId,
    value: { kind: "literal", value: 5, span: original.span },
    expectBoolean: false,
    span: original.span,
  });
const moved =
  (from: number): Change =>
  (_, all) =>
    all[from]!;
/** The call at `from`, moved here (the original at `from` becomes {@link nothing}). */
const callFrom =
  (from: number): Change =>
  (original, all) => {
    const call = all[from]!;
    assert.ok(call.kind === "callFunction");
    return { ...call, returnInstruction: all.indexOf(original) + 1 };
  };

const sources = {
  round3:
    'say "before", instant\nswitch true {\n case true { say "yes", instant }\n default { say "no", instant }\n}\nexit',
  callResult: 'function f(a) { return a + 1 }\nlet r = f(1) + f(f(2))\nsay "${r}"\nexit',
  fromJson: 'let v = fromJson(hostValue, default: 1)\nsay "${v}"\nexit',
  innerRepeat: 'function n { return 2 }\nrepeat 2 { repeat n() { say "x", instant } }\nexit',
  outerRepeat:
    'function n { return 2 }\nsay "a", instant\nrepeat 2 { repeat n() { say "x", instant } }\nexit',
  whileCall:
    "function more(n) { return n < 3 }\nlet i = 0\nwhile more(i) { i += 1\nif i == 1 { continue }\nif i == 5 { break } }\nexit",
  askFallback: 'let v = toInteger(hostValue, default: askInteger "n?")\nsay "${v}"\nexit',
  otherwiseAsk: 'let v = hostValue otherwise askText "t?"\nsay "${v}"\nexit',
  fileStore: 'let f = fileFromBase64(hostValue, default: "x")\nexit',
  lock: 'let t = decryptText(hostValue, password: "p", default: "none")\nsay t\nexit',
  parameterDefault:
    'function d { return 5 }\nfunction f(a, b = d()) { return a + b }\nlet r = f(1)\nsay "${r}"\nexit',
  callerStore:
    'function d { return 5 }\nfunction f(a, b = d()) { return a + b }\nsay "s", instant\nlet r = f(1)\nexit',
  handler:
    "function val { return 2 }\nif true { let x = 1\ntimer async 1 s { let a = [val(), val()]\nsay x, instant } }\nwait 5 s\nexit",
  askImage: "let x = 1\nlet pick = askImage()\nexit",
  say: 'say "ok", instant\nexit',
};

interface Missing {
  readonly plan: () => InstructionPlan;
  readonly reads: readonly (readonly [number, number, string])[];
}

/** A prepared ask whose speaker (1) or request (2) is cleared after its one producer, just before the ask. */
function clearedAsk(temporaryId: number): Missing {
  return {
    plan: () =>
      changed(compiled(sources.askImage), {
        0: ["declareBinding", moved(1)],
        1: ["prepareInteractionSpeaker", moved(2)],
        2: ["storeTemporary", clear(temporaryId)],
      }),
    reads: [[3, temporaryId, "store"]],
  };
}

/**
 * One producer taken out of a compiled plan, or cleared after it, one case per kind of producer and way to the read.
 * The analysis reports the read, and plan validation refuses the plan there (`changed`).
 */
const missing: Readonly<Record<string, Missing>> = {
  // `temporary-round3` of the runtime coordinator's TSR046 witnesses.
  "a stored temporary": {
    plan: () => changed(compiled(sources.round3), { 1: ["storeTemporary", nothing] }),
    reads: [[2, 1, "store"]],
  },
  "a store that reads its own temporary first": {
    plan: () =>
      changed(compiled(sources.round3), {
        1: [
          "storeTemporary",
          (original) => {
            assert.ok(original.kind === "storeTemporary");
            return {
              ...original,
              value: { kind: "temporary", temporaryId: 1, span: original.span },
            };
          },
        ],
      }),
    reads: [[1, 1, "store"]],
  },
  // Site 28: a say's operand that nothing stores.
  "a say's operand": {
    plan: () =>
      changed(
        compiled(sources.say),
        {
          0: [
            "say",
            (original) => {
              assert.ok(original.kind === "say");
              return {
                ...original,
                value: { kind: "temporary", temporaryId: 1, span: original.span },
              };
            },
          ],
        },
        1,
      ),
    reads: [[0, 1, "store"]],
  },
  // A valid plan may bound its temporary IDs by any safe integer; the work depends on the IDs it uses.
  "a temporary with the largest ID a plan admits": {
    plan: () =>
      changed(
        compiled(sources.say),
        {
          0: [
            "say",
            (original) => {
              assert.ok(original.kind === "say");
              return {
                ...original,
                value: {
                  kind: "temporary",
                  temporaryId: Number.MAX_SAFE_INTEGER,
                  span: original.span,
                },
              };
            },
          ],
        },
        Number.MAX_SAFE_INTEGER,
      ),
    reads: [[0, Number.MAX_SAFE_INTEGER, "store"]],
  },
  "a prepared ask's speaker": clearedAsk(1),
  "a prepared ask's request": clearedAsk(2),
  "a call's result": {
    plan: () => changed(compiled(sources.callResult), { 0: ["callFunction", nothing] }),
    reads: [[4, 1, "store"]],
  },
  "a call's result cleared in the same run": {
    plan: () =>
      changed(compiled(sources.callResult), {
        3: [
          "clearTemporaries",
          (original) => ({ kind: "clearTemporaries", temporaryIds: [1], span: original.span }),
        ],
      }),
    reads: [[4, 1, "callResult"]],
  },
  "a result cleared in an earlier run, read where the default is not needed": {
    plan: () => changed(compiled(sources.fromJson), { 2: ["clearTemporary", clear(2)] }),
    // the default's repairing store and the read after it
    reads: [
      [4, 2, "store"],
      [5, 2, "store"],
    ],
  },
  "a repeat's count on the loop's first entry": {
    plan: () => changed(compiled(sources.innerRepeat), { 1: ["callFunction", nothing] }),
    reads: [[2, 1, "loopEntry"]],
  },
  // The count is stored once before the outer loop, so the outer loop's second round enters the inner one without it.
  "a repeat's count when an outer round enters the loop again": {
    plan: () =>
      changed(compiled(sources.outerRepeat), {
        0: ["say", callFrom(2)],
        2: ["callFunction", nothing],
      }),
    reads: [[3, 1, "loopEntry"]],
  },
  "a while's condition in its head": {
    plan: () => changed(compiled(sources.whileCall), { 1: ["callFunction", nothing] }),
    reads: [[2, 1, "store"]],
  },
  "a call's needed default, and its result where the default is not run": {
    plan: () => changed(compiled(sources.askFallback), { 0: ["storeTemporary", nothing] }),
    reads: [
      [1, 2, "store"],
      [7, 1, "store"],
    ],
  },
  // One way to the read stores, the other does not: the ways meet as an intersection.
  "a value that only its fallback stores": {
    plan: () => changed(compiled(sources.otherwiseAsk), { 0: ["storeTemporary", nothing] }),
    reads: [
      [1, 1, "store"],
      [7, 1, "store"],
    ],
  },
  "a file store's result and default": {
    plan: () => changed(compiled(sources.fileStore), { 1: ["fileStore", nothing] }),
    reads: [
      [3, 3, "store"],
      [5, 2, "store"],
    ],
  },
  "a lock's result and default": {
    plan: () => changed(compiled(sources.lock), { 1: ["lock", nothing] }),
    reads: [
      [3, 3, "store"],
      [5, 2, "store"],
    ],
  },
  "a store in a function": {
    plan: () => changed(compiled(sources.parameterDefault), { 15: ["callFunction", clear(2)] }),
    reads: [[16, 2, "store"]],
  },
  // A function starts with no temporaries: the caller's store of the same temporary does not reach it.
  "a temporary that only the caller stores": {
    plan: () =>
      changed(
        compiled(sources.callerStore),
        { 0: ["say", store(2)], 15: ["callFunction", store(3)] },
        3,
      ),
    reads: [[16, 2, "store"]],
  },
  "a store in a timer block": {
    plan: () => changed(compiled(sources.handler), { 14: ["callFunction", nothing] }),
    reads: [[16, 1, "store"]],
  },
};

test("a read some way reaches without a store is reported, and plan validation refuses it there", () => {
  for (const [name, { plan, reads: expected }] of Object.entries(missing))
    assert.deepEqual(reads(plan()), expected, name);
});

test("a plan whose bound on temporary IDs is the largest safe integer is analysed", () => {
  const plan = changed(compiled("exit"), {}, Number.MAX_SAFE_INTEGER);
  assert.deepEqual(reads(plan), []);
});

test("a file call gives the caller's temporaries back", () => {
  const original = compiled({
    "main.tease": 'function v { return 1 }\nlet a = [v(), 2]\ncall "b.tease"\nexit',
    "b.tease": 'say "b", instant\nend',
  });
  assert.deepEqual(reads(original), []);
  // The call's result is stored before the file call and read after it.
  const plan = changed(original, {
    1: ["declareBinding", (_, all) => all[3]!],
    2: ["clearTemporary", (_, all) => all[1]!],
    3: ["transfer", (_, all) => all[2]!],
  });
  assert.deepEqual(reads(plan), []);
});

/** The analysis's work per instruction on the plan of `source`, by its test counters. */
function workPerInstruction(source: string): number {
  const plan = compiled(source);
  const counts = withValidationTestStatistics((finish) => {
    assert.deepEqual(unsetTemporaryReads(plan), []);
    return finish().counts;
  });
  // A measure of nothing would pass every bound below.
  assert.ok((counts.temporaryInitializationVisits ?? 0) > 0, "no visit counted");
  const work =
    (counts.temporaryInitializationReads ?? 0) +
    (counts.temporaryInitializationVisits ?? 0) +
    (counts.temporaryInitializationTrieNodes ?? 0);
  return work / plan.instructions.length;
}

test("the work per instruction grows by at most a quarter per doubling", () => {
  // This pull request's acceptance criterion (docs/TESTING.md, Scaling diagnostics): linear work keeps the ratio near 1,
  // the trie's logarithmic step above it; work copied per instruction would double it.
  const shapes: Readonly<Record<string, readonly [(size: number) => string, readonly number[]]>> = {
    "a chain of and over calls": [
      (size) =>
        `function f { return true }\nif ${Array(size).fill("f()").join(" and ")} { exit }\nexit`,
      [125, 250, 500, 1_000],
    ],
    // Each element's result waits across the branches of the elements after it.
    "a list of lazy elements": [
      (size) =>
        `function f { return true }\nlet l = [${Array(size).fill("f() and f()").join(", ")}]\nexit`,
      [125, 250, 500, 1_000],
    ],
    "a nest of repeat loops": [
      (size) =>
        `function f { return 1 }\n${"repeat f() {\n".repeat(size)}say "x", instant\n${"}\n".repeat(size)}exit`,
      [8, 16, 32, 64],
    ],
  };
  for (const [name, [source, sizes]] of Object.entries(shapes)) {
    const work = sizes.map((size) => workPerInstruction(source(size)));
    for (let index = 1; index < work.length; index += 1)
      assert.ok(work[index]! <= work[index - 1]! * 1.25, `${name}: ${work.join(", ")}`);
  }
});
