// The show and hide camera statements, a play with a block, `askForm`'s fields, arguments and starts, and an
// `askChoice`'s or a date ask's computed prefill on the candidate route (#5696, #5701, #5707, #5720): each case's
// answer is stated from V30 before the run.

import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { GeneratedEvent } from "../../../src/runtime/chain/session.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { OPTIONS, answered } from "../../helpers/type-core/type-core-candidate-asks-setup.js";

/** The route's answer: its refusal, or each error's and warning's code at its source text, and the plan. */
function outcome(source: string) {
  try {
    const { plan, diagnostics } = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      OPTIONS,
      CORE_BACKEND,
    );
    const at = (severity: string) =>
      diagnostics
        .filter((found) => found.severity === severity)
        .map(
          (found) =>
            `${found.code}@${source.slice(found.span.start.offset, found.span.end.offset)}`,
        );
    return { plan, errors: at("error"), warnings: at("warning") };
  } catch (error) {
    if (!(error instanceof CandidateOutsideSlice)) throw error;
    return { refused: `${error.what}: ${source.slice(error.site.start, error.site.end)}` };
  }
}

/**
 * A source V30 accepts: it plans without an error, and each run of `hosts` reaches its end (`answered`); its plan and its
 * warnings.
 */
function plansAndRuns(
  source: string,
  hosts: readonly SerializableRuntimeValue[] = [null],
): { readonly plan: InstructionPlan; readonly runs: string[]; readonly warnings: string[] } {
  const found = outcome(source);
  assert.ok(!("refused" in found), `${source}: ${JSON.stringify(found)}`);
  assert.deepEqual(found.errors, [], source);
  assert.ok(found.plan !== null, source);
  const runs = hosts.map((host) => {
    const run = answered(found.plan!, host);
    assert.match(run, /^halted - /, `${source} with ${JSON.stringify(host)}: ${run}`);
    return run;
  });
  return { plan: found.plan, runs, warnings: found.warnings };
}

/** A source V30 calls wrong at `text`: an error there, no plan. */
function errsAt(source: string, text: string): void {
  const found = outcome(source);
  assert.ok(!("refused" in found), `${source}: ${JSON.stringify(found)}`);
  assert.ok(
    found.errors.some((error) => error.endsWith(`@${text}`)),
    `${source}: ${JSON.stringify(found.errors)}`,
  );
}

test("a play's cue position is judged as a duration (V30 §22): a text there is refused", () => {
  // (no plan: the operand gate's refusal stands in for the error, as at every operand position, #2720)
  assert.deepEqual(outcome('playAudio "a.mp3" {\n  at "x" {\n    say "c"\n  }\n}\nexit\n'), {
    refused: 'an operand its instruction does not take: "x"',
  });
});

/** `plan`'s run with its one media loaded at `durationMs` and played on time to `nowMs`. */
function mediaPlayed(plan: InstructionPlan, durationMs: number, nowMs: number): GeneratedEvent[] {
  const { events: first, session } = firstStop(plan);
  const events = [...first];
  const at = (progressMs: number) => {
    const action = session
      .view()
      .backgroundActions.find((found) => found.kind === "media" && found.media.mediaId === 1);
    const segment = action?.kind === "media" ? action.media.segment : 0;
    return [{ mediaId: 1, segment, progressMs }];
  };
  for (const step of [
    () => session.reportMediaLoad(1, { kind: "loaded", durationMs }),
    () => session.observeTime(0, at(0)),
    () => session.observeTime(nowMs, at(nowMs)),
  ])
    events.push(...step().events, ...session.run().events);
  return events;
}

