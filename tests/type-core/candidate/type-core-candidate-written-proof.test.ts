// #4210: a written place's guard from a proved store is chosen on its component's completed solve. Each row of the
// family (`written-proof-manifest.ts`) gives one answer in the four held modes, and it is V30's answer stated from the
// row's tuple: a plan with its checks, its every diagnostic and its runs, or the errors at the row's lines. A known
// departure from V30 is held by its issue: the route gives the held answer, and not V30's.

import assert from "node:assert/strict";
import test from "node:test";

import type { InstructionPlan } from "../../../src/plan/model.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import {
  generatedRows,
  type Answer,
  type Check,
  type Diagnostic,
  type Planned,
  type WrittenProofRow,
} from "../../helpers/type-core/written-proof-family.js";
import {
  manifestTuples,
  WRITTEN_PROOF_MODES,
  WRITTEN_PROOF_NAMED,
} from "../../helpers/type-core/written-proof-manifest.js";
import { namedRows } from "../../helpers/type-core/written-proof-named.js";

type Route = ReturnType<typeof publishedRoute>;

const ROWS = [...generatedRows(), ...namedRows()];
const MODES = WRITTEN_PROOF_MODES.map((name) => {
  const mode = HELD_MODES.find((each) => each.name === name);
  if (mode === undefined) throw new Error(`no held mode '${name}'`);
  return mode;
});

/** A check's identity: its field, line, the checked type's members in order, and its place. */
const checkKey = (
  check: Pick<Check, "field" | "type" | "place"> & { readonly line: number | null },
): string =>
  `${check.field}@${check.line}:${check.type.split("|").sort().join("|")}:${check.place}`;

/** A diagnostic's identity: its severity, code and line. */
const diagnosticKey = (d: Omit<Diagnostic, "severity"> & { readonly severity: string }): string =>
  `${d.severity} ${d.code}@${d.line}`;

/** Where the route's diagnostics depart from `expected`, each counted: one missing, one it may not give. */
function diagnosticDepartures(expected: readonly Diagnostic[], route: Route): string[] {
  const left = route.diagnostics.map((d) =>
    diagnosticKey({ severity: d.severity, code: d.code, line: d.span.start.line + 1 }),
  );
  const missing: string[] = [];
  for (const key of expected.map(diagnosticKey)) {
    const at = left.indexOf(key);
    if (at < 0) missing.push(key);
    else left.splice(at, 1);
  }
  return [...missing.map((key) => `no ${key}`), ...left.map((key) => `a ${key} it may not give`)];
}

/**
 * Where a plan departs from `planned`: a check it must run and does not, one it may not run, a run that ends otherwise
 * (halted where it fails at none of its lines, failed at one of them where it has some).
 */
function planDepartures(planned: Planned, plan: InstructionPlan): string[] {
  const checks = planCheckList(plan).map((check) =>
    checkKey({ ...check, type: check.type ?? "", place: check.place ?? "" }),
  );
  const required = planned.checks.map(checkKey);
  const allowed = new Set([...required, ...planned.allowed.map(checkKey)]);
  const problems = [
    ...required.filter((key) => !checks.includes(key)).map((key) => `no check ${key}`),
    ...checks.filter((key) => !allowed.has(key)).map((key) => `a check ${key} it may not run`),
  ];
  for (const fixture of planned.runs) {
    const ran = firstStop(plan, { globals: fixture.globals });
    const says = ran.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
    const failure = ran.events.find((event) => event.kind === "runtimeFailure");
    const failsAt = failure === undefined ? null : failure.span.start.line + 1;
    const status = ran.status;
    const fits =
      fixture.failsAt.length === 0
        ? status === "halted"
        : status === "failed" && failsAt !== null && fixture.failsAt.includes(failsAt);
    if (!fits || JSON.stringify(says) !== JSON.stringify(fixture.says))
      problems.push(
        `with ${JSON.stringify(fixture.globals)} says ${JSON.stringify(says)} and ends ${status} at ${failsAt}, ` +
          `not ${JSON.stringify(fixture.says)} and ${fixture.failsAt.length === 0 ? "halted" : `failed at [${fixture.failsAt.join(", ")}]`}`,
      );
  }
  return problems;
}

