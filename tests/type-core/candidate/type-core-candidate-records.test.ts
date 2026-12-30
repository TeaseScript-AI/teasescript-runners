// The candidate route's record loop: each fixture record inside the slice planned and run as its record derives, and
// the derived (S7) oracle it is checked against.

import assert from "node:assert/strict";
import test from "node:test";

import {
  compileProjectWithBackend,
  compileSourceWithBackend,
  type CompilationResult,
} from "../../../src/compiler.js";
import { type SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { reportedDiagnostics } from "../../../src/type-inference/core/check-result/check-result.js";
import { PARKED_SENTENCE } from "../../../src/type-inference/core/check-result/parked-faults.js";
import { readChecksItself } from "../../../src/type-inference/core/result.js";
import { VALUE_KIND_NAMES } from "../../../src/values/value-kinds.js";
import { someNode } from "../../../src/project-globals.js";
import { compactAnalysis, coreRequest } from "../../helpers/type-core-analysis.js";
import {
  allStatements,
  derivedText,
  syntaxOf,
  Underivable,
} from "../../helpers/type-core/derived/type-core-derived.js";
import { derive } from "../../helpers/type-core/derived/type-core-derived-checks.js";
import { reservedAsWritten } from "../../helpers/type-core/derived/reserved-written.js";
import {
  cellAt,
  cellSites,
  cellStopAsDerived,
} from "../../helpers/type-core/derived/cell-stops.js";
import { companions } from "../../helpers/type-core/derived/type-core-derived-companions.js";
import {
  evaluate,
  type CheckEvent,
  type PredictedRun,
} from "../../helpers/type-core/derived/type-core-derived-runs.js";
import {
  type FixtureRecord,
  heldBack,
  PLAN_FLOW_ERRORS,
  readFixture,
} from "../../helpers/type-core/type-core-fixture.js";
import { evaluateProject } from "../../helpers/type-core/derived/derived-transfers.js";
import {
  assignments,
  derivedContent,
  derivedStores,
  planOfFile,
  plannedContent,
  plannedStores,
  recordOfFile,
  runGlobals,
} from "../../helpers/type-core-route.js";
import { recordDifferences } from "../../helpers/type-core-records.js";
import { SWEEP } from "../../helpers/sweep.js";
import {
  OPTIONS,
  candidate,
  insideSlice,
  inBothOrders,
} from "../../helpers/type-core/type-core-candidate-setup.js";

/** The code a checked store fails with (S3). */
const STORE_CODES: readonly (string | null)[] = ["TSR058"];

/**
 * The codes each runtime discharge fails with, as the derived evaluation gives them: a whole-number use at a count or an
 * index, an element of an empty list, a member a receiver may lack or not be able to hold, a selected fallback; a typed
 * parse's or load's reading never fails (`null`, its event).
 */
const NATIVE_CODES: Readonly<Record<string, readonly (string | null)[]>> = {
  "integer-use": ["TSR024", "TSR043"],
  // (C13, S9b: a loop's own check of its source, a call's of its argument)
  iteration: ["TSR044"],
  argument: ["TSV043", "TSV042", "TSR024"],
  // (C3, C4: an operand that is no boolean, no number, of no order, or an operation without a finite result)
  operator: ["TSR026", "TSR027", "TSR009", "TSR036"],
  // (and `${…}`'s of a list, TSV042, beside its element check, `CheckEvent.check`)
  empty: ["TSR018", "TSR019", "TSV042"],
  // (C11: `${…}`'s element check of a list, `CheckEvent.check`)
  shown: ["TSV042"],
  member: ["TSR003", "TSR004", "TSR008", "TSR016", "TSR017", "TSR061", "TSR062"],
  fallback: ["TSR058"],
  "typed-ingress": [null],
};

/**
 * long-comment -- the four layers a reached record is checked in and how each discharge is classified, which the loop cannot show
 * The reached fixture, derived from its records (S6-CARRIERS revision 5). Every
 * record of the positive list (the cells test's: all but those `heldBack` names) is tried on the candidate route in both
 * orders. A record the route accepts is checked in four layers, each derived from the record and its source alone:
 * - **records:** its C1 and C2 diagnostics at their whole sites, its obligations exactly (the cells test's comparison),
 *   and a plan exactly where it is not a compile error, alike on the one-file route;
 * - **discharges:** each obligation discharged by one rule (`derive`), a checked store or the runtime;
 * - **checked stores:** the plan's are exactly the derived ones, target, spans and whole type, but for a lifted add's
 *   check the record owes none of (r4-493, `plannedStores`), which the runs below take;
 * - **runs:** the original as written, its outcome with each host input at the value that fits the earliest check it
 *   feeds, and the original and every companion under every assignment of the domain to their host inputs, each
 *   predicted by the rules and run on the engine (a `COMPANIONS_HELD` companion against its own stated outcome). A
 *   companion keeps its record's spans, kinds and decisions, so it compiles on the route with the record's derived
 *   checked stores, or the test fails.
 * Each discharge is then classified by the runs: violable (a run fails there), preempted (a value that violates it
 * always fails an earlier check first), not violable (no derived value violates it) or unreachable (no run evaluates
 * it). A record the route rejects (`CandidateOutsideSlice`) is counted by its first construct outside the slice.
 */
/**
 * A reached record holding a form whose runs the derived oracle does not evaluate (#5714): a label, an `end`, a file
 * `call`, or a `goto` of a label, a computed target or a tagged pick, read from its parsed statements. Its compile answer
 * is compared as any other's; the runs of these forms are V30's in `type-core-candidate-labels-and-calls.test.ts`.
 */
const unrunTransfer = (record: FixtureRecord): boolean =>
  record.files.some((file) =>
    allStatements(syntaxOf(file.source).statements).some(
      (statement) =>
        statement.kind === "labelStatement" ||
        statement.kind === "endStatement" ||
        statement.kind === "callFileStatement" ||
        (statement.kind === "gotoStatement" &&
          (statement.target.kind === "labelTarget" ||
            (statement.target.kind === "scriptTarget" &&
              statement.target.expression.kind !== "callExpression"))),
    ),
  );

/**
 * A form the derived oracle does not model (#3966, #3991, #5783): a permanent button whose block a click runs; a timer
 * value, and a timer statement with a block; a popup, a play and a camera view as a value. The handle-values test plays
 * each (its play stops at its load; `player-media-device.test.ts` pauses a loaded one), and a list's select after its
 * add in a button's block.
 */
const unrun = (node: { readonly kind?: unknown; readonly handler?: unknown }): boolean =>
  node.kind === "showPermanentButtonStatement" ||
  node.kind === "showPermanentButtonExpression" ||
  node.kind === "showPopupExpression" ||
  node.kind === "playMediaExpression" ||
  node.kind === "showCameraExpression" ||
  node.kind === "timerExpression" ||
  (node.kind === "timerStatement" && node.handler !== null);

/**
 * Reached records whose runs are not derived, and why: the oracle models no `save`, listed temporal or angle operation
 * or duration or calendar-duration display it cannot derive (#4902), order of two dates or times (#3769; the conversions
 * without a default reach it, #3704), store through a selection, or random pick from or shuffle of several elements.
 */
const RUNS_HELD: ReadonlyMap<string, string> = new Map([
  ["cp9-cells/witness/astra-stored-length", "a save before the load that reads it"],
  ["cp9-cells/F13/first", "a store through a selection, whose position the oracle does not keep"],
  ["cp9-cells/3b/paths/random", "a random selection from several elements"],
  [
    "cp9-cells/s4/followup/temporal/absolute-converted-local-field",
    "a date or time value's method, which the oracle does not evaluate",
  ],
  ["cp9-cells/3b/review-early/n9-random", "a random selection from several elements"],
  ["cp9-cells/r46/m3/astra-m3/interpolation/list-held", "a random selection from several elements"],
  // (planned beside the checker's own warning at a speaker's member read since ruling 81957 on #5691)
  ...[
    "cp9-cells/F19a/element",
    "cp9-cells/F19a/result",
    "cp9-cells/F19a/default",
    "cp9-cells/guard/reference-receiver",
    "cp9-cells/review/returned-record-reference",
    "cp9-cells/3b/paths/reference",
  ].map((name) => [name, "a read of `player`, a speaker the oracle does not keep"] as const),
  [
    "cp9-cells/r46/m3/own/ledger/reference-store",
    "a speaker's own field, which the oracle does not keep",
  ],
  ...[
    "cp9-cells/3b/invalidation/shuffle/changed",
    "cp9-cells/3b/review-early/a1-reorder-shuffle",
    "cp9-cells/3b/review-early/a1-reorder-saved-shuffle",
  ].map(
    (name) =>
      [name, "a shuffle of several elements, whose order the session's draws decide"] as const,
  ),
  ...[
    "cp9-cells/H7/media",
    "cp9-cells/r42/block/media-read-before-store",
    "cp9-cells/3b/bodies/media",
  ].map((name) => [name, "a play with a block, which the oracle does not play"] as const),
  ...["absoluteDateTime", "date", "datetime", "time"].flatMap((kind) =>
    ["ge", "gt", "le", "lt"].map(
      (order) =>
        [
          `cp9-cells/F16/order-${kind}-${order}`,
          "the order of two dates or times (#3769)",
        ] as const,
    ),
  ),
  ...[
    "F16/duration-add",
    "F16/duration-sub",
    "F16/duration-scale",
    "F16/scale-duration",
    "F16/duration-divide",
    "F16/calendar-add",
    "F16/calendar-exact",
    "F16/exact-calendar",
    "F16/calendar-sub",
    "F16/calendar-scale",
    "F16/scale-calendar",
    "F16/calendar-divide",
    "F16/angle-add",
    "F16/angle-sub",
    "F16/angle-scale",
    "F16/scale-angle",
    "F16/angle-divide",
    "F16/date-add",
    "F16/date-sub-calendar",
    "F16/date-difference",
    "F16/datetime-add",
    "F16/datetime-sub",
    "F16/absolute-add",
    "F16/absolute-sub-duration",
    "F16/absolute-difference",
    "F16/unary-duration",
    "F16/unary-calendar",
    "F16/unary-angle",
    "F16/mixed-calendar-plus",
    "F16/mixed-calendar-minus",
    "F16/matrix-duration-plus-duration",
    "F16/matrix-duration-minus-duration",
    "F16/matrix-duration-plus-calendarDuration",
    "F16/matrix-duration-minus-calendarDuration",
    "F16/matrix-duration-times-integer",
    "F16/matrix-integer-times-duration",
    "F16/matrix-duration-divide-integer",
    "F16/matrix-duration-times-number",
    "F16/matrix-number-times-duration",
    "F16/matrix-duration-divide-number",
    "F16/matrix-calendarDuration-plus-duration",
    "F16/matrix-calendarDuration-minus-duration",
    "F16/matrix-calendarDuration-plus-calendarDuration",
    "F16/matrix-calendarDuration-minus-calendarDuration",
    "F16/matrix-calendarDuration-times-integer",
    "F16/matrix-integer-times-calendarDuration",
    "F16/matrix-calendarDuration-divide-integer",
    "F16/matrix-calendarDuration-times-number",
    "F16/matrix-number-times-calendarDuration",
    "F16/matrix-calendarDuration-divide-number",
    "F16/matrix-angle-times-integer",
    "F16/matrix-integer-times-angle",
    "F16/matrix-angle-divide-integer",
    "F16/matrix-angle-times-number",
    "F16/matrix-number-times-angle",
    "F16/matrix-angle-divide-number",
    "C4/pass",
    "r4/calendar-valid",
    "r4/calendar-invalid",
    "guard/kind-only-row",
    "guard/value-dependent-row",
    "witness/sol-duration-multiply",
    "r46/m3/astra-m3/operator/scale/calendar",
    "r46/m3/astra-m3/operator/scale/duration",
    "r46/m3/astra-m3/operator/scale/angle",
    "r46/m3/astra-m3/operator/unary-duration",
  ].map(
    (name) =>
      [
        `cp9-cells/${name}`,
        "a temporal or angle operation, or a duration's or calendar duration's display, which the oracle does not evaluate (#4902)",
      ] as const,
  ),
]);
/**
 * Companions whose runs the oracle does not derive, by record and label, each with the outcome its run must give. One
 * that selects another literal cell has its lost cell checked as the literal is built (#4461): a host value the cell's
 * type `fits` runs to `AFTER` (or fails at the store, `stored`), any other fails with TSR058 at the cell. One with a
 * load or a parse beside that cell is refused by name (#4542).
 */
type HeldOutcome =
  | {
      readonly fits: readonly SerializableRuntimeValue[];
      readonly failure: string;
      readonly stored?: string;
    }
  | { readonly refused: string };
const COMPANIONS_HELD: ReadonlyMap<string, HeldOutcome> = new Map<string, HeldOutcome>([
  [
    "cp9-cells/r6-bugs/admission/overwritten, companion 28:1 AFTER",
    { fits: [2], failure: "TSR058@13:22" },
  ],
  [
    "cp9-cells/r6-bugs/admission/use-before-overwrite, companion 28:1 AFTER",
    { fits: [2], failure: "TSR058@13:22" },
  ],
  [
    "cp9-cells/s4/followup/fit/external-mixed-written, companion 34:1 AFTER",
    { fits: [2, 2.5], failure: "TSR058@18:27", stored: "TSR058@17:36" },
  ],
  [
    "cp9-cells/s6/rule-function/carrier/selecting, companion 46:0 AFTER",
    { fits: [2], failure: "TSR058@40:43" },
  ],
  [
    "cp9-cells/s6/rule-function/defaults/otherwise, companion 51:0 AFTER",
    { fits: [2], failure: "TSR058@24:48" },
  ],
  ...[
    "cp9-cells/s6/rule-function/defaults/load, companion 49:0 AFTER",
    "cp9-cells/s6/rule-function/defaults/fromJson, companion 53:0 AFTER",
  ].map(
    (name) =>
      [
        name,
        { refused: "an expression whose order leaves a literal cell's check no place" },
      ] as const,
  ),
]);
/** The codes of each record kind's rules on the route (D3): a store's or a literal's, a count's or an index's, a member's. */
const RECORD_CODES: Readonly<Record<string, readonly string[]>> = {
  "written-target": ["TSV041", "TSV044"],
  "integer-use": ["TSV011", "TSV043"],
  // (C13: a `for` loop's iterable, a method's argument, the elements a `join` or a `sort` reads are a member's; C11: a
  // `${…}` value; TSV035 a number beside a duration)
  operator: ["TSV012", "TSV035", "TSV042", "TSV043"],
  // (r4-489: a call on a handle is its kind's, TSV034 a timer's, TSV037 a media's, TSV059 a camera's; TSV020 its
  // arguments)
  "member-read": ["TSV042", "TSV043", "TSV020", "TSV034", "TSV037", "TSV059"],
  // (the records' checks that owe the runtime nothing, `staticCode`: a repeat count, a conversion, an empty range, a
  // fallback never used)
  static: ["TSV011", "TSV043", "TSV046", "TSV062"],
};
/**
 * The records whose errors stand where code cannot run (ADR 0021 rule 1.11), each with the sites that error is
 * published at as its warning instead, as start:end.
 */
const PARKED: ReadonlyMap<string, readonly string[]> = new Map([
  ["cp9-cells/s4/s6b/dead-code/e3/literal/dead", ["22:27"]],
  ["cp9-cells/s4/s6b/dead-code/e3/named/dead", ["40:41"]],
  ["cp9-cells/F23/return-conflict", ["30:33"]],
]);

/**
 * The codes the route publishes for a dict literal and its written type that no record kind holds: a key shown twice
 * (TSV007), a union holding a whole list or dict beside an object or a program-control type (TSV075). Compared like the others, so each one reported is unmatched.
 */
const UNRECORDED_CODES: readonly string[] = ["TSV007", "TSV075"];

/**
 * Records whose speaker reads the speaker flow makes compile errors (#5735), by the text at each: no way gives the
 * property. The analysis warns there, as the record says; the compile reports the error in place of that warning and
 * plans nothing.
 */
const SPEAKER_FLOW_ERRORS: ReadonlyMap<string, readonly string[]> = new Map([
  ["cp9-cells/r46/m3/astra-m3/ingress/merged-opaque", ["count"]],
  ["cp9-cells/3b/paths/reference", ["rounds", "rounds"]],
]);

/**
 * Records with a read of a key that no line adds, by the read's text. The compile gives an error there that the
 * analysis does not have (`missing-names.ts`), and plans nothing.
 */
const MISSING_KEY_READS: ReadonlyMap<string, string> = new Map([
  ["cp9-cells/review/dict-key-absent", 'd["missing"]'],
]);

type ExpectedDiagnostic = ReturnType<typeof readFixture>[number]["expected"]["diagnostics"][number];

/**
 * The route's diagnostics and a record's that no one-to-one pairing matches (D2, D3): each reported diagnostic paired
 * with its own expected one of its severity, at its whole site, with a code of the expected kind's rules. Kinds share a
 * code, so the pairing is a matching (by augmenting paths), not a first fit.
 */
function unmatchedDiagnostics(
  reported: CompilationResult["diagnostics"],
  expected: readonly ExpectedDiagnostic[],
): string[] {
  const fits = (
    diagnostic: CompilationResult["diagnostics"][number],
    wanted: ExpectedDiagnostic,
  ): boolean =>
    // (a project's diagnostic stands in its expected entry's file)
    (!("path" in diagnostic) || diagnostic.path === wanted.site.file) &&
    (wanted.class === "compile-error" ? "error" : "warning") === diagnostic.severity &&
    wanted.site.offset === diagnostic.span.start.offset &&
    wanted.site.end === diagnostic.span.end.offset &&
    RECORD_CODES[wanted.kind]?.includes(diagnostic.code) === true;
  const pairedWith = expected.map((): number => -1);
  const pair = (index: number, seen: Set<number>): boolean =>
    expected.some((wanted, at) => {
      if (seen.has(at) || !fits(reported[index]!, wanted)) return false;
      seen.add(at);
      if (pairedWith[at] !== -1 && !pair(pairedWith[at]!, seen)) return false;
      pairedWith[at] = index;
      return true;
    });
  return [
    ...reported
      .filter((_, index) => !pair(index, new Set()))
      .map(
        (diagnostic) =>
          `reported ${diagnostic.severity} ${diagnostic.code} ${diagnostic.span.start.offset}:${diagnostic.span.end.offset}`,
      ),
    ...expected
      .filter((_, at) => pairedWith[at] === -1)
      .map(
        (wanted) =>
          `expected ${wanted.class} ${wanted.kind} ${wanted.site.offset}:${wanted.site.end}`,
      ),
  ];
}

test("the route's diagnostics pair one to one with a record's, so one expected diagnostic never answers two (D2, D3)", () => {
  // a member read of host data: a store's warning and the member's, both at `v.n`
  const record = readFixture().find(
    (found) => found.name === "cp9-cells/r46/m3/sol-m3/external-30",
  );
  assert.ok(record !== undefined);
  const reported = compileProjectWithBackend(
    record.files,
    OPTIONS,
    CORE_BACKEND,
  ).diagnostics.filter(
    (diagnostic) => diagnostic.code === "TSV041" || diagnostic.code === "TSV043",
  );
  assert.deepEqual(reported.map((diagnostic) => diagnostic.code).sort(), ["TSV041", "TSV043"]);
  assert.deepEqual(unmatchedDiagnostics(reported, record.expected.diagnostics), []);
  // the member's code replaced by the store's: the store's expected diagnostic cannot answer both
  const twice = reported.map((diagnostic) => ({ ...diagnostic, code: "TSV041" }));
  assert.equal(unmatchedDiagnostics(twice, record.expected.diagnostics).length, 2);
});

/**
 * Projects of two files inside the slice, recorded by today's analysis: the record loop's own cases of several files, which
 * no fixture record inside the slice has. The first two hold a checked store in the second file at the first file's
 * offsets; the third a load, a typed parse and a host value in the second file stored into the first's typed globals
 * (#4172).
 */
function projectRecords(): FixtureRecord[] {
  const projects = [
    ["let n: integer = hostValue\nexit\n", "let z: integer = hostValue\nexit\n"],
    [
      'let n: integer = load "a", default: hostValue\nexit\n',
      'let z: integer = load "b", default: hostValue\nexit\n',
    ],
    [
      'global g: integer? = 0\nglobal h: integer[] = [1]\ngoto "part.tease"\n',
      'g = load "x", default: hostValue\ng = fromJson("3.5", default: 0)\nsay "${g}"\nh = hostValue\nexit\n',
    ],
  ];
  return projects.map(([first, second], index) => {
    const files = [
      { path: "main.tease", source: first! },
      { path: "part.tease", source: second! },
    ];
    const request = coreRequest(files);
    assert.ok(request !== null, `project ${index}`);
    return {
      name: `two files ${index}`,
      cells: [],
      owner: null,
      files,
      expected: compactAnalysis(request),
    };
  });
}

test("reached positive-list records plan as derived and run as derived where the oracle covers the run, in both orders", (t) => {
  const routed = new Set([...Object.values(RECORD_CODES).flat(), ...UNRECORDED_CODES]);
  const accepted: string[] = [];
  const outside = new Map<string, number>();
  const classes = new Map<string, number>();
  const originals = new Map<string, string | null>();
  const classOf = new Map<string, string>();
  const companionRuns = new Map<string, PredictedRun[]>();
  const heldCompanions = new Set<string>();
  let positive = 0;
  let plans = 0;
  let projects = 0;
  let runs = 0;
  let compared = 0;
  const parkedSeen = new Map<string, string[]>();
  const projectsOf = projectRecords();
  for (const record of [...readFixture(), ...projectsOf]) {
    if (heldBack(record) !== null) continue;
    positive += 1;
    let result: ReturnType<typeof compileProjectWithBackend>;
    try {
      result = inBothOrders(() => compileProjectWithBackend(record.files, OPTIONS, CORE_BACKEND));
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      const what = record.files.length > 1 ? "several files" : error.what.replace(/^this /, "");
      outside.set(what, (outside.get(what) ?? 0) + 1);
      continue;
    }
    accepted.push(record.name);
    if (record.files.length > 1) projects += 1;
    // records: the diagnostics at their whole sites, each with a code of its kind's rules (D2, D3), the obligations
    // exactly, alike on the one-file route; an error `PARKED` names as its warning
    const reported = (compiled: Pick<CompilationResult, "diagnostics">) =>
      compiled.diagnostics.filter((diagnostic) => routed.has(diagnostic.code));
    const diagnosed = (compiled: Pick<CompilationResult, "diagnostics">): string[] =>
      reported(compiled)
        .map(
          (diagnostic) =>
            `${diagnostic.severity} ${diagnostic.code} ${diagnostic.span.start.offset}:${diagnostic.span.end.offset} ` +
            diagnostic.message,
        )
        .sort();
    const request = coreRequest(record.files);
    assert.ok(request !== null, record.name);
    // the project's files in project order: the session starts in the first, its runs follow a `goto` to another
    // (`unrunTransfer`), and the stores and content are each file's own
    const source = request.files[0]!.source;
    // (#4551, ruling 138457: a reserved cell reads as its written twin: the plan's diagnostics, stores and content are
    // the twin's, beside the cell's own check and warning; its runs are the record's)
    const twin = reservedAsWritten(request);
    const shownRecord = twin === null ? record.expected : compactAnalysis(twin.written);
    // (a warning on a line that never runs is the record's, but the compiler reports the line instead, #1195; a
    // selection's, whose read checks itself, the route publishes nowhere, #4145)
    const analysis = analyseCore(twin === null ? request : twin.written);
    const shown = new Set(reportedDiagnostics(analysis).filter((each) => !readChecksItself(each)));
    const silent = analysis.diagnostics.filter((diagnostic) => !shown.has(diagnostic));
    const expected = [...shownRecord.diagnostics];
    for (const quiet of silent) {
      const at = expected.findIndex(
        (wanted) =>
          wanted.class === quiet.class &&
          wanted.kind === quiet.kind &&
          wanted.site.file === request.files[quiet.site.file]!.path &&
          wanted.site.offset === quiet.site.start &&
          wanted.site.end === quiet.site.end,
      );
      assert.ok(at >= 0, record.name);
      expected.splice(at, 1);
    }
    const flowAt = SPEAKER_FLOW_ERRORS.get(record.name);
    const flowErrors =
      flowAt === undefined
        ? []
        : result.diagnostics.filter(
            (diagnostic) => diagnostic.code === "TSV043" && diagnostic.severity === "error",
          );
    if (flowAt !== undefined) {
      assert.deepEqual(
        flowErrors.map(({ span }) => source.slice(span.start.offset, span.end.offset)),
        flowAt,
        record.name,
      );
      // (the member read's warning that each error replaces, at the same access)
      for (const { span } of flowErrors) {
        const at = expected.findIndex(
          (wanted) =>
            wanted.kind === "member-read" &&
            wanted.class === "warning-runtime-check" &&
            wanted.site.end === span.end.offset,
        );
        assert.ok(at >= 0, record.name);
        expected.splice(at, 1);
      }
    }
    const missingRead = MISSING_KEY_READS.get(record.name);
    const missingKeys = result.diagnostics.filter(
      ({ code, severity, span }) =>
        code === "TSV043" &&
        severity === "error" &&
        source.slice(span.start.offset, span.end.offset) === missingRead,
    );
    assert.equal(missingKeys.length, missingRead === undefined ? 0 : 1, record.name);
    // (a record's error where code cannot run, published as its warning, ADR 0021 rule 1.11: one to one with an
    // expected error, a warning of a code of its kind's rules, or of the route's refusal of that error; which records
    // and sites, `PARKED` says)
    const parked: CompilationResult["diagnostics"] = result.diagnostics.filter(
      (diagnostic) => diagnostic.message.endsWith(PARKED_SENTENCE) || diagnostic.code === "TSC014",
    );
    for (const each of parked) {
      const at = expected.findIndex(
        (wanted) =>
          wanted.class === "compile-error" &&
          (each.code === "TSC014" || RECORD_CODES[wanted.kind]?.includes(each.code) === true) &&
          (!("path" in each) || each.path === wanted.site.file) &&
          wanted.site.offset === each.span.start.offset &&
          wanted.site.end === each.span.end.offset,
      );
      assert.ok(each.severity === "warning" && at >= 0, `${record.name}: parked`);
      expected.splice(at, 1);
      const sites = parkedSeen.get(record.name) ?? [];
      sites.push(`${each.span.start.offset}:${each.span.end.offset}`);
      parkedSeen.set(record.name, sites);
    }
    const erring = expected.some((wanted) => wanted.class === "compile-error");
    // (a literal cell's own warning, at a cell the plan checks, which the analysis's record does not hold: r4-509)
    // (once a plan: the warnings below and the runs)
    const cells = result.plan === null ? new Set<string>() : cellSites(result.plan);
    const ruled = (diagnostic: CompilationResult["diagnostics"][number]): boolean =>
      diagnostic.code === "TSV041" &&
      diagnostic.severity === "warning" &&
      result.plan !== null &&
      cellAt(
        result.plan,
        cells,
        `${diagnostic.span.start.offset}:${diagnostic.span.end.offset}`,
        "path" in diagnostic && typeof diagnostic.path === "string" ? diagnostic.path : undefined,
      ) &&
      !expected.some(
        (wanted) =>
          (!("path" in diagnostic) || diagnostic.path === wanted.site.file) &&
          wanted.site.offset === diagnostic.span.start.offset &&
          wanted.site.end === diagnostic.span.end.offset,
      );
    assert.deepEqual(
      unmatchedDiagnostics(
        reported(result).filter(
          (diagnostic) =>
            !ruled(diagnostic) &&
            !flowErrors.some((error) => error === diagnostic) &&
            !missingKeys.some((error) => error === diagnostic) &&
            !parked.includes(diagnostic),
        ),
        expected,
      ),
      [],
      record.name,
    );
    const planFlow = PLAN_FLOW_ERRORS.get(record.name);
    if (planFlow === undefined)
      assert.deepEqual(
        recordDifferences(record.expected, compactAnalysis(request)),
        [],
        record.name,
      );
    else
      assert.deepEqual(
        result.diagnostics
          .filter((diagnostic) => diagnostic.severity === "error")
          .map(({ code, span }) => [code, source.slice(span.start.offset, span.end.offset)]),
        [[planFlow.code, planFlow.at]],
        record.name,
      );
    assert.equal(
      result.plan === null,
      (record.expected.outcome === "compile-error" && (parked.length === 0 || erring)) ||
        flowAt !== undefined ||
        missingRead !== undefined,
      record.name,
    );
    // a record of one file compiles alike on the one-file route, which only wraps the project's (one record in eight,
    // each whose sentences repeat, and under `SWEEP` every one)
    const sentences = result.diagnostics.map(({ message }) => message);
    const repeats = new Set(sentences).size < sentences.length;
    const single =
      record.files.length === 1 && (SWEEP || positive % 8 === 1 || repeats)
        ? inBothOrders(() => candidate(source))
        : null;
    if (single !== null)
      assert.deepEqual(diagnosed(single), diagnosed(result), `${record.name}: the one-file route`);
    if (result.plan === null) continue;
    plans += 1;
    if (request.files.some((file) => someNode(file.program, unrun))) continue;
    // each file's discharges and checked stores, by rule, from its own source and its record's entries (a construct the
    // rules do not cover fails here, named); the first file's syntax serves every evaluation of it below
    const derivedFiles = request.files.map((file) => {
      try {
        const fileSyntax = syntaxOf(file.source);
        // (with every file's syntax, whose `global function`s its calls may name)
        const project = request.files.map((each) => syntaxOf(each.source));
        return [
          fileSyntax,
          derive(fileSyntax, recordOfFile(record.expected, file.path), project),
        ] as const;
      } catch (error) {
        if (error instanceof Underivable)
          throw new Error(`${record.name}: ${file.path} underivable: ${error.message}`);
        throw error;
      }
    });
    const [syntax, { stores, discharges }] = derivedFiles[0]!;
    const shownFiles =
      twin === null
        ? derivedFiles.map(([, derived]) => derived)
        : twin.written.files.map((file) =>
            derive(
              syntaxOf(file.source),
              recordOfFile(shownRecord, file.path),
              twin.written.files.map((each) => syntaxOf(each.source)),
            ),
          );
    for (const [index, file] of request.files.entries()) {
      const fileDerived = shownFiles[index]!;
      const filePlan = planOfFile(result.plan, file.path);
      assert.deepEqual(
        plannedContent(filePlan, file.source),
        derivedContent(fileDerived.content, file.source),
        `${record.name}: S7 content of ${file.path}`,
      );
      assert.deepEqual(
        plannedStores(filePlan, fileDerived.stores),
        derivedStores(fileDerived.stores),
        `${record.name}: the checked stores of ${file.path}`,
      );
    }
    if (single !== null) {
      assert.deepEqual(
        plannedContent(single.plan!, source),
        derivedContent(shownFiles[0]!.content, source),
        `${record.name}: one-file S7 content`,
      );
      assert.deepEqual(
        plannedStores(single.plan!, shownFiles[0]!.stores),
        derivedStores(shownFiles[0]!.stores),
        `${record.name}: the one-file route's`,
      );
    }
    // runs: the original under every assignment of its host input (in the domain's order), each run once, predicted
    // stopping at its first failing check and evaluated through every check (for the discharges)
    if (RUNS_HELD.has(record.name) || unrunTransfer(record)) continue;
    const plan = result.plan;
    // (across the record's files, from its first: a transfer starts the file it names, `derived-transfers.ts`)
    const project = request.files.map((file, index) => ({
      path: file.path,
      syntax: derivedFiles[index]![0],
      ...derivedFiles[index]![1],
    }));
    const own = assignments(["hostValue"]).map((inputs) => {
      const predicted = evaluateProject(project, inputs).run;
      return {
        inputs,
        ran: cellStopAsDerived(runGlobals(plan, inputs), predicted, plan, cells),
        predicted,
        events: evaluateProject(project, inputs, true).events,
      };
    });
    // the original, as written: each input at the value fitting the earliest check it feeds
    const original =
      own.find(({ events }) => {
        const fed = events.find((event) => event.from.has("hostValue"));
        return fed === undefined || fed.fits;
      }) ?? own[0]!;
    assert.deepEqual(original.ran, original.predicted, `${record.name}: the original`);
    originals.set(record.name, original.ran.failure);
    compared += 1;
    // under every assignment: a violating value stops at its check, as derived
    const observed: { run: PredictedRun; events: readonly CheckEvent[] }[] = [];
    for (const { inputs, ran, predicted, events } of own) {
      assert.deepEqual(
        ran,
        predicted,
        `${record.name}, the original with ${JSON.stringify(inputs)}`,
      );
      observed.push({ run: ran, events });
      runs += 1;
      compared += 1;
    }
    // the companions with the same checked stores, under every assignment of their inputs: of a record of one file,
    // since a companion is its first file's source compiled alone
    const ranCompanions = companionRuns.get(record.name) ?? [];
    for (const companion of record.files.length === 1 ? companions(syntax) : []) {
      const heldAs = `${record.name}, companion ${companion.label}`;
      const held = COMPANIONS_HELD.get(heldAs);
      if (held !== undefined) {
        heldCompanions.add(heldAs);
        // (the refusal as data, so that both orders run)
        const outcome = inBothOrders(() => {
          try {
            return compileSourceWithBackend(
              companion.source,
              { globals: [...companion.globals] },
              CORE_BACKEND,
            ).plan;
          } catch (error) {
            if (error instanceof CandidateOutsideSlice) return error.what;
            throw error;
          }
        });
        if ("refused" in held) {
          assert.equal(outcome, held.refused, `${heldAs}: refused`);
          continue;
        }
        assert.ok(outcome !== null && typeof outcome !== "string", `${heldAs}: a plan`);
        const plan = outcome;
        const { fits, failure, stored } = held;
        for (const inputs of assignments(companion.globals)) {
          const ran = runGlobals(plan, inputs);
          assert.deepEqual(
            { status: ran.status, failure: ran.failure, said: ran.said.map((each) => each.text) },
            Object.values(inputs).every((value) => fits.includes(value))
              ? stored === undefined
                ? { status: "halted", failure: null, said: ["AFTER"] }
                : { status: "failed", failure: stored, said: [] }
              : { status: "failed", failure, said: [] },
            `${heldAs}, with ${JSON.stringify(inputs)}`,
          );
        }
        continue;
      }
      const compiled = insideSlice(() =>
        inBothOrders(() =>
          compileSourceWithBackend(
            companion.source,
            { globals: [...companion.globals] },
            CORE_BACKEND,
          ),
        ),
      );
      const at = `${record.name}, companion ${companion.label}`;
      assert.ok(compiled !== null, `${at}: inside the slice`);
      assert.ok(compiled.plan !== null, `${at}: a plan`);
      const companionSyntax = syntaxOf(companion.source);
      const companionContent = derive(
        companionSyntax,
        recordOfFile(record.expected, record.files[0]!.path),
      ).content;
      // (#4551, ruling 138457: a reserved cell's plan stores and content as its written twin's, its runs the record's)
      const companionRequest = coreRequest(
        [{ path: record.files[0]!.path, source: companion.source }],
        [...companion.globals],
      );
      const twin = companionRequest === null ? null : reservedAsWritten(companionRequest);
      const shown =
        twin === null
          ? { stores, content: companionContent }
          : derive(
              syntaxOf(twin.written.files[0]!.source),
              recordOfFile(compactAnalysis(twin.written), twin.written.files[0]!.path),
            );
      assert.deepEqual(
        plannedStores(compiled.plan, shown.stores),
        derivedStores(shown.stores),
        `${at}: the checked stores`,
      );
      assert.deepEqual(
        plannedContent(compiled.plan, companion.source),
        derivedContent(shown.content, companion.source),
        `${at}: S7 content`,
      );
      const companionCells = cellSites(compiled.plan);
      for (const inputs of assignments(companion.globals)) {
        const predicted = evaluate(companionSyntax, stores, inputs, false, companionContent).run;
        const ran: PredictedRun = cellStopAsDerived(
          runGlobals(compiled.plan, inputs),
          predicted,
          compiled.plan,
          companionCells,
        );
        assert.deepEqual(
          ran,
          predicted,
          `${record.name}, companion ${companion.label}, with ${JSON.stringify(inputs)}`,
        );
        observed.push({
          run: ran,
          events: evaluate(companionSyntax, stores, inputs, true, companionContent).events,
        });
        ranCompanions.push(ran);
        runs += 1;
        compared += 1;
      }
    }
    if (ranCompanions.length > 0) companionRuns.set(record.name, ranCompanions);
    // each discharge classified by the runs: a store's at its value, the runtime's at its use, each by its own check
    for (const discharge of discharges) {
      if (discharge.by === "native" && discharge.what === "representable") {
        classes.set(
          "not violable (representable)",
          (classes.get("not violable (representable)") ?? 0) + 1,
        );
        continue;
      }
      const named =
        discharge.by === "store"
          ? `${discharge.store.valueSo}:${discharge.store.valueEo}`
          : discharge.site;
      // each discharge by its own check's codes, never another's at the same site
      const codes = discharge.by === "store" ? STORE_CODES : (NATIVE_CODES[discharge.what] ?? []);
      const own = (code: string | null): boolean => codes.includes(code);
      const key = `${record.name}#${discharge.by === "store" ? "store" : discharge.what}@${named}`;
      if (classOf.has(key)) continue;
      const what = discharge.by === "store" ? null : discharge.what;
      const ownAt = (event: CheckEvent): boolean =>
        event.site === named &&
        own(event.code) &&
        (event.check === undefined || event.check === what);
      const verdict = observed.some(({ run: ran, events }) => {
        const [code, at] = ran.failure?.split("@") ?? [];
        // (a run's failure is this check's where the first check failing there is this one)
        const failing = events.find((event) => event.site === named && !event.fits);
        return at === named && own(code ?? null) && (failing === undefined || ownAt(failing));
      })
        ? "violable"
        : observed.some(({ events }) => events.some((event) => ownAt(event) && !event.fits))
          ? "preempted"
          : observed.some(({ events }) => events.some(ownAt))
            ? "not violable"
            : "unreachable";
      classOf.set(key, verdict);
      classes.set(verdict, (classes.get(verdict) ?? 0) + 1);
    }
  }
  const counted = [...outside.values()].reduce((sum, count) => sum + count, 0);
  const listed = (map: ReadonlyMap<string, number>): string =>
    [...map]
      .sort((a, b) => b[1] - a[1])
      .map(([what, count]) => `${what} ${count}`)
      .join(", ");
  t.diagnostic(
    `${positive} positive-list records: ${accepted.length} on the candidate route (${projects} of several files), ` +
      `${plans} with a plan, ${runs} ` +
      `runs, ${compared} comparisons with a predicted run (each original's is its fitting assignment's run); ` +
      `discharges: ${listed(classes)}; outside the candidate slice (later port steps): ${listed(outside)}`,
  );
  assert.equal(accepted.length + counted, positive);
  // each project of `projectRecords` went through the loop, not around it
  for (const { name } of projectsOf) assert.ok(accepted.includes(name), name);
  // the literal witnesses of the rules: each class and each original outcome the note names
  // each discharge by its kind and site: two at one site are classified each by its own check
  const verdicts: readonly (readonly [string, string, string])[] = [
    ["cp9-cells/r6-bugs/admission/use-before-overwrite", "integer-use@38:43", "preempted"],
    ["cp9-cells/r6-bugs/admission/use-before-overwrite", "store@12:30", "violable"],
    ["cp9-cells/s4/s6/owner/ingress/dead-consumer", "integer-use@42:47", "unreachable"],
    ["cp9-cells/s4/s6/owner/ingress/dead-consumer", "store@9:23", "violable"],
    ["cp9-cells/s4/followup/fit/literal-mixed-repeat", "integer-use@7:18", "violable"],
    ["cp9-cells/r46/m3/two-ingress-targets", "store@59:63", "violable"],
    ["cp9-cells/r46/m3/two-ingress-targets", "store@80:84", "violable"],
    // a member check and a count at one site: the run fails the member first
    ["cp9-cells/witness/sol-missing-member-direct", "member@54:62", "violable"],
    ["cp9-cells/witness/sol-missing-member-direct", "integer-use@54:62", "preempted"],
    // a check every run passes (an object's own `last` beside a count was its witness before #3979 made it the
    // property's compile error)
    ["cp9-cells/F5/addAll-open", "empty@31:39", "not violable"],
  ];
  assert.deepEqual(
    verdicts.map(([name, at]) => `${name}#${at} ${classOf.get(`${name}#${at}`)}`),
    verdicts.map(([name, at, verdict]) => `${name}#${at} ${verdict}`),
    JSON.stringify(
      [...classOf].filter(([key]) => verdicts.some(([name]) => key.startsWith(`${name}#`))),
    ),
  );
  for (const [name, failure] of [
    ["cp9-cells/X5/outside-definition", "TSR043@28:29"],
    ["cp9-cells/r46/m3/two-ingress-targets", "TSR058@80:84"],
    ["cp9-cells/review/list-position-absent", "TSR025@33:34"],
    ["cp9-cells/r46/m3/empty-index", "TSR025@30:31"],
    ["cp9-cells/s4/followup/fit/literal-mixed-repeat", null],
  ] as const)
    assert.equal(originals.get(name), failure, `${name}: the original`);
  // a companion gives what the original cannot: X5's integer writer and two-ingress-targets' independent inputs halt
  for (const name of ["cp9-cells/X5/outside-definition", "cp9-cells/r46/m3/two-ingress-targets"])
    assert.ok(
      companionRuns
        .get(name)
        ?.some((ran) => ran.status === "halted" && ran.said.at(-1)?.text === "AFTER"),
      `${name}: a fitting companion says AFTER and halts`,
    );
  // a record of the set for each cell of the slice
  for (const name of [
    "cp9-cells/F1/let",
    "cp9-cells/F2/written-pass",
    "cp9-cells/F2/written-fail",
    "cp9-cells/F3/whole",
    "cp9-cells/F12/0",
    "cp9-cells/X1/dead",
    "cp9-cells/X5/outside-definition",
    "cp9-cells/C1/fail",
    "cp9-cells/C2/fail",
    "cp9-cells/A1/fail",
    "cp9-cells/A3/numeric-family",
    "cp9-cells/P7/repeat-zero",
    "cp9-cells/review/list-position-absent",
    "cp9-cells/r8/written-list/mixed",
    "cp9-cells/X3/element",
    "cp9-cells/F13/index",
    "cp9-cells/F13/dict",
    // (the list judgement's compile errors at `${…}`, #3144: reached, so their diagnostics are compared)
    "cp9-cells/C11/nested-list",
    "cp9-cells/witness/astra-interpolated-object-list",
    ...RUNS_HELD.keys(),
  ])
    assert.ok(accepted.includes(name), `${name} inside the slice`);
  assert.deepEqual(
    [...heldCompanions].sort(),
    [...COMPANIONS_HELD.keys()].sort(),
    "each held companion is met",
  );
  assert.deepEqual(
    [...parkedSeen].sort(),
    [...PARKED].map(([name, sites]) => [name, [...sites]]).sort(),
    "each parked error is one PARKED names",
  );
});

test("a two-file project inside the slice: its first file's oracle is the one-file oracle's, its second file's its own", () => {
  // the second file runs nothing inside the slice (no `goto` or `call` reaches it), and holds a checked store of its own
  const second = { path: "part.tease", source: "let late: integer = hostValue\nexit\n" };
  let checked = 0;
  for (const record of readFixture()) {
    if (heldBack(record) !== null || record.files.length !== 1) continue;
    const source = record.files[0]!.source;
    const files = [{ path: "main.tease", source }, second];
    const one = insideSlice(() => candidate(source));
    if (one === null || one.plan === null) continue;
    const both = compileProjectWithBackend(files, OPTIONS, CORE_BACKEND);
    assert.ok(both.plan !== null, record.name);
    const request = coreRequest(files);
    assert.ok(request !== null, record.name);
    if (request.files.some((file) => someNode(file.program, unrun))) continue;
    const projectRecord = compactAnalysis(request);
    // the first file: the one-file oracle's derivation, stores, content and runs
    const syntax = syntaxOf(source);
    const alone = derive(syntax, record.expected);
    const first = derive(syntax, recordOfFile(projectRecord, "main.tease"));
    assert.deepEqual(derivedStores(first.stores), derivedStores(alone.stores), record.name);
    assert.deepEqual(
      derivedContent(first.content, source),
      derivedContent(alone.content, source),
      record.name,
    );
    const firstPlan = planOfFile(both.plan, "main.tease");
    assert.deepEqual(plannedStores(firstPlan), plannedStores(one.plan), record.name);
    assert.deepEqual(
      plannedContent(firstPlan, source),
      plannedContent(one.plan, source),
      record.name,
    );
    for (const inputs of assignments(["hostValue"]))
      assert.deepEqual(runGlobals(both.plan, inputs), runGlobals(one.plan, inputs), record.name);
    // the second file: its own stores, derived from its source and its entries of the project's record
    const secondDerived = derive(syntaxOf(second.source), recordOfFile(projectRecord, second.path));
    assert.deepEqual(
      plannedStores(planOfFile(both.plan, second.path), secondDerived.stores),
      derivedStores(secondDerived.stores),
      record.name,
    );
    assert.equal(secondDerived.stores.length, 1, record.name);
    checked += 1;
  }
  assert.ok(checked >= 50, `${checked} records`);
});

test("the S7 oracle derives receiving written types and observes native discharges", () => {
  for (const [prefix, initializer] of [
    ["let out: number = ", 'fromJson("2.5", default: 0, files: false)'],
    ["let out: number = ", 'load("count", default: 0)'],
    ["let out: number? = 0\nout = ", 'fromJson("2.5", default: null, files: false)'],
    ["let out: number? = 0\nout = ", 'load("count", default: 0)'],
    ["let out: number? = ", 'fromJson("null", default: 0, files: false)'],
  ] as const) {
    const source = `${prefix}${initializer}\nsay out\nexit\n`;
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null);
    const syntax = syntaxOf(source);
    const derived = derive(syntax, compactAnalysis(request));
    const owner = `${prefix.length}:${source.indexOf("\n", prefix.length)}`;
    assert.deepEqual(
      derivedContent(derived.content, source),
      [
        initializer.startsWith("load")
          ? `load ${owner} ${prefix.includes("number?") ? "null|number" : "number"} repair=true`
          : `expected ${owner} ${prefix.includes("number?") ? "null|number" : "number"}`,
      ],
      source,
    );
    const compiled = candidate(source);
    assert.ok(compiled.plan !== null, source);
    assert.deepEqual(
      plannedContent(compiled.plan, source),
      derivedContent(derived.content, source),
      source,
    );
    assert.deepEqual(
      runGlobals(compiled.plan, {}),
      evaluate(syntax, derived.stores, {}, false, derived.content).run,
      source,
    );
  }
  for (const operand of ['load("count", default: 0)', 'fromJson("1", default: 0, files: false)']) {
    const source = `say ${operand}\nexit\n`;
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null);
    const syntax = syntaxOf(source);
    const derived = derive(syntax, compactAnalysis(request));
    const ingress = derived.discharges.filter(
      (entry) => entry.by === "native" && entry.what === "typed-ingress",
    );
    assert.equal(ingress.length, 1, source);
    const predicted = evaluate(syntax, derived.stores, {}, false, derived.content);
    assert.ok(
      predicted.events.some((event) => event.site === `4:${source.indexOf("\n")}` && event.fits),
      source,
    );
    const compiled = candidate(source);
    assert.ok(compiled.plan !== null, source);
    assert.deepEqual(runGlobals(compiled.plan, {}), predicted.run, source);
  }
  for (const access of ["v.first", "v.last", "v[0]"]) {
    const source = `let v = hostValue\nlet out: integer = ${access}\nsay out\nexit\n`;
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null);
    const syntax = syntaxOf(source);
    const derived = derive(syntax, compactAnalysis(request));
    const accessSite = `${source.indexOf(access)}:${source.indexOf(access) + access.length}`;
    assert.ok(
      derived.discharges.some(
        (entry) => entry.by === "native" && entry.what === "member" && entry.site === accessSite,
      ),
      source,
    );
    if (access !== "v[0]")
      assert.ok(
        derived.discharges.some(
          (entry) => entry.by === "native" && entry.what === "empty" && entry.site === accessSite,
        ),
        source,
      );
    const compiled = candidate(source);
    assert.ok(compiled.plan !== null, source);
    for (const hostValue of [
      null,
      { kind: "list", items: [] },
      { kind: "list", items: [2] },
      { kind: "set", items: [] },
      { kind: "dict", entries: [] },
    ] satisfies SerializableRuntimeValue[]) {
      const predicted = evaluate(syntax, derived.stores, { hostValue }, false, derived.content);
      assert.deepEqual(
        runGlobals(compiled.plan, { hostValue }),
        predicted.run,
        `${access}: ${JSON.stringify(hostValue)}`,
      );
      if (hostValue?.kind === "list" && hostValue.items.length === 0)
        assert.equal(
          predicted.run.failure,
          access === "v[0]"
            ? `TSR025@${source.indexOf("0]")}:${source.indexOf("0]") + 1}`
            : `TSR018@${accessSite}`,
          source,
        );
    }
  }
});

