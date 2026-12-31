import assert from "node:assert/strict";
import baseTest from "node:test";

import { argumentShapeProblem } from "../../../src/argument-rules.js";
import {
  HANDLE_KINDS,
  HANDLE_MEMBERS,
  handleMemberMessage,
  handleMethod,
  handleProperty,
  type HandleContract,
  type HandleKind,
  type HandleProperty,
  type HandleValueType,
} from "../../../src/handle-members.js";
import { compileSource } from "../../../src/compiler.js";
import { describeShownValue, shownChoice } from "../../../src/runtime/values/value-types.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Each kind of handle has one contract (`HANDLE_MEMBERS`), which the compiler and the runtime both read: every member
// works alike in both, and a problem with a member has the kind's code and one text, also where only the runtime sees it.

const HANDLES: Readonly<Record<HandleKind, string>> = {
  timer: 'let h = timer async 10 s "Clock"',
  media: 'let h = playAudio async "a.mp3"',
  camera: "let h = showCamera",
  messageHandle: 'let h = say("Hi", instant)',
  permanentButton: 'let h = showPermanentButton "B" { }',
};

/** A function that hands its value back, so that a member is reached through a call's result. */
const PICK = "function pick(value) {\n    return value\n}\n";

const SAMPLES: Readonly<Record<HandleValueType, readonly (string | number)[]>> = {
  duration: [],
  string: ["visible", "mystery", "window", "stage", "Hello"],
  number: [0.5, 1],
};

function valueOf(type: HandleValueType, property: HandleProperty): string {
  if (type === "duration") return "3 s";
  const domain = property.assign?.domain;
  const sample = SAMPLES[type].find((value) => domain?.accepts(value) ?? true)!;
  return typeof sample === "string" ? JSON.stringify(sample) : String(sample);
}

function typeName(type: HandleValueType, nullable: boolean): string {
  return `${type}${nullable ? "?" : ""}`;
}

function diagnostics(source: string): (readonly [string, string, string])[] {
  return compileSource(`${source}\nexit`).diagnostics.map(({ code, message, span }) => [
    code,
    message,
    source.slice(span.start.offset, span.end.offset),
  ]);
}

/**
 * The state after running `source`, which compiles with no diagnostic but `warnings`, while the Playroom loads any media
 * it plays.
 */
function finalState(source: string, warnings: readonly string[] = []) {
  const { session } = playValid(`${source}\nexit`, { warnings });
  for (let step = 0; step < 10; step += 1) {
    const { state } = session.inspectState();
    const unloaded = state.backgroundActions.find(
      (action) => action.kind === "media" && !action.media.loaded,
    );
    if (state.status !== "waiting" || unloaded?.kind !== "media") break;
    session.reportMediaLoad(unloaded.media.mediaId, { kind: "loaded", durationMs: 10_000 });
    session.run();
  }
  return session.view();
}

function failure(
  source: string,
  warnings: readonly string[] = [],
): readonly [string, string] | null {
  const fault = finalState(source, warnings).failure;
  return fault === null ? null : [fault.code, fault.message];
}

/** The failure of `use` on `x` in a helper that an object with `property` reaches first, so that the compiler warns. */
function failureBesideObject(kind: HandleKind, property: string, use: string) {
  const helper = `function go(x) {\n    ${use}\n}`;
  return failure(`${helper}\n${HANDLES[kind]}\ngo({ ${property} })\ngo(h)`, ["TSV043"]);
}

function contract(kind: HandleKind): HandleContract {
  return HANDLE_MEMBERS[kind];
}

test("every property of a handle reads a value of its type and takes one where it can be assigned", () => {
  for (const kind of HANDLE_KINDS)
    for (const [name, property] of Object.entries(contract(kind).properties)) {
      const read = typeName(property.type, property.nullable === true);
      // The compiler gives a read its type, and the runtime a value of that type where the compiler cannot know it.
      const reads = `${PICK}${HANDLES[kind]}\nlet known: ${read} = h.${name}\nlet seen: ${read} = pick(h).${name}`;
      assert.equal(finalState(reads).status, "halted", `${kind}.${name}`);
      if (property.assign === undefined) continue;
      const value = valueOf(property.assign.type, property);
      for (const receiver of ["h", "pick(h)"]) {
        const assigns = `${PICK}${HANDLES[kind]}\n${receiver}.${name} = ${value}`;
        assert.equal(finalState(assigns).status, "halted", `${kind}: ${receiver}.${name}`);
      }
    }
});

