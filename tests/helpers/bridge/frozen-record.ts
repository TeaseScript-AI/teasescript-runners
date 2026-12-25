import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { isRecord } from "../../../player/engine-bridge/argument-checks.js";
import type { ProjectedGroup } from "./generated-variables.js";

/*
 * The bridge tests and the recorder's certification share these readers for the interpreter's steps and the
 * Variables answers. Certification also checks the staged files' bytes, layout and provenance.
 */

/** The revision shared by the bridge records and the Variables rows. */
const RECORD_FORMAT = 2;

/** A value of the record, as JSON with marks for what JSON lacks gives it back. */
export type Recorded =
  | null
  | undefined
  | boolean
  | number
  | string
  | readonly Recorded[]
  | ReadonlyMap<Recorded, Recorded>
  | ReadonlySet<Recorded>
  | { readonly [key: string]: Recorded };

/** One step of a case: its label and its value. */
export type RecordedStep = { readonly label: string; readonly value: Recorded };

export const sharedRecords: ReadonlyMap<string, string> = new Map([
  ["ask-play/worker", "ask-play/in-process"],
  ["block-write-settled/worker", "block-write-settled/in-process"],
  ["buttons/button-press/worker/kept-2", "buttons/button-press/in-process/kept-2"],
  ["in-functions/worker/call-file", "in-functions/in-process/call-file"],
  ["in-functions/worker/callee-waits", "in-functions/in-process/callee-waits"],
  ["in-functions/worker/exit-callee", "in-functions/in-process/exit-callee"],
  ["in-functions/worker/fault-nested", "in-functions/in-process/fault-nested"],
  ["kept-restored/worker", "kept-restored/in-process"],
  ["timer-block-bridge/worker/calls-off", "timer-block-bridge/in-process/calls-off"],
  ["timer-block-bridge/worker/calls-on", "timer-block-bridge/in-process/calls-on"],
]);

export const recordFile = (folder: string, key: string) =>
  `${folder}/${key.replaceAll("/", "--")}.json`;

/**
 * `value` with its marks read back: `{ "$": "Map", entries }`, `{ "$": "Set", values }`, `undefined`, `-0`, `NaN`, the
 * infinities, and `{ "$": "record", value }` for a record owning a `$` key. A Map's keys and a Set's members are
 * decoded as any value; an unknown mark fails.
 */
function unmarked(value: unknown, at: string): Recorded {
  if (Array.isArray(value)) return value.map((each, index) => unmarked(each, `${at}[${index}]`));
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  )
    return value;
  assert.ok(isRecord(value), `${at}: a JSON value`);
  const plain = (from: unknown) => {
    assert.ok(isRecord(from), `${at}: a record`);
    return Object.fromEntries(
      Object.entries(from).map(([key, each]) => [key, unmarked(each, `${at}.${key}`)]),
    );
  };
  const list = (from: unknown, what: string) => {
    assert.ok(Array.isArray(from), `${at}: ${what}`);
    return from;
  };
  if (!Object.hasOwn(value, "$")) return plain(value);
  switch (value.$) {
    case "undefined":
      return undefined;
    case "-0":
      return -0;
    case "NaN":
      return NaN;
    case "Infinity":
      return Infinity;
    case "-Infinity":
      return -Infinity;
    case "Map":
      return new Map(
        list(value.entries, "a Map's entries").map((entry: unknown, index: number) => {
          const [key, each] = list(entry, "a Map's entry");
          return [unmarked(key, `${at}<${index}>`), unmarked(each, `${at}<${index}>`)];
        }),
      );
    case "Set":
      return new Set(
        list(value.values, "a Set's values").map((each: unknown, index: number) =>
          unmarked(each, `${at}{${index}}`),
        ),
      );
    case "record":
      return plain(value.value);
    default:
      assert.fail(`${at}: an unknown mark ${JSON.stringify(value.$)}`);
  }
}

function named<T>(at: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    assert.fail(`${at}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The file for logical case `key`, shared or not, omits the store fields in `omitted`. */
export function recordOf(
  folder: string,
  key: string,
  omitted: readonly string[],
): readonly RecordedStep[] {
  const physical = sharedRecords.get(key) ?? key;
  const text = named(key, () => readFileSync(recordFile(folder, physical), "utf8"));
  let record: unknown;
  try {
    record = JSON.parse(text);
  } catch (error) {
    assert.fail(`${key}: ${error instanceof Error ? error.message : String(error)}`);
  }
  assert.ok(isRecord(record), `${key}: a record`);
  assert.deepEqual(
    [record.format, record.case, record.omitted],
    [RECORD_FORMAT, physical, [...omitted]],
    `${key}: the record's revision, case and omitted fields`,
  );
  const { steps } = record;
  assert.ok(Array.isArray(steps) && steps.length > 0, `${key}: its steps`);
  const kept = /\/kept-(\d+)$/.exec(physical);
  let opening: readonly RecordedStep[] = [];
  if (kept) {
    const plain = physical.slice(0, kept.index) + "/plain";
    assert.equal(record.opening, plain, `${key}: opening record`);
    const count = 1 + Number(kept[1]);
    opening = recordOf(folder, plain, omitted).slice(0, count);
    assert.equal(opening.length, count, `${key}: incomplete opening`);
  } else assert.ok(!Object.hasOwn(record, "opening"), `${key}: unexpected opening`);
  let callsOff: readonly RecordedStep[] | undefined;
  const own = steps.map((step: unknown, index: number) => {
    assert.ok(isRecord(step) && typeof step.label === "string", `${key}: step ${index}, a label`);
    const at = `${key} ${step.label}`;
    if (Object.hasOwn(step, "from")) {
      const off = physical.replace(/\/calls-on$/, "/calls-off");
      assert.ok(
        off !== physical &&
          step.from === off &&
          !Object.hasOwn(step, "value") &&
          ["live start 1", "again restoreKept 1", "again restoreKept 2"].includes(step.label),
        `${at}: unknown step reference`,
      );
      callsOff ??= recordOf(folder, off, omitted);
      const source = callsOff.find(({ label }) => label === step.label);
      assert.ok(source, `${at}: missing from ${off}`);
      return source;
    }
    assert.ok(Object.hasOwn(step, "value"), `${at}: a value`);
    return { label: step.label, value: named(at, () => unmarked(step.value, at)) };
  });
  return [...opening, ...own];
}

type Answer = ProjectedGroup[] | null;
type Stop = { label: string; answer: Answer | "sameAnswer" };

/** Repeats refer to the preceding expanded answer in this case, including a run of repeats. */
export function variableRows(text: string) {
  // EVIDENCE: fixture: record-generated-variables.mjs writes the labelled stops and their projected groups.
  const record = JSON.parse(text) as { format: number; tests: Record<string, Stop[]> };
  assert.equal(record.format, RECORD_FORMAT, "Variables record revision");
  return Object.fromEntries(
    Object.entries(record.tests).map(([name, stops]) => {
      let previous: Answer = null;
      const rows = stops.map(({ label, answer }) => {
        if (answer === "sameAnswer")
          assert.ok(previous?.length, `${name} ${label}: no previous answer`);
        else {
          assert.ok(answer === null || Array.isArray(answer), `${name} ${label}: invalid answer`);
          previous = answer;
        }
        return { label, answer: previous };
      });
      return [name, rows] as const;
    }),
  );
}
