// A compiler test's answers stated before either compiler runs, compared with the real ones (#3735, #2819), also of
// two aligned calls: qualified diagnostics and refusals, plan presence and the selected `planCheckList` records, of
// projects whose paths are unique package paths and whose diagnostics all lie in a loaded script file. Stated rows are
// plain data (own data properties, plain arrays); a stated place without a file is in `main.tease`.

import assert from "node:assert/strict";
import { inspect, isDeepStrictEqual } from "node:util";

import {
  compileProject,
  compileProjectWithBackend,
  isCompiledPlan,
  type ProjectCompilationResult,
  type ProjectDiagnostic,
} from "../../src/compiler.js";
import { compareProjectPaths, packagePathProblem } from "../../src/project-paths.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import type { SourceSite } from "../../src/type-inference/graph.js";
import { planCheckList, type PlanCheck } from "./plan-checks.js";
import { HELD_MODES } from "./type-core-held-host.js";

export const MAIN = "main.tease";

export interface Span {
  readonly start: number;
  readonly end: number;
}
export interface Place extends Span {
  readonly file?: string;
  /** A real answer's disagreement of its place (see above). */
  readonly disagrees?: string;
}
/** A diagnostic, whole: its path as `file`, its message as `sentence`, its span as offsets. */
export interface Item extends Place {
  readonly severity: string;
  readonly code: string;
  readonly sentence: string;
}
export interface Answered {
  readonly plan: boolean;
  readonly items: readonly Item[];
  /** Its plan's checks, where the answer states them; a stated answer without them compares none. */
  readonly checks?: readonly Check[];
}
/** A plan check, whole, as `planCheckList` gives it. */
export type Check = PlanCheck;
export interface Refused extends Place {
  readonly refused: string;
}
export type Answer = Answered | Refused;
/** A row's answers by route, as `today` and `candidate`. */
export type Sides = Readonly<Record<string, Answer>>;
/** Today's answer and the candidate route's (a type, not an interface, so that it is a `Sides`). */
export type Pair = { readonly today: Answer; readonly candidate: Answer };

/** The line and column (both from 0) of `offset` in `source`. */
function position(source: string, offset: number): readonly [number, number] {
  const before = source.slice(0, offset);
  const line = before.split("\n").length - 1;
  return [line, offset - (before.lastIndexOf("\n") + 1)];
}

/**
 * What a key holds: text; a whole number from 0 (`-0` included: `isDeepStrictEqual` tells it apart later); either, or
 * `null`; a boolean; `null` alone; a dense list or a record (each read as its own kind); a check's field
 * (`CHECK_FIELDS`); a compiled plan or `null`.
 */
type ValueKind =
  | "text"
  | "whole"
  | "text or null"
  | "whole or null"
  | "boolean"
  | "null"
  | "list"
  | "record"
  | "check field"
  | "plan";
type KeysOf<R> = {
  readonly written: Readonly<Partial<Record<keyof R, ValueKind>>>;
  readonly optional: Readonly<Partial<Record<keyof R, ValueKind>>>;
};
type Raw = ProjectDiagnostic;
/**
 * Each record kind's keys and what each holds, a closed list (#3963): the compiler's result, diagnostic, span and
 * endpoint, and the route's refusal error and its site, as `answer` reads them; the answer, item and refusal `answer`
 * writes, and the check `planCheckList` writes. `written` on each record of the kind, `optional` where its producer
 * has something to say. `shapeOf` is their one reader; `changes` adds the absent optional keys.
 */