/**
 * C11 (#3144, V30 §16): a held list of outside data at `${…}` owes `${…}`'s element check at the operand, a `shown`
 * discharge; the run shows a text and stops at the operand for an object, as the derived run predicts.
 */
test("the S7 oracle derives a held list's element check at `${…}`, which the run keeps (#3144)", () => {
  const source = 'let xs = [hostValue]\nsay "${xs}"\nexit\n';
  const at = "28:30";
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const syntax = syntaxOf(source);
  const derived = derive(syntax, compactAnalysis(request));
  assert.ok(
    derived.discharges.some(
      (entry) => entry.by === "native" && entry.what === "shown" && entry.site === at,
    ),
    JSON.stringify(derived.discharges),
  );
  const compiled = inBothOrders(() => candidate(source));
  assert.ok(compiled.plan !== null);
  for (const [hostValue, failure] of [
    ["text", null],
    [{ kind: "object", properties: [{ name: "n", value: 9 }] }, `TSV042@${at}`],
  ] satisfies [SerializableRuntimeValue, string | null][]) {
    const predicted = evaluate(syntax, derived.stores, { hostValue }, false, derived.content);
    assert.equal(predicted.run.failure, failure, JSON.stringify(hostValue));
    assert.deepEqual(
      runGlobals(compiled.plan, { hostValue }),
      predicted.run,
      JSON.stringify(hostValue),
    );
  }
});

