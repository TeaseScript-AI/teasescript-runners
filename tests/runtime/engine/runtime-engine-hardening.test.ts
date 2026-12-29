import assert from "node:assert/strict";
import baseTest from "node:test";

import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type {
  RuntimeBuiltinFunction,
  RuntimeCapabilityCall,
} from "../../../src/runtime/values/builtin-calls.js";
import { createXorShift32State } from "../../../src/runtime/random/random.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The host's builtin record at a session of generated code. Frozen arguments, a host function's failures and the
// record read once at the start: `tests/runtime/entries/host-calls.test.ts`.

test("requires explicit own registration for an inherited builtin name", () => {
  const compiled = compile("let output = valueOf()\nexit", ["valueOf"]);
  const missing = firstStop(compiled, {}, undefined, {});
  assert.equal(missing.status, "failed");
  assert.equal(missing.session.view().failure?.code, "TSR011");

  let calls = 0;
  const valueOf: RuntimeBuiltinFunction = () => {
    calls += 1;
    return "registered";
  };
  const injected = firstStop(compiled, {}, undefined, { valueOf });
  assert.equal(injected.status, "halted");
  assert.equal(calls, 1);
});

test("keeps core builtin precedence over injected names", () => {
  let injectedCalls = 0;
  const { status, events } = firstStop(
    compile('say "${random()}"\nexit', []),
    { seed: 5 },
    undefined,
    {
      random: () => {
        injectedCalls += 1;
        return 0.75;
      },
    },
  );
  assert.equal(status, "halted");
  assert.equal(injectedCalls, 0);
  const [said] = saidTexts(events);
  assert.ok(Number(said) >= 0 && Number(said) < 1 && Number(said) !== 0.75, said);
});

test("host values cannot carry handles or speaker references, which only the runtime creates", () => {
  const identities: readonly SerializableRuntimeValue[] = [
    { kind: "timerHandle", timerId: 1 },
    { kind: "mediaHandle", mediaId: 1 },
    { kind: "messageHandle", messageId: 1 },
    {
      kind: "list",
      items: [
        {
          kind: "object",
          properties: [
            { name: "who", value: { kind: "speakerReference", speakerId: 1, identifier: "anna" } },
          ],
        },
      ],
    },
  ];
  for (const value of identities) {
    const { status, failure } = playValid("let value = host()\nexit", {
      builtins: { host: () => value },
    });
    assert.equal(status, "failed");
    assert.equal(failure?.code, "TSR013");
    assert.match(
      failure?.message ?? "",
      /^The built-in function 'host' returned a value that contains an? [a-z ]+\. Only the engine creates [a-z ]+s, so a built-in cannot return one\. This is a fault in the Playroom, not in the script\. Report it with a debug export\.$/u,
    );
    assert.throws(
      () => playValid("exit", { globals: { given: value } }),
      /only the runtime creates/,
    );
  }
});

test("exposes prototype-sensitive named arguments as own immutable keys", () => {
  const names = ["__proto__", "constructor", "prototype"] as const;
  let captured: RuntimeCapabilityCall["named"] | null = null;
  const capture: RuntimeBuiltinFunction = (call) => {
    captured = call.named;
    return null;
  };
  assert.equal(
    firstStop(
      compile("let output = capture(__proto__: 1, constructor: 2, prototype: 3)\nexit", [
        "capture",
      ]),
      {},
      undefined,
      { capture },
    ).status,
    "halted",
  );
  assert.notEqual(captured, null);
  const named = captured!;
  assert.equal(Object.getPrototypeOf(named), null);
  assert.deepEqual(Object.keys(named), names);
  assert.equal(named.__proto__, 1);
  assert.equal(named.constructor, 2);
  assert.equal(named.prototype, 3);
  assert.equal(Object.isFrozen(named), true);
  assert.equal(Reflect.defineProperty(named, "extra", { value: 4 }), false);
});

test("refuses a plan that names a prototype-sensitive argument twice before it runs", () => {
  const compiled = namedBuiltinPlan(["__proto__", "__proto__"]);
  assert.deepEqual(
    validateInstructionPlan(compiled).errors.map(({ path, message }) => [path, message]),
    [["$.instructions[0].value.arguments[1].name", "A call names each named argument once."]],
  );
});

test("a host function may play another session, which leaves the calling session's state its own", () => {
  const inner = compile(
    ["let value = randomInteger(1..=1)", "say value, instant", "exit"].join("\n"),
    [],
  );
  const innerEvents: string[][] = [];
  const nested: RuntimeBuiltinFunction = () => {
    const played = firstStop(inner, { seed: 0x2468_ace1 });
    assert.equal(played.status, "halted");
    innerEvents.push(played.events.map((event) => event.kind));
    const output = played.events.find((event) => event.kind === "say");
    assert.notEqual(output, undefined);
    return Number(output!.text);
  };
  // The host function's answers come from outside the script, so `+` checks them when it runs.
  const outer = compile("say nested() + nested(), instant\nexit", ["nested"], ["TSV043", "TSV043"]);
  const { status, events, session } = firstStop(outer, { seed: 0x1357_9bdf }, undefined, {
    nested,
  });
  assert.equal(status, "halted");
  assert.deepEqual(session.inspectState().state.rng, createXorShift32State(0x1357_9bdf));
  assert.deepEqual(innerEvents, [
    ["say", "exit"],
    ["say", "exit"],
  ]);
  assert.deepEqual(
    events.map((event) =>
      event.kind === "say"
        ? [event.kind, event.sequence, event.text]
        : [event.kind, event.sequence],
    ),
    [
      ["say", 1, "2"],
      ["exit", 2],
    ],
  );
});

function namedBuiltinPlan(names: readonly string[]): InstructionPlan {
  const argumentsSource = names.map((_, index) => `argument${index}: ${index + 1}`).join(", ");
  const compiled = compile(`let output = capture(${argumentsSource})\nexit`, ["capture"]);
  // EVIDENCE: fixture: clone a compiler-produced plan before deliberately changing its named arguments.
  const plan = JSON.parse(JSON.stringify(compiled)) as InstructionPlan;
  const call = bindingCall(plan);
  assert.equal(call.arguments.length, names.length);
  call.arguments.forEach((argument, index) => {
    assert.equal(argument.kind, "named");
    if (argument.kind !== "named") throw new Error("Expected a named argument.");
    // EVIDENCE: fixture: expose the guarded named argument's readonly name for invalid-name validation.
    (argument as { name: string }).name = names[index]!;
  });
  return plan;
}

function bindingCall(
  plan: InstructionPlan,
): Extract<InstructionPlan["instructions"][number], { kind: "declareBinding" }>["value"] & {
  kind: "call";
} {
  const instruction = plan.instructions[0];
  assert.equal(instruction?.kind, "declareBinding");
  if (instruction?.kind !== "declareBinding") throw new Error("Expected a binding declaration.");
  assert.equal(instruction.value.kind, "call");
  if (instruction.value.kind !== "call") throw new Error("Expected a builtin call.");
  return instruction.value;
}

function compile(
  source: string,
  builtins: readonly string[],
  warnings: readonly string[] = [],
): InstructionPlan {
  return compileValidPlan(source, { builtins }, warnings);
}
