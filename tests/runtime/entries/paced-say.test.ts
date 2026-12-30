import assert from "node:assert/strict";
import type { ResumePlace } from "../../../src/plan/instruction-places.js";
import { planAnalyses } from "../../../src/plan/plan-analyses.js";
import { testPlace } from "../../helpers/resume-place.js";
import { wholeDuration } from "../../../src/duration.js";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import type { InstructionPlan, SayInstruction } from "../../../src/plan/model.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import type { SayConstant } from "../../../src/runtime/entries/say.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import {
  expectedTest,
  type ExpectedTrace,
  fieldOf,
  play,
  type PlayInput,
  runOnce,
} from "../../helpers/expected-play/expected-play.js";

// The paced `say`, written by hand in the stage's module shape as the generator writes it, played and checked against
// its expected rows: a say that requested its reading time waits at its await, and the play ends there, as the
// comparison it was recorded from did (no answer is given; the completion is a waiting session's).

const test = expectedTest(import.meta.url);

const HOST = { globals: ["hostValue"] };

/**
 * A module whose main root runs `body` from its start, and then waits at the await `resume` and exits at `exit`: the
 * waiting form's shape (`src/runtime/chain/README.md`), its catch `rt.fault`.
 */
function moduleText(
  body: string,
  constants: readonly unknown[],
  resume: number,
  exit: number,
): string {
  return [
    `const K = JSON.parse(${JSON.stringify(JSON.stringify(constants))});`,
    "export default function program(rt) {",
    "  function file0(fr) {",
    "    const v = rt.load(fr);",
    "    try {",
    "      switch (fr.place) {",
    `        case 0: { ${body} }`,
    `        case ${resume}: {`,
    `          if (rt.await(${resume})) { rt.save(fr, ${resume}, []); return rt.YIELD; }`,
    `          return rt.exit(null, ${exit});`,
    "        }",
    "        default:",
    "          throw new Error(`No resume place ${fr.place} in main.tease's root region.`);",
    "      }",
    "    } catch (e) {",
    "      rt.fault(e, fr, v);",
    "      throw e;",
    "    }",
    "  }",
    "  return { files: [file0], functions: {}, blocks: {} };",
    "}",
  ].join("\n");
}

/**
 * The play of `source`'s first say, written with its pacing (`pacing` the callback's body for a pacing value), then its
 * await, or `exit` straight after it unless it requests; `resumeOf` gives the await place the constant names, the say's
 * own by default. The play ends where the comparison it was recorded from did, at its first answer.
 */
function input(
  source: string,
  options: {
    readonly text?: string;
    readonly pacing?: string;
    readonly hostValue?: SerializableRuntimeValue;
    readonly requests: boolean;
    readonly resumeOf?: (plan: InstructionPlan, say: number) => ResumePlace;
    /** The warnings `source` compiles with, by code in compiler order. */
    readonly warnings?: readonly string[];
  },
): PlayInput {
  const plan = compileValidPlan(source, HOST, options.warnings);
  const table = new ProgramTable(plan, validatedPlanSha256(plan));
  const say = plan.instructions.findIndex((instruction) => instruction.kind === "say");
  const instruction = plan.instructions[say];
  assert.ok(instruction?.kind === "say");
  const pacing = pacingOf(instruction);
  const resume = (options.resumeOf ?? ownAwait)(plan, say);
  const constant: SayConstant = {
    selective: true,
    pacing,
    ...(pacing === "instant" ? {} : { resume }),
    skipPolicy: instruction.skipPolicy,
    literal: instruction.value.kind === "literal",
    text: table.place(say, instruction.value.span),
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  };
  const pacingPlace =
    typeof instruction.pacing === "object" ? table.place(say, instruction.pacing.span) : null;
  const exit = table.place(plan.instructions.findIndex((step) => step.kind === "exit"));
  const callbacks = [`() => ${options.text ?? JSON.stringify("first")}`];
  if (options.pacing !== undefined) callbacks.push(`() => ${options.pacing}`);
  const body = [
    `rt.say(K[0], ${table.place(say)}, ${callbacks.join(", ")});`,
    options.requests ? "" : `return rt.exit(null, ${exit});`,
  ].join(" ");
  const constants = [constant, { name: "hostValue" }, { milliseconds: 2_000 }, null, pacingPlace];
  return {
    plan,
    source,
    program: {
      module: moduleText(body, constants, resume, exit),
      table: table.table(planAnalyses(plan)),
    },
    fresh: {
      seed: 7,
      globals: options.hostValue === undefined ? {} : { hostValue: options.hostValue },
    },
    record: { answers: 0 },
  };
}

