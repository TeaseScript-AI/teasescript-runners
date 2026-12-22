import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../src/compiler.js";
import { CONVERSIONS } from "../../src/conversions.js";
import { isBlankTextAnswer } from "../../src/interaction-answers.js";
import { parse } from "../../src/parser.js";
import type { GeneratedRuntimeSession } from "../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import { nodeOf, SliceIndex } from "../../src/type-inference/core/check-result/slice-index.js";
import { REASON, type ItemTag } from "../../src/type-inference/core/items.js";
import {
  DISPOSITIONS,
  outsideSyntax,
  type SyntaxKind,
} from "../../src/type-inference/core/slice-syntax.js";
import {
  OPERAND_POSITIONS,
  operandRules,
  positionsOf,
  unwrapped,
  type OperandRule,
} from "../../src/type-inference/core/slice-syntax/operand-rules.js";
import { VALUE_KINDS, type ValueKind } from "../../src/values/value-kinds.js";
import { coreRequest } from "../helpers/type-core-analysis.js";
import { emittedSession } from "../helpers/type-core/emitted-build.js";
import { HELD_MODES } from "../helpers/type-core-held-host.js";
import { SWEEP } from "../helpers/sweep.js";
import { runGlobals } from "../helpers/type-core-route.js";
import { DOMAIN } from "../helpers/type-core/row-guard-records.js";
import {
  CONTEXTS,
  DECLARED_REFUSALS,
  HOST_VALUES,
  HOSTLESS_VALUES,
  type Sample,
  samples,
} from "../helpers/type-core/declared-samples.js";
import {
  CONVERSION_INPUTS,
  filesOf,
  OPERAND_TEMPLATES,
  ROW_TEMPLATES,
  SAMPLED_TEMPLATES,
} from "../helpers/type-core/row-templates.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The operand table (#2488's step 1½, its expression positions #2709's 3-0): what the route refuses at an operand, and
 * what a plan's instruction does with a value it does not take.
 */

/** The text of the table's refusal at a row's operand, and where it stands: the operand, or a unit's whole expression. */
const TABLE_REFUSAL = "an operand its instruction does not take";
const REFUSALS: Readonly<Partial<Record<SyntaxKind, readonly [string, "operand" | "unit"]>>> = {
  callExpression: ["an argument that its built-in checks", "operand"],
  unitExpression: ["this unit expression", "unit"],
  angleExpression: ["this angle expression", "unit"],
};
const refusalOf = (row: SyntaxKind): readonly [string, "operand" | "unit"] =>
  REFUSALS[row] ?? [TABLE_REFUSAL, "operand"];

const ruleOf = (sample: Sample): OperandRule | undefined =>
  operandRules(sample.row)?.[sample.operand];

/** A sample's source with its command in `context`: its prelude first. */
const inContext = (sample: Sample, command: string, context: string): string =>
  `${sample.prelude}${CONTEXTS[context]!(command)}`;

// EVIDENCE: invariant: the syntax table's keys are exactly the AST kinds (its mapped type).
const TABLE_ROWS = (Object.keys(DISPOSITIONS) as SyntaxKind[]).filter(
  (kind) => operandRules(kind) !== undefined,
);

/** A command operand position's templates (`SAMPLED_TEMPLATES`), by its row's name. */
const templatesOf = (row: string, operand: string): readonly string[] | undefined =>
  Object.entries(SAMPLED_TEMPLATES).find(([key]) => key === row)?.[1]?.[operand];

/**
 * The `askForm` positions whose samples of each origin and context only `TEASESCRIPT_SWEEP=full` runs (#3770): CI runs
 * them at the question, a field's text, the `integer` and `text` starts and `submit:`, and the asks test holds every
 * position's kinds in CI ("each askForm position's admitted kinds and its canonical operand agree").
 */
const SWEPT_POSITIONS: ReadonlySet<string> = new Set(
  ["hint", "outro", "description", "optionText", "optionValue"]
    .concat(["boolean", "number", "date", "time", "datetime"].map((type) => `${type}Value`))
    .map((operand) => `interactionExpression askForm.${operand}`),
);

/**
 * The samples judged here: at a position of the table, those a declared refusal names aside (the row guard's), and a
 * value ending in a number before a `wait`'s unit, whose number the unit makes a duration literal (`wait 2 s`,
 * `wait hostValue otherwise 2 s`), not an amount; outside the sweep, a position of `SWEPT_POSITIONS` aside.
 */
