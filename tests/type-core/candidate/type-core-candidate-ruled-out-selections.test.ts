import assert from "node:assert/strict";
import baseTest from "node:test";

import type { ProjectDiagnostic } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import { WorkLedger } from "../../../src/type-inference/core/budget.js";
import { skipping } from "../../helpers/core-refusals.js";
import { heard, playGenerated } from "../../helpers/generated-play/generated-play.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

const test = skipping(baseTest, import.meta.url);

// A `first`, `last` or `random()` of a list the fold knows empty is TSV043 only where a run can reach it (V30 §§13, 16;
// #7135): a check the core decides keeps it from running. Each row is a guarded script, its plan and diagnostics alike
// in the four modes and that plan played once, and its live twin, which keeps TSV043. The rows share places and
// selections; the build's evidence crosses them whole.

const SELECTIONS = ["first", "last", "random()"] as const;
/** `R` the read; each row's lines, guarded and live. */
const ROWS: Readonly<Record<string, readonly [readonly string[], readonly string[]]>> = {
  length: [
    ["if xs.length > 0 {", "  say R", "}"],
    ["if xs.length >= 0 {", "  say R", "}"],
  ],
  "a known number first": [
    ["let n = 0", "if n < (xs).length {", "  say R", "}"],
    ["let n = 0", "if n <= (xs).length {", "  say R", "}"],
  ],
  "the else of a length test": [
    ["if xs.length == 0 {", '  say "none"', "} else {", "  say R", "}"],
    ["if xs.length != 0 {", '  say "none"', "} else {", "  say R", "}"],
  ],
  "and, or and not": [
    ["if not (xs.length < 1) or false {", "  say R", "}"],
    ["if not (xs.length < 1) or true {", "  say R", "}"],
  ],
  "a type test": [
    ["if xs is integer {", "  say R", "}"],
    ["if xs is not integer {", "  say R", "}"],
  ],
  "a boolean kept": [
    ["let go = false", "if go {", "  say R", "}"],
    ["let go = true", "if go {", "  say R", "}"],
  ],
  "another list's length": [
    ["let ys: list[string] = []", "if ys.length > 0 {", "  say R", "}"],
    ["let ys: list[string] = []", "if ys.length == 0 {", "  say R", "}"],
  ],
  "a branch that leaves": [
    ["if xs.length == 0 {", '  say "end"', "  exit", "}", "say R"],
    ["if xs.length > 0 {", '  say "end"', "  exit", "}", "say R"],
  ],
  while: [
    ["while xs.length > 0 {", "  say R", "  break", "}"],
    ["while xs.length == 0 {", "  say R", "  break", "}"],
  ],
  for: [
    ["for x in xs {", "  say R", "}"],
    ['for x in ["a"] {', "  say R", "}"],
  ],
  "the right of and": [
    ["if xs.length > 0 and R.length > 0 {", '  say "a"', "}"],
    ["if xs.length == 0 and R.length > 0 {", '  say "a"', "}"],
  ],
  "the right of or": [
    ["if xs.length == 0 or R.length > 0 {", '  say "a"', "}"],
    ["if xs.length > 0 or R.length > 0 {", '  say "a"', "}"],
  ],
  "a fallback": [
    ["let zs = xs otherwise [R]", "say zs.length"],
    ["let maybe: list[string]? = null", "let zs = maybe otherwise [R]", "say zs.length"],
  ],
};
/** Where a row stands: the script's entry, a function it calls, a timer's block. */
const PLACES: Readonly<Record<string, (lines: readonly string[]) => readonly string[]>> = {
  entry: (lines) => lines,
  function: (lines) => ["function look {", ...lines.map((l) => `  ${l}`), "}", "look()"],
  timer: (lines) => ["timer async 1 ms {", ...lines.map((l) => `  ${l}`), "}", "wait 2 ms"],
};
/** What a guarded run says besides `end`. */
const SAID: Readonly<Record<string, readonly string[]>> = {
  "the else of a length test": ["none"],
  "the right of or": ["a"],
  "a fallback": ["0"],
};

const errors = (diagnostics: readonly ProjectDiagnostic[]) =>
  diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => `${d.code} ${d.span.start.offset}:${d.span.end.offset}`);

/** The route in the four modes, one publication. */
function route(source: string) {
  const each = MODES.map((mode) =>
    inMode(mode, () => publishedRoute([{ path: "main.tease", source }], [])),
  );
  assert.ok(
    each.every((one) => one.text === each[0]!.text),
    `the four modes publish apart: ${source}`,
  );
  return each[0]!;
}

