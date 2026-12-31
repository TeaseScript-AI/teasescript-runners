import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import baseTest from "node:test";

import ts from "typescript";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { DefinitionIndex } from "../../../src/type-inference/core/definitions.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import { CoreProgram } from "../../../src/type-inference/core/program.js";
import { DISPOSITIONS, type SyntaxKind } from "../../../src/type-inference/core/slice-syntax.js";
import {
  OPERAND_POSITIONS,
  operandRules,
  type OperandCheck,
} from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import {
  NESTED_OPERANDS,
  OPERAND_TEMPLATES,
  ROW_TEMPLATES,
} from "../../helpers/type-core/row-templates.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * The `pass` rows of the candidate route's syntax table (#2488's design, the `pass` rule): a `pass` command has no
 * effect the analysis would need beyond its operands', each checked by its instruction where the row cites it; each
 * citation of the operand table names a function its file holds, whose text raises a fault or, at a built-in's
 * argument, takes the default. Also: every operand of a `say` is indexed, with what it holds.
 */

// EVIDENCE: invariant: the table's keys are exactly the AST kinds (its mapped type).
const PASS = (Object.keys(DISPOSITIONS) as SyntaxKind[]).filter(
  (kind) => DISPOSITIONS[kind].row === "pass",
);

/** The body of a file's top-level function declaration of exactly that name; `null` where the file or it is missing. */
function functionText(file: string, name: string): string | null {
  if (!existsSync(file)) return null;
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  for (const statement of source.statements)
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name && statement.body)
      return statement.body.getText(source);
  return null;
}

/** Each citation, by row and operand: every position of the operand table, and each `pass` row's operands. */
const CITATIONS: readonly {
  readonly at: string;
  readonly row: string;
  readonly check: OperandCheck;
}[] = [
  ...Object.keys(OPERAND_POSITIONS).flatMap((row) =>
    Object.entries(operandRules(row) ?? {}).map(([position, rule]) => ({
      at: `${row} ${position}`,
      row,
      check: rule.check,
    })),
  ),
  ...PASS.flatMap((row) => {
    const disposition = DISPOSITIONS[row];
    return disposition.row === "pass"
      ? Object.entries(disposition.operands).map(([operand, check]) => ({
          at: `${row} ${operand}`,
          row,
          check,
        }))
      : [];
  }),
];