const cases = [
  ["let p = {n: 1}\np = hostValue\nsay p.n\nexit\n", "store", "{n: integer}"],
  [
    "let p = {stats: {n: 1}}\np = hostValue\nsay p.stats.n\nexit\n",
    "store",
    "{stats: {n: integer}}",
  ],
  ["let p: object = {n: 1}\np = hostValue\nsay p.n\nexit\n", "store", "{}"],
  // a copied written `object` stays any object below it, its neighbours restricted, no field read (#1215)
  ['let typed: object = {n: 1}\nlet p = typed\np = hostValue\nsay "DONE"\nexit\n', "store", "{}"],
  [
    'let typed: object? = {n: 1}\nlet p = typed\np = hostValue\nsay "DONE"\nexit\n',
    "store",
    "null|{}",
  ],
  [
    'let typed: object[] = [{n: 1}]\nlet p = typed\np = hostValue\nsay "DONE"\nexit\n',
    "store",
    "list<{}>",
  ],
  [
    'let typed: object = {n: 1}\nlet a = typed\nlet b = a\nlet p = b\np = hostValue\nsay "DONE"\nexit\n',
    "store",
    "{}",
  ],
  [
    'let typed: object = {n: 1}\nlet rec = {o: typed}\nlet p = rec.o\np = hostValue\nsay "DONE"\nexit\n',
    "store",
    "{}",
  ],
  [
    'let typed: object = {n: 1}\nlet p = {o: typed}\np = hostValue\nsay "DONE"\nexit\n',
    "store",
    "{o: {}}",
  ],
  [
    'let typed: object = {n: 1}\nlet count: integer = 2\nlet p = {c: count, o: typed}\np = hostValue\nsay "DONE"\nexit\n',
    "store",
    "{c: integer, o: {}}",
  ],
  ['let rec = {n: 1}\nlet p = rec\np = hostValue\nsay "DONE"\nexit\n', "store", "{n: integer}"],
  // a written `list` destination's open element takes a typed parse's open default (#1218)
  [
    'let p: list = fromJson(hostValue, default: [], files: false)\nsay "DONE"\nexit\n',
    "expected",
    "list<any>",
  ],
  [
    "let p = fromJson(hostValue, default: [{stats: {n: 0}}, {stats: {n: 1.5}}], files: false)\nsay p[0].stats.n\nexit\n",
    "expected",
    "list<{stats: {n: number}}>",
  ],
  [
    'let p = fromJson(hostValue, default: fromJson("{}", default: {n: 0}, files: false), files: false)\nsay p.n\nexit\n',
    "expected",
    "{n: integer}",
  ],
  [
    'let p = fromJson(hostValue, default: load("p", default: {n: 0}), files: false)\nsay p.n\nexit\n',
    "expected",
    "{n: integer}",
  ],
  [
    "let xs: number[] = [fromJson(hostValue, default: 0, files: false)]\nsay xs[0]\nexit\n",
    "expected",
    "number",
  ],
  [
    'let n: number? = fromJson(hostValue, default: 0, files: false) otherwise fromJson("2.5", default: 0, files: false)\nsay n\nexit\n',
    "expected",
    "null|number",
  ],
  [
    // a `null` field of the default that nothing else types stays unknown (ADR 0021 2.6)
    "let p = fromJson(hostValue, default: {n: null, m: 0}, files: false)\nsay p.m\nexit\n",
    "expected",
    `{n: ${derivedText({ kind: "kinds", kinds: VALUE_KIND_NAMES })}, m: integer}`,
  ],
  // a written `object` reads the default's properties with their types and keeps every other key, at every level of
  // it, as an optional's member and as a list's element (#1223)
  [
    "let p: object = fromJson(hostValue, default: {n: 0, k: null}, files: false)\nsay p.n\nsay p.m\nexit\n",
    "expected",
    `{n: integer, k: ${derivedText({ kind: "kinds", kinds: VALUE_KIND_NAMES })}, ...}`,
  ],
  [
    'let p: object = load("p", default: {n: 0})\nsay p.n\nexit\n',
    "load",
    "{n: integer, ...} repair=true",
  ],
  [
    'let p: object? = fromJson(hostValue, default: {a: {n: 0}, xs: [{m: 1.5}]}, files: false)\nsay "DONE"\nexit\n',
    "expected",
    "null|{a: {n: integer, ...}, xs: list<{m: number, ...}>, ...}",
  ],
  [
    'let p: object[] = fromJson(hostValue, default: [{n: 0}], files: false)\nsay "DONE"\nexit\n',
    "expected",
    "list<{n: integer, ...}>",
  ],
] as const;
const inputs: readonly SerializableRuntimeValue[] = [
  // the fixture route's domain
  2,
  "text",
  true,
  2.5,
  null,
  "null",
  "1.5",
  "{}",
  '{"n":3}',
  '{"stats":{"n":3}}',
  // (#1223: other keys beside a wrong or missing field, at two levels and in a list)
  '{"n":"text","m":1}',
  '{"a":{"n":"text","extra":2},"xs":[{"m":2,"z":3}],"other":3}',
  '[{"n":1,"m":2}]',
  { kind: "object", properties: [{ name: "n", value: 3 }] },
  { kind: "object", properties: [{ name: "n", value: "bad" }] },
  {
    kind: "object",
    properties: [
      { name: "stats", value: { kind: "object", properties: [{ name: "n", value: 3 }] } },
    ],
  },
  // (#1215: an absent field, a fresh object, lists, a nested field and a misfitting field beside)
  { kind: "object", properties: [] },
  { kind: "object", properties: [{ name: "m", value: true }] },
  { kind: "list", items: [{ kind: "object", properties: [{ name: "n", value: "bad" }] }] },
  { kind: "list", items: [2] },
  {
    kind: "object",
    properties: [
      { name: "c", value: 1 },
      { name: "o", value: { kind: "object", properties: [{ name: "n", value: "bad" }] } },
    ],
  },
  {
    kind: "object",
    properties: [
      { name: "c", value: "bad" },
      { name: "o", value: { kind: "object", properties: [{ name: "n", value: 1 }] } },
    ],
  },
  {
    kind: "object",
    properties: [
      { name: "c", value: 1 },
      { name: "o", value: 2 },
    ],
  },
];