test("a cue block may run at a later wait, so a narrowing before it does not hold past it: warned and checked at the store (V30 §14, §18; #1430's order)", () => {
  const source =
    'let x: integer? = 1\nplayAudio async "a.mp3" {\n  at 1 s {\n    x = null\n  }\n}\nif x != null {\n  wait 2 s\n  let y: integer = x\n}\nexit\n';
  const found = outcome(source);
  assert.ok(!("refused" in found) && found.plan !== null, JSON.stringify(found));
  assert.ok(found.errors.length === 0 && found.warnings.some((code) => code.endsWith("@x")));
  // (the cue sets `x` to `null` at 1 s, during the wait, and the store stops at it)
  const failure = mediaPlayed(found.plan!, 5_000, 2_000).find(
    (event) => event.kind === "runtimeFailure",
  );
  assert.equal(failure?.kind === "runtimeFailure" ? failure.code : null, "TSR058");
});

test("an optional field answers `null` beside its kind (V30 §20)", () => {
  errsAt(
    'let a = askForm "q", fields: { n: { type: "integer", optional: true } }\nlet m: integer = a.n\nexit\n',
    "a.n",
  );
  plansAndRuns(
    'let a = askForm "q", fields: { n: { type: "integer", optional: true } }\nlet m: integer? = a.n\nsay "${m}"\nexit\n',
  );
});

/** Whether `plan` holds the `let` or store of `name` with the check of its written type `kind`. */
function storeChecked(plan: unknown, name: string, kind: string): boolean {
  const pending: unknown[] = [plan];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (typeof node !== "object" || node === null) continue;
    const check = "typeCheck" in node ? JSON.stringify(node.typeCheck) : undefined;
    if ("name" in node && node.name === name && check?.startsWith(`{"type":{"kind":"${kind}"`))
      return true;
    for (const value of Object.values(node)) pending.push(value);
  }
  return false;
}

/** A source refused by `what` at `text`. */
function refusedAt(source: string, what: string, text: string): void {
  assert.deepEqual(outcome(source), { refused: `${what}: ${text}` }, source);
}

const UNKNOWN_START =
  "form field `n`'s start that may be a number of a kind the analysis does not prove";
const UNLISTED = "a form's fields the analysis does not list";
const NOT_TAKEN = "an operand its instruction does not take";

test("a cancelled form answers `null` in every shape, a dict of toggles too, so a required store is an error (V30 §20)", () => {
  for (const ending of ['cancel: "Stop"', 'timeout: 1 s, onTimeout: "cancel"'])
    errsAt(
      `let fields = dict {}\nfields["rope"] = { value: false, text: "Rope" }\nlet answers = askForm fields: fields, ${ending}\nlet b: boolean dict = answers\nexit\n`,
      "answers",
    );
});

test("a field's `optional:` and a form's `onTimeout:` are read as written, a computed one held at it (V30 §20, #5799)", () => {
  // (written `false` and `"submit"`: the answer is required)
  plansAndRuns(
    'let a = askForm "q", fields: { v: { type: "integer", value: 17, optional: false } }\nlet n: integer = a.v\nsay "${n}"\nexit\n',
  );
  plansAndRuns(
    'let a = askForm "q", fields: { v: 17 }, timeout: 1 s, onTimeout: "submit"\nlet n: integer = a.v\nsay "${n}"\nexit\n',
  );
  for (const [lead, option] of [
    ["", "not true"],
    ["let allowBlank: boolean = false\n", "allowBlank"],
  ])
    refusedAt(
      `${lead}let a = askForm "q", fields: { v: { type: "integer", value: 17, optional: ${option} } }\nexit\n`,
      NOT_TAKEN,
      option!,
    );
  for (const [lead, option] of [
    ["", '"sub" + "mit"'],
    ['let onLimit: string = "submit"\n', "onLimit"],
  ])
    refusedAt(
      `${lead}let a = askForm "q", fields: { v: 17 }, timeout: 1 s, onTimeout: ${option}\nexit\n`,
      NOT_TAKEN,
      option!,
    );
});

/** The plan's number start kind of each field of its one form, by name. */
function numericKinds(plan: InstructionPlan): Record<string, string> {
  const shape = /"numericKinds":(\[[^\]]*\])/.exec(JSON.stringify(plan))?.[1];
  const kinds: { name: string; numericKind: string }[] =
    shape === undefined ? [] : JSON.parse(shape);
  return Object.fromEntries(kinds.map(({ name, numericKind }) => [name, numericKind]));
}

