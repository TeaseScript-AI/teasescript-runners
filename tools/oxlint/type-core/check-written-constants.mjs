/**
 * Whether a value is written out as a constant, and of which kind, has one answer: `writtenConstant`
 * (`src/written-constant.ts`). A list of literal kinds that answers it again leaves out a form the next one has: a sign, a
 * unit, parentheses. Reported in `src/`: an array, an object's keys, a run of `case`s with one body and a `switch` whose
 * every `case` is one, where it names the kind of a number literal and another constant's, and no form that is neither a
 * constant nor what stands around one. `LISTS` names those that stay, by file and function (or the constant that holds
 * the list), with how many each has: one more or one fewer is reported too.
 *
 * Read from the syntax alone. Unseen: a chain of comparisons joined with `||` or `&&`, whose parts may ask about several
 * nodes (`plainLiteral` in `storage.ts` and `literalTag` in `routes.ts` are lists of that form), a chain of `if`s with a
 * body each, a `Map` of kinds, kinds held in names, a list without the number, and one that also names a form beside
 * constants (`identifier`), which asks which forms may stand there.
 */
import { globSync, readFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import { ts } from "ts-morph";

import { refuseRunAlone } from "./run-alone.mjs";

refuseRunAlone(import.meta, "written-constants");

const NUMBER = "numberLiteral";
const CONSTANTS = new Set([
  NUMBER,
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "regexLiteral",
]);
/** The forms around a constant that leave it one. */
const AROUND = new Set([
  "unaryExpression",
  "unitExpression",
  "angleExpression",
  "parenthesizedExpression",
]);

const WALK = "asks it too: goes with the walk over a script's stores and reads (#8064)";
/** The lists that stay: how many the function or constant has, and what each asks or what its move waits for. */
const LISTS = {
  "src/compiler/lowering/compiler.ts lowerUncheckedExpressionTask": [1, "how a node is lowered"],
  "src/compiler/lowering/expression-plans.ts assembleExpression": [1, "how a node is assembled"],
  "src/expression-children.ts expressionChildren": [1, "which nodes hold no expression"],
  "src/parser/finite-literals.ts MESSAGES": [1, "the sentence for a number too large"],
  "src/semantic.ts #validateExpressionTask": [1, "which nodes have nothing to validate"],
  "src/type-inference/checker/expressions.ts give": [1, "the step that each node becomes"],
  "src/type-inference/core/check-result/chosen-check.ts #eligible": [
    1,
    "which parts bring no operand",
  ],
  "src/type-inference/core/check-result/literal-cell-checks.ts CONSTANTS": [1, WALK],
  "src/type-inference/core/check-result/literal-cell-checks.ts literalCellChecks": [1, WALK],
  "src/type-inference/core/check-result/single-call-join.ts literalKind": [1, WALK],
  "src/type-inference/core/check-result/written-literal-lets.ts SCALAR_LITERALS": [1, WALK],
  "src/type-inference/core/consumers/stores/stepped-copies.ts SCALAR_LITERALS": [
    1,
    "asks it too: `-(1 s)` there would lose a warning that `1 s` keeps, for a cause not known",
  ],
  "src/type-inference/core/invocations/summary.ts LITERALS": [
    1,
    "asks it too, of a parameter's default: needs plays of its own (#8083, step 3)",
  ],
  "src/type-inference/core/messages/errors.ts LITERAL_OPERAND": [
    1,
    "what an example writes as the source does",
  ],
  "src/type-inference/core/messages/words.ts LITERALS": [
    1,
    "asks it too: moves with the messages' own change (#8083, step 3f)",
  ],
  "src/type-inference/core/narrowing/proof-query.ts SCALAR_LITERALS": [1, WALK],
  "src/type-inference/core/region/producers.ts factOf": [1, "a constant's value beside its kind"],
  "src/type-inference/core/region/producers.ts provedKind": [1, "which nodes hold no read"],
  "src/type-inference/core/slice-answers.ts SCALAR_LITERALS": [
    1,
    "asks it too: moves once the open changes to that file have landed (#8083, step 3i)",
  ],
  "src/type-inference/core/slice-syntax.ts askPrefillAdmitted": [
    1,
    "which ask takes a prefill of this kind",
  ],
  "src/type-inference/core/slice-syntax/operand-rules.ts SCALAR_PREFILLS": [
    1,
    "asks it too: needs plays of its own (#8083, step 3)",
  ],
  "src/type-inference/core/unknown-returns.ts SCALARS": [
    1,
    "asks it too: moves once each call is typed from its own argument (#2768)",
  ],
};

export function checkWrittenConstants(root) {
  const sources = globSync("src/**/*.ts", { cwd: root })
    .map((file) => file.split(sep).join("/"))
    .sort()
    .map((file) => ({ file, text: readFileSync(resolve(root, file), "utf8") }))
    .filter(({ text }) => text.includes(NUMBER));
  return writtenConstantDiagnostics(sources, LISTS);
}

/** The check's diagnostics for `sources` (each `{ file, text }`), whose lists `allowed` names pass. */
export function writtenConstantDiagnostics(sources, allowed) {
  const found = new Map();
  for (const { file, text } of sources) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const report = (node, kinds) => {
      if (!listsConstants(kinds)) return;
      const name = `${file} ${ownerOf(node, source)}`;
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      const at = { fileName: file, line: line + 1, column: character + 1 };
      if (found.has(name)) found.get(name).push(at);
      else found.set(name, [at]);
    };
    const entries = new Set();
    const visit = (node) => {
      if (ts.isNewExpression(node)) for (const entry of mapEntries(node)) entries.add(entry);
      if (ts.isArrayLiteralExpression(node)) {
        if (!entries.has(node)) report(node, node.elements.map(textOf));
      } else if (ts.isObjectLiteralExpression(node)) report(node, node.properties.map(keyOf));
      else if (ts.isCaseBlock(node))
        for (const cases of caseLists(node))
          report(
            cases[0],
            cases.map(({ expression }) => textOf(expression)),
          );
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const diagnostics = [];
  for (const [name, places] of found) {
    const [count = 0] = Object.hasOwn(allowed, name) ? allowed[name] : [];
    if (places.length <= count) continue;
    const what =
      count === 0
        ? "this lists the kinds of constants again"
        : `${name.slice(name.indexOf(" ") + 1)} has ${places.length} lists of constants, LISTS says ${count}`;
    for (const at of count === 0 ? places : places.slice(-1))
      diagnostics.push({
        ...at,
        message: `${what}: ask \`writtenConstant\` (src/written-constant.ts), which also knows signs, units and parentheses; a list that asks something else gets its line in LISTS (tools/oxlint/type-core/check-written-constants.mjs) with what it asks`,
      });
  }
  for (const [name, [count]] of Object.entries(allowed)) {
    const left = found.get(name)?.length ?? 0;
    if (left < count)
      diagnostics.push({
        fileName: name.slice(0, name.indexOf(" ")),
        line: 1,
        column: 1,
        message: `${name.slice(name.indexOf(" ") + 1)} has ${left} lists of constants, LISTS says ${count}: lower or drop its line in tools/oxlint/type-core/check-written-constants.mjs`,
      });
  }
  return diagnostics;
}

/** `node` without the parentheses and types around it (`as const`). */
function bare(node) {
  let at = node;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isNonNullExpression(at)
  )
    at = at.expression;
  return at;
}

function textOf(node) {
  const at = bare(node);
  return ts.isStringLiteralLike(at) ? at.text : null;
}

function keyOf({ name }) {
  if (name === undefined) return null;
  if (ts.isIdentifier(name)) return name.text;
  return textOf(ts.isComputedPropertyName(name) ? name.expression : name);
}

/** The `[key, value]` pairs a `new Map([…])` is written with: each pairs a kind with its value and lists none. */
function mapEntries({ expression, arguments: given }) {
  const pairs = given?.[0] === undefined ? undefined : bare(given[0]);
  return expression.getText() === "Map" && pairs !== undefined && ts.isArrayLiteralExpression(pairs)
    ? pairs.elements.map(bare)
    : [];
}

/** Whether `kinds` names a number literal's and another constant's, and nothing that is not a constant's. */
const listsConstants = (kinds) =>
  kinds.includes(NUMBER) &&
  kinds.some((kind) => kind !== NUMBER && CONSTANTS.has(kind)) &&
  kinds.every((kind) => CONSTANTS.has(kind) || AROUND.has(kind));

/** All `case`s of a `switch` where each names a constant or a form around one, else each run of them with one body. */
function caseLists(block) {
  const cases = block.clauses.filter(ts.isCaseClause);
  if (listsConstants(cases.map(({ expression }) => textOf(expression)))) return [cases];
  const runs = [];
  let run = [];
  for (const clause of block.clauses) {
    if (ts.isCaseClause(clause)) run.push(clause);
    if (clause.statements.length === 0) continue;
    if (run.length > 0) runs.push(run);
    run = [];
  }
  return run.length > 0 ? [...runs, run] : runs;
}

/** The name of the function `node` stands in, or of the constant outside every function that holds it. */
function ownerOf(node, source) {
  let constant = "the module";
  for (let at = node; at !== undefined; at = at.parent) {
    if (
      (ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at) || ts.isAccessor(at)) &&
      at.name !== undefined
    )
      return at.name.getText(source);
    if (ts.isConstructorDeclaration(at)) return "constructor";
    if (ts.isVariableDeclaration(at) || ts.isPropertyDeclaration(at))
      constant = at.name.getText(source);
  }
  return constant;
}
