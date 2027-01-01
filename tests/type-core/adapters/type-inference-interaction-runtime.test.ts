import assert from "node:assert/strict";
import baseTest from "node:test";

import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { valueKindOf, type ValueKind } from "../../../src/values/value-kinds.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// What an ask settles to at runtime, for the shape and optionality branches of choice, form and command asks: each
// program compiles without diagnostics and is answered through the runtime's own operations, and the value `r` settles
// to is of the kind of the type the compiler gives `r` (its fact, which each test's comment names).

interface Asked {
  readonly session: GeneratedRuntimeSession;
}

/** The program compiled with no diagnostics and run until it waits on its ask. */
function asked(source: string): Asked {
  const { status, session } = firstStop(compileValidPlan(source));
  assert.equal(status, "waiting", session.view().failure?.message);
  return { session };
}

function actionId(session: GeneratedRuntimeSession): number {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction", `expected an ask, got ${action?.kind}`);
  return action.actionId;
}

/** A form field edited by `update`, as the Playroom edits it before the form is submitted. */
function edited({ session }: Asked, update: Record<string, unknown>): Asked {
  const result = session.updateInteraction({
    actionId: actionId(session),
    actionKind: "interaction",
    interactionKind: "form",
    update,
  });
  assert.equal(result.outcome.kind, "updated", JSON.stringify(result.outcome));
  return { session };
}

/** What `r` holds once the ask has settled and the script has run through its exit. */
function settled(session: GeneratedRuntimeSession): SerializableRuntimeValue {
  session.run();
  const finished = session.view();
  assert.equal(finished.status, "halted", finished.failure?.message);
  const binding = session
    .inspectState()
    .chain[0]!.bindings.find((candidate) => candidate.name === "r");
  assert.ok(binding !== undefined, "r is bound");
  return binding.value;
}

/** What `r` holds once the ask is completed with `payload`. */
function answered(
  { session }: Asked,
  interactionKind: "choice" | "form" | "image",
  payload: Record<string, unknown>,
): SerializableRuntimeValue {
  const result = session.completeAction({
    actionId: actionId(session),
    actionKind: "interaction",
    interactionKind,
    payload,
  });
  assert.equal(result.outcome.kind, "completed", JSON.stringify(result.outcome));
  return settled(session);
}

/** What `r` holds once the form's time limit of 5 s is reached, which settles the ask by itself. */
function timedOut({ session }: Asked): SerializableRuntimeValue {
  const observed = session.observeTime(5_000);
  const completed = observed.events.find((event) => event.kind === "actionCompleted");
  assert.ok(
    completed?.kind === "actionCompleted" && completed.settlement.actionKind === "interaction",
  );
  assert.equal(completed.settlement.settlementKind, "timedOut");
  return settled(session);
}

/** The kind of each property of an object, or of each entry of a dict, by its name. */
function partKinds(value: SerializableRuntimeValue): Record<string, ValueKind> {
  assert.ok(
    typeof value === "object" &&
      value !== null &&
      (value.kind === "object" || value.kind === "dict"),
  );
  return Object.fromEntries(
    value.kind === "object"
      ? value.properties.map((property) => [property.name, valueKindOf(property.value)])
      : value.entries.map((entry) => [entry.key, valueKindOf(entry.value)]),
  );
}

test("a labelled choice settles to its label", () => {
  // fact `string{"one"}`.
  const r = answered(asked('let r = askChoice one: ["a"]\nexit'), "choice", {
    kind: "selectedOption",
    optionIndex: 0,
  });
  assert.equal(valueKindOf(r), "string");
  assert.equal(r, "one");
});

test("a choice object settles to its value, written as an option or as an element of a written list", () => {
  // fact `integer{1}`, for the object as a written element and as an option.
  for (const options of ['{ text: "A", value: 1 }, 2', '[{ text: "A", value: 1 }]']) {
    const r = answered(asked(`let r = askChoice ${options}\nexit`), "choice", {
      kind: "selectedOption",
      optionIndex: 0,
    });
    assert.equal(valueKindOf(r), "integer", options);
    assert.equal(r, 1, options);
  }
});

test("a cycle field settles to the option it shows", () => {
  // fact `{"n":string}`.
  const form = asked('let r = askForm("Q", fields: { n: { options: ["a", "b"] } })\nexit');
  const r = answered(edited(form, { kind: "select", fieldId: "n", optionIndex: 1 }), "form", {
    kind: "submit",
  });
  assert.equal(valueKindOf(r), "object");
  assert.deepEqual(partKinds(r), { n: "string" });
});

test("a form of a written dict of fields settles to a dict", () => {
  // fact `dict<integer>`.
  const r = answered(asked('let r = askForm("Q", fields: dict { "n": 1 })\nexit'), "form", {
    kind: "submit",
  });
  assert.equal(valueKindOf(r), "dict");
  assert.deepEqual(partKinds(r), { n: "integer" });
});

test("a form whose fields are a computed object settles to an object", () => {
  // fact `{"n":integer}`.
  const r = answered(asked('let f = { n: 1 }\nlet r = askForm("Q", fields: f)\nexit'), "form", {
    kind: "submit",
  });
  assert.equal(valueKindOf(r), "object");
  assert.deepEqual(partKinds(r), { n: "integer" });
});

test("a computed descriptor with type: answers the generic kind, which the answer narrows to the kind typed", () => {
  // fact `{"n":(absoluteDateTime|angle|boolean|calendarDuration|date|datetime|
  // duration|null|number|string|time)}`; the generic union holds `number`, the family of `integer`.
  let form = asked('let d = { type: "integer" }\nlet r = askForm("Q", fields: { n: d })\nexit');
  for (const update of [
    { kind: "edit", fieldId: "n" },
    { kind: "draft", fieldId: "n", text: "7" },
    { kind: "commit", fieldId: "n" },
  ])
    form = edited(form, update);
  const r = answered(form, "form", { kind: "submit" });
  assert.equal(valueKindOf(r), "object");
  assert.deepEqual(partKinds(r), { n: "integer" });
});

test("a cancelled form settles to null", () => {
  // fact `(null|{"n":integer})`.
  const form = asked('let r = askForm("Q", fields: { n: 1 }, cancel: "Back")\nexit');
  assert.equal(valueKindOf(answered(form, "form", { kind: "cancel" })), "null");
});

test('a timed-out form settles to null with onTimeout: "cancel", and to its object with "submit"', () => {
  // fact `(null|{"n":integer})`.
  const cancelled = timedOut(
    asked('let r = askForm("Q", fields: { n: 1 }, timeout: 5 s, onTimeout: "cancel")\nexit'),
  );
  assert.equal(valueKindOf(cancelled), "null");
  // fact `{"n":integer}`.
  const submitted = timedOut(
    asked('let r = askForm("Q", fields: { n: 1 }, timeout: 5 s, onTimeout: "submit")\nexit'),
  );
  assert.equal(valueKindOf(submitted), "object");
  assert.deepEqual(partKinds(submitted), { n: "integer" });
});

test("askChoices settles to a list of its buttons' values, which may be empty", () => {
  // fact `list<integer>`.
  for (const [prefill, kinds] of [
    ["[2]", ["integer"]],
    ["[]", []],
  ] as const) {
    const value = answered(asked(`let r = askChoices 1, 2, prefill: ${prefill}\nexit`), "form", {
      kind: "submit",
    });
    assert.ok(typeof value === "object" && value !== null && value.kind === "list");
    assert.deepEqual(value.items.map(valueKindOf), kinds);
  }
});
