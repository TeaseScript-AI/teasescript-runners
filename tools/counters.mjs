#!/usr/bin/env node
// Counts what the coordinator's structure check compares over time (docs/ORCHESTRATION.md, "Structure and friction"):
// lint disables, `@ts-` directives, skipped and todo tests and the entries of the shrink-only lists; and lists the files
// that check asks its question of. Read-only; it needs no build.
//
// Each counter is of one of two kinds (owner, 2026-11-18), which the worker monitor's Counters tab also shows:
// - Goal, toward 0: the `@ts-` directives outside tests, the skipped tests without a condition, the todo tests, the
//   lint disables, the lint waiting-list files, the comment declarations waiting, the comment citations, the comment
//   forecasts allowed, the imports waiting and the type core's refusal list. A goal toward 0, reached only by fixing
//   the finding. A disable moved, renamed or replaced by a looser form is not a fix.
// - Signal, where to look: the `@ts-` directives in tests, the skipped tests on a platform guard or on another
//   condition, the comment external names, and the totals of the `@ts-` directives and of the skipped tests. A signal,
//   not a goal: it shows where to look. A lower number is not better by itself. Never split, merge or rewrite code to
//   move it.
//
//   node tools/counters.mjs [ROOT] [--json] [--base REF]
//
// ROOT, by default the current directory, is the top folder of a Git checkout. Its working tree is read: for the
// directives, tests and the file list only the files Git tracks.
//
// - Directives are comments in code files (.ts .tsx .mts .cts .js .jsx .mjs .cjs, and the script blocks that Vue's SFC
//   parser returns for a .vue file), found with TypeScript's parser, so text in a string, template literal, regular
//   expression or JSX text is never a comment. A .vue file the parser reports errors for (a component Vue refuses,
//   kept as a fixture) still counts the blocks it returns, and is named once on stderr; a block Vue refuses adds
//   nothing, and a `src` block's file counts as a file of its own. A lint disable is a comment whose text after `//`
//   or `/*` and any spaces begins with the word `oxlint-disable` or `eslint-disable`, bare or with `-line` or
//   `-next-line`. A `@ts-` directive is one whose text after `//`, `///` or `/*`, any further `*`, and any spaces
//   begins with `@ts-expect-error` or `@ts-ignore`. Each comment counts once. The `@ts-` directives are also counted
//   apart in tests and outside tests: a file is in tests when its path begins `tests/` or its name contains `.test.`.
// - Skipped and todo tests are node:test sites, in three forms: a call `test.skip(…)` (or `it`, `describe`, `suite`);
//   a `skip` property whose value is not `false` in an object literal passed to a call of one of those four names or a
//   member of one, such as `test.only`; and `X.skip(…)` where TypeScript's binder resolves the name X to a test's
//   context: the first parameter of a function passed to such a call as its last argument. So a closer binding of the
//   same name hides the context, as it does when the code runs, and a name with no declaration is no context. Todo is
//   the same with `todo`. Not counted: an aliased import of `test`, and a context's subtests. Each skip is also counted
//   as without a condition, on a condition, or as a platform guard. On a condition: a `skip` option whose value,
//   parentheses removed, is a `?:`, a call, a `!` or a comparison or logical operation (`===` `!==` `==` `!=` `<` `>`
//   `<=` `>=` `&&` `||` `??` `in` `instanceof`); and `X.skip(…)` lying, below its nearest enclosing function, in a
//   branch of an `if` or a `?:`, or the right operand of `&&`, `||` or `??`. Every other skip, `test.skip(…)` among
//   them, is counted as without a condition: a test that never runs. A skip on a condition whose `skip` option is,
//   parentheses removed, a comparison of Node's `process.platform` with a string by `===` `!==` `==` or `!=`, or such
//   comparisons joined by `&&` or `||`, as `skip: process.platform === "win32"`, is a platform guard and counted apart
//   from the others on a condition (#2568): a platform the test cannot run on, not a test switched off. `process` is
//   Node's when the binder finds no other binding of the name in the file, or it is a default or namespace import of
//   `node:process` or `process`. Any other form stays on a condition.
// - The lists count their entries: the `files` of each `.oxlintrc.json` override that is a waiting list (docs/LINTING.md
//   "Waiting lists", by tools/oxlint/check-waiting-overrides.mjs's `isWaitingEntry`), the items of
//   tools/oxlint/comments/comment-forecasts-allowed.json, comment-declarations-waiting.json and
//   comment-external-names.json (a list that may grow), the entries of tools/repository-checks/imports-waiting.json
//   (value cycles and boundary crossings waiting), and the sum of the counts in comment-citations.json; a comments/
//   list not there is read in tools/oxlint/, its earlier place. A list whose file does not exist is null, printed
//   "absent"; an `overrides` or `files` field left out counts 0, and one of another type is malformed.
// - The type core's refusal lists, tests/helpers/core-refusals.ts and player-refusals.ts beside it, as one (#5692,
//   #7354): the tests they skip by name, the files they leave out whole (`test: "*"`), each also by what holds it
//   (#7288: a refusal, or `kind: "differs"`), and of the first the entries whose file is also left out whole, which
//   never register in the full suite, so its guard that a listed test passes cannot see them there; each line of their
//   `LISTED` arrays, read as the suite reads them (test-shards.mjs's `refusalEntries`), a malformed one stopping the
//   tool. `--json` adds `refusalsByIssue`, each issue's entries, and
//   `refusalsByIssueKind`, each issue's `{ refused, differs }`. Absent where neither file is.
// - The file list: the code files under src, player, tests, tools and playground of more than 2000 lines, as Git counts
//   them (a final newline ends the last line), longest first. Code structure (docs/review-and-audit/
//   IMPLEMENTATION-AND-REVIEW.md) has the coordinator ask its question of each file of more than 2000 lines at each
//   run. A list, not a counter.
// - With `--base REF`, the files of that list that the change from REF, a commit, to ROOT's working tree grew or
//   brought over the limit, read from Git with no second checkout, each with its line counts at the tree and at REF
//   by the list's rule: `grew`, over the limit at REF and longer at the tree; `crossed`, at or under it at REF; `new`,
//   no file at that path at REF. A file that is the same length or shorter is not listed.
// - With `--base REF`, the functions of 20 branches or more under src, player and tools that the change touched and that
//   grew by 8 or more in the 30 days before HEAD's commit (`reading-list.mjs`'s count): a signal, no goal.
//
// --json prints {root, commit, counters, sites, structureQuestionFiles, refusalsByIssue, refusalsByIssueKind}: `commit`
// is ROOT's HEAD (null before the first commit), `counters` the values above, `sites` the `file:line` of every
// directive and test site, and `structureQuestionFiles` the file list, each {file, lines}. With `--base`, also `base`,
// REF's commit, `structureQuestionChanges`, each {file, lines, baseLines, change}, `baseLines` null for `new`, and
// `grownFunctions`, each {file, name, branches, was}, `was` null for one that was not there 30 days before.
// Exit status: 0 on success, 2 for invalid input.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { ts } from "ts-morph";
import { parse as parseVue } from "vue/compiler-sfc";