const SAMPLES = samples().filter(
  (sample) =>
    ruleOf(sample) !== undefined &&
    !DECLARED_REFUSALS.some((declared) => declared.refused === sample.prelude + sample.command) &&
    !(sample.operand === "amount" && /\d$/u.test(sample.value)) &&
    (SWEEP || !SWEPT_POSITIONS.has(`${sample.row} ${sample.operand}`)),
);

/**
 * The samples sampled in every context: in each position, a list written in place, a date by a conversion and a dict
 * by a typed ingress, each a value most positions do not take, and the failing producer.
 */
const IN_CONTEXTS = SAMPLES.filter(
  (sample) =>
    (sample.origin === "literal" && sample.kind === "list") ||
    (sample.origin === "conversion" && sample.kind === "date") ||
    (sample.origin === "ingress" && sample.kind === "dict") ||
    sample.origin === "failing",
);

/** A plan of `source` with the host global declared, in `mode`; it must have one. */
function planIn(source: string, mode: (typeof HELD_MODES)[number]) {
  const files = [{ path: "main.tease", source }];
  const { plan, diagnostics } = mode.run(() =>
    compileProjectWithBackend(files, { globals: ["hostValue"] }, CORE_BACKEND),
  );
  assert.ok(plan !== null, `${source} [${mode.name}]: ${JSON.stringify(diagnostics)}`);
  return plan;
}

test("a conversion's default is its result where the host value does not convert, and the converted value where it does, in every mode (V30 §13)", () => {
  const source = "let n = toNumber(hostValue, default: 0)\nsay n\nexit\n";
  for (const mode of HELD_MODES) {
    const plan = planIn(source, mode);
    for (const [hostValue, said] of [
      ["hello", "0"],
      ["2.5", "2.5"],
    ] as const) {
      const ran = runGlobals(plan, { hostValue });
      assert.deepEqual(
        [ran.status, ran.failure, ran.said.map((each) => each.text)],
        ["halted", null, [said]],
        `${mode.name} with ${hostValue}`,
      );
    }
  }
});

test("a `number` read where a whole number is required is a compile error at the read, also where it holds a whole number, in every mode (V30 §12)", () => {
  const source = "let n: number = 2\nsay round(1.25, decimals: n)\nexit\n";
  const read = source.lastIndexOf("n)");
  for (const mode of HELD_MODES) {
    const { plan, diagnostics } = mode.run(() =>
      compileProjectWithBackend(
        [{ path: "main.tease", source }],
        { globals: ["hostValue"] },
        CORE_BACKEND,
      ),
    );
    assert.equal(plan, null, mode.name);
    assert.deepEqual(
      diagnostics
        .filter((each) => each.severity === "error")
        .map((each) => [each.code, each.span.start.offset, each.span.end.offset]),
      [["TSV043", read, read + 1]],
      mode.name,
    );
  }
});

/**
 * Whether a literal its position's table does not take still plans by V30: a conversion's value beside its `default:`,
 * which a failed conversion gives (V30 §13), a `default:` written `null`, which every default may be (V30 §18), and a
 * typed `askForm` field's `null` start, which gives no value (V30 §20). The table's test leaves these out.
 */
const plansByV30 = (sample: Sample): boolean =>
  (sample.row === "callExpression" &&
    sample.operand.endsWith(".value") &&
    sample.command.includes("default:")) ||
  (sample.row === "callExpression" &&
    sample.operand.endsWith(".default") &&
    sample.kind === "null") ||
  (sample.kind === "null" &&
    ["integer", "number", "text", "date", "time", "datetime"].some(
      (type) => sample.operand === `askForm.${type}Value`,
    ));