test("the S7 oracle derives object admissions and default structures from their source places", () => {
  const failures: string[] = [];
  for (const [source, check, expected] of cases) {
    try {
      const request = coreRequest([{ path: "main.tease", source }]);
      assert.ok(request !== null);
      const syntax = syntaxOf(source);
      const derived = derive(syntax, compactAnalysis(request));
      const content = derivedContent(derived.content, source);
      assert.ok(
        (check === "store"
          ? derivedStores(derived.stores)
          : content.filter((entry) => entry.startsWith(`${check} `))
        ).some((entry) => entry.endsWith(` ${expected}`)),
        source,
      );
      const compiled = inBothOrders(() => candidate(source));
      assert.ok(compiled.plan !== null, source);
      assert.deepEqual(
        plannedStores(compiled.plan, derived.stores),
        derivedStores(derived.stores),
        source,
      );
      assert.deepEqual(plannedContent(compiled.plan, source), content, source);
      for (const hostValue of inputs)
        assert.deepEqual(
          runGlobals(compiled.plan, { hostValue }),
          evaluate(syntax, derived.stores, { hostValue }, false, derived.content).run,
          `${source} with ${JSON.stringify(hostValue)}`,
        );
    } catch (error) {
      failures.push(`${source}\n${error instanceof Error ? error.message : String(error)}`);
    }
  }
  assert.deepEqual(failures, [], failures.join("\n"));
});