import { isWaitingEntry } from "./oxlint/check-waiting-overrides.mjs";
import { slowGrowth } from "./reading-list.mjs";
import { refusalEntries } from "./test-runner/test-shards.mjs";

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|vue)$/u;
const COMPONENTS = ["src", "player", "tests", "tools", "playground"];
const QUESTION_LINES = 2000;
const LINT_DISABLE = /^(?:\/\/|\/\*)\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?(?![\w-])/u;
const TS_DIRECTIVE = /^(?:\/\/\/?|\/\*\**)\s*@ts-(?:expect-error|ignore)/u;
const TEST_NAMES = new Set(["test", "it", "describe", "suite"]);
const IN_TESTS = /^tests\/|\.test\.[^/]*$/u;
const LOGICAL = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);
const COMPARISONS = new Set([
  ...LOGICAL,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.InKeyword,
  ts.SyntaxKind.InstanceOfKeyword,
]);
// Each comments list is read in tools/oxlint/comments/, else in tools/oxlint/, its place before #2659 (2026-11-13): the
// worker monitor's backfill runs this file on main's trees of every recorded day, and those from before the move keep
// the lists there. Only such a tree reads the second path; it can go once no recorded day is older than the move.
const commentList = (name) => [`tools/oxlint/comments/${name}`, `tools/oxlint/${name}`];
const LISTS = {
  forecastsAllowed: commentList("comment-forecasts-allowed.json"),
  declarationsWaiting: commentList("comment-declarations-waiting.json"),
  externalNames: commentList("comment-external-names.json"),
  importsWaiting: ["tools/repository-checks/imports-waiting.json"],
};
const CITATIONS = commentList("comment-citations.json");