test("a literal its position does not take, where V30 gives it no plan, publishes none, and the table's refusal of it stands at the operand with its text, in every mode", () => {
  let judged = 0;
  const wrong: string[] = [];
  for (const sample of SAMPLES) {
    const rule = ruleOf(sample)!;
    if (
      sample.origin !== "literal" ||
      rule.takes.some((tag) => tag === sample.kind) ||
      plansByV30(sample)
    )
      continue;
    const source = `${sample.prelude}${CONTEXTS.straight!(sample.command)}`;
    const template = templatesOf(sample.row, sample.operand)![0]!;
    const start = sample.prelude.length + template.indexOf("hostValue");
    const [text, site] = refusalOf(sample.row);
    // (a unit's refusal stands at its whole expression: the amount, a space and the unit)
    const end =
      start +
      sample.value.length +
      (site === "unit" ? template.length - template.indexOf("hostValue") - "hostValue".length : 0);
    for (const mode of HELD_MODES) {
      const at = `${source} [${mode.name}]`;
      let refusal: CandidateOutsideSlice | null = null;
      try {
        const { plan } = mode.run(() =>
          compileProjectWithBackend(
            filesOf(sample.row, source),
            { globals: ["hostValue"] },
            CORE_BACKEND,
          ),
        );
        if (plan !== null) wrong.push(at);
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        refusal = error;
      }
      if (refusal?.what !== text) continue;
      judged += 1;
      assert.deepEqual(
        [refusal.site.file, refusal.site.start, refusal.site.end],
        [0, start, end],
        at,
      );
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(judged > 0);
});

test("a conversion's literal value it does not convert gives its default, and a typed form field's `null` start no value: each plans in every mode (V30 §13, §20)", () => {
  for (const [source, hostValue, said] of [
    [
      'let r = toBoolean(2, default: toBoolean("true", default: hostValue))\nsay r\nexit\n',
      null,
      "true",
    ],
    ['let r = askForm("q", fields: { n: { type: "integer", value: null } })\nexit\n', null, null],
  ] as const)
    for (const mode of HELD_MODES) {
      const plan = planIn(source, mode);
      if (said === null) continue;
      const ran = runGlobals(plan, { hostValue });
      assert.deepEqual(
        [ran.status, ran.failure, ran.said.map((each) => each.text)],
        ["halted", null, [said]],
        `${source} [${mode.name}]`,
      );
    }
});

test("a property read that finds no such property fails at the read with TSR017: the table judges the other sources' kinds, and the route publishes a plan", () => {
  // (the read, where its value has no such property; `null` where it has)
  for (const [source, read] of [
    ['let xs = [{a: "x"}, {b: "y"}]\nshowPopup xs[1].a\nexit\n', "xs[1].a"],
    ['let o = {a: "x"}\nlet p = {a: "y", b: "z"}\nshowPopup [o, p][0].b\nexit\n', "[o, p][0].b"],
    ['let xs = [{a: "x"}, {b: "y"}]\nlet r = askText(xs[0].a)\nexit\n', null],
  ] as const) {
    const files = [{ path: "main.tease", source }];
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() =>
        compileProjectWithBackend(files, { globals: ["hostValue"] }, CORE_BACKEND),
      );
      const at = `${source} [${mode.name}]`;
      assert.ok(plan !== null, at);
      const ran = runGlobals(plan, { hostValue: null });
      if (read === null) {
        assert.equal(ran.failure, null, at);
        continue;
      }
      assert.deepEqual(ran.said, [], at);
      // (fails when the script runs, V30 §15; TSR017, a property the value does not have, docs/runtime/ERRORS.md; its
      // span lies within the read)
      const site = /^TSR017@(\d+):(\d+)$/u.exec(ran.failure ?? "");
      const start = source.indexOf(read);
      assert.ok(
        site !== null && Number(site[1]) >= start && Number(site[2]) <= start + read.length,
        `${at}: ${JSON.stringify(ran)}`,
      );
    }
  }
});