test("a field's start gives its kind, a number's by its type where it is evaluated, which the plan and the answer share (V30 §20, ADR 0021 1.2)", () => {
  plansAndRuns(
    'let a = askForm "q", fields: { n: 5, r: 2.5, t: "Ada", on: true }\nlet m: integer = a.n + 1\nlet q: number = a.r\nlet s: string = a.t\nlet b: boolean = a.on\nsay "${m} ${q} ${s} ${b}"\nexit\n',
  );
  for (const fields of ["{ n: -2 }", "{ n: { value: 4 + 3 } }", "dict { lvl: 2 }"])
    plansAndRuns(`let a = askForm "q", fields: ${fields}\nexit\n`);
  plansAndRuns('let f = { value: 2 }\nlet a = askForm "q", fields: { n: f }\nexit\n');
  // (a whole value reaching a start a written or decided `number` types: a number field, its answer a number)
  for (const [lead, start] of [
    ["let n: number = 5", "{ value: n, min: 0.5 }"],
    ["let n: number = 5", "n"],
    ["let n = 5\nn = 2.5", "n"],
    ["let n: number = 5\nlet m = n", "m * 2"],
    ["let d: number dict = dict { n: 5 }", 'd["n"]'],
    ["function f(x: number): number {\n  return x\n}", "f(1)"],
    ["let n: number = 5", "5.0"],
  ]) {
    const source = `${lead}\nlet a = askForm "q", fields: { n: ${start} }\nsay "\${a.n}"\nexit\n`;
    assert.deepEqual(numericKinds(plansAndRuns(source).plan), { n: "number" }, source);
    errsAt(
      `${lead}\nlet a = askForm "q", fields: { n: ${start} }\nlet k: integer = a.n\nexit\n`,
      "a.n",
    );
  }
  // (a held proof that the start is whole: an integer field, its answer stored with no check)
  const tested =
    'let n: number = 5\nif n is integer {\n  let a = askForm "q", fields: { n: n }\n  let k: integer = a.n\n  say "${k}"\n}\nexit\n';
  const { plan } = plansAndRuns(tested);
  assert.deepEqual(numericKinds(plan), { n: "integer" });
  assert.ok(!storeChecked(plan, "k", "integer"));
  // (a dict whose entries' type is `number`: its whole kind, ADR 0021 1.3; each entry's answer of the entries' kind)
  const mixed = 'let a = askForm "q", fields: dict { discrete: 5, fractional: 2.5 }\nexit\n';
  assert.match(JSON.stringify(plansAndRuns(mixed).plan), /"kind":"dict","numericKind":"number"/);
  errsAt(mixed.replace("exit", 'let k: integer = a["discrete"]\nexit'), 'a["discrete"]');
  errsAt(
    'let d = dict { lvl: 2 }\nlet a = askForm "q", fields: d\nlet s: string = a["lvl"]\nexit\n',
    'a["lvl"]',
  );
  // (a dict written in place: each entry's written `type:` and `optional:` decide its answer, as a field's do)
  const typed = 'let a = askForm "q", fields: dict { n: { type: "number", value: 5 } }\n';
  errsAt(`${typed}let k: integer = a["n"]\nexit\n`, 'a["n"]');
  // (an `integer` and a `number` composer: the dict's answer a number, whatever the starts, 77802 clause 3)
  errsAt(
    'let a = askForm "q", fields: dict { whole: { type: "integer", value: 17 }, fractional: { type: "number", value: 17 } }\nlet k: integer = a["fractional"]\nexit\n',
    'a["fractional"]',
  );
  assert.deepEqual(
    numericKinds(
      plansAndRuns(
        `${typed}let b = askForm "q", fields: { n: { value: a["n"], min: 0.5 } }\nsay "\${b.n}"\nexit\n`,
      ).plan,
    ),
    { n: "number" },
  );
  const required = plansAndRuns(
    'let a = askForm "q", fields: dict { n: { value: 1, optional: false } }\nlet k: integer = a["n"]\nsay "${k}"\nexit\n',
  ).plan;
  assert.ok(!storeChecked(required, "k", "integer"));
  refusedAt('let a = askForm "q", fields: { n: hostValue }\nexit\n', UNKNOWN_START, "hostValue");
  refusedAt(
    'let a = askForm "q", fields: dict { m: 2, n: { value: hostValue } }\nexit\n',
    UNKNOWN_START,
    "{ value: hostValue }",
  );
  refusedAt(
    'let a = askForm "q", fields: { n: { value: hostValue } }\nexit\n',
    UNKNOWN_START,
    "{ value: hostValue }",
  );
  refusedAt(
    'let n: number = 5\nlet fields = { n: { value: n, min: 0.5 } }\nlet a = askForm "q", fields: fields\nexit\n',
    UNLISTED,
    "fields",
  );
});