/**
 * The derived evaluator against the engine where a value is parenthesised: a count's, an index's and a checked
 * store's failure is sited at the content, as the engine reports it, and the store's checked value span with it.
 */
test("the derived evaluator sites a parenthesised value's failure at its content, as the engine does", () => {
  for (const [source, hostValue, failure] of [
    ['repeat (hostValue) {\n  say "RUN"\n}\nexit\n', 2.5, "TSR043@8:17"],
    ["let xs = [1, 2]\nlet y = xs[(hostValue)]\nexit\n", 0.5, "TSR024@28:37"],
    // (a store's value in parentheses; a literal's cell would stop first at its own check, r4-509)
    ['let out: integer = (hostValue)\nsay "AFTER"\nexit\n', "text", "TSR058@20:29"],
  ] as const) {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request !== null, source);
    const syntax = syntaxOf(source);
    const { stores } = derive(syntax, compactAnalysis(request));
    const compiled = inBothOrders(() => candidate(source));
    assert.ok(compiled.plan !== null, source);
    assert.deepEqual(plannedStores(compiled.plan, stores), derivedStores(stores), source);
    const ran = runGlobals(compiled.plan, { hostValue });
    assert.equal(ran.failure, failure, source);
    assert.deepEqual(ran, evaluate(syntax, stores, { hostValue }).run, source);
  }
});