class CannotRun extends Error {}

const git = (root, args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });

/** The directive a comment's text is, or null. */
function directiveOf(comment) {
  if (LINT_DISABLE.test(comment)) return "lintDisables";
  if (TS_DIRECTIVE.test(comment)) return "tsDirectives";
  return null;
}

/** Every comment range of a parsed file: the leading and trailing ranges at each token's full start. */
function commentRanges(source) {
  const ranges = new Map();
  const jsxText = [];
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.JsxText) {
      jsxText.push(node);
      return;
    }
    for (const range of [
      ...(ts.getLeadingCommentRanges(source.text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(source.text, node.pos) ?? []),
    ])
      ranges.set(range.pos, range);
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  // A range scanned from a token's end into the JSX text after it is that text, not a comment.
  return [...ranges.values()].filter((r) => !jsxText.some((t) => r.pos >= t.pos && r.pos < t.end));
}

/** A call of `test`, `it`, `describe` or `suite`, or of a member of one (`test.only`). */
function isTestCall(call) {
  const callee = call.expression;
  const base = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
  return ts.isIdentifier(base) && TEST_NAMES.has(base.text);
}

/** Whether a declaration is a test's context: the first parameter of a function that is a test call's last argument. */
function isTestContext(declaration) {
  if (!declaration || !ts.isParameter(declaration) || !ts.isIdentifier(declaration.name))
    return false;
  const fn = declaration.parent;
  const call = fn.parent;
  return (
    fn.parameters[0] === declaration &&
    ts.isCallExpression(call) &&
    isTestCall(call) &&
    call.arguments.at(-1) === fn
  );
}

/** Whether a `skip` option's value is a condition: a `?:`, a call, a `!`, or a comparison or logical operation. */
function isCondition(value) {
  const v = ts.skipParentheses(value);
  return (
    ts.isConditionalExpression(v) ||
    ts.isCallExpression(v) ||
    (ts.isPrefixUnaryExpression(v) && v.operator === ts.SyntaxKind.ExclamationToken) ||
    (ts.isBinaryExpression(v) && COMPARISONS.has(v.operatorToken.kind))
  );
}

/** Whether a call lies below its nearest function in a branch of an `if` or `?:`, or right of `&&`, `||` or `??`. */
function isBranched(call) {
  for (let node = call; !ts.isFunctionLike(node.parent) && !ts.isSourceFile(node.parent);) {
    const parent = node.parent;
    if (ts.isIfStatement(parent) && parent.expression !== node) return true;
    if (ts.isConditionalExpression(parent) && parent.condition !== node) return true;
    if (
      ts.isBinaryExpression(parent) &&
      parent.right === node &&
      LOGICAL.has(parent.operatorToken.kind)
    )
      return true;
    node = parent;
  }
  return false;
}

const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);
const PROCESS_MODULES = new Set(["process", "node:process"]);

/**
 * Whether `symbol`, what the binder resolves a name `process` to, is Node's `process`: no declaration in the file (the
 * global), or a default or namespace import of `node:process` or `process`. Any other binding of the name is not.
 */