test("a form's button takes a label proved text with no warning; one the analysis gives as no text is an error wherever it is written; any other the form checks as it opens (V30 §20, #5749)", () => {
  for (const [ask, button] of [
    ["askForm", "cancel"],
    ["askForm", "submit"],
    ["askBooleans", "cancel"],
  ] as const) {
    const form = (lead: string, label: string) =>
      ask === "askForm"
        ? `${lead}let a = askForm "q", fields: { ok: false }, ${button}: ${label}\nexit\n`
        : `${lead}let a = askBooleans "q", texts: ["A"], prefill: [true], cancel: ${label}\nexit\n`;
    for (const [lead, label] of [
      ["", '"Stop"'],
      ["", '{ text: "Stop", background: "red" }'],
      ['let s: string = "Stop"\n', "s"],
      ['let b = { text: "Stop" }\n', "b"],
      ['let bs = [{ text: "Stop" }]\n', "bs[0]"],
    ] as const) {
      const source = form(lead, label);
      assert.deepEqual(plansAndRuns(source).warnings, [], source);
    }
    for (const [lead, label] of [
      ["", "12"],
      ["", "{ text: 12 }"],
      ["let b = { text: 4 }\n", "b"],
      ["let b: object = { text: 4 }\n", "b"],
    ] as const) {
      const source = form(lead, label);
      const found = outcome(source);
      assert.ok(
        !("refused" in found) && found.errors.includes(`TSV043@${label}`),
        `${source}: ${JSON.stringify(found)}`,
      );
    }
    // (each with the stop of a label that is no text: the form's as it opens, or the store's before it, V30 §13)
    for (const [lead, label, stop] of [
      ["", "{ text: hostValue }", "TSR052"],
      ["let b = { text: hostValue }\n", "b", "TSR052"],
      ['let b = { text: "Stop" }\nb.text = hostValue\n', "b", "TSR058"],
    ] as const) {
      const source = form(lead, label);
      const found = outcome(source);
      assert.ok(
        !("refused" in found) && found.plan !== null,
        `${source}: ${JSON.stringify(found)}`,
      );
      // (a store into the object's `text:` keeps its own warning there, V30 §13)
      assert.deepEqual(
        [found.errors, found.warnings.filter((warning) => !warning.startsWith("TSV041@"))],
        [[], [`TSV078@${label}`]],
        source,
      );
      for (const [hostValue, opens] of [
        ["Stop", true],
        [12, false],
      ] as const) {
        const { events, session } = firstStop(found.plan, { globals: { hostValue } });
        const failure = events.find((event) => event.kind === "runtimeFailure");
        assert.deepEqual(
          [
            failure?.kind === "runtimeFailure" ? failure.code : null,
            session.view().foregroundAction !== null,
          ],
          opens ? [null, true] : [stop, false],
          `${source} with ${JSON.stringify(hostValue)}`,
        );
      }
    }
  }
});

