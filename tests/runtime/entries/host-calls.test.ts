import assert from "node:assert/strict";
import type {
  RuntimeBuiltinFunction,
  RuntimeCapabilityCall,
} from "../../../src/runtime/values/builtin-calls.js";
import { SerializableValueError } from "../../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import {
  ending,
  first,
  host,
  moduleText,
  ownEnding,
  playCompiled,
  playModule,
  program,
  runModule,
  say,
} from "./hand-written.js";

// `rt.host` and `rt.unset` in generated code written by hand, each play checked against its expected row (recorded once
// from the interpreter), its own ending named, so a row is the case it means.

const test = expectedTest(import.meta.url);

const OPTIONS = { globals: ["hostValue"], builtins: ["hostThing"] };

/** How `compared` calls `hostThing`, each as the source writes it. */
interface CallShape {
  /** `scale: 2` after `hostValue`. */
  readonly named?: boolean;
  /** `hostValue.add(2)` after `hostValue`, which changes it after it is evaluated. */
  readonly changing?: boolean;
  /** The value of a configured global also named `hostThing`. */
  readonly bound?: SerializableRuntimeValue;
  /** Two such `say`s. */
  readonly twice?: boolean;
  /** The warnings its compile gives. */
  readonly warnings?: readonly string[];
}

/**
 * `say hostThing(hostValue…), instant` (twice when `shape.twice`) and `exit`, played with the host's functions as
 * `given` makes them for each session (none when `undefined`): the play's ending, its own, and the call records each
 * session's `hostThing` received, the checked play's last (a record run adds its own two sessions before it).
 */
async function compared(
  given: (() => RuntimeBuiltinFunction) | undefined,
  hostValue: SerializableRuntimeValue = 4,
  shape: CallShape = {},
): Promise<{
  readonly verdict: string;
  readonly own: string;
  readonly calls: RuntimeCapabilityCall[][];
}> {
  const call = `hostThing(hostValue${shape.named === true ? ", scale: 2" : ""}${shape.changing === true ? ", hostValue.add(2)" : ""})`;
  const line = `say ${call}, instant\n`;
  const source = `${shape.twice === true ? line + line : line}exit`;
  const bound = shape.bound !== undefined;
  const { plan, table } = program(
    source,
    { ...OPTIONS, globals: bound ? ["hostValue", "hostThing"] : ["hostValue"] },
    shape.warnings,
  );
  const says = plan.instructions.flatMap((instruction, index) =>
    instruction.kind === "say" ? [{ index, instruction }] : [],
  );
  const constants: unknown[] = [{ name: "hostValue" }];
  const statements = says.map(({ index, instruction }, n) => {
    const expression = instruction.value;
    assert.ok(expression.kind === "call" && expression.callee.kind === "identifier");
    const values = expression.arguments.map((argument, position) => {
      const read = `rt.global(K[0], ${table.place(index, argument.value.span)})`;
      if (argument.kind === "named") return "2";
      // The interpreter copied an argument when it was evaluated, so one a later argument changes is passed as a copy.
      if (shape.changing === true)
        return position === 0 ? `rt.copy(${read})` : `(${read}.push(2), null)`;
      return read;
    });
    constants.push({
      name: "hostThing",
      names: expression.arguments.map((argument) =>
        argument.kind === "named" ? argument.name : null,
      ),
      callee: table.place(index, expression.callee.span),
    });
    const shown = say(
      plan,
      table,
      n,
      `rt.host(K[${constants.length - 1}], ${table.place(index, expression.span)}, [${values.join(", ")}])`,
      constants.length,
    );
    constants.push(shown.constant);
    return shown.code;
  });
  const exit = `return rt.exit(null, ${table.place(first(plan, "exit").index)});`;
  const calls: RuntimeCapabilityCall[][] = [];
  const builtins = (): Record<string, RuntimeBuiltinFunction> => {
    if (given === undefined) return {};
    const received: RuntimeCapabilityCall[] = [];
    calls.push(received);
    const fn = given();
    const record: Record<string, RuntimeBuiltinFunction> = {
      hostThing: (call) => {
        received.push(call);
        return fn.call(record, call);
      },
    };
    return record;
  };
  const fresh = {
    ...host(hostValue),
    ...(bound ? { globals: { hostValue, hostThing: shape.bound } } : {}),
  };
  const trace = await playModule(
    plan,
    table,
    moduleText([...statements, exit].join(" "), constants),
    fresh,
    builtins,
  );
  return { verdict: ending(trace), own: ownEnding(trace), calls };
}

const halted = (result: { verdict: string; own: string }) =>
  assert.deepEqual(
    { verdict: result.verdict, own: result.own },
    { verdict: "halted", own: "halted" },
  );

const failed = (result: { verdict: string; own: string }, code: RegExp) => {
  assert.equal(result.verdict, "failed");
  assert.match(result.own, code);
};

test("a host function is called with one frozen record of the arguments, as today's", async () => {
  const result = await compared(
    () =>
      ({ positional, named }) =>
        JSON.stringify([positional, named]),
    { kind: "list", items: [1, "two"] },
    { named: true },
  );
  halted(result);
  // Each session's function received one call, the same record; the checked play's is frozen, its arguments as written.
  const received = result.calls.map((each) => {
    assert.equal(each.length, 1);
    return each[0]!;
  });
  const generated = received.at(-1);
  assert.ok(generated !== undefined);
  assert.ok(Object.isFrozen(generated) && Object.isFrozen(generated.positional));
  assert.ok(Object.isFrozen(generated.named));
  assert.deepEqual(generated.positional, [{ kind: "list", items: [1, "two"] }]);
  for (const other of received) assert.deepEqual(other, generated);
});