/** The play of `input`'s arguments, checked against its row; its ending `bound` where it waits at its reading time. */
async function compared(...args: Parameters<typeof input>): Promise<ExpectedTrace> {
  return play(input(...args));
}

function pacingOf(instruction: SayInstruction): SayConstant["pacing"] {
  return typeof instruction.pacing === "object" ? "value" : instruction.pacing;
}

const ownAwait = (_plan: InstructionPlan, say: number): ResumePlace => testPlace(2 * say + 1);

/** `K[4]` is the pacing expression's place. */
const HOST_PACING = "rt.global(K[1], K[4])";
const TWO_SECONDS = "rt.duration(K[2], K[4])";

test("a smart say requests its reading time as today's does, and the comparison stops at its gate", async () => {
  const trace = await compared('say "first"\nexit', { requests: true });
  assert.deepEqual([trace.ending, trace.operations.length], ["bound", 1]);
});

test("a say paced by a duration, by a zero one, and an instant say match today's", async () => {
  const paced = await compared('say "first", 2 s\nexit', { pacing: TWO_SECONDS, requests: true });
  assert.equal(paced.ending, "bound");
  // A zero reading time requests nothing, so the main root goes on to its exit.
  const zero = await compared('say "first", hostValue\nexit', {
    pacing: HOST_PACING,
    hostValue: wholeDuration(0),
    requests: false,
    warnings: ["TSV078"],
  });
  assert.equal(zero.ending, "halted");
  const instant = await compared('say "first", instant\nexit', { requests: false });
  assert.equal(instant.ending, "halted");
});

test("a pacing value that is no duration fails as today's does, a draw of the text before it discarded", async () => {
  for (const text of [JSON.stringify("first"), "rt.textPart"]) {
    const drawing = text === "rt.textPart";
    const verdict = await compared(
      drawing ? 'say "${[1, 2, 3]}", hostValue\nexit' : 'say "first", hostValue\nexit',
      {
        ...(drawing
          ? {
              text: 'rt.property({ name: "random", object: { place: 0, label: null, name: null, literal: false } }, 0, [1, 2, 3])',
            }
          : {}),
        pacing: HOST_PACING,
        hostValue: "three",
        requests: true,
        warnings: ["TSV078"],
      },
    );
    assert.equal(verdict.ending, "failed");
  }
});

// The plan of `say "first", 2 s`, which every type checker admits, with the pacing callback the generator writes for
// `say "first", hostValue`: no checker needs to admit a host value at the pacing.
test("a pacing value that is the text instant or smart is no pacing word: it fails at the pacing (#5741)", async () => {
  const outcomes = [];
  for (const hostValue of ["instant", "smart"]) {
    const trace = await runOnce(
      input('say "first", 2 s\nexit', { pacing: HOST_PACING, hostValue, requests: true }),
    );
    const failure = fieldOf(trace.operations.at(-1)?.state, "failure");
    outcomes.push([hostValue, trace.ending, fieldOf(failure, "code")]);
  }
  assert.deepEqual(outcomes, [
    ["instant", "failed", "TSR050"],
    ["smart", "failed", "TSR050"],
  ]);
});

test("a reading time owned by another await is a defect: a say names its own await", async () => {
  const other = input('say "first"\nwait 1 s\nexit', {
    requests: true,
    resumeOf: (plan) =>
      testPlace(2 * plan.instructions.findIndex((step) => step.kind === "wait") + 1),
  });
  await assert.rejects(
    runOnce(other),
    /The entry at place 0 names the resume place 3, not its own await\./u,
  );
});