test("each operand of the operand table and of a `pass` row cites a top-level function of its file whose text raises a runtime fault, or at a built-in's argument takes the call's default", () => {
  assert.ok(PASS.length > 0);
  for (const { at, row, check } of CITATIONS) {
    const text = functionText(check.file, check.function);
    assert.ok(text !== null, `${at}: ${check.file} has no function ${check.function}`);
    const faults = /throw (?:fault|invalid|new RuntimeFault)\(/u.test(text);
    const defaults = row === "callExpression" && /\bUSE_DEFAULT\b/u.test(text);
    assert.ok(faults || defaults, `${at}: ${check.function} raises no fault and uses no default`);
  }
});

/** What the analysis builds for a project: its flow graph's regions, jumps and call sites, and its definitions. */
function effects(source: string): {
  readonly regions: string[];
  readonly jumps: number;
  readonly sites: number;
  readonly definitions: number;
  readonly program: CoreProgram;
} {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  const program = new CoreProgram(request);
  program.index();
  const index = new DefinitionIndex(program);
  const definitions = new Set(
    [...index.byKey.values(), ...index.cellDefs.values(), ...index.loopAdds.values()]
      .flat()
      .map((definition) => definition.uid),
  );
  return {
    regions: program.flow.regions.map((region) => region.kind),
    jumps: program.flow.jumps.length,
    sites: program.flow.sites.length,
    definitions: definitions.size,
    program,
  };
}

/**
 * Each `pass` command with an operand holding an expression with effects of its own (a load, a `get`, a call), beside the
 * same operand stored by a `let`: the command's own effects are what it adds to its operands', and they are none.
 */
function pairs(row: SyntaxKind): { readonly command: string; readonly operand: string | null }[] {
  const operands = OPERAND_TEMPLATES[row];
  if (operands === undefined)
    // (a `pass` row's templates are sources, never a project's files)
    return (ROW_TEMPLATES[row] ?? []).flatMap((command) =>
      typeof command === "string" ? [{ command, operand: null }] : [],
    );
  return Object.values(operands)
    .flat()
    .flatMap((template) =>
      NESTED_OPERANDS.map((nested) => ({
        command: template.replace("hostValue", nested),
        // (a button's own text: its object is the operand)
        operand: template.includes("{ text: hostValue }") ? `{ text: ${nested} }` : nested,
      })),
    );
}

test("a `pass` row's own effects, apart from its operands', are none: no definition, region, jump or call site", () => {
  for (const row of PASS) {
    const found = pairs(row);
    assert.ok(found.length > 0, row);
    for (const { command, operand } of found) {
      const own = effects(`${command}\nexit\n`);
      // the operand alone, stored: its own effects and the `let`'s one definition
      const alone = effects(`let o = ${operand ?? "0"}\nexit\n`);
      const at = `${row}: ${command}`;
      assert.deepEqual(own.regions, alone.regions, `${at}: regions`);
      assert.equal(own.jumps, alone.jumps, `${at}: jumps`);
      assert.equal(own.sites, alone.sites, `${at}: call sites`);
      assert.equal(own.definitions, alone.definitions - 1, `${at}: definitions`);
      // and it leaves only to the next statement: its statement node has one successor, in its own region
      const node = own.program.flow.nodes.find(
        (candidate) =>
          candidate.kind === "statement" &&
          candidate.file === 0 &&
          candidate.span?.start.offset === 0,
      );
      assert.ok(node !== undefined, `${at}: its statement node`);
      assert.deepEqual(
        own.program.flow.successors(node).map((next) => next.region),
        [node.region],
        `${at}: fall-through`,
      );
    }
  }
});

const route = (source: string) =>
  compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
const diagnosed = (result: ReturnType<typeof route>): string[] =>
  result.diagnostics.map(
    (diagnostic) =>
      `${diagnostic.severity} ${diagnostic.code} ${diagnostic.span.start.offset}:${diagnostic.span.end.offset}`,
  );

test("every operand of a `say` is indexed with what it holds: a name, a load, a `get` and a call, each at its own site", () => {
  const sources = [
    'let color = "blue"\nsay bubble(color: color) "Text", instant\nexit\n',
    'say bubble(color: fromJson(hostValue, default: "red")) "Text"\nexit\n',
    'say prose(color: hostValue) "Text", hostValue\nexit\n',
  ];
  // (a say's pacing has a row since #5691: a load or a `get` there plans with TSV078 at its own site)
  const lifted: readonly (readonly [string, string])[] = [
    ['say "Hi", load "p", default: hostValue\nexit\n', 'load "p", default: hostValue'],
    [
      'let xs = [hostValue]\nsay "Hi", xs.get(0, default: hostValue)\nexit\n',
      "xs.get(0, default: hostValue)",
    ],
  ];
  for (const [source, operand] of lifted) {
    const at = source.indexOf(operand);
    const own = route(source);
    assert.notEqual(own.plan, null, source);
    assert.deepEqual(
      diagnosed(own).filter((d) => d.includes("TSV078")),
      [`warning TSV078 ${at}:${at + operand.length}`],
      source,
    );
  }
  // (V30 §13: no compile error for outside data at an operand that may fit it)
  for (const source of sources) {
    const own = route(source);
    assert.notEqual(own.plan, null, source);
    assert.deepEqual(
      diagnosed(own).filter((d) => d.startsWith("error")),
      [],
      source,
    );
  }
});

test("a known colour that is no colour is TSC008 on the route", () => {
  const source = 'let color = "wrong-color"\nsay bubble(color: color) "Text", instant\nexit\n';
  const own = route(source);
  assert.equal(own.plan, null);
  assert.ok(diagnosed(own).some((diagnostic) => diagnostic.startsWith("error TSC008")));
});

test("a presentation's option names are no written property names: the program's field order is its records'", () => {
  // `align` is written first as an option, then `zeta` before `align` as a record's fields
  const source = 'say prose(align: "center") "a"\nlet r = {zeta: 1, align: 2}\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const index = new SliceIndex(request.files.map((file) => file.program));
  assert.deepEqual(index.inWrittenOrder(["align", "zeta"]), ["zeta", "align"]);
});

test("a timer's display text is known as the known-value fold folds it, literal interpolations included", () => {
  // (a text no display takes the route declines)
  const timer = (display: string) => `timer(duration: 1 s, display: ${display})\nexit\n`;
  for (const display of ['"bad${1}"', '"Mystery"']) {
    assert.throws(
      () => route(timer(display)),
      (error) =>
        error instanceof CandidateOutsideSlice &&
        error.what === "an operand its instruction does not take",
      display,
    );
  }
  const folded = timer('"hid${""}den"');
  const own = route(folded);
  assert.deepEqual(diagnosed(own), []);
  assert.notEqual(own.plan, null);
});

test("a play's operands are judged in the order the source writes them: the first one refused is the one written first", () => {
  const source = 'playAudio(volume: "loud", file: true)\nexit\n';
  assert.throws(
    () => route(source),
    (error) =>
      error instanceof CandidateOutsideSlice &&
      error.what === "an operand its instruction does not take" &&
      error.site.start === source.indexOf('"loud"'),
  );
});