export const RECORD_KEYS = {
  result: {
    written: { files: "list", diagnostics: "list", plan: "plan", missingScenes: "list" },
    optional: {},
  },
  diagnostic: {
    written: {
      path: "text",
      name: "text",
      severity: "text",
      code: "text",
      message: "text",
      span: "record",
    },
    // (the gate a warning records where the route plans past it, #5691)
    optional: { runCheck: "record" },
  },
  span: { written: { start: "record", end: "record" }, optional: {} },
  position: { written: { offset: "whole", line: "whole", column: "whole" }, optional: {} },
  // (its own enumerable keys: `answer` checks `name` and `limit` against a refusal it constructs anew from `path`,
  // `site` and `what`; an Error's `message` follows from those, and its `stack`, the call frames, is left out; a
  // function place's reason, `functionPlace`, is the route's own, `null` for any other refusal; where `proved` holds
  // errors, the route publishes them and throws nothing)
  error: {
    written: {
      path: "text",
      site: "record",
      what: "text",
      name: "text",
      limit: "boolean",
      functionPlace: "text or null",
      proved: "null",
    },
    optional: {},
  },
  site: { written: { file: "whole", start: "whole", end: "whole" }, optional: {} },
  answered: { written: { plan: "boolean", items: "list" }, optional: { checks: "list" } },
  item: {
    written: {
      file: "text",
      severity: "text",
      code: "text",
      start: "whole",
      end: "whole",
      sentence: "text",
    },
    optional: { disagrees: "text" },
  },
  refused: {
    written: { file: "text", refused: "text", start: "whole", end: "whole" },
    optional: { disagrees: "text" },
  },
  check: {
    written: {
      field: "check field",
      path: "text or null",
      line: "whole or null",
      offset: "whole or null",
      end: "whole or null",
    },
    optional: { type: "text", place: "text", part: "text" },
  },
} as const satisfies {
  readonly result: KeysOf<ProjectCompilationResult>;
  readonly diagnostic: KeysOf<Raw>;
  readonly span: KeysOf<Raw["span"]>;
  readonly position: KeysOf<Raw["span"]["start"]>;
  // (whole, so that a new key of the error is a type error here; an Error's own are read apart, as said above)
  readonly error: KeysOf<CandidateOutsideSlice> & {
    readonly written: Record<
      Exclude<keyof CandidateOutsideSlice, "message" | "stack" | "cause">,
      ValueKind
    >;
  };
  readonly site: KeysOf<SourceSite>;
  readonly answered: KeysOf<Answered>;
  readonly item: KeysOf<Item>;
  readonly refused: KeysOf<Refused>;
  readonly check: KeysOf<Check>;
};
export type RecordKind = keyof typeof RECORD_KEYS;

/** A check's keys that are `null` together: where it has no source location (`planCheckList`). */
const NULL_TOGETHER: Readonly<Partial<Record<RecordKind, readonly string[]>>> = {
  check: ["path", "line", "offset", "end"],
};

/**
 * The field names `planCheckList` gives its checks, `storageTypes` and the names from `kindChecks` included: a copy, as
 * an export from plan-checks.ts would move the baseline key, and one that refuses a name given by mistake.
 */
const CHECK_FIELDS = [
  "typeCheck",
  "indexCheck",
  "fallbackCheck",
  "expected",
  "repair",
  "requireExisting",
  "constantWrite",
  "partChecks",
  "cellCheck",
  "storageTypes",
  "storageLoad.type",
  "form.answers",
  "form.answer",
];

