// What a `switch` arm knows against its conjunction (#2674): the rows of the sampled case forms, positions and
// subjects, and the one rule that judges a row, which the switch-cases test reads on its rows and the evidence on all.
import { compileProjectWithBackend } from "../../src/compiler.js";
import { REPEAT_COUNT_RULE } from "../../src/loop-rules.js";
import {
  createSerializableList,
  createSerializableObject,
} from "../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { CORE_BACKEND, CandidateOutsideSlice } from "../../src/type-inference/core/backend.js";
import { planCheckList } from "./plan-checks.js";
import { firstStop } from "./type-core/emitted-build.js";
import { MODES, inMode, type Mode } from "./type-core-oracles-modes.js";
import { routeRow, type RouteSpec } from "./type-core-switch-routes.js";

/** A case form: its head, and its test as an `if` writes it (a range as its comparison pair). */
interface CaseForm {
  readonly head: string;
  readonly test: (s: string) => string;
  /**
   * The test as the case matches at run time, where it differs: a value that is not a number matches no range. It
   * reads a stored truth value its `setup` sets, so it narrows nothing and the read's type stays the conjunction's.
   */
  readonly match?: (s: string) => string;
  readonly setup?: (s: string) => string;
  /** The own arm's test, where it differs: `null` beside other values tests nothing there (V30 §32). */
  readonly own?: (s: string) => string;
  readonly list?: true;
}

const equals =
  (...values: string[]) =>
  (s: string): string =>
    values.map((value) => `${s} == ${value}`).join(" or ");

/**
 * The sampled case forms: `is` and `is not` of eight types, a number, text, each truth value and both, `null` alone and
 * beside a number, and a range with each end; no duration, angle or signed literal.
 */
const CASE_FORMS: ReadonlyMap<string, CaseForm> = new Map([
  ...[
    "integer",
    "number",
    "string",
    "list[integer]",
    "list[number]",
    "list[integer?]",
    "list[string]",
    "list",
  ].flatMap((type): [string, CaseForm][] => {
    const list = type.startsWith("list") ? ({ list: true } as const) : {};
    return [
      [`is ${type}`, { head: `is ${type}`, test: (s) => `${s} is ${type}`, ...list }],
      [`is not ${type}`, { head: `is not ${type}`, test: (s) => `${s} is not ${type}`, ...list }],
    ];
  }),
  ...["1", '"t"', "true", "false", "null"].map((value): [string, CaseForm] => [
    value,
    { head: value, test: equals(value) },
  ]),
  ["true, false", { head: "true, false", test: equals("true", "false") }],
  ["null, 1", { head: "null, 1", test: equals("null", "1"), own: equals("1") }],
  ...(
    [
      ["2..3", "<"],
      ["2..=3", "<="],
    ] as const
  ).map(([head, below], index): [string, CaseForm] => [
    head,
    {
      head,
      test: (s) => `${s} >= 2 and ${s} ${below} 3`,
      match: () => `inRange${index}`,
      setup: (s) =>
        `let inRange${index} = false\nif ${s} is number and ${s} >= 2 and ${s} ${below} 3 { inRange${index} = true }`,
    },
  ]),
]);

/** The switched value: a variable, a stable path or an element of the host's value; a variable of joined writes. */
const SUBJECTS: ReadonlyMap<string, readonly [string, string]> = new Map([
  ["variable", ["n", "let n = hostValue"]],
  ["property", ["box.n", "let box = {n: hostValue}"]],
  ["element", ["xs[0]", "let xs = [hostValue]"]],
  ["joined", ["n", "let n: integer? = 1\nif hostValue == 1 { n = null }"]],
]);

/**
 * The host values a row runs with: `null`, numbers (0, 1, 2, 3 and a fraction), text, a truth value, a list of each,
 * an empty, a mixed and a nested list, a list of lists, an object.
 */
