// The literals the generated families write, one per value kind, and the compilation of a family's source.

import { compileProject } from "../../src/compiler.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { VALUE_KIND_NAMES, type ValueKind } from "../../src/values/value-kinds.js";

/** A literal of each value kind that a source can write without a name or a call, or `null` where none exists. */
export const LITERALS: Readonly<Record<ValueKind, string | null>> = {
  integer: "3",
  number: "2.5",
  string: '"ab"',
  boolean: "true",
  duration: "2 s",
  calendarDuration: "1 calendar month",
  angle: "90 deg",
  // Temporal values come from calls (`toDate`), scripts and handles from names or actions.
  date: null,
  time: null,
  datetime: null,
  absoluteDateTime: null,
  script: null,
  regex: "/a+/i",
  range: "(1..3)",
  list: "[1, 2]",
  set: "set[1, 2]",
  dict: "dict{ a: 1 }",
  object: "{ a: 1 }",
  speaker: null,
  timer: null,
  media: null,
  camera: null,
  permanentButton: null,
  messageHandle: null,
  null: "null",
};

/**
 * How `say` shows each literal of `LITERALS`: on its own (`said`), and inside a collection (`nested`). Numbers, `true`
 * and `false`, `null`, durations, angles and regexes show as they do alone, text quoted, other values in a code-like
 * notation (V30 §16, Lists in text); units in full (V30 §35, Display), an angle in degrees (V30 §13).
 */
export const SHOWN: Readonly<
  Partial<Record<ValueKind, { readonly said: string; readonly nested: string }>>
> = {
  integer: { said: "3", nested: "3" },
  number: { said: "2.5", nested: "2.5" },
  string: { said: "ab", nested: '"ab"' },
  boolean: { said: "true", nested: "true" },
  duration: { said: "2 seconds", nested: "2 seconds" },
  calendarDuration: { said: "1 calendar month", nested: "1 calendar month" },
  angle: { said: "90°", nested: "90°" },
  regex: { said: "/a+/i", nested: "/a+/i" },
  range: { said: "1..3", nested: "1..3" },
  list: { said: "[1, 2]", nested: "[1, 2]" },
  set: { said: "[1, 2]", nested: "[1, 2]" },
  dict: { said: 'dict{ "a": 1 }', nested: 'dict{ "a": 1 }' },
  object: { said: "{ a: 1 }", nested: "{ a: 1 }" },
  null: { said: "null", nested: "null" },
};

export const WRITTEN = VALUE_KIND_NAMES.flatMap((kind) => {
  const literal = LITERALS[kind];
  return literal === null ? [] : [{ kind, literal }];
});

/** The plan of `source` as `main.tease`, or `null` where the compiler reports an error. */
export function compiled(
  source: string,
  options?: Parameters<typeof compileProject>[1],
): InstructionPlan | null {
  const result = compileProject([{ path: "main.tease", source }], options);
  return result.diagnostics.some((diagnostic) => diagnostic.severity === "error")
    ? null
    : result.plan!;
}