const whole = (value: unknown): boolean =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/** Whether `value` is what `kind` says a key holds. */
function holds(value: unknown, kind: ValueKind): boolean {
  switch (kind) {
    case "text":
      return typeof value === "string";
    case "whole":
      return whole(value);
    case "text or null":
      return value === null || typeof value === "string";
    case "whole or null":
      return value === null || whole(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "list":
      return denseList(value);
    case "record":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "check field":
      return typeof value === "string" && CHECK_FIELDS.includes(value);
    case "plan":
      // EVIDENCE: invariant: `isCompiledPlan` looks an object up among the compiled plans, whatever it holds.
      return (
        value === null ||
        (typeof value === "object" && isCompiledPlan(value as Parameters<typeof isCompiledPlan>[0]))
      );
  }
}

/** The keys a stated record may leave out: a place's file (it is `main.tease`), an answer's checks (none compared). */
const STATED_MAY_LEAVE_OUT: Readonly<Partial<Record<RecordKind, readonly string[]>>> = {
  item: ["file"],
  refused: ["file"],
  answered: ["checks"],
};

/**
 * How `record` breaks its kind's shape (`RECORD_KEYS`): a key outside its list, a `written` key missing (on a stated
 * record, but for `STATED_MAY_LEAVE_OUT`), a key holding a value of another kind than its list says (`undefined`
 * included), keys not `null` together (`NULL_TOGETHER`); for an answer, its items' and checks' too.
 */
export function shapeOf(record: unknown, kind: RecordKind, stated = false): string[] {
  const listed: { readonly written: object; readonly optional: object } | undefined =
    RECORD_KEYS[kind];
  assert.ok(listed !== undefined, `no record kind ${kind}`);
  const kinds = new Map<string, ValueKind>(
    // EVIDENCE: invariant: `RECORD_KEYS`' values are `ValueKind`s (its `satisfies`).
    [...Object.entries(listed.written), ...Object.entries(listed.optional)] as [
      string,
      ValueKind,
    ][],
  );
  const keys = { written: Object.keys(listed.written), optional: Object.keys(listed.optional) };
  if (record === null || typeof record !== "object") return [`${kind}: not a record`];
  const entries = Object.entries(record);
  const own = entries.map(([key]) => key);
  const unread = Reflect.ownKeys(record).filter(
    (key) =>
      !(kind === "error" && (key === "stack" || key === "message")) &&
      !entries.some(([each]) => each === key),
  );
  const mayLeaveOut = stated ? (STATED_MAY_LEAVE_OUT[kind] ?? []) : [];
  const found = [
    ...unread.map((key) => `${kind}: undecided record key ${String(key)}`),
    ...own
      .filter((key) => !keys.written.includes(key) && !keys.optional.includes(key))
      .map((key) => `${kind}: undecided record key ${key}`),
    ...keys.written
      .filter((key) => !own.includes(key) && !mayLeaveOut.includes(key))
      .map((key) => `${kind}: missing record key ${key}`),
    ...entries
      .filter(([key, value]) => kinds.has(key) && !holds(value, kinds.get(key)!))
      .map(([key, value]) => `${kind}: ${key} holds ${shown(value)}, not ${kinds.get(key)}`),
  ];
  const together = (NULL_TOGETHER[kind] ?? []).map((key) => new Map(entries).get(key) === null);
  if (new Set(together).size > 1)
    found.push(`${kind}: ${NULL_TOGETHER[kind]!.join(", ")} not null together`);
  if (kind !== "answered") return found;
  const each = (key: string, of: RecordKind): string[] => {
    const value = new Map(entries).get(key);
    return denseList(value) ? value.flatMap((one) => shapeOf(one, of, stated)) : [];
  };
  return [...found, ...each("items", "item"), ...each("checks", "check")];
}
/** `side`'s shape: a refusal where it has `refused`, else an answer with its items and checks. */
const answerShape = (side: unknown, stated = false): string[] =>
  shapeOf(
    side,
    side !== null && typeof side === "object" && "refused" in side ? "refused" : "answered",
    stated,
  );
const shaped = (problems: readonly string[]): void =>
  assert.ok(problems.length === 0, problems.join("; "));

/** The compiler and the row factories write dense lists with only indexed entries. */
function denseList(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    Reflect.ownKeys(value).length === value.length + 1 &&
    keys.length === value.length &&
    keys.every((key, index) => key === String(index))
  );
}

/**
 * A project's answer on one route: its plan and diagnostics, or the route's refusal, at their places in `files`, a
 * diagnostic's lines and columns and a refusal's file index checked against them; with `checks`, its plan's checks.
 * Paths must be unique package paths, as `checkProjectFiles` decides, and each diagnostic's path one of them, else it
 * throws by name, as for a record that breaks its kind's shape (`shapeOf`).
 */
export function answer(
  compile: () => ProjectCompilationResult,
  files: readonly { readonly path: string; readonly source: string }[],
  checks = false,
): Answer {
  const sourceOf = new Map<string, string>();
  for (const file of files) {
    const problem = packagePathProblem(file.path);
    assert.ok(
      problem === null,
      `a project path the helper does not take: ${file.path} (${problem})`,
    );
    assert.ok(
      !sourceOf.has(file.path),
      `a project path the helper does not take: ${file.path} occurs twice`,
    );
    sourceOf.set(file.path, file.source);
  }
  try {
    const result = compile();
    shaped(shapeOf(result, "result"));
    for (const diagnostic of result.diagnostics) {
      shaped(shapeOf(diagnostic, "diagnostic"));
      shaped(shapeOf(diagnostic.span, "span"));
      shaped([
        ...shapeOf(diagnostic.span.start, "position"),
        ...shapeOf(diagnostic.span.end, "position"),
      ]);
    }
    return {
      plan: result.plan !== null,
      ...(checks ? { checks: result.plan === null ? [] : planCheckList(result.plan) } : {}),
      items: result.diagnostics.map(({ path, severity, code, message, span: { start, end } }) => {
        const source = sourceOf.get(path);
        assert.ok(
          source !== undefined,
          `a diagnostic the helper does not take: ${code} at ${path}, no loaded script file`,
        );
        const told = [start.line, start.column, end.line, end.column];
        const found = [...position(source, start.offset), ...position(source, end.offset)];
        const agrees = isDeepStrictEqual(found, told);
        return {
          file: path,
          severity,
          code,
          start: start.offset,
          end: end.offset,
          sentence: message,
          ...(agrees ? {} : { disagrees: `lines and columns ${shown(told)}` }),
        };
      }),
    };
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    shaped([...shapeOf(error, "error"), ...shapeOf(error.site, "site")]);
    const original = new CandidateOutsideSlice(error.path, error.site, error.what);
    assert.deepEqual([error.name, error.limit], [original.name, original.limit]);
    const ordered = [...sourceOf.keys()].sort(compareProjectPaths);
    return {
      file: error.path,
      refused: error.what,
      start: error.site.start,
      end: error.site.end,
      ...(Object.is(error.site.file, -0) || ordered[error.site.file] !== error.path
        ? { disagrees: `file index ${shown(error.site.file)}` }
        : {}),
    };
  }
}