test("no table operand inside the slice holds an unknown of a reason the table does not admit: its refusal of one has no witness at a command operand", () => {
  const pair = (row: SyntaxKind, source: string): readonly [SyntaxKind, string] => [row, source];
  const sources = [
    ...SAMPLES.map((sample) => pair(sample.row, inContext(sample, sample.command, "straight"))),
    ...IN_CONTEXTS.flatMap((sample) =>
      Object.keys(CONTEXTS).map((context) =>
        pair(sample.row, inContext(sample, sample.command, context)),
      ),
    ),
    ...TABLE_ROWS.flatMap((row) =>
      (ROW_TEMPLATES[row] ?? []).flatMap((template) =>
        typeof template === "string" ? [pair(row, `${template}\nexit\n`)] : [],
      ),
    ),
  ];
  const failures: string[] = [];
  let judged = 0;
  for (const [row, source] of sources) {
    const request = coreRequest([...filesOf(row, source)]);
    if (request === null || outsideSyntax(request.files, new Set(["hostValue"])) !== null) continue;
    const answers = analyseCore(request);
    const index = new SliceIndex(request.files.map((file) => file.program));
    for (const node of [...index.statements, ...index.asks])
      for (const [position, operand] of operandRules(node.kind) === undefined
        ? []
        : positionsOf(node)) {
        judged += 1;
        for (const item of answers.at(nodeOf(answers, index, operand))?.items ?? [])
          if (item.tag === "unknown" && (item.reasons & ~(REASON.external | REASON.missing)) !== 0)
            failures.push(
              `${JSON.stringify(source)} ${position}: an unknown of reasons ${item.reasons}, which \`operandAdmitted\` refuses ` +
                "with no witness at a command operand: write the witness and the row",
            );
      }
  }
  assert.deepEqual(failures, []);
  assert.ok(judged > 0);
});

test("the table is read in three places, each with its refusal: a unit's amount, then a built-in's argument, then a command's operand, where the source writes them in the opposite order", () => {
  // (each a value the route refuses: a parse beside a default not written `null` at a question V30 asks as text; a
  // fraction as a `toInteger` default; and an amount whose answer names text beside a host value, held where its
  // lift would be, #5691)
  const operand =
    'let q = askBooleans(fromJson(hostValue, default: hostValue), texts: ["A"], prefill: [true])';
  const argument = 'let a = toInteger("2", default: 0.5)';
  const amount = 'let b = ([hostValue][0] otherwise "a") s';
  for (const [lines, what, at, from] of [
    [
      [operand, argument, amount],
      "this unit expression",
      '([hostValue][0] otherwise "a") s',
      amount,
    ],
    [[operand, argument], "an argument that its built-in checks", "0.5", argument],
    [[operand], TABLE_REFUSAL, "fromJson(hostValue, default: hostValue)", operand],
  ] as const) {
    const source = `${lines.join("\n")}\nexit\n`;
    const start = source.indexOf(at, source.indexOf(from));
    for (const mode of HELD_MODES) {
      let refusal: CandidateOutsideSlice | null = null;
      try {
        mode.run(() =>
          compileProjectWithBackend(
            [{ path: "main.tease", source }],
            { globals: ["hostValue"] },
            CORE_BACKEND,
          ),
        );
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        refusal = error;
      }
      assert.deepEqual(
        [refusal?.what, refusal?.site.start, refusal?.site.end],
        [what, start, start + at.length],
        `${source} [${mode.name}]`,
      );
    }
  }
});

test("where the route refuses a value alone in a context, it refuses the command at the same site with the same text", () => {
  const refusal = (
    row: Sample["row"],
    source: string,
    mode: (typeof HELD_MODES)[number],
  ): string | null => {
    try {
      mode.run(() =>
        compileProjectWithBackend(filesOf(row, source), { globals: ["hostValue"] }, CORE_BACKEND),
      );
      return null;
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      return `${error.what}: ${source.slice(error.site.start, error.site.end)}`;
    }
  };
  let refused = 0;
  // (a command's operand: the readers of a unit's amount and of a built-in's argument run first, `judge`)
  for (const sample of IN_CONTEXTS.filter((each) => refusalOf(each.row)[0] === TABLE_REFUSAL))
    for (const context of Object.keys(CONTEXTS))
      for (const mode of HELD_MODES) {
        const alone = refusal(
          sample.row,
          inContext(sample, `let v = ${sample.value}`, context),
          mode,
        );
        if (alone === null) continue;
        refused += 1;
        assert.equal(
          refusal(sample.row, inContext(sample, sample.command, context), mode),
          alone,
          `${sample.command} ${context}`,
        );
      }
  // (the date's conversion where the host global is null: its default is only null there)
  assert.ok(refused > 0);
});