function isNodeProcess(symbol) {
  if (symbol === undefined) return true;
  const declaration = symbol.declarations?.[0];
  const clause =
    declaration && ts.isNamespaceImport(declaration) ? declaration.parent : declaration;
  return (
    clause !== undefined &&
    ts.isImportClause(clause) &&
    !clause.isTypeOnly &&
    ts.isStringLiteral(clause.parent.moduleSpecifier) &&
    PROCESS_MODULES.has(clause.parent.moduleSpecifier.text)
  );
}

/** Whether `node` is `process.platform`, its `process` resolved by `resolve` (an identifier to its symbol). */
const isProcessPlatform = (node, resolve) =>
  ts.isPropertyAccessExpression(node) &&
  node.name.text === "platform" &&
  ts.isIdentifier(node.expression) &&
  node.expression.text === "process" &&
  isNodeProcess(resolve(node.expression));
const isString = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

/**
 * Whether a `skip` option's value is a platform guard: Node's `process.platform` compared with a string, or such joined;
 * `resolve` gives an identifier's symbol.
 */
function isPlatformGuard(value, resolve) {
  const v = ts.skipParentheses(value);
  if (!ts.isBinaryExpression(v)) return false;
  const operator = v.operatorToken.kind;
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken)
    return isPlatformGuard(v.left, resolve) && isPlatformGuard(v.right, resolve);
  const [left, right] = [ts.skipParentheses(v.left), ts.skipParentheses(v.right)];
  return (
    EQUALITY.has(operator) &&
    ((isProcessPlatform(left, resolve) && isString(right)) ||
      (isString(left) && isProcessPlatform(right, resolve)))
  );
}

/** How a `skip` option's value holds the test back: `platform`, `conditional` or `unconditional`. */
function skipKind(value, resolve) {
  if (isPlatformGuard(value, resolve)) return "platform";
  return isCondition(value) ? "conditional" : "unconditional";
}

/** The skip-or-todo options of a test call, as [kind, how]: each `skip` or `todo` property not `false`, `how` as
 * `skipKind` gives it (`unconditional` for a shorthand property). */
function optionKinds(call, resolve) {
  const kinds = [];
  for (const argument of call.arguments) {
    if (!ts.isObjectLiteralExpression(argument)) continue;
    for (const property of argument.properties) {
      const name =
        property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
          ? property.name.text
          : null;
      if (name !== "skip" && name !== "todo") continue;
      if (
        ts.isPropertyAssignment(property) &&
        property.initializer.kind === ts.SyntaxKind.FalseKeyword
      )
        continue;
      kinds.push([
        name,
        ts.isPropertyAssignment(property)
          ? skipKind(property.initializer, resolve)
          : "unconditional",
      ]);
    }
  }
  return kinds;
}

/** The binder of one parsed file alone: no library and no imports, which a test context, a parameter, never needs. */
function checkerOf(source) {
  const host = {
    getSourceFile: (name) => (name === source.fileName ? source : undefined),
    getDefaultLibFileName: () => "lib.d.ts",
    writeFile: () => {},
    getCurrentDirectory: () => "",
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    fileExists: (name) => name === source.fileName,
    readFile: () => undefined,
  };
  const options = { noLib: true, noResolve: true, allowJs: true, noEmit: true, types: [] };
  return ts.createProgram({ rootNames: [source.fileName], options, host }).getTypeChecker();
}