/** Where `answer` and the route's result differ, each as a sentence; none where it gives that answer. */
function departures(answer: Answer, route: Route): string[] {
  if (route.plan === "outside")
    return answer.verdict === "refused" && answer.what === route.outside
      ? []
      : [`refused "${route.outside}"`];
  if (answer.verdict === "refused") return ["not refused"];
  const lines = (severity: string): number[] =>
    route.diagnostics.filter((d) => d.severity === severity).map((d) => d.span.start.line + 1);
  const errors = lines("error");
  const shown = route.diagnostics
    .map((d) => `${d.severity} ${d.code}@${d.span.start.line + 1}`)
    .join(", ");
  if (answer.verdict === "limit")
    return route.plan === null && route.diagnostics.some((d) => d.code === "TSC012")
      ? []
      : [`no TSC012: ${shown}`];
  if (answer.verdict === "error") {
    if (route.plan !== null) return [`a plan: ${shown}`];
    if (answer.diagnostics !== undefined) return diagnosticDepartures(answer.diagnostics, route);
    const allowed = new Set([...answer.sites, ...answer.omissible]);
    return [
      ...errors
        .filter((line) => !allowed.has(line))
        .map((line) => `an error at line ${line}: ${shown}`),
      ...answer.sites
        .filter((line) => !errors.includes(line))
        .map((line) => `no error at line ${line}: ${shown}`),
    ];
  }
  if (route.plan === null) return [`no plan: ${shown}`];
  const warned =
    answer.verdict === "warned" && !lines("warning").includes(answer.at)
      ? [`no warning at line ${answer.at}: ${shown}`]
      : [];
  return [
    ...warned,
    ...diagnosticDepartures(answer.diagnostics, route),
    ...planDepartures(answer, route.plan),
  ];
}

/** The row's problems: modes that differ, its answer's departures, a hold that no longer departs. */
function problemsOf(row: WrittenProofRow): string[] {
  const files = [{ path: "main.tease", source: row.source }];
  const results = MODES.map((mode) =>
    mode.run(() => publishedRoute(files, row.globals, row.limit)),
  );
  const texts = results.map((result) => result.text);
  const differing = MODES.filter((_, index) => texts[index] !== texts[0]).map((mode) => mode.name);
  if (differing.length > 0)
    return [`${row.name}: ${differing.join(", ")} differ from ${MODES[0]!.name}`];
  const route = results[0]!;
  if (row.held === undefined)
    return departures(row.expected, route).map((problem) => `${row.name}: ${problem}`);
  return [
    ...departures(row.held.route, route).map(
      (problem) => `${row.name} (held, ${row.held!.issue}): ${problem}`,
    ),
    ...(departures(row.expected, route).length === 0
      ? [`${row.name}: gives V30's answer; its hold with ${row.held.issue} goes`]
      : []),
  ];
}

test("the family's rows are its manifest's tuples and named rows, each once, in the four held modes", () => {
  assert.deepEqual(
    HELD_MODES.map((mode) => mode.name),
    WRITTEN_PROOF_MODES,
  );
  const names = ROWS.map((row) => row.name);
  assert.equal(new Set(names).size, names.length, "a row's name repeats");
  assert.deepEqual([...names].sort(), [...manifestTuples(), ...WRITTEN_PROOF_NAMED].sort());
});

const GROUPS = [
  ...new Set(ROWS.map((row) => (row.name.includes("/") ? row.name.split("/")[0]! : "named"))),
];
for (const group of GROUPS)
  test(`${group}: each row gives V30's answer, or its hold's, in all four modes`, () => {
    const rows = ROWS.filter(
      (row) => (row.name.includes("/") ? row.name.split("/")[0] : "named") === group,
    );
    assert.deepEqual(rows.flatMap(problemsOf), []);
  });