// Host functions that break their contract, which both engines refuse.
const returnsUndefined: RuntimeBuiltinFunction = () => {
  // EVIDENCE: fixture: `undefined`, which no script value is.
  return undefined as never;
};
const returnsCycle: RuntimeBuiltinFunction = () => {
  const cyclic: { kind: "list"; items: unknown[] } = { kind: "list", items: [] };
  cyclic.items.push(cyclic);
  // EVIDENCE: fixture: a list that holds itself, which no script value is.
  return cyclic as never;
};
const returnsMalformedSpeaker: RuntimeBuiltinFunction = () => {
  // EVIDENCE: fixture: a speaker reference with a string ID and no identifier, which no script value is.
  return { kind: "speakerReference", speakerId: "narrator" } as never;
};
const returnsSpeaker: RuntimeBuiltinFunction = () => {
  // EVIDENCE: fixture: a well-formed speaker reference, a script value only the engine creates.
  return { kind: "speakerReference", speakerId: 0, identifier: "narrator" } as never;
};

test("what a host function returns that a script cannot hold fails as today's", async () => {
  failed(await compared(() => returnsUndefined), /^TSR013 /u);
  failed(await compared(() => returnsCycle), /^TSR013 .*cyclic/u);
  // A cycle the function's own work meets, such as a value it copies, is TSR031.
  failed(
    await compared(() => () => {
      throw new SerializableValueError("cyclic", "A value contains itself.");
    }),
    /^TSR031 .*contains itself/u,
  );
  failed(await compared(() => returnsMalformedSpeaker), /^TSR013 .*speaker reference/u);
  failed(
    await compared(() => returnsSpeaker),
    /^TSR013 .*contains a speaker\. Only the engine creates speakers/u,
  );
});

test("a host function's own failure is TSR012 with its message, as today's", async () => {
  const thrown = await compared(() => () => {
    throw new Error("the device is offline");
  });
  failed(thrown, /^TSR012 The built-in function 'hostThing' failed: the device is offline\. /u);
  failed(
    await compared(() => () => {
      throw "plain";
    }),
    /^TSR012 .*failed: plain\. /u,
  );
  // A host function's failure with a runtime code is still its own failure, unlike a core built-in's.
  failed(
    await compared(() => (call) => {
      throw new RuntimeFault("TSR040", "The range is empty.", call.span);
    }),
    /^TSR012 .*failed: The range is empty\. /u,
  );
});

test("an argument a later one changes reaches the function as it was evaluated, as today's", async () => {
  const result = await compared(
    () =>
      ({ positional }) =>
        JSON.stringify(positional),
    { kind: "list", items: [1] },
    // (the add on the outside value warns, checked when the script runs: V30 §13)
    { changing: true, warnings: ["TSV043"] },
  );
  halted(result);
  assert.deepEqual(result.calls.at(-1)![0]!.positional, [{ kind: "list", items: [1] }, null]);
});

test("the host's functions are read once when the session starts, as today's session reads them", async () => {
  // The function takes itself out of the record it was given in; the session keeps what it read.
  const leaving = (): RuntimeBuiltinFunction =>
    function (this: Record<string, RuntimeBuiltinFunction>) {
      delete this.hostThing;
      return 1;
    };
  assert.equal((await compared(leaving, 4, { twice: true })).verdict, "halted");
});

test("a host function the host does not give is TSR011 at its name, as today's", async () => {
  failed(await compared(undefined), /^TSR011 'hostThing' is not a function the Playroom provides/u);
  // A configured global of the same name, which the compiler accepts, is named by its value.
  failed(await compared(undefined, 4, { bound: 7 }), /^TSR011 'hostThing' is 7, not a function/u);
});

test("a core built-in or escapeMarkup called as a host function is a defect of the caller", async () => {
  const { plan, table } = program("exit", OPTIONS);
  const place = table.place(first(plan, "exit").index);
  for (const name of ["round", "escapeMarkup"])
    await assert.rejects(
      runModule(
        plan,
        table,
        moduleText(`rt.host(K[0], ${place}, [1]);`, [{ name, names: [null], callee: place }]),
        host(),
      ),
      { message: `'${name}' is no host function.` },
    );
});

/**
 * `source`, where the top-level variable `later` is read or set in `show` before its `let` runs: the compiler's output,
 * since `show` is a callee the production session runs as a region of its own, which must call `rt.unset`, or for a
 * store `rt.unsetStore`. The play's ending and its own.
 */
async function unsetCompared(
  source: string,
  store = false,
): Promise<{ verdict: string; own: string }> {
  const { plan } = program(source, OPTIONS);
  const trace = await playCompiled(plan, [store ? "unsetStore" : "unset", "call"], host());
  return { verdict: ending(trace), own: ownEnding(trace) };
}

test("a top-level variable read or set before its let fails as today's", async () => {
  const read = await unsetCompared(
    "function show {\n  say later, instant\n}\nshow()\nlet later = 1\nexit",
  );
  failed(read, /^TSR070 'later' has no value yet: its 'let later' has not run\. /u);
  const assigned = await unsetCompared(
    "function show {\n  later = 2\n}\nshow()\nlet later = 1\nexit",
    true,
  );
  failed(assigned, /^TSR070 /u);
});