/** The skip and todo sites of a parsed file, each as [kind, the position of its call, how, as `skipKind` gives it]. */
function testSites(source) {
  const sites = [];
  const receivers = []; // [kind, call, name] of each `X.skip(…)` or `X.todo(…)` whose X may be a context
  let checker = null; // made only for a file that needs it
  const resolve = (name) => (checker ??= checkerOf(source)).getSymbolAtLocation(name);
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const kind = ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      if ((kind === "skip" || kind === "todo") && ts.isIdentifier(callee.expression)) {
        if (TEST_NAMES.has(callee.expression.text))
          sites.push([kind, node.getStart(source), "unconditional"]);
        else receivers.push([kind, node, callee.expression]);
      }
      if (isTestCall(node))
        for (const [option, how] of optionKinds(node, resolve))
          sites.push([option, node.getStart(source), how]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (receivers.length > 0) {
    for (const [kind, call, name] of receivers)
      if (isTestContext(resolve(name)?.valueDeclaration))
        sites.push([
          kind,
          call.getStart(source),
          isBranched(call) ? "conditional" : "unconditional",
        ]);
  }
  return sites.sort((a, b) => a[1] - b[1]);
}

/** The parsed pieces of a code file: the whole file, or each script block of a .vue file with the lines before it. */
function piecesOf(file, text) {
  if (!file.endsWith(".vue")) return [{ name: file, text, line: 0 }];
  const { descriptor, errors } = parseVue(text, { filename: file });
  if (errors.length > 0)
    console.error(
      `counters: ${file}: ${String(errors[0].message ?? errors[0])}; counted the script blocks Vue returned`,
    );
  return [descriptor.script, descriptor.scriptSetup]
    .filter(Boolean)
    .map((block) => ({
      name: `${file}.${block.lang ?? "js"}`,
      text: block.content,
      line: block.loc.start.line - 1,
    }));
}

const SKIP_LISTS = {
  unconditional: "skippedTestsUnconditional",
  conditional: "skippedTestsConditional",
  platform: "skippedTestsPlatform",
};

function trackedCodeFiles(root) {
  const listed = git(root, ["ls-files", "-z"]);
  if (listed.status !== 0)
    throw new CannotRun(`git ls-files failed in ${root}: ${listed.stderr.trim()}`);
  return listed.stdout.split("\0").filter((file) => CODE.test(file));
}

function directivesAndTests(root, files) {
  const sites = {
    lintDisables: [],
    tsDirectives: [],
    skippedTests: [],
    todoTests: [],
    skippedTestsUnconditional: [],
    skippedTestsConditional: [],
    skippedTestsPlatform: [],
  };
  for (const file of files) {
    const full = path.join(root, file);
    if (!existsSync(full)) continue; // tracked but deleted in the working tree
    for (const piece of piecesOf(file, readFileSync(full, "utf8"))) {
      const source = ts.createSourceFile(piece.name, piece.text, ts.ScriptTarget.Latest, true);
      const at = (pos) =>
        `${file}:${source.getLineAndCharacterOfPosition(pos).line + 1 + piece.line}`;
      for (const range of commentRanges(source)) {
        const kind = directiveOf(piece.text.slice(range.pos, range.end));
        if (kind) sites[kind].push(at(range.pos));
      }
      for (const [kind, pos, how] of testSites(source)) {
        if (kind === "todo") sites.todoTests.push(at(pos));
        else {
          sites.skippedTests.push(at(pos));
          sites[SKIP_LISTS[how]].push(at(pos));
        }
      }
    }
  }
  return sites;
}

/** The first of `paths` that exists in `root`, else the first. */
const firstPresent = (root, paths) =>
  paths.find((file) => existsSync(path.join(root, file))) ?? paths[0];

function readJson(root, file) {
  const full = path.join(root, file);
  if (!existsSync(full)) return undefined;
  try {
    return JSON.parse(readFileSync(full, "utf8"));
  } catch (error) {
    throw new CannotRun(`${file} is not JSON: ${error.message}`);
  }
}

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const shape = (file, ok, expected) => {
  if (!ok) throw new CannotRun(`${file} is not ${expected}`);
};

function lists(root) {
  const counts = {};
  const config = readJson(root, ".oxlintrc.json");
  if (config === undefined) counts.oxlintOverrideFiles = null;
  else {
    const overrides = !isObject(config)
      ? null
      : config.overrides === undefined
        ? []
        : config.overrides;
    shape(".oxlintrc.json", Array.isArray(overrides), "an object whose `overrides` is an array");
    counts.oxlintOverrideFiles = 0;
    for (const override of overrides) {
      const files = !isObject(override) ? null : override.files === undefined ? [] : override.files;
      shape(".oxlintrc.json", Array.isArray(files), "overrides with `files` arrays");
      if (isWaitingEntry(override)) counts.oxlintOverrideFiles += files.length;
    }
  }
  for (const [key, paths] of Object.entries(LISTS)) {
    const file = firstPresent(root, paths);
    const list = readJson(root, file);
    if (list !== undefined) shape(file, Array.isArray(list), "an array");
    counts[key] = list === undefined ? null : list.length;
  }
  const citationsFile = firstPresent(root, CITATIONS);
  const citations = readJson(root, citationsFile);
  if (citations === undefined) counts.citations = null;
  else {
    const perFile = isObject(citations) ? Object.values(citations) : [];
    const counted = perFile.flatMap((c) => (isObject(c) ? Object.values(c) : [NaN]));
    shape(
      citationsFile,
      isObject(citations) && counted.every((n) => Number.isInteger(n) && n >= 0),
      "an object of files, each an object of citations to counts",
    );
    counts.citations = counted.reduce((a, b) => a + b, 0);
  }
  return counts;
}

/**
 * The type core's refusal list's counters (`refusalTests`, `refusalFiles`, each also by kind, and
 * `refusalTestsUnregistered`, each null without the list) and its entries by issue, and by issue and kind, read as the
 * suite reads it (`refusalEntries`); a malformed list stops the tool.
 */
function refusals(root) {
  let entries;
  try {
    entries = refusalEntries(path.join(root, "tests"));
  } catch (error) {
    throw new CannotRun(error.message);
  }
  if (entries === null) {
    const none = {
      refusalTests: null,
      refusalTestsDiffers: null,
      refusalFiles: null,
      refusalFilesDiffers: null,
      refusalTestsUnregistered: null,
    };
    return { counts: none, byIssue: {}, byIssueKind: {} };
  }
  const whole = new Set(entries.filter((e) => e.test === "*").map((e) => e.file));
  const tests = entries.filter((e) => e.test !== "*");
  const byIssue = {};
  const byIssueKind = {};
  for (const { issue, kind } of entries) {
    byIssue[issue] = (byIssue[issue] ?? 0) + 1;
    byIssueKind[issue] ??= { refused: 0, differs: 0 };
    byIssueKind[issue][kind] += 1;
  }
  const differs = (some) => some.filter((e) => e.kind === "differs").length;
  const counts = {
    refusalTests: tests.length,
    refusalTestsDiffers: differs(tests),
    refusalFiles: whole.size,
    refusalFilesDiffers: differs(entries.filter((e) => e.test === "*")),
    refusalTestsUnregistered: tests.filter((e) => whole.has(e.file)).length,
  };
  return { counts, byIssue, byIssueKind };
}

/** Lines as Git counts them: a final newline ends the last line, and an empty file has none. */
const lineCount = (text) =>
  text === "" ? 0 : text.split("\n").length - Number(text.endsWith("\n"));

function structureQuestionFiles(root, files) {
  const rows = [];
  for (const file of files) {
    if (!COMPONENTS.includes(file.split("/", 1)[0])) continue;
    const full = path.join(root, file);
    if (!existsSync(full)) continue;
    const lines = lineCount(readFileSync(full, "utf8"));
    if (lines > QUESTION_LINES) rows.push({ file, lines });
  }
  return rows.sort((left, right) => right.lines - left.lines);
}

/** The commit REF names in ROOT's repository. */
function baseCommit(root, ref) {
  // Peeled apart from REF: a suffix on a `:/text` REF would join its search text.
  const object = git(root, ["rev-parse", "--verify", "--quiet", ref]);
  const commit =
    object.status === 0 &&
    git(root, ["rev-parse", "--verify", "--quiet", `${object.stdout.trim()}^{commit}`]);
  if (!commit || commit.status !== 0) throw new CannotRun(`--base ${ref} is not a commit`);
  return commit.stdout.trim();
}

/** The rows of `questionFiles` that the change from `base` grew or brought over the limit, in the list's order. */
function structureQuestionChanges(root, base, questionFiles) {
  if (questionFiles.length === 0) return [];
  const paths = questionFiles.map(({ file }) => file);
  const tree = git(root, ["--literal-pathspecs", "ls-tree", "-r", "-z", base, "--", ...paths]);
  if (tree.status !== 0)
    throw new CannotRun(
      `git ls-tree failed in ${root}: ${tree.error?.message ?? tree.stderr.trim()}`,
    );
  const blobs = new Map();
  for (const entry of tree.stdout.split("\0")) {
    const tab = entry.indexOf("\t");
    const [, type, id] = entry.slice(0, tab).split(" ");
    if (type === "blob") blobs.set(entry.slice(tab + 1), id);
  }
  const present = questionFiles.filter(({ file }) => blobs.has(file));
  const read = spawnSync("git", ["-C", root, "cat-file", "--batch"], {
    input: present.map(({ file }) => `${blobs.get(file)}\n`).join(""),
    maxBuffer: Infinity,
  });
  if (read.status !== 0) throw new CannotRun(`git cat-file failed in ${root}: ${read.stderr}`);
  const baseLines = new Map();
  for (let at = 0, i = 0; i < present.length; i++) {
    const headerEnd = read.stdout.indexOf(10, at);
    const [id, type, size] = read.stdout.toString("utf8", at, headerEnd).split(" ");
    if (id !== blobs.get(present[i].file) || type !== "blob")
      throw new CannotRun(`cannot read ${present[i].file} at ${base} (${type ?? "no reply"})`);
    const text = read.stdout.toString("utf8", headerEnd + 1, headerEnd + 1 + Number(size));
    baseLines.set(present[i].file, lineCount(text));
    at = headerEnd + 1 + Number(size) + 1;
  }
  return questionFiles
    .map(({ file, lines }) => {
      const before = baseLines.get(file) ?? null;
      const change = before === null ? "new" : before <= QUESTION_LINES ? "crossed" : "grew";
      return { file, lines, baseLines: before, change };
    })
    .filter((row) => row.change !== "grew" || row.lines > row.baseLines);
}

function checkoutTop(root) {
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || realpathSync(top.stdout.trim()) !== realpathSync(root))
    throw new CannotRun(`${root} is not the top folder of a Git checkout`);
  const head = git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
  return head.status === 0 ? head.stdout.trim() : null;
}

