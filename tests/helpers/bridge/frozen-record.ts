import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { isRecord } from "../../../player/engine-bridge/argument-checks.js";
import { RECORD_COMMIT, recordAgain, recordingCommit, writeOnExit } from "../frozen-files.js";
import type { ProjectedGroup } from "./generated-variables.js";

/*
 * The bridge tests' frozen steps and Variables answers: their readers, and what a record run
 * (`tools/test-runner/record-frozen.mjs`) writes. First recorded from the interpreter's plays (`provenance`), which has
 * gone (#1695); a file recorded again holds generated code's, reviewed as the change's difference (`recorded`).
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

/** A value as a file's JSON holds it. */
type Json = null | boolean | number | string | readonly Json[] | JsonFields;
type JsonFields = { readonly [key: string]: Json };

const fieldsOf = (value: Json | undefined): JsonFields | null =>
  typeof value === "object" && value !== null && !isList(value) ? value : null;
const isList = (value: Json | undefined): value is readonly Json[] => Array.isArray(value);

/** `value` as a file writes it, with the marks `unmarked` reads back; a value of another kind is refused. */
function marked(value: unknown, at: string): Json {
  if (value === undefined) return { $: "undefined" };
  if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0)))
    return { $: Object.is(value, -0) ? "-0" : String(value) };
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  )
    return value;
  if (Array.isArray(value)) return value.map((each: unknown, i) => marked(each, `${at}[${i}]`));
  if (value instanceof Map)
    return {
      $: "Map",
      entries: [...value].map(([key, each], i) => [
        marked(key, `${at}<${i}>`),
        marked(each, `${at}<${i}>`),
      ]),
    };
  if (value instanceof Set)
    return { $: "Set", values: [...value].map((each, i) => marked(each, `${at}{${i}}`)) };
  assert.ok(isRecord(value), `${at}: a value a frozen file holds`);
  const plain = Object.fromEntries(
    Object.entries(value).map(([key, each]) => [key, marked(each, `${at}.${key}`)]),
  );
  return Object.hasOwn(value, "$") ? { $: "record", value: plain } : plain;
}

/** `now` with each record's fields in the order `before` has them, so that a file's diff shows only what moved. */
function inOrderOf(now: Json, before: Json | undefined): Json {
  if (isList(now))
    return now.map((each, i) => inOrderOf(each, isList(before) ? before[i] : undefined));
  const fields = fieldsOf(now);
  if (fields === null) return now;
  const old = fieldsOf(before) ?? {};
  return Object.fromEntries(
    [...new Set([...Object.keys(old), ...Object.keys(fields)])]
      .filter((key) => Object.hasOwn(fields, key))
      .map((key) => [key, inOrderOf(fields[key]!, old[key])]),
  );
}

/**
 * Replaces the frozen `file` with `body` under its first origin (`provenance`) and this run's (`recorded`), laid out as
 * it is; one that holds the same already stays byte-identical.
 */