const DOMAIN: readonly SerializableRuntimeValue[] = [
  null,
  0,
  1,
  2,
  3,
  2.5,
  "t",
  true,
  ...[null, 1, 2.5, "t", true].map((item) => createSerializableList([item])),
  createSerializableList([]),
  createSerializableList([1, "t"]),
  createSerializableList([createSerializableList([1]), createSerializableList(["t"])]),
  createSerializableList([createSerializableList([1])]),
  createSerializableObject([{ name: "k", value: 1 }]),
];

/**
 * The run-time faults that can be about a value's kind at the read (`docs/runtime/ERRORS.md`); `TSR043` is not where
 * the count is a whole number (its sign or size, `ofKind`). `kindFault`'s uses below say where the judge accepts one.
 */
const KIND_FAULTS: ReadonlySet<string> = new Set([
  "TSR008",
  "TSR009",
  "TSR024",
  "TSR026",
  "TSR027",
  "TSR043",
  "TSR058",
]);

/**
 * A row's texts: a `switch` with the read in one arm and that arm's conjunction, or a route row's `switch` with the
 * read in an arm or after it and its `if` chain twin.
 */
export interface ConjunctionRow {
  readonly name: string;
  readonly source: string;
  readonly conjunction: string;
  /** The conjunction as the cases match at run time, where it differs. */
  readonly matching: string | null;
  readonly read: string;
  readonly scalar: boolean;
}

function conjunctionRow(
  position: "own" | "later" | "default",
  first: string,
  second: string,
  subject: string,
): ConjunctionRow {
  const [s, declared] = SUBJECTS.get(subject)!;
  // (the own arm's second case, `7`, is no form of the product: it overlaps none of them)
  const [a, b] = [
    CASE_FORMS.get(first)!,
    CASE_FORMS.get(second) ?? { head: second, test: equals(second) },
  ];
  const scalar = a.list !== true && b.list !== true;
  const read = scalar ? `repeat ${s} {}` : `repeat ${s}[0] {}`;
  const arm = `{\nsay "r"\n${read}\n}`;
  const body = (index: number): string =>
    ["own", "later", "default"][index] === position ? arm : `{\nsay "${index}"\n}`;
  const condition = (test: (form: CaseForm) => string, own: (form: CaseForm) => string): string =>
    position === "own"
      ? own(a)
      : position === "later"
        ? `not (${test(a)}) and (${test(b)})`
        : `not (${test(a)}) and not (${test(b)})`;
  const matched = (form: CaseForm): string => (form.match ?? form.test)(s);
  const conjunction = condition(
    (form) => form.test(s),
    (form) => (form.own ?? form.test)(s),
  );
  const matching = condition(matched, matched);
  const ifOf = (test: string): string => `${declared}\nif ${test} ${arm}\nexit\n`;
  const setups = [...new Set((position === "own" ? [a] : [a, b]).map((form) => form.setup?.(s)))];
  const stored = (test: string): string =>
    [
      declared,
      ...setups.filter((line) => line !== undefined),
      `if ${test} ${arm}`,
      "exit",
      "",
    ].join("\n");
  return {
    name: `${position}: case ${a.head}, case ${b.head}; ${subject}`,
    source: `${declared}\nswitch ${s} {\ncase ${a.head} ${body(0)}\ncase ${b.head} ${body(1)}\ndefault ${body(2)}\n}\nexit\n`,
    conjunction: ifOf(conjunction),
    matching: matching === conjunction ? null : stored(matching),
    read,
    scalar,
  };
}

/** A generated row: its name and what the judge writes its `switch`, conjunction and reference from. */
interface RowSpec {
  readonly name: string;
  readonly position: "own" | "later" | "default";
  readonly first: string;
  readonly second: string;
  readonly subject: string;
}