/** A play of the generated code, saved and resumed at every stop: what it said, and how it ended. */
async function played(plan: InstructionPlan) {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: { seed: 7, globals: {}, scriptStorage: [] },
    play: "first",
    restoreAtStops: true,
    events,
  });
  return { ended, said: heard(events) };
}

function sourceOf(row: readonly string[], place: string, member: string): string {
  const lines = ["let xs: list[string] = []", ...row.map((l) => l.replaceAll("R", `xs.${member}`))];
  return [...PLACES[place]!(lines), 'say "end"', "exit", ""].join("\n");
}

test("a selection of a list known empty that a check the core decides keeps from running plans and runs; its live twin keeps TSV043", async () => {
  const failures: string[] = [];
  const places = Object.keys(PLACES);
  for (const [row, [name, [guarded, live]]] of Object.entries(ROWS).entries()) {
    // (a row that leaves the script stands at the entry, where no block's end is passed by)
    const place = name === "a branch that leaves" ? "entry" : places[row % places.length]!;
    const member = SELECTIONS[Math.floor(row / places.length) % SELECTIONS.length]!;
    const at = `${name} / ${place} / ${member}`;
    const twin = sourceOf(live, place, member);
    const read = twin.indexOf(`xs.${member}`);
    const twinRoute = route(twin);
    if (
      twinRoute.plan !== null ||
      !errors(twinRoute.diagnostics).includes(`TSV043 ${read}:${read + 3 + member.length}`)
    )
      failures.push(`${at}, live: ${errors(twinRoute.diagnostics).join(" | ") || "a plan"}`);
    const source = sourceOf(guarded, place, member);
    const mine = route(source);
    if (mine.plan === null || mine.plan === "outside") {
      failures.push(`${at}: no plan (${mine.outside ?? errors(mine.diagnostics).join(" | ")})`);
      continue;
    }
    const run = await played(mine.plan);
    const said = [...(SAID[name] ?? []), "end"];
    if (run.ended !== "halted" || JSON.stringify(run.said) !== JSON.stringify(said))
      failures.push(`${at}: ran ${run.ended} ${JSON.stringify(run.said)}`);
  }
  assert.deepEqual(failures, []);
});

/** The units the withholding's walk (`walked`) charges while `source` is published, and those its allowance counts. */
function walkedUnits(source: string): { readonly all: number; readonly counted: number } {
  let all = 0;
  let counted = 0;
  const charge = WorkLedger.prototype.charge;
  WorkLedger.prototype.charge = function (this: WorkLedger, counter, units = 1): void {
    const before = this.total;
    charge.call(this, counter, units);
    // (frame 0 the error, 1 this wrapper, 2 the charging function)
    if (/^\s*at walked\b/u.test(new Error().stack?.split("\n")[2] ?? "")) {
      all += units;
      counted += this.total - before;
    }
  };
  try {
    route(source);
  } finally {
    WorkLedger.prototype.charge = charge;
  }
  return { all, counted };
}

test("the walk that withholds the error charges the work it reads apart, and only where a selection's error is found", () => {
  const guarded = walkedUnits(sourceOf(ROWS.length![0], "entry", "first"));
  assert.ok(guarded.all > 0);
  assert.equal(guarded.counted, 0, "a stop moved by the walk");
  assert.equal(
    walkedUnits(['let xs: list[string] = ["a"]', "say xs.first", "exit", ""].join("\n")).all,
    0,
  );
});

// #7176 round 1: a text the other value checks read whole, read again by 128 length checks of a list holding it, uses up
// a fold's work; the calendar month's fraction (V30 §35) stays an error beside a guarded read and its live twin.
test("the withholding spends none of the known-value work the other value checks read", () => {
  const twin = (check: string) =>
    [
      'let text = "a".repeat(78124) + "2"',
      "let lines = [text]",
      ...Array.from({ length: 128 }, () => ["if lines.length > 0 {", "  wait 1 ms", "}"]).flat(),
      "let xs: list[string] = []",
      `if ${check} {`,
      "  say xs.first",
      "}",
      'let d = 1 calendar month * ((text.indexOf("2") otherwise 0) - 78124.5)',
      "exit",
      "",
    ].join("\n");
  for (const [check, read] of [
    ["xs.length > 0", false],
    ["xs.length == 0", true],
  ] as const) {
    const source = twin(check);
    const at = (text: string) => {
      const start = source.indexOf(text);
      return `${start}:${start + text.length}`;
    };
    const calendar = at('1 calendar month * ((text.indexOf("2") otherwise 0) - 78124.5)');
    const shown = errors(route(source).diagnostics).map((e) => e.split(" ").slice(0, 2).join(" "));
    assert.deepEqual(
      shown,
      [...(read ? [`TSV043 ${at("xs.first")}`] : []), `TSV043 ${calendar}`],
      check,
    );
  }
});