function writeRecord(file: string, recorded: JsonFields, body: JsonFields): void {
  const held: Json = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const { provenance, recorded: _then, ...before } = fieldsOf(held) ?? {};
  if (isDeepStrictEqual(before, body)) return;
  const { format, case: name, ...rest } = fieldsOf(inOrderOf(body, before))!;
  const content = {
    format,
    ...(name === undefined ? {} : { case: name }),
    ...(provenance === undefined ? {} : { provenance }),
    recorded,
    ...rest,
  };
  writeFileSync(file, `${JSON.stringify(content, null, 1)}\n`);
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
  const file = recordFile(folder, physical);
  assert.ok(existsSync(file), `${key}: no record ${file}${recordAgain()}`);
  const text = named(key, () => readFileSync(file, "utf8"));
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
          REFERENCED.includes(step.label),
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

/** A step a record run played, its value yet to be written (`marked`). */
type PlayedStep = { readonly label: string; readonly value: unknown };

/** The steps of a `calls-on` case that its `calls-off` case may hold for it. */
const REFERENCED = ["live start 1", "again restoreKept 1", "again restoreKept 2"];

/**
 * A record run's plays of the cases of `folder`: `play` takes one case's steps, and as the process exits `writeOnExit`
 * writes the file of each case whose steps moved, with every case of `cases()` played; a case that shares a file
 * (`sharedRecords`), an opening or a step must have played it alike.
 */
export function recordingCases(
  folder: string,
  cases: () => readonly string[],
  omitted: readonly string[],
  how: string,
  commit = RECORD_COMMIT,
) {
  const recorded = { how, commit: recordingCommit(folder, commit) };
  const plays = new Map<string, readonly PlayedStep[]>();
  const openingOf = (key: string) => {
    const kept = /\/kept-(\d+)$/.exec(key);
    return kept ? { plain: `${key.slice(0, kept.index)}/plain`, count: 1 + Number(kept[1]) } : null;
  };
  const missing = (): string | null => {
    const absent = cases().filter((key) => !plays.has(key));
    if (absent.length > 0) return `${absent.length} case(s) not played, as ${absent[0]}`;
    for (const key of cases()) {
      const twin = sharedRecords.get(key);
      if (twin !== undefined) {
        if (isDeepStrictEqual(plays.get(key), plays.get(twin))) continue;
        return `${key} played otherwise than ${twin}, whose file it shares`;
      }
      const opening = openingOf(key);
      if (
        opening &&
        !isDeepStrictEqual(
          plays.get(key)!.slice(0, opening.count),
          plays.get(opening.plain)?.slice(0, opening.count),
        )
      )
        return `${key} opens otherwise than ${opening.plain}, whose steps it shares`;
    }
    return null;
  };
  const write = () => {
    for (const key of cases()) {
      if (sharedRecords.has(key)) continue;
      const opening = openingOf(key);
      const off = key.replace(/\/calls-on$/, "/calls-off");
      const steps = plays
        .get(key)!
        .slice(opening?.count ?? 0)
        .map(({ label, value }) => {
          const source =
            off !== key && REFERENCED.includes(label)
              ? plays.get(off)?.find((step) => step.label === label)
              : undefined;
          return source && isDeepStrictEqual(source.value, value)
            ? { label, from: off }
            : { label, value: marked(value, `${key} ${label}`) };
        });
      writeRecord(recordFile(folder, key), recorded, {
        format: RECORD_FORMAT,
        case: key,
        omitted: [...omitted],
        ...(opening ? { opening: opening.plain } : {}),
        steps,
      });
    }
  };
  return {
    play(key: string, steps: readonly PlayedStep[]) {
      plays.set(key, structuredClone(steps));
    },
    /** The steps a record run has played of `key`. */
    steps: (key: string) => plays.get(key),
    missing,
    write,
    writeOnExit: () => writeOnExit(folder, missing, write),
  };
}

/** Writes the Variables answers `tests` to `file`, an answer equal to the one before it as `sameAnswer`. */
export function writeVariables(
  file: string,
  tests: ReadonlyMap<string, readonly { readonly label: string; readonly answer: Answer }[]>,
  names: readonly string[],
  how: string,
  commit = RECORD_COMMIT,
): void {
  const rows = names.map((name) => {
    let previous: Answer = null;
    const stops = tests.get(name)!.map(({ label, answer }): Stop => {
      const same = answer !== null && answer.length > 0 && isDeepStrictEqual(answer, previous);
      previous = answer;
      return { label, answer: same ? "sameAnswer" : answer };
    });
    return [name, marked(stops, name)] as const;
  });
  writeRecord(
    file,
    { how, commit: recordingCommit(file, commit) },
    { format: RECORD_FORMAT, tests: Object.fromEntries(rows) },
  );
}

export type Answer = ProjectedGroup[] | null;
type Stop = { label: string; answer: Answer | "sameAnswer" };

/** Repeats refer to the preceding expanded answer in this case, including a run of repeats. */
export function variableRows(text: string) {
  // EVIDENCE: fixture: `writeVariables` writes the labelled stops and their projected groups.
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