test("a cycle answers its options' checked kinds, whole numbers beside numbers as numbers (V30 §19, §20, #5799)", () => {
  plansAndRuns(
    'let a = askForm "q", fields: { x: [1, 2], y: { type: "cycle", options: ["a", "b"] } }\nlet n: integer = a.x\nlet t: string = a.y\nsay "${n} ${t}"\nexit\n',
  );
  errsAt(
    'let a = askForm "q", fields: { y: { type: "cycle", options: ["a", "b"] } }\nlet n: integer = a.y\nexit\n',
    "a.y",
  );
  errsAt(
    'let a = askForm "q", fields: { x: [{ text: 1, value: 7 }, { text: 2.5 }] }\nlet n: integer = a.x\nexit\n',
    "a.x",
  );
  // (options held by a name, durations, and an answer that is an option of the next round)
  for (const source of [
    'let ns: number[] = [1, 2]\nlet a = askForm "q", fields: { n: ns, d: [1 s, 2 s] }\nsay a.d + 1 s\nlet b = askForm "q", fields: { n: { value: a.n, min: 0.5 } }\nsay b.n + 1\nexit\n',
    'let v = 5\nrepeat 2 {\n  let o = [v, 10]\n  let a = askForm "q", fields: { n: o }\n  v = a.n\n}\nsay v + 1\nexit\n',
  ])
    assert.deepEqual(plansAndRuns(source).warnings, [], source);
  // (an option of unknown type leaves the answer unknown)
  const { warnings } = plansAndRuns(
    'let a = askForm "q", fields: { x: [hostValue, 1] }\nlet n: integer = a.x\nexit\n',
    [2],
  );
  assert.deepEqual(warnings, ["TSV041@a.x"]);
});

test("a field the source does not show is decided when the form opens: shown, it plans and runs (V30 §20)", () => {
  plansAndRuns(
    'let f = { type: "integer" }\nlet o = [1, 2]\nlet a = askForm "q", fields: { x: f, y: o }\nsay "${a.x} ${a.y}"\nexit\n',
  );
});

test("a name a cue or a compact block declares is read there (V30 §14, §22)", () => {
  for (const [source, said] of [
    ['playAudio "a.mp3" {\n  at 1 s {\n    let line = "cue"\n    say line\n  }\n}\nexit\n', "cue"],
    ['playAudio "a.mp3" {\n  let line = "end"\n  say line\n}\nexit\n', "end"],
  ] as const) {
    const found = outcome(source);
    assert.ok(!("refused" in found) && found.plan !== null, JSON.stringify(found));
    assert.deepEqual(saidTexts(mediaPlayed(found.plan, 2_000, 2_000)), [said], source);
  }
});

test("an askChoice's computed prefill plans; a date prefill, a cue's position and onTimeout: plan known and hold an unknown (V30 §19, §20, §22)", () => {
  // (a button of the value preselected, none where no button has it, V30 §19)
  assert.deepEqual(
    plansAndRuns('let r = askChoice 1, 2, prefill: hostValue\nsay "${r}"\nexit\n', [
      2,
      "x",
      null,
    ]).runs.map((run) => run.slice(run.indexOf("{"))),
    ["{-/1}", "{-/-}", "{-/-}"],
  );
  plansAndRuns('let d = askDate "When?", prefill: toDate("2026-10-05")\nsay "${d}"\nexit\n');
  plansAndRuns(
    'let day: date? = load("day", default: null)\nlet d = askDate "Which day?", prefill: day\nsay "${d}"\nexit\n',
  );
  refusedAt('let d = askDate "When?", prefill: hostValue\nexit\n', NOT_TAKEN, "hostValue");
  refusedAt(
    'playAudio "a.mp3" {\n  at hostValue {\n    say "c"\n  }\n}\nexit\n',
    NOT_TAKEN,
    "hostValue",
  );
  refusedAt(
    'let a = askForm "q", fields: { on: false }, timeout: 1 s, onTimeout: hostValue\nexit\n',
    NOT_TAKEN,
    "hostValue",
  );
});