function main(argv) {
  const usage = "usage: node tools/counters.mjs [ROOT] [--json] [--base REF]";
  const json = argv.includes("--json");
  const baseAt = argv.indexOf("--base");
  const ref = baseAt === -1 ? null : argv[baseAt + 1];
  if (ref === undefined || ref?.startsWith("-")) throw new CannotRun(usage);
  const rest = argv.filter(
    (a, i) => a !== "--json" && (baseAt === -1 || i < baseAt || i > baseAt + 1),
  );
  if (rest.length > 1 || rest.some((a) => a.startsWith("-"))) throw new CannotRun(usage);
  const root = path.resolve(rest[0] ?? ".");
  if (!existsSync(root)) throw new CannotRun(`${root} does not exist`);
  const commit = checkoutTop(root);
  const base = ref === null ? null : baseCommit(root, ref);
  const files = trackedCodeFiles(root);
  const sites = directivesAndTests(root, files);
  const listCounts = lists(root);
  const refused = refusals(root);
  const questionFiles = structureQuestionFiles(root, files);
  const changes = base === null ? null : structureQuestionChanges(root, base, questionFiles);
  const grown = base === null ? null : slowGrowth(root, base);
  const tsInTests = sites.tsDirectives.filter((s) => IN_TESTS.test(s.slice(0, s.lastIndexOf(":"))));
  const counters = {
    ...Object.fromEntries(Object.entries(sites).map(([key, list]) => [key, list.length])),
    tsDirectivesOutsideTests: sites.tsDirectives.length - tsInTests.length,
    tsDirectivesInTests: tsInTests.length,
    ...listCounts,
    ...refused.counts,
  };
  if (json) {
    const baseFields =
      base === null ? {} : { base, structureQuestionChanges: changes, grownFunctions: grown };
    console.log(
      JSON.stringify(
        {
          root,
          commit,
          counters,
          sites,
          structureQuestionFiles: questionFiles,
          refusalsByIssue: refused.byIssue,
          refusalsByIssueKind: refused.byIssueKind,
          ...baseFields,
        },
        null,
        2,
      ),
    );
    return;
  }
  const value = (n) => (n === null ? "absent" : String(n));
  const c = counters;
  console.log(`Counters of ${root} at ${commit ?? "no commit"}`);
  console.log(`Lint disables: ${c.lintDisables}`);
  console.log(`@ts-expect-error and @ts-ignore: ${c.tsDirectives}`);
  console.log(`@ts- directives outside tests: ${c.tsDirectivesOutsideTests}`);
  console.log(`@ts- directives in tests: ${c.tsDirectivesInTests}`);
  console.log(`Skipped tests: ${c.skippedTests}`);
  console.log(`Skipped tests without a condition: ${c.skippedTestsUnconditional}`);
  console.log(`Skipped tests on a condition: ${c.skippedTestsConditional}`);
  console.log(`Skipped tests on the platform: ${c.skippedTestsPlatform}`);
  console.log(`Todo tests: ${c.todoTests}`);
  console.log(`.oxlintrc.json waiting-list files: ${value(c.oxlintOverrideFiles)}`);
  console.log(`Comment forecasts allowed: ${value(c.forecastsAllowed)}`);
  console.log(`Comment citations: ${value(c.citations)}`);
  console.log(`Comment declarations waiting: ${value(c.declarationsWaiting)}`);
  console.log(`Comment external names (may grow): ${value(c.externalNames)}`);
  console.log(`Imports waiting (cycles and crossings): ${value(c.importsWaiting)}`);
  const byKind = (all, differs) =>
    all === null ? "absent" : `${all} (${all - differs} refused, ${differs} differs)`;
  console.log(
    `Tests the type core's list skips by name: ${byKind(c.refusalTests, c.refusalTestsDiffers)}`,
  );
  console.log(`Files it leaves out whole: ${byKind(c.refusalFiles, c.refusalFilesDiffers)}`);
  console.log(
    `Tests it skips by name in a file it leaves out whole (none runs in the full suite): ${value(c.refusalTestsUnregistered)}`,
  );
  console.log(
    `Files the structure check asks its question of (more than ${QUESTION_LINES} lines):`,
  );
  if (questionFiles.length === 0) console.log("  none");
  for (const { file, lines } of questionFiles) console.log(`  ${lines} ${file}`);
  if (changes === null) return;
  console.log(`Of those, the files the change from ${base} grew or brought over the limit:`);
  if (changes.length === 0) console.log("  none");
  for (const { file, lines, baseLines, change } of changes)
    console.log(
      `  ${lines} ${file} (${change}${baseLines === null ? "" : `, ${baseLines} at base`})`,
    );
  console.log(
    "Functions the change touched that grew by 8 branches or more in 30 days, to 20 or more:",
  );
  if (grown.length === 0) console.log("  none");
  for (const { file, name, branches, was } of grown)
    console.log(
      `  ${branches} ${name} ${file} (${was === null ? "new or under another name" : `was ${was}`})`,
    );
}

try {
  main(process.argv.slice(2));
} catch (error) {
  if (error instanceof CannotRun) {
    console.error(`counters: ${error.message}`);
    process.exitCode = 2;
  } else throw error;
}