/** Every row: per subject and form, the own arm once (beside `case 7`), and a later arm and `default` per pair. */
export function conjunctionRows(): RowSpec[] {
  const rows: RowSpec[] = [];
  const spec = (
    position: RowSpec["position"],
    first: string,
    second: string,
    subject: string,
  ): RowSpec => ({
    name: conjunctionRow(position, first, second, subject).name,
    position,
    first,
    second,
    subject,
  });
  for (const subject of SUBJECTS.keys())
    for (const first of CASE_FORMS.keys()) {
      rows.push(spec("own", first, "7", subject));
      for (const second of CASE_FORMS.keys())
        for (const position of ["later", "default"] as const)
          rows.push(spec(position, first, second, subject));
    }
  return rows;
}

type Compiled = ReturnType<typeof compileProjectWithBackend>;

/** A compiled source on the public candidate route in a mode, or the slice's refusal by name. */
function compiledCore(source: string, mode: Mode): Compiled | string {
  try {
    return inMode(mode, () =>
      compileProjectWithBackend(
        [{ path: "main.tease", source }],
        { globals: ["hostValue"] },
        CORE_BACKEND,
      ),
    );
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return `refused: ${error.what}`;
    throw error;
  }
}

/** The read's answer: the plan's presence, its diagnostics and checks, and the errors on other lines with theirs. */
interface ReadAnswer {
  readonly planned: boolean;
  readonly diagnostics: readonly string[];
  readonly checks: readonly string[];
  readonly elsewhere: readonly { readonly code: string; readonly line: number }[];
}

function readAnswer(result: Compiled, source: string, read: string): ReadAnswer {
  const line = source.split("\n").indexOf(read) + 1;
  return {
    planned: result.plan !== null,
    diagnostics: result.diagnostics
      .filter((diagnostic) => diagnostic.span.start.line + 1 === line)
      .map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
    checks:
      result.plan === null
        ? []
        : planCheckList(result.plan)
            .filter((check) => check.line === line)
            // (the switch and its conjunction place the read on other lines and offsets)
            .map(({ line: _l, offset: _o, end: _e, ...check }) => JSON.stringify(check)),
    elsewhere: result.diagnostics
      .filter(
        (diagnostic) => diagnostic.severity === "error" && diagnostic.span.start.line + 1 !== line,
      )
      .map((diagnostic) => ({ code: diagnostic.code, line: diagnostic.span.start.line + 1 })),
  };
}

/**
 * A run with one host value: whether the arm runs, a fault's code and place (the read, another line, none), and
 * whether that fault is about the read value's kind.
 */
interface ArmRun {
  readonly reached: boolean;
  readonly fault: string | null;
  readonly atRead: boolean;
  readonly ofKind: boolean;
}

/** Whether a `TSR043` message shows a whole number: a count below 0 or too large, its sign or size, not its kind. */
function signOrSize(message: string): boolean {
  const prefix = `${REPEAT_COUNT_RULE}, but `;
  const shown = message.startsWith(prefix)
    ? /^(?:'[^']*'|this) is (\S+?)\.(?: |$)/.exec(message.slice(prefix.length))?.[1]
    : undefined;
  return shown !== undefined && Number.isInteger(Number(shown));
}

/** Each value's run. */
function armRuns(
  plan: NonNullable<Compiled["plan"]>,
  source: string,
  read: string,
): readonly ArmRun[] {
  const line = source.split("\n").indexOf(read) + 1;
  return DOMAIN.map((value) => {
    const { events } = firstStop(plan, { globals: { hostValue: value } });
    const fault = events.find((event) => event.kind === "runtimeFailure");
    const reached = events.some((event) => event.kind === "say" && event.text === "r");
    if (fault?.kind !== "runtimeFailure")
      return { reached, fault: null, atRead: false, ofKind: false };
    const atRead = fault.span.start.line + 1 === line;
    return {
      reached,
      fault: fault.code,
      atRead,
      ofKind:
        atRead &&
        KIND_FAULTS.has(fault.code) &&
        !(fault.code === "TSR043" && signOrSize(fault.message)),
    };
  });
}

/** A fault of the value's kind at the read. */
const kindFault = (one: ArmRun): boolean => one.ofKind;