/** Only the independently stated side can leave out the main path. */
const completePlace = <P extends Place>(place: P): P =>
  Object.hasOwn(place, "file") ? place : { ...place, file: MAIN };

export const shown = (side: unknown): string => inspect(side, { sorted: true, compact: true });

/** Use one actual record for each stated or shared record. Use Node's equality on each whole record. */
function remainder<R>(
  expected: readonly R[],
  actual: readonly R[],
  missing: (record: R) => void,
): R[] {
  const left = [...actual];
  for (const each of expected) {
    const index = left.findIndex((record) => isDeepStrictEqual(each, record));
    if (index === -1) missing(each);
    else left.splice(index, 1);
  }
  return left;
}

function unmatched<R>(
  label: string,
  expected: readonly R[],
  actual: readonly R[],
  failures: string[],
): void {
  const left = remainder(expected, actual, (each) =>
    failures.push(`${label}: missing ${shown(each)}`),
  );
  for (const each of left) failures.push(`${label}: unexpected ${shown(each)}`);
}

/** Compare a stated answer's plan, diagnostics and, where stated, checks with the compiled records. */
export function sideDifferences(name: string, expected: Answer, actual: Answer): string[] {
  const failures = [
    ...answerShape(expected, true).map((each) => `${name}: stated ${each}`),
    ...answerShape(actual).map((each) => `${name}: ${each}`),
  ];
  if (failures.length > 0) return failures;
  if ("refused" in expected || "refused" in actual) {
    const row = "refused" in expected ? completePlace(expected) : expected;
    return isDeepStrictEqual(row, actual)
      ? []
      : [`${name}: ${shown(actual)}, expected ${shown(row)}`];
  }
  const row = { ...expected, items: expected.items.map(completePlace) };
  if (!isDeepStrictEqual(row.plan, actual.plan))
    failures.push(`${name}: plan ${shown(actual.plan)}, expected ${shown(row.plan)}`);
  unmatched(name, row.items, actual.items, failures);
  if (row.checks !== undefined) {
    if (actual.checks === undefined) failures.push(`${name}: no checks collected`);
    else unmatched(`${name} check`, row.checks, actual.checks, failures);
  }
  return failures;
}

/**
 * How the real answers differ from a row's expected ones, on each side the row states; a real side it does not state
 * is a difference too. Empty where they are the row's.
 */
export function differences(expected: Sides, actual: Sides): string[] {
  const found: string[] = [];
  for (const [name, side] of Object.entries(expected)) {
    const real = actual[name];
    if (!Object.hasOwn(actual, name) || real === undefined) found.push(`${name}: no answer`);
    else found.push(...sideDifferences(name, side, real));
  }
  for (const name of Object.keys(actual))
    if (!Object.hasOwn(expected, name)) found.push(`${name}: an answer no row states`);
  return found;
}

/** An answer with these diagnostics: a plan where none is an error. */
export const answered = (items: readonly Item[]): Answered => ({
  plan: !items.some((item) => item.severity === "error"),
  items,
});

/** Change or delete each own key, add each absent optional key and add an unknown key. */
function planted<R extends object>(record: R, optional: readonly string[]): object[] {
  const entries = Object.entries(record);
  return [
    ...entries.flatMap(([key, value]) => [
      { ...record, [key]: typeof value === "string" ? `${value}0` : !value },
      Object.fromEntries(entries.filter(([each]) => each !== key)),
    ]),
    ...optional
      .filter((key) => !Object.hasOwn(record, key))
      .map((key) => ({ ...record, [key]: "planted" })),
    { ...record, outside: 0 },
  ];
}