test("every method of a handle takes no arguments and gives null", () => {
  for (const kind of HANDLE_KINDS)
    for (const [name, method] of Object.entries(contract(kind).methods)) {
      const calls = `${PICK}${HANDLES[kind]}\nlet known = h.${name}()\nlet seen: null = pick(h).${name}()`;
      assert.equal(finalState(calls).status, "halted", `${kind}.${name}`);
      const problem = argumentShapeProblem(name, method.shape, 1, [])!;
      assert.deepEqual(
        diagnostics(`${HANDLES[kind]}\nh.${name}(1)`),
        [[contract(kind).code, problem.message, name]],
        `${kind}.${name}(1)`,
      );
    }
});

test("a property that a handle does not have or cannot assign fails with one text when compiled and when run", () => {
  for (const kind of HANDLE_KINDS) {
    const { code, properties } = contract(kind);
    const read = handleMemberMessage(kind, "missing", "read");
    assert.deepEqual(diagnostics(`${HANDLES[kind]}\nsay h.missing`), [[code, read, "h.missing"]]);
    assert.deepEqual(failureBesideObject(kind, "missing: 1", "let seen = x.missing"), [
      "TSR017",
      read,
    ]);
    // A property that cannot be assigned, and one that it does not have.
    const fixed = Object.entries(properties).flatMap(([name, property]) =>
      property.assign === undefined ? [[name, valueOf(property.type, property)]] : [],
    );
    for (const [name, value] of [...fixed, ["missing", "1"]]) {
      const assign = handleMemberMessage(kind, name!, "assign");
      assert.deepEqual(diagnostics(`${HANDLES[kind]}\nh.${name} = ${value}`), [
        [code, assign, `h.${name}`],
      ]);
      // A kind without any property to assign fails before it is asked for one.
      if (fixed.length < Object.keys(properties).length)
        assert.deepEqual(failureBesideObject(kind, `${name}: ${value}`, `x.${name} = ${value}`), [
          code,
          assign,
        ]);
    }
  }
});

test("a method that a handle does not have fails with one text when compiled and when run", () => {
  for (const kind of HANDLE_KINDS) {
    const { code } = contract(kind);
    // Where the compiler does not know the receiver, a method that no value has is an error of its own, so the runtime
    // is asked for a method of another kind of handle, and for a list's, also where the receiver is checked before an
    // argument that waits.
    const other = HANDLE_KINDS.flatMap((handle) => Object.keys(contract(handle).methods)).find(
      (name) => handleMethod(kind, name) === undefined,
    )!;
    for (const [name, args] of [
      ["missing", "()"],
      [other, "()"],
      ["contains", "(1)"],
    ] as const) {
      const call = handleMemberMessage(kind, name, "call");
      assert.deepEqual(diagnostics(`${HANDLES[kind]}\nh.${name}${args}`), [
        [code, call, `h.${name}${args}`],
      ]);
      if (name !== "missing")
        assert.deepEqual(failure(`${PICK}${HANDLES[kind]}\npick(h).${name}${args}`), [
          "TSR016",
          call,
        ]);
    }
    assert.deepEqual(failure(`${PICK}${HANDLES[kind]}\npick(h).contains(say("x", 1 s))`), [
      "TSR016",
      handleMemberMessage(kind, "contains", "call"),
    ]);
  }
});

test("a value outside a property's domain fails with the domain's text when compiled and when run", () => {
  let domains = 0;
  for (const kind of HANDLE_KINDS)
    for (const name of Object.keys(contract(kind).properties)) {
      const domain = handleProperty(kind, name)!.assign?.domain;
      if (domain === undefined) continue;
      domains += 1;
      const value = domain.known === "text" ? "big" : 2;
      assert.equal(domain.accepts(value), false);
      const message = domain.message(
        domain.shows === "choice" ? shownChoice(value) : describeShownValue(value),
      );
      const written = JSON.stringify(value);
      assert.deepEqual(diagnostics(`${HANDLES[kind]}\nh.${name} = ${written}`), [
        [contract(kind).code, message, written],
      ]);
      // (a drawn value, whose type the compiler knows and not what it is: V30 §13 checks it when the script runs)
      assert.deepEqual(failure(`${HANDLES[kind]}\nh.${name} = [${written}].random()`), [
        contract(kind).code,
        message,
      ]);
    }
  assert.ok(domains > 0);
});

test("every handle with a method of one name takes the same arguments", () => {
  // Timers and media share pause(), resume(), and stop(), and messages and permanent buttons remove(), so a receiver
  // whose type the compiler does not know is checked against any of them.
  for (const kind of HANDLE_KINDS)
    for (const name of Object.keys(contract(kind).methods))
      for (const other of HANDLE_KINDS) {
        const method = handleMethod(other, name);
        if (method !== undefined) assert.deepEqual(method.shape, handleMethod(kind, name)!.shape);
      }
});