/** Each value's first fault in a plan's run: its code and line, or `null`. */
function faultsOf(
  plan: NonNullable<Compiled["plan"]>,
): readonly ({ readonly code: string; readonly line: number } | null)[] {
  return DOMAIN.map((value) => {
    const { events } = firstStop(plan, { globals: { hostValue: value } });
    const fault = events.find((event) => event.kind === "runtimeFailure");
    return fault?.kind === "runtimeFailure"
      ? { code: fault.code, line: fault.span.start.line + 1 }
      : null;
  });
}

/** A row's kind, and what fails it. */
interface Judged {
  readonly kind: string;
  readonly failures: readonly string[];
}

/**
 * Judges a generated row (`conjunctionRows`, or `routeRows`): it writes the `switch` and its conjunction from the
 * row's spec, with a `conjunctionRows` row's conjunction as the cases match, then compiles them (the `switch` in each
 * of `modes`) and runs them over the domain. What each kind compares, and what it does not, is the table in #3524's
 * tests comment.
 */
export function judged(spec: RowSpec | RouteSpec, modes: readonly Mode[] = MODES): Judged {
  const row =
    "shape" in spec
      ? routeRow(spec)
      : conjunctionRow(spec.position, spec.first, spec.second, spec.subject);
  return judgedRow(row, modes);
}