function listPlants<R extends object>(
  records: readonly R[],
  optional: readonly string[],
): object[][] {
  return records.length === 0
    ? [[{ outside: 0 }]]
    : records.flatMap((record, index) => [
        ...planted(record, optional).map((other) =>
          records.map((each, at) => (at === index ? other : each)),
        ),
        records.toSpliced(index, 1),
        [...records, record],
      ]);
}

/** Single changes to the compared answer, including list multiplicity. Uncollected checks stay out of scope. */
export function changes(side: Answer): Answer[] {
  const variants =
    "refused" in side
      ? [...planted(side, Object.keys(RECORD_KEYS.refused.optional)), answered([])]
      : [
          ...planted(side, []),
          { refused: "a refusal", start: 0, end: 1, file: MAIN },
          ...listPlants(side.items, Object.keys(RECORD_KEYS.item.optional)).map((items) => ({
            ...side,
            items,
          })),
          ...(side.checks === undefined
            ? []
            : listPlants(side.checks, Object.keys(RECORD_KEYS.check.optional)).map((checks) => ({
                ...side,
                checks,
              }))),
        ];
  // EVIDENCE: invariant: negative test records can break the answer type.
  return variants as Answer[];
}

/** `compare` throws an assertion or names a difference. */
export function rejects(compare: () => string[], label: string): void {
  let differences: string[];
  try {
    differences = compare();
  } catch (error) {
    if (error instanceof assert.AssertionError) return;
    throw error;
  }
  assert.notDeepEqual(differences, [], label);
}

/**
 * `template` with its one `C` replaced by each single-line call, the shorter padded inside its final parenthesis, so
 * that both calls take one span, `at`, and nothing else differs.
 */
export function alignedCalls(
  template: string,
  control: string,
  method: string,
): { readonly control: string; readonly method: string; readonly at: Span } {
  const markers = [...template.matchAll(/\bC\b/g)];
  assert.equal(markers.length, 1, "the fixture must mark exactly one call");
  const start = markers[0]!.index;
  const width = Math.max(control.length, method.length);
  const insert = (call: string): string => {
    assert.match(call, /^[^\r\n]+\)$/, "the fixture must supply a single-line call");
    const padded = call.slice(0, -1) + " ".repeat(width - call.length) + ")";
    return template.slice(0, start) + padded + template.slice(start + 1);
  };
  return { control: insert(control), method: insert(method), at: { start, end: start + width } };
}

/** A side's plan and the records only it has, stated before either compile. */
export interface StatedSide {
  readonly plan: boolean;
  readonly items: readonly Item[];
}

/**
 * How two aligned calls' answers (each `answer`'s, of loaded script files) differ from what a cell states: each side's
 * plan, and its stated records each used once; then the rest of both, every diagnostic and, where both plan, every
 * check, compared whole. A side without a plan has no checks; an undecided key and an unstated record inside the call
 * are refused.
 */
