// A stand-in for the runtime library (`rt`) that records the calls generated code makes, so emission is checked against
// the runtime entries' convention, `rt.<entry>(K, P, values…)`, before the entries exist.

import type { GeneratedProgram } from "../../src/compiler/javascript/model.js";

/** What a call returns: a fresh token, so a later call's value shows which call gave it. */
export class Token {
  public constructor(readonly call: number) {
    Object.freeze(this);
  }
}

/** `rt.EXIT`: one object, which `exit` returns. */
export const EXIT = Object.freeze({ exit: true as const });

/** Recorded form of the activation record generated code passes to `appendField`. */
export const ACTIVATION = Object.freeze({ activation: true as const });

/** A value generated code passes to an entry or returns: a literal, a token, `EXIT`, `ACTIVATION`, or an array. */
export type RecordedValue =
  | string
  | number
  | boolean
  | null
  | Token
  | typeof EXIT
  | typeof ACTIVATION
  | readonly RecordedValue[];

/** An entry's constant `K[n]`: JSON data from the module's pool, or `null`. */
export type RecordedConstant =
  | string
  | number
  | boolean
  | null
  | readonly RecordedConstant[]
  | { readonly [key: string]: RecordedConstant };

/** One call of an entry: its name, its constant, its place and its values (for `say`, what its callback returned). */
export interface RecordedCall {
  readonly entry: string;
  readonly constant: RecordedConstant;
  readonly place: number;
  readonly values: readonly RecordedValue[];
  /** What the call returned to generated code. */
  readonly result: RecordedValue;
}

type Entry = (
  constant: RecordedConstant,
  place: number,
  ...values: readonly unknown[]
) => RecordedValue;

/**
 * Runs file 0 of a generated program on a recording `rt` and returns its calls in order and what file 0 returned. `say`
 * runs its callback, as the entry does inside its stage, and returns a token; `exit` returns `EXIT`; every other entry,
 * `copy` too, returns a token. File 0's activation record is recording too: each `bindings.get(name)` is a call `get`
 * with the name as its constant and place -1, which returns a token, and each `bindings.set(name, value)` a call `set`;
 * `bindings` is what the sets left. A value outside `RecordedValue`, or a read of a name no set wrote, fails the run.
 * `script` gives the values an entry returns, in order, instead of tokens, so that a test drives each way of a branch
 * or loop: for instance `{ global: [true, false] }` makes the first two reads of a global true, then false; an entry
 * called more often than its script has values fails the run.
 */
export async function recordProgram(
  program: GeneratedProgram,
  script: Readonly<Record<string, readonly RecordedValue[]>> = {},
): Promise<{
  calls: RecordedCall[];
  returned: RecordedValue | undefined;
  bindings: ReadonlyMap<string, RecordedValue>;
}> {
  const calls: RecordedCall[] = [];
  /** How many times each scripted entry has been called. */
  const uses = new Map<string, number>();
  const bindings = new Map<string, RecordedValue>();
  const activation = {
    bindings: {
      get: (name: string): Token => {
        if (!bindings.has(name))
          throw new TypeError(`Generated code read '${name}' before setting it.`);
        const result = new Token(calls.length);
        calls.push({ entry: "get", constant: name, place: -1, values: [], result });
        return result;
      },
      set: (name: string, value: unknown): void => {
        const stored = recorded(value);
        bindings.set(name, stored);
        calls.push({ entry: "set", constant: name, place: -1, values: [stored], result: null });
      },
    },
  };
  const entry =
    (name: string): Entry =>
    (constant, place, ...values) => {
      if (!Number.isInteger(place)) throw new TypeError(`rt.${name} was called without a place.`);
      const index = calls.length;
      const scripted = Object.hasOwn(script, name) ? script[name]! : null;
      const used = uses.get(name) ?? 0;
      if (scripted !== null && used >= scripted.length)
        throw new TypeError(`rt.${name} was called more often than its script says.`);
      uses.set(name, used + 1);
      const result =
        name === "exit" ? EXIT : scripted !== null ? scripted[used]! : new Token(index);
      if (name !== "say") {
        const taken = values.map((value) => (value === activation ? ACTIVATION : recorded(value)));
        calls.push({ entry: name, constant, place, values: taken, result });
        return result;
      }
      // The call is recorded before its callback runs, so the text's calls follow it.
      calls.push({ entry: name, constant, place, values: [], result });
      const [evaluate] = values;
      if (typeof evaluate !== "function") throw new TypeError("rt.say takes a callback.");
      // EVIDENCE: generated code passes `say` its text evaluation, a function of no argument; `recorded` checks its value.
      const text = recorded((evaluate as () => RecordedValue)());
      calls[index] = { ...calls[index]!, values: [text] };
      return result;
    };
  /** `rt.copy(v)` and `rt.release(h)`, the entries without a constant and a place: recorded with `null` and -1. */
  const bare =
    (name: string) =>
    (value: unknown): RecordedValue => {
      const result = new Token(calls.length);
      calls.push({ entry: name, constant: null, place: -1, values: [recorded(value)], result });
      return result;
    };
  const slots: RecordedValue[] = [];
  const frame = { activation, place: 0, slots };
  const rt = new Proxy<
    Readonly<
      Record<
        string,
        Entry | typeof EXIT | ReturnType<typeof bare> | (() => RecordedValue[] | undefined)
      >
    >
  >(
    {},
    {
      get: (_target, name) =>
        name === "EXIT"
          ? EXIT
          : name === "copy" || name === "release"
            ? bare(name)
            : name === "load"
              ? () => slots
              : name === "save" || name === "fault"
                ? () => undefined
                : entry(String(name)),
    },
  );
  // EVIDENCE: the module's frame: `export default function program(rt)` returning its files' functions.
  const loaded = (await import(`data:text/javascript,${encodeURIComponent(program.module)}`)) as {
    default(runtime: typeof rt): {
      files: readonly ((record: typeof frame) => RecordedValue | undefined)[];
    };
  };
  const returned = loaded.default(rt).files[0]!(frame);
  return { calls, returned: returned === undefined ? undefined : recorded(returned), bindings };
}

/** `value` as a recorded value, or a `TypeError` for a value no entry takes. */
function recorded(value: unknown): RecordedValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value instanceof Token
  )
    return value;
  if (value === EXIT) return EXIT;
  if (Array.isArray(value)) return value.map(recorded);
  throw new TypeError(`Generated code passed a value no entry takes: ${String(value)}.`);
}

/** JSON data as a recorded constant, or a `TypeError` for anything else. */
export function recordedConstant(value: unknown): RecordedConstant {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  if (Array.isArray(value)) return value.map(recordedConstant);
  if (typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, recordedConstant(entry)]),
    );
  throw new TypeError(`A constant holds a value JSON has not: ${String(value)}.`);
}