test("the samples' origins are complete: each conversion the slice admits, and a host value of every kind but those no host gives", () => {
  const admitted = Object.entries(CONVERSIONS)
    .filter(([, conversion]) => conversion.takes === "value" && conversion.kinds !== "shown")
    .map(([name]) => name)
    .sort();
  assert.deepEqual(Object.keys(CONVERSION_INPUTS).sort(), admitted);
  // EVIDENCE: invariant: the record's keys are value kinds (its type).
  const kinds = Object.keys(VALUE_KINDS) as ValueKind[];
  assert.deepEqual(
    [...Object.keys(HOST_VALUES), ...Object.keys(HOSTLESS_VALUES)].sort(),
    [...kinds].sort(),
  );
  // a host value of a kind no host gives is refused by the host; a kind without a written type is one of them
  const { plan } = compileProject([{ path: "main.tease", source: "exit\n" }], {
    globals: ["hostValue"],
  });
  assert.ok(plan !== null);
  // (the control: a host value of a kind a host gives starts the session)
  assert.equal(
    emittedSession(plan, "release", { globals: { hostValue: "x" } }).view().status,
    "ready",
  );
  for (const [kind, hostValue] of Object.entries(HOSTLESS_VALUES))
    assert.throws(
      () => emittedSession(plan, "release", { globals: { hostValue } }),
      TypeError,
      kind,
    );
  for (const kind of kinds)
    if (!VALUE_KINDS[kind].written) assert.ok(kind in HOSTLESS_VALUES, kind);
});

/** The sampled templates at no position of the table: a `say`'s presentation and value, and an ask's presentation. */
const UNTABLED_TEMPLATES: ReadonlySet<string> = new Set([
  "sayStatement presentation",
  "sayStatement value",
  "interactionExpression askText.presentation",
  "interactionExpression askBoolean.presentation",
]);

test("each position of the table has its templates and each template its position, where `positionsOf` reads the template's `hostValue`", () => {
  const declared = Object.entries(OPERAND_POSITIONS).flatMap(([row, rules]) =>
    Object.keys(rules).map((operand) => `${row} ${operand}`),
  );
  const sampled = Object.entries(SAMPLED_TEMPLATES).flatMap(([row, operands]) =>
    Object.entries(operands ?? {}).map(([operand, templates]) => ({ row, operand, templates })),
  );
  const tabled = sampled.filter(({ row, operand }) => !UNTABLED_TEMPLATES.has(`${row} ${operand}`));
  assert.deepEqual(tabled.map(({ row, operand }) => `${row} ${operand}`).sort(), declared.sort());
  const unread: string[] = [];
  for (const { row, operand, templates } of tabled)
    assert.ok(templates.length > 0, `${row} ${operand}`);
  for (const { row, operand, templates } of tabled)
    for (const template of templates) {
      const { diagnostics, program } = parse(`${template}\nexit\n`);
      assert.deepEqual(diagnostics, [], template);
      const index = new SliceIndex([program]);
      const read = [...index.statements, ...index.expressions]
        .filter((node) => node.kind === row)
        .flatMap(positionsOf)
        .some(([position, value]) => {
          const { start, end } = unwrapped(value).span;
          // (the first `hostValue`, where the template's operand stands: a conversion's default may hold another)
          return (
            position === operand &&
            start.offset === template.indexOf("hostValue") &&
            template.slice(start.offset, end.offset) === "hostValue"
          );
        });
      if (!read) unread.push(`${row} ${operand}: ${template}`);
    }
  assert.deepEqual(unread, []);
});

/**
 * The session's fields a failing run changes whatever the statement does: its status, failure and event count.
 */
const BOOKKEEPING: readonly string[] = ["status", "failure", "nextEventSequence"];

/** Each field of a session's state, and its globals, as JSON text. */
function fieldsOf(session: GeneratedRuntimeSession): Map<string, string> {
  const { state, globals } = session.inspectState();
  return new Map([
    ...Object.entries(state).map(([key, value]): [string, string] => [key, JSON.stringify(value)]),
    ["globals", JSON.stringify(globals)],
  ]);
}

/** The kind of a host value of the domain, as the core names it. */
const kindOf = (value: SerializableRuntimeValue): ItemTag =>
  value === null
    ? "null"
    : typeof value === "string"
      ? "string"
      : typeof value === "boolean"
        ? "boolean"
        : Number.isInteger(value)
          ? "integer"
          : "number";