function judgedRow(row: ConjunctionRow, modes: readonly Mode[]): Judged {
  const failures: string[] = [];
  let errs = "";
  const done = (kind: string): Judged => ({ kind: `${kind}${errs}`, failures });
  const compiled = modes.map((mode) => compiledCore(row.source, mode));
  const first = compiled[0]!;
  const answer = (one: Compiled | string): string =>
    typeof one === "string" ? one : JSON.stringify(readAnswer(one, row.source, row.read));
  if (compiled.some((one) => answer(one) !== answer(first))) failures.push("the modes differ");
  if (typeof first === "string") return done(first);
  const mine = readAnswer(first, row.source, row.read);
  const twin = compiledCore(row.conjunction, MODES[0]!);
  if (typeof twin === "string") {
    failures.push("no conjunction to judge by");
    return done(`the conjunction ${twin}`);
  }
  const theirs = readAnswer(twin, row.conjunction, row.read);
  // (a range's comparison pair errs where its operand may be no number, on the condition's line, as no range case
  // does: the read is still compared, and the runs take the cases' match; on a generated row every comparison on that
  // line is the row's range comparison, so its place is the line)
  const condition = row.conjunction.split("\n").findLastIndex((text) => text.startsWith("if ")) + 1;
  const own = theirs.elsewhere.filter(
    (error) => row.matching !== null && error.code === "TSV043" && error.line === condition,
  );
  const others = theirs.elsewhere.filter((error) => !own.includes(error));
  if (own.length > 0) errs = "; the conjunction's comparison errs (TSV043)";
  if (mine.elsewhere.length > 0 || others.length > 0) {
    // (V30 §32: a case value that repeats or overlaps an earlier one is a compile error, on its case's line)
    const lines = row.source.split("\n");
    const overlap = mine.elsewhere.every(
      (error) => error.code === "TSV048" && lines[error.line - 1]!.startsWith("case "),
    );
    if (overlap && mine.elsewhere.length > 0 && others.length === 0)
      return done(
        "case values that overlap (TSV048): the switch is refused, its read not compared",
      );
    if (
      JSON.stringify(mine.elsewhere.map((e) => e.code)) !==
      JSON.stringify(others.map((e) => e.code))
    )
      failures.push(
        `errors on other lines: the switch ${JSON.stringify(mine.elsewhere)}, the conjunction ${JSON.stringify(others)}`,
      );
  }
  const matching = row.matching === null ? twin : compiledCore(row.matching, MODES[0]!);
  if (typeof matching === "string") {
    failures.push("no reference to judge by");
    return done(`the matching conjunction ${matching}`);
  }
  // (the runs' reference: the conjunction as the cases match; its compile answer is not compared)
  const reference =
    matching.plan === null
      ? null
      : armRuns(matching.plan, row.matching ?? row.conjunction, row.read);
  if (first.plan !== null && twin.plan !== null && reference === null) {
    failures.push("both plan, and the reference does not");
    return done("no planned reference");
  }
  const runs = first.plan === null ? null : armRuns(first.plan, row.source, row.read);
  // (where the conjunction plans, the reference runs as it does on every number; on any other value the bare
  // comparison faults `TSR009` at its place, which no range case does (V30 §32), and the reference holds no `TSR009`;
  // in the own arm of `case null, 1` only the reference reaches it with `null` (the first recorded difference), and
  // the `switch`'s run is compared with the reference's below, as every value's is)
  if (row.matching !== null && twin.plan !== null && reference !== null) {
    const plain = armRuns(twin.plan, row.conjunction, row.read);
    const placed = faultsOf(twin.plan);
    const recorded = row.name.startsWith("own: case null, 1,");
    for (const [index, value] of DOMAIN.entries()) {
      const [bare, ref] = [plain[index]!, reference[index]!];
      if (JSON.stringify(bare) === JSON.stringify(ref)) continue;
      const comparison = placed[index]?.code === "TSR009" && placed[index]!.line === condition;
      if (recorded && value === null && !bare.reached && ref.reached) continue;
      if (typeof value === "number" || !comparison || ref.fault === "TSR009")
        failures.push(
          `with ${JSON.stringify(value)} the reference runs otherwise than the conjunction`,
        );
    }
  }
  const key = (one: ReadAnswer): string =>
    JSON.stringify([one.planned, one.diagnostics, one.checks]);
  if (key(mine) === key(theirs)) {
    if (!mine.planned && !theirs.planned) return done("equal, no plan on either side");
    if (runs === null || reference === null) {
      failures.push("both plan, and no run compares them");
      return done("equal compile answers, no run compared");
    }
    for (const [index, value] of DOMAIN.entries())
      if (JSON.stringify(runs[index]) !== JSON.stringify(reference[index]))
        failures.push(`with ${JSON.stringify(value)} the runs differ`);
    return done("equal");
  }
  const code = (diagnostic: string): string => diagnostic.split(" ")[1]!;
  const codes = new Set(theirs.diagnostics.map(code));
  if (
    !mine.diagnostics.every((diagnostic) => codes.has(code(diagnostic))) ||
    mine.checks.length > theirs.checks.length
  )
    failures.push(`the switch ${key(mine)} is behind its conjunction ${key(theirs)}`);
  const raised = mine.diagnostics.some(
    (diagnostic) => diagnostic.startsWith("error") && !theirs.diagnostics.includes(diagnostic),
  );
  if (raised) {
    if (reference === null) {
      failures.push("an error with no run of the conjunction to show it");
      return done("ahead, an error");
    }
    if (!reference.some((one) => one.reached)) {
      // (the switch without its read runs as the reference without its read: reach and every fault)
      const without = (source: string): readonly ArmRun[] | null => {
        const readless = source.replace(`\n${row.read}`, "");
        const result = compiledCore(readless, MODES[0]!);
        return typeof result === "string" || result.plan === null
          ? null
          : armRuns(result.plan, readless, row.read);
      };
      const [switched, referred] = [without(row.source), without(row.matching ?? row.conjunction)];
      if (switched === null || referred === null)
        failures.push("no run of both without their read");
      else
        for (const [index, value] of DOMAIN.entries())
          if (JSON.stringify(switched[index]) !== JSON.stringify(referred[index]))
            failures.push(`with ${JSON.stringify(value)} the two without their read run otherwise`);
      return done("ahead, an error; no value of the domain reaches the conjunction's arm");
    }
    if (reference.every((one) => !one.reached || kindFault(one)))
      return done("ahead, an error every reaching value faults at");
    // (rule 1.2: the read's decided type is `number`, by two probe compiles, and only numbers reach, each fraction
    // faulting at the read)
    const probe = (type: string): ReadAnswer | null => {
      // (the read's own operand: `repeat X {}`)
      const operand = row.read.slice("repeat ".length, -" {}".length);
      const source = row.source.replace(row.read, `let probe: ${type} = ${operand}`);
      const result = compiledCore(source, MODES[0]!);
      return typeof result === "string"
        ? null
        : readAnswer(result, source, `let probe: ${type} = ${operand}`);
    };
    const [asNumber, asInteger] = [probe("number"), probe("integer")];
    const decided =
      row.scalar &&
      mine.diagnostics.includes("error TSV011") &&
      asNumber !== null &&
      asNumber.diagnostics.length === 0 &&
      asInteger !== null &&
      asInteger.diagnostics.some((diagnostic) => diagnostic.startsWith("error"));
    const numbers = DOMAIN.every((value, index) => {
      const one = reference[index]!;
      return (
        !one.reached || (typeof value === "number" && (Number.isInteger(value) || kindFault(one)))
      );
    });
    if (!decided || !numbers) failures.push("an error neither the runs nor rule 1.2 establish");
    return done("ahead, an error by rule 1.2 (a number at a count)");
  }
  if (runs === null) {
    if (theirs.planned) failures.push("the switch alone has no plan");
    return done("ahead, no plan on either side");
  }
  const proved = mine.diagnostics.length === 0 && mine.checks.length === 0;
  // (without the conjunction's plan, its arm's reach comes from it with the read left out)
  let reach: readonly ArmRun[] | null = null;
  if (reference === null) {
    const source = (row.matching ?? row.conjunction).replace(`\n${row.read}`, "");
    const result = compiledCore(source, MODES[0]!);
    if (typeof result !== "string" && result.plan !== null)
      reach = armRuns(result.plan, source, row.read);
    else failures.push("no run of the conjunction shows its arm's reach");
  }
  let bounds = false;
  for (const [index, value] of DOMAIN.entries()) {
    const one = runs[index]!;
    const other = reference?.[index];
    if (proved && kindFault(one)) failures.push(`proved, yet ${JSON.stringify(value)} faults`);
    if (one.reached !== (other ?? reach?.[index])?.reached)
      failures.push(`${JSON.stringify(value)} reaches one arm only`);
    if (other === undefined) {
      // (against the conjunction without its read: its faults alike; else none but one at the read, of the value's
      // kind only where the switch keeps a warning there)
      const before = reach?.[index]?.fault ?? null;
      if (before !== null) {
        if (one.fault !== before || one.atRead)
          failures.push(
            `with ${JSON.stringify(value)} the conjunction without its read faults otherwise`,
          );
        continue;
      }
      if (one.fault !== null && (!one.atRead || (proved && kindFault(one))))
        failures.push(`with ${JSON.stringify(value)} the switch faults with no run to compare`);
      if (one.fault !== null && !kindFault(one)) bounds = true;
      continue;
    }
    // (a fault of the value's kind the conjunction's run also has; any other fault alike on both, or, at the read,
    // after the conjunction's fault of the value's kind there)
    const same = kindFault(one)
      ? kindFault(other)
      : JSON.stringify(one) === JSON.stringify(other) ||
        (kindFault(other) && (one.fault === null || one.atRead));
    if (!same)
      failures.push(
        `with ${JSON.stringify(value)} the switch runs ${JSON.stringify(one)}, the conjunction ${JSON.stringify(other)}`,
      );
  }
  const reached = runs.some((one) => one.reached);
  const known =
    reference === null
      ? `; the conjunction has no plan${bounds ? ", a fault at the read not of the value's kind" : ""}`
      : "";
  if (!reached)
    return done(
      reference === null
        ? "ahead; the switch's run reaches no value, the conjunction has no plan"
        : "ahead, no value of the domain reaches the arm",
    );
  return done(
    `${proved ? "ahead, proved" : "ahead, warnings within the conjunction's codes and checks"}${known}`,
  );
}