export function alignedDifferences(
  fixture: { readonly control: string; readonly method: string; readonly at: Span },
  other: readonly { readonly path: string; readonly source: string }[],
  stated: Readonly<Record<"control" | "method", StatedSide>>,
  actual: Readonly<Record<"control" | "method", Answer>>,
): string[] {
  for (const pair of [stated, actual]) {
    assert.equal(Reflect.ownKeys(pair).length, 2);
    assert.ok(Object.hasOwn(pair, "control") && Object.hasOwn(pair, "method"));
  }
  const { start, end } = fixture.at;
  assert.ok(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end);
  for (const source of [fixture.control, fixture.method]) {
    assert.ok(end <= source.length);
    assert.match(source.slice(start, end), /^[^\r\n]+\)$/);
  }
  assert.equal(fixture.control.slice(0, start), fixture.method.slice(0, start));
  assert.equal(fixture.control.slice(end), fixture.method.slice(end));
  assert.ok(fixture.control.slice(start, end) !== fixture.method.slice(start, end));

  const failures: string[] = [];
  const rest = (side: "control" | "method") => {
    const got = actual[side];
    const wanted = stated[side];
    assert.ok(!("refused" in got), `${side}: ${shown(got)}`);
    shaped(shapeOf(got, "answered"));
    // (on two aligned calls' answers, a raw record that disagrees with its source)
    assert.ok(!got.items.some((item) => "disagrees" in item), `${side}: a raw disagreement`);
    assert.ok(
      got.checks !== undefined && (got.plan || got.checks.length === 0),
      `${side}: checks without a plan`,
    );
    const sources = new Map([
      [MAIN, fixture[side]],
      ...other.map(({ path, source }) => [path, source] as const),
    ]);
    assert.equal(sources.size, other.length + 1);
    const checkSpan = (path: string, a: number, b: number): void => {
      const source = sources.get(path);
      assert.ok(
        source !== undefined &&
          Number.isInteger(a) &&
          Number.isInteger(b) &&
          a >= 0 &&
          a <= b &&
          b <= source.length,
      );
    };
    const interior = (at: number): boolean => start < at && at < end;
    for (const item of got.items) {
      // (narrowed for the type: `shapeOf` above took each real item's file as text)
      assert.ok(typeof item.file === "string");
      checkSpan(item.file, item.start, item.end);
    }
    for (const check of got.checks) {
      if (check.path !== null && check.offset !== null && check.end !== null) {
        checkSpan(check.path, check.offset, check.end);
        assert.equal(check.line, position(sources.get(check.path)!, check.offset)[0] + 1);
        assert.ok(
          check.path !== MAIN || !(interior(check.offset) || interior(check.end)),
          "an undeclared check inside the edited call",
        );
      }
    }
    shaped(shapeOf(wanted, "answered", true));
    assert.ok(!Object.hasOwn(wanted, "checks"), "aligned rows state diagnostics only");
    assert.ok(!wanted.items.some((item) => "disagrees" in item), `${side}: a stated disagreement`);
    const items = remainder(wanted.items.map(completePlace), got.items, (item) =>
      failures.push(`${side}: missing stated diagnostic ${shown(item)}`),
    );
    for (const item of items)
      assert.ok(
        item.file !== MAIN || !(interior(item.start) || interior(item.end)),
        "an undeclared diagnostic inside the edited call",
      );
    if (got.plan !== wanted.plan)
      failures.push(`${side}: plan ${got.plan}, expected ${wanted.plan}`);
    return { items, checks: got.checks };
  };
  const control = rest("control");
  const method = rest("method");
  unmatched("shared", control.items, method.items, failures);
  if (stated.control.plan && stated.method.plan)
    unmatched("shared check", control.checks, method.checks, failures);
  return failures;
}

/** A span by its text, unique in `source`, or by a unique text around it with the span between « and ». */
export function spanIn(source: string, at: string): Span {
  const text = at.replace("«", "").replace("»", "");
  const index = source.indexOf(text);
  assert.ok(index !== -1 && index === source.lastIndexOf(text), `${at} in ${source}`);
  const open = at.indexOf("«");
  if (open === -1) return { start: index, end: index + text.length };
  return { start: index + open, end: index + at.indexOf("»") - 1 };
}

/** `source` on the route in each mode, which must agree; the host global `hostValue`. */
export function candidateAnswer(source: string): Answer {
  const files = [{ path: MAIN, source }];
  const options = { globals: ["hostValue"] };
  const modes = HELD_MODES.map((mode) =>
    mode.run(() => answer(() => compileProjectWithBackend(files, options, CORE_BACKEND), files)),
  );
  for (const [index, mode] of modes.entries())
    assert.deepEqual(mode, modes[0], `${HELD_MODES[index]!.name}: ${source}`);
  return modes[0]!;
}

/** `source` on today's checker and on the route in each mode (`candidateAnswer`). */
export function compiled(source: string): Pair {
  const files = [{ path: MAIN, source }];
  const today = answer(() => compileProject(files, { globals: ["hostValue"] }), files);
  return { today, candidate: candidateAnswer(source) };
}

/** A witness row's item: severity, code, its span by text (see `spanIn`) and its sentence. */
export type Written = readonly [severity: string, code: string, at: string, sentence: string];

/** A row written out: its source (`exit` follows), the differences it names and both sides' answers. */
export interface Witness {
  readonly source: string;
  readonly named: readonly string[];
  readonly today: readonly Written[];
  readonly candidate: readonly Written[] | { readonly refused: string; readonly at: string };
}

/** A witness row's source and its pair, as written. */
export function witnessed(row: Witness): { source: string; pair: Pair } {
  const source = `${row.source}\nexit\n`;
  const items = (written: readonly Written[]): Answered =>
    answered(
      written.map(([severity, code, at, sentence]) => ({
        severity,
        code,
        ...spanIn(source, at),
        sentence,
      })),
    );
  const { candidate } = row;
  return {
    source,
    pair: {
      today: items(row.today),
      candidate:
        "refused" in candidate
          ? { refused: candidate.refused, ...spanIn(source, candidate.at) }
          : items(candidate),
    },
  };
}