test("the host global at a position, the unknown the table admits: its instruction refuses a value it does not take before the statement acts, in every mode", () => {
  let judged = 0;
  // (the guard's templates: a choice object's positions refuse the host global, `CHOICE_OBJECT_OPERANDS`)
  for (const kind of TABLE_ROWS)
    for (const [operand, templates] of Object.entries(OPERAND_TEMPLATES[kind] ?? {})) {
      const rule = operandRules(kind)?.[operand];
      // (`askBooleans`' message takes text, and its run shows any value a field shows, #6308)
      if (
        rule === undefined ||
        (kind === "interactionExpression" && operand === "askBooleans.question")
      )
        continue;
      const command = templates[0]!;
      const source = `${command}\nexit\n`;
      const [start, end] = [0, command.length];
      for (const mode of HELD_MODES) {
        const at = `${source} [${mode.name}]`;
        const { plan } = mode.run(() =>
          compileProjectWithBackend(
            filesOf(kind, source),
            { globals: ["hostValue"] },
            CORE_BACKEND,
          ),
        );
        assert.ok(plan !== null, at);
        for (const hostValue of DOMAIN) {
          // (a prefill's `null` or blank text is no prefill, which the run takes (V30 §20); no prefill rule takes `null`,
          // `PREFILL_RULES`, and only `askText`'s takes text)
          if (
            rule.takes.includes(kindOf(hostValue)) ||
            (rule.prefill !== undefined &&
              (hostValue === null ||
                (typeof hostValue === "string" && isBlankTextAnswer(hostValue))))
          )
            continue;
          judged += 1;
          const session = emittedSession(plan, "release", { globals: { hostValue } });
          const before = fieldsOf(session);
          const result = session.run();
          const failure = result.events.find((event) => event.kind === "runtimeFailure");
          assert.ok(
            failure?.kind === "runtimeFailure" &&
              failure.span.start.offset >= start &&
              failure.span.end.offset <= end,
            `${at} with ${JSON.stringify(hostValue)}: ${JSON.stringify(failure)}`,
          );
          // nothing of the statement's effect: no event of it but the failure, and the session's state as before the
          // statement, but for the run's own bookkeeping; an ask's form: no field or button opens and the run
          // does not wait, its question perhaps said by its own instruction before
          const ask = kind === "interactionExpression";
          const own = result.events.filter(
            (event) =>
              event.kind !== "runtimeFailure" &&
              !(ask && event.kind === "say") &&
              "span" in event &&
              event.span !== null &&
              event.span.start.offset >= start &&
              event.span.start.offset < end,
          );
          assert.deepEqual(
            own.map((event) => event.kind),
            [],
            at,
          );
          if (ask)
            assert.deepEqual(
              [session.view().status, session.view().foregroundAction],
              ["failed", null],
              `${at}: no field or button opens`,
            );
          else {
            const after = fieldsOf(session);
            const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
              (key) => !BOOKKEEPING.includes(key) && before.get(key) !== after.get(key),
            );
            assert.deepEqual(changed, [], `${at}: the session's state`);
          }
        }
      }
    }
  assert.ok(judged > 0);
});

test("the host global at a position, where the run ends before its instruction's check: it fails at what comes first, whatever the host value, in every mode", () => {
  // (a stored text, which the analysis cannot know)
  const producer = "s.substring(50)";
  for (const [source, position] of [
    [`let s = load "k", default: "x"\nlet a = ${producer}\nopenUrl(hostValue)\nexit\n`, "url"],
    [
      `let s = load "k", default: "https://example.com"\nopenUrl(${producer}, alwaysButton: hostValue)\nexit\n`,
      "alwaysButton",
    ],
  ] as const) {
    const files = [{ path: "main.tease", source }];
    const takes = operandRules("openUrlStatement")![position]!.takes;
    assert.ok(
      DOMAIN.some((hostValue) => !takes.includes(kindOf(hostValue))),
      source,
    );
    const start = source.indexOf(producer);
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() =>
        compileProjectWithBackend(files, { globals: ["hostValue"] }, CORE_BACKEND),
      );
      assert.ok(plan !== null, `${source} [${mode.name}]`);
      for (const hostValue of DOMAIN) {
        const ran = runGlobals(plan, { hostValue });
        const at = `${source} [${mode.name}] with ${JSON.stringify(hostValue)}: ${JSON.stringify(ran)}`;
        const site = /@(\d+):(\d+)$/u.exec(ran.failure ?? "");
        assert.ok(
          site !== null && Number(site[1]) >= start && Number(site[2]) <= start + producer.length,
          at,
        );
        assert.deepEqual(ran.said, [], at);
      }
    }
  }
});