type DirectSnapshot = ReturnType<typeof directState>["state"]["snapshot"];

/** A library over a fresh state for `source`, `adjust` applied to it, and its first say's constant. */
function direct(source: string, adjust: (snapshot: DirectSnapshot) => void) {
  const plan = compileValidPlan(source);
  const { rt, state } = directState(plan);
  adjust(state.snapshot);
  const say = plan.instructions.findIndex((instruction) => instruction.kind === "say");
  const constant: SayConstant = {
    selective: true,
    pacing: "smart",
    resume: testPlace(2 * say + 1),
    skipPolicy: null,
    literal: true,
    text: 0,
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  };
  return { state, rt, constant };
}

test("a reading time the session has no numbers or time left for fails before the say, and changes nothing, a handle's record included", () => {
  const cases: readonly [string, (snapshot: DirectSnapshot) => void, string, RegExp][] = [
    [
      "action numbers",
      (s) => void (s.nextActionId = Number.MAX_SAFE_INTEGER),
      "TSR051",
      /action numbers/u,
    ],
    [
      "event numbers",
      (s) => void (s.nextEventSequence = Number.MAX_SAFE_INTEGER - 2),
      "TSR051",
      /event numbers/u,
    ],
    [
      "time",
      (s) => {
        s.currentSessionTimeMs = Number.MAX_SAFE_INTEGER - 10;
        s.observedSessionTimeMs = Number.MAX_SAFE_INTEGER - 10;
      },
      "TSR050",
      /./u,
    ],
  ];
  for (const [name, adjust, code, message] of cases)
    for (const handle of [false, true]) {
      const { state, rt, constant } = direct('say "first"\nexit', adjust);
      const before = JSON.stringify(state.snapshot);
      assert.throws(
        () => rt.say(handle ? { ...constant, handle: true as const } : constant, 0, () => "first"),
        (error) =>
          error instanceof RuntimeFault && error.code === code && message.test(error.message),
        name,
      );
      assert.equal(JSON.stringify(state.snapshot), before, name);
      assert.equal(state.events.length, 0, name);
    }
});

test("a requested reading time is the session's foreground action, its own await's, its request a copy", () => {
  const { state, rt, constant } = direct('say "first"\nexit', () => undefined);
  rt.say(constant, 0, () => "first");
  const action = state.snapshot.foregroundAction;
  assert.ok(action?.kind === "chatPacingGate" && Object.isFrozen(action));
  assert.deepEqual(Object.keys(action), [
    "kind",
    "actionId",
    "place",
    "createdAtMs",
    "deadlineMs",
    "skippable",
    "requestEventSequence",
  ]);
  assert.equal(action.place, constant.resume);
  assert.equal(state.snapshot.status, "waiting");
  const request = state.events.at(-1);
  assert.ok(request?.kind === "actionRequested");
  assert.deepEqual(request.action, action);
  assert.notEqual(request.action, action);
});

test("a pacing value that draws before it fails, and a zero one after a drawing text, match today's", async () => {
  const pick = '{ name: "random", object: { place: 0, label: null, name: null, literal: false } }';
  const drawn = await compared('say "first", [hostValue, hostValue].random\nexit', {
    pacing: `rt.property(${pick}, K[4], [rt.global(K[1], K[4]), rt.global(K[1], K[4])])`,
    hostValue: "three",
    requests: true,
    // The pacing comes from outside the script, so its type is checked when it runs.
    warnings: ["TSV078"],
  });
  assert.equal(drawn.ending, "failed");
  const zero = await compared('say "${[1, 2, 3]}", hostValue\nexit', {
    text: `String(rt.property(${pick}, 0, [1, 2, 3]))`,
    pacing: HOST_PACING,
    hostValue: wholeDuration(0),
    requests: false,
    warnings: ["TSV078"],
  });
  assert.equal(zero.ending, "halted");
});

test("a smart reading time counts the shown text, not its markup", async () => {
  const verdict = await compared('say "*abcdefghijklmnopqrst*"\nexit', {
    text: JSON.stringify("*abcdefghijklmnopqrst*"),
    requests: true,
  });
  assert.equal(verdict.ending, "bound");
});
