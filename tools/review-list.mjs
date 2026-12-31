// Lists, for a review brief, what a change touches of four kinds between a base and the working tree
// (docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md, "Listed kinds"): the comments on added lines and, apart, the
// other comments of the units the change touches (`touched-units.mjs`, for the cleanup "Code that does not mislead"
// asks of them), the tests added, changed or removed, and the names newly exported; and below them the reading list
// (`reading-list.mjs`), which builder and reviewer answer on the pull request. Run it in a checkout of the head:
//
//   node tools/review-list.mjs --base REV|TREE
//   node tools/review-list.mjs --held FILE.test.ts…
//
// It compares with the merge base, or, for a change stacked on a branch that is not on `main` (`--base origin/LOWER`),
// with all that HEAD holds of that branch and of `main`, so that only the upper change is listed (`heldBase`). A TREE is
// compared with as it is. The first line says which it was.
//
// `--held` names by title the tests of each file that a held list holds (below), from any folder: ask it before a report
// names a test as what guards something. A search of the lists for the file is no answer, as a test that a helper
// registers is listed under the helper's file (Q-746).
//
// The comments include those of code a template literal holds, where it parses (`embeddedCode`); the files of a
// changed literal it cannot read are named in one line.
//
// Tests are calls to `test` or `it` in a test file: a `*.test.*` or a `*.oracle.*`
// file. A test is changed when its call's text differs from every base test's of the same title, whatever the
// lines' direction. In a test file the base has, a line the change adds or removes outside every test (a helper, a
// table, a loop that makes rows; a blank or comment line aside) is `changed outside tests`, credited to no test: one
// line per file, naming its one contiguous range of the head's lines, or how many there are and the lines they span.
// An added or changed test that a held list (`HELD_LISTS`: `tests/helpers/core-refusals.ts`, `player-refusals.ts`) names
// at the head, by its file or by a helper's that the test file imports, alone or left out whole, is skipped while it
// fails, so its rows are no evidence: its item says so with the issue it waits for (`listedOf`). It says "may be" where
// the list holds a title the test's template can give, or its title under another helper's file (an entry of a file that
// is no test file). A line below the tests names `--held` for any other test (#8348).
// An export is a name a changed non-test file exports at the head and not at the base. Each list
// is numbered, for a report to answer item by item. Untracked files count as added whole; it says first how many
// (#4394: copies of `dist` in a reviewer's worktree listed about 92,000 comments). Exit status: 0, or 2 when it cannot run.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { heldBase } from "./issues/stacks.mjs";
import { isLinted } from "./oxlint/files.mjs";
import { refusalEntries } from "./test-runner/test-shards.mjs";

/**
 * A resolve hook: a package specifier this checkout cannot resolve is resolved as if imported from `parentURL`.
 * Paths, URLs, `node:` and `#` imports, and every other failure stay as they are.
 */
export const resolveFrom = (parentURL) => (specifier, context, nextResolve) => {
  try {
    return nextResolve(specifier, context);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND" || /^(?:[./#]|[a-z][a-z0-9+.-]*:)/u.test(specifier))
      throw error;
    return nextResolve(specifier, { ...context, parentURL });
  }
};

// A review worktree may have no node_modules: while it loads them, its packages come from the host's build of `main`
// (/opt/teasescript-agents/teasescript-main/README.md), or, off the LXC, the command says in one line how to install.
const checkout = dirname(dirname(fileURLToPath(import.meta.url)));
const MAIN = "/opt/teasescript-agents/teasescript-main/current/";
const fallback =
  !existsSync(join(checkout, "node_modules")) && existsSync(join(MAIN, "node_modules"))
    ? registerHooks({ resolve: resolveFrom(pathToFileURL(MAIN).href) })
    : undefined;
const [{ ts }, { CannotRun, changedComments }, { commentGroups, scriptsOf }, { unitLabel }, list] =
  await Promise.all([
    import("ts-morph"),
    import("./oxlint/comments/check-comment-limits.mjs"),
    import("./oxlint/comments/comments.mjs"),
    import("./oxlint/comments/touched-units.mjs"),
    import("./reading-list.mjs"),
  ])
    .finally(() => fallback?.deregister())
    .catch((error) => {
      if (!import.meta.main || error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
      process.stderr.write(
        `review-list: ${error.message.split("\n")[0]}; install this checkout's dependencies with ` +
          `/opt/teasescript-agents/teasescript-main/install-worktree ${checkout} (off the LXC: pnpm install --frozen-lockfile)\n`,
      );
      process.exit(2);
    });

const TEST_FILE = /(^|\/)[^/]+\.(?:test|oracle)\.[cm]?[jt]sx?$/u;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const NAMED_EXPORT =
  /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/gmu;
const LIST_EXPORT = /^export\s+(?:type\s+)?\{([^}]*)\}/gmu;
const STAR_EXPORT = /^export\s+\*\s+(?:as\s+([A-Za-z_$][\w$]*)\s+)?from\s+(["'][^"']+["'])/gmu;
const DEFAULT_EXPORT = /^export\s+default\s+(?!(?:async\s+)?(?:function|class)\s+[A-Za-z_$])/mu;

const lineOf = (text, index) => text.slice(0, index).split("\n").length;

const range = (start, count) => Array.from({ length: count }, (_, at) => start + at);

/** A line that holds code: neither blank nor begun by a comment. */
const CODE_LINE = /^\s*(?!\/\/|\/\*|\*)\S/u;

/** A line that begins with a comment: what marks a template literal's text as code. */
const COMMENT_LINE = /^[ \t]*(?:\/\/|\/\*)/mu;

const touches = ({ line, endLine }, lines) => {
  for (let at = line; at <= endLine; at += 1) if (lines.has(at)) return true;
  return false;
};

/** A comment's list item: its lines and its first line of text. */
const commentItem = (path, comment) =>
  `${path}:${comment.line}-${comment.endLine} ${(comment.lines.find((line) => line.trim()) ?? "").trim()}`;

/**
 * The template literals of `text` that hold a line beginning with a comment, as code for a page or a process: each
 * with its file lines and, where the code gets its text as written and it parses as JavaScript with no syntax error (no
 * substitution, and `String.raw` or untagged without a backslash), its comments at the file's lines; `null` otherwise.
 */
function embeddedCode(path, text) {
  const found = [];
  for (const { source, text: script, lineOffset } of scriptsOf(path, text))
    for (const nodes = [source]; nodes.length > 0;) {
      const node = nodes.pop();
      nodes.push(...node.getChildren(source));
      if (!ts.isNoSubstitutionTemplateLiteral(node) && !ts.isTemplateExpression(node)) continue;
      const start = node.getStart(source);
      const body = script.slice(start + 1, node.end - 1);
      if (!COMMENT_LINE.test(body)) continue;
      const tag = ts.isTaggedTemplateExpression(node.parent)
        ? node.parent.tag.getText(source)
        : undefined;
      const sound =
        ts.isNoSubstitutionTemplateLiteral(node) &&
        (tag === "String.raw" || (tag === undefined && !body.includes("\\")));
      const before = source.getLineAndCharacterOfPosition(start).line + lineOffset;
      const parses =
        sound &&
        ts.createSourceFile("embedded.js", body, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS)
          .parseDiagnostics.length === 0;
      found.push({
        line: before + 1,
        endLine: source.getLineAndCharacterOfPosition(node.end).line + 1 + lineOffset,
        comments: parses
          ? commentGroups("embedded.js", body).map((comment) => ({
              ...comment,
              line: comment.line + before,
              endLine: comment.endLine + before,
            }))
          : null,
      });
    }
  return found;
}

/**
 * Each test call with its title as written, its title's text as its literal pieces (`parts`: one for a string, a
 * template's head and each span's literal, unescaped), and the Git lines it spans.
 */
function tests(path, text) {
  return testCalls(path, text).calls;
}

/**
 * `tests`, and how many calls have a title that is not written out there (`unread`). A test is made by `test`, by `it`,
 * or by another name that the file gives what `expectedTest` or `skipping` returns.
 */
function testCalls(path, text) {
  const [{ source }] = scriptsOf(path, text);
  const options = { allowJs: true, noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (file) => (file === path ? source : undefined);
  const checker = ts.createProgram([path], options, host).getTypeChecker();
  const fileBindings = new Map(
    [
      "test",
      "it",
      ...[...text.matchAll(/^const (\w+) = (?:expectedTest|skipping)\(/gmu)].map(
        ([, name]) => name,
      ),
    ].map((name) => [
      name,
      checker.resolveName(name, source, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, false),
    ]),
  );
  const calls = [];
  let unread = 0;
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.expression : callee;
      const [title] = node.arguments;
      if (
        ts.isIdentifier(name) &&
        fileBindings.has(name.text) &&
        title !== undefined &&
        checker.getSymbolAtLocation(name) === fileBindings.get(name.text)
      ) {
        if (!ts.isStringLiteralLike(title) && !ts.isTemplateExpression(title)) unread += 1;
        else
          calls.push({
            title: title.getText(source).slice(1, -1),
            parts: ts.isTemplateExpression(title)
              ? [title.head.text, ...title.templateSpans.map((span) => span.literal.text)]
              : [title.text],
            text: node.getText(source),
            line: lineOf(text, node.getStart(source)),
            endLine: lineOf(text, node.getEnd() - 1),
          });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { calls, unread };
}

/** The files of the checkout that the module `path`, whose text is `text`, imports by a relative path. */
const importedBy = (path, text) =>
  new Set(
    [...text.matchAll(/\bfrom\s+["'](\.{1,2}\/[^"']+)["']/gu)].map(([, module]) =>
      posix.join(posix.dirname(path), module).replace(/\.js$/u, ".ts"),
    ),
  );

/**
 * The entries of `entries` (the held lists' at the head) that hold the test of `path`, whose text is `text`, with a title
 * of the literal pieces `parts` (`tests`): `held`, under `path`, whole (`*`) or by its title, or under a helper's file, a
 * template title by each title its pieces can give, any text between them; and whether that is `certain`, as the header
 * says. None: no entry.
 */
function holding(entries, path, text, parts) {
  const matches =
    parts.length === 1
      ? (test) => test === parts[0]
      : (test) =>
          new RegExp(
            `^${parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join(".*")}$`,
            "su",
          ).test(test);
  const held = entries.filter(
    ({ file, test }) =>
      (file === path && test === "*") ||
      ((file === path || !file.endsWith(".test.ts")) && matches(test)),
  );
  const imported = importedBy(path, text);
  const own = held.filter(
    ({ file, test }) =>
      test === "*" || (parts.length === 1 && (file === path || imported.has(file))),
  );
  return { held: own.length > 0 ? own : held, certain: own.length > 0 };
}

/** What a test item adds where a held list holds its test (`holding`), else nothing. */
function listedOf(...test) {
  const { held: shown, certain } = holding(...test);
  if (shown.length === 0) return "";
  const issues = [...new Set(shown.map(({ issue }) => issue))].sort((a, b) => a - b);
  const waits =
    `waits for ${issues.map((issue) => `#${issue}`).join(", ")}, ` +
    [...new Set(shown.map(({ list }) => list.split("/").at(-1)))].join(", ");
  return certain
    ? ` (SKIPPED while it fails, no evidence: ${waits})`
    : ` (may be SKIPPED, then no evidence: a title that fits it ${waits})`;
}

/**
 * The head's lines that Git's hunks (`hunks`) add or remove outside every test of a test file (`now` at the head,
 * `was` at the base), as `[first, last]` ranges. A removal that adds no such line is marked at the head line the
 * hunk starts at, or follows when it adds nothing.
 */
function outsideTests(hunks, head, now, before, was) {
  const outside = (lines, calls) => (at) =>
    CODE_LINE.test(lines[at - 1] ?? "") &&
    !calls.some((call) => call.line <= at && at <= call.endLine);
  const atHead = outside(head.split("\n"), now);
  const atBase = outside(before.split("\n"), was);
  const marked = new Set();
  for (const { from, count, to, toCount } of hunks) {
    const added = range(to, toCount).filter(atHead);
    for (const at of added) marked.add(at);
    if (added.length === 0 && range(from, count).some(atBase)) marked.add(Math.max(to, 1));
  }
  const ranges = [];
  for (const at of [...marked].sort((a, b) => a - b))
    if (ranges.at(-1)?.[1] === at - 1) ranges.at(-1)[1] = at;
    else ranges.push([at, at]);
  return ranges;
}

/** The names `text` exports. */
function exportsOf(text) {
  const names = new Set();
  for (const match of text.matchAll(NAMED_EXPORT)) names.add(match[1]);
  for (const match of text.matchAll(LIST_EXPORT))
    for (const part of match[1].split(","))
      if (part.trim() !== "")
        names.add(
          part
            .trim()
            .replace(/^type\s+/u, "")
            .split(/\s+as\s+/u)
            .pop(),
        );
  for (const match of text.matchAll(STAR_EXPORT)) names.add(match[1] ?? `* from ${match[2]}`);
  if (DEFAULT_EXPORT.test(text)) names.add("default");
  return names;
}

/** The four lists for the working tree of `root` against `base`, a commit or a tree. */
export function reviewList(root, base) {
  const spawn = (args) =>
    spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28 });
  const isCommit = spawn(["rev-parse", "-q", "--verify", `${base}^{commit}`]).status === 0;
  const held = isCommit ? heldBase({ spawn }, base) : { base, from: "that tree itself" };
  if (held.refusal !== undefined) throw new CannotRun(held.refusal);
  const { mergeBase, changed, files, code } = changedComments(root, held.base, {
    includeBaseMatches: true,
  });
  const texts = new Map(code.map(({ path, head, base: was }) => [path, [head ?? "", was ?? ""]]));

  const comments = [];
  const unitItems = [];
  const unread = [];
  for (const { path, text, edited, touched, hunks } of files) {
    const listed = [...edited];
    const added = new Set(hunks.flatMap((hunk) => [...hunk.added]));
    const embedded = text.includes("`") ? embeddedCode(path, text) : [];
    for (const code of embedded.filter((one) => touches(one, added)))
      if (code.comments === null) {
        if (!unread.includes(path)) unread.push(path);
      } else listed.push(...code.comments.filter((comment) => touches(comment, added)));
    for (const comment of listed.sort((a, b) => a.line - b.line))
      comments.push(commentItem(path, comment));
    for (const [comment, scope] of [...touched].sort(([a], [b]) => a.line - b.line))
      if (!edited.has(comment))
        unitItems.push(`${commentItem(path, comment)} (${unitLabel(scope)})`);
  }

  const testItems = [];
  const exportItems = [];
  const entries = refusalEntries(join(root, "tests")) ?? [];
  for (const [path, { hunks }] of [...changed].sort(([a], [b]) => a.localeCompare(b))) {
    if (!SOURCE_FILE.test(path)) continue;
    const [head, before] = texts.get(path);
    if (TEST_FILE.test(path)) {
      const now = tests(path, head);
      const was = tests(path, before);
      const then = new Set(was.map((test) => test.title));
      const titles = new Set(now.map((test) => test.title));
      const items = [];
      for (const test of now) {
        const listed = listedOf(entries, path, head, test.parts);
        if (!then.has(test.title))
          items.push([test.line, `added   ${path}:${test.line} "${test.title}"${listed}`]);
        else if (!was.some((one) => one.title === test.title && one.text === test.text))
          items.push([test.line, `changed ${path}:${test.line} "${test.title}"${listed}`]);
      }
      // One line per file: a rewritten table's rows are many ranges that name nothing to review one by one (#3815).
      const outside = before === "" ? [] : outsideTests(hunks, head, now, before, was);
      if (outside.length === 1)
        items.push([outside[0][0], `changed outside tests ${path}:${outside[0].join("-")}`]);
      else if (outside.length > 1) {
        const [first, last] = [outside[0][0], outside.at(-1)[1]];
        items.push([
          first,
          `changed outside tests ${path}: ${outside.length} ranges in lines ${first}-${last}`,
        ]);
      }
      testItems.push(...items.sort(([a], [b]) => a - b).map(([, item]) => item));
      for (const title of then)
        if (!titles.has(title)) testItems.push(`removed ${path} "${title}"`);
    } else {
      const then = exportsOf(before);
      for (const name of exportsOf(head)) if (!then.has(name)) exportItems.push(`${path} ${name}`);
    }
  }
  return {
    mergeBase,
    from: held.from,
    comments,
    unitComments: unitItems,
    unread,
    tests: testItems,
    held: entries.length,
    exports: exportItems,
  };
}

/** `--held`'s lines for the test file `file` (its compiled one too), by the held lists of the checkout it is in. */
function heldLines(file) {
  const source = resolve(file).replace(/\/dist\/(tests\/.*)\.js$/u, "/$1.ts");
  if (!TEST_FILE.test(source) || !existsSync(source))
    throw new CannotRun(`${file}: no such test file (seen from ${process.cwd()})`);
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: dirname(source),
    encoding: "utf8",
  }).trimEnd();
  const path = relative(root, realpathSync(source));
  const entries = refusalEntries(join(root, "tests"));
  if (entries === null) throw new CannotRun(`${root} has no held list`);
  const whole = entries.find((entry) => entry.file === path && entry.test === "*");
  if (whole) return [`${path}: held whole, so every test skipped: #${whole.issue}`];
  const text = readFileSync(source, "utf8");
  const { calls, unread } = testCalls(path, text);
  const lines = entries
    .filter((entry) => entry.file === path)
    .map(({ test, issue }) => `  held, so skipped: #${issue} "${test}"`);
  for (const { parts } of calls) {
    const { held, certain } = holding(entries, path, text, parts);
    const helpers = held.filter((entry) => entry.file !== path);
    lines.push(
      ...helpers.map(
        ({ test, issue }) =>
          `  ${certain ? "held, so skipped" : "may be held (or another file's test of this title is)"}: #${issue} "${test}"`,
      ),
    );
  }
  const imported = importedBy(path, text);
  if (unread > 0 && entries.some((entry) => imported.has(entry.file)))
    lines.push(
      `  ${unread} calls have no written title, and a helper's test may be held: run the file, which prints each skipped test`,
    );
  return [`${path}: ${lines.length > 0 ? "held tests" : "no test held"}`, ...lines];
}

function main(args) {
  if (args[0] === "--held" && args.length > 1) {
    try {
      const lines = args.slice(1).flatMap(heldLines);
      process.stdout.write(`${lines.join("\n")}\n`);
      return 0;
    } catch (error) {
      if (!(error instanceof CannotRun)) throw error;
      process.stderr.write(`review-list: ${error.message}\n`);
      return 2;
    }
  }
  if (args.length !== 2 || args[0] !== "--base") {
    process.stderr.write(
      "usage: node tools/review-list.mjs --base REV|TREE | --held FILE.test.ts… (in a checkout of the head)\n",
    );
    return 2;
  }
  let result;
  try {
    const untracked = execFileSync("git", ["ls-files", "-z", "--others", "--exclude-standard"], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    })
      .split("\0")
      .filter((path) => path !== "" && isLinted(path));
    if (untracked.length > 0)
      process.stderr.write(
        `review-list: ${untracked.length} untracked file(s) count as added whole (the first: ${untracked[0]}); ` +
          "a review of a commit runs in a checkout without them\n",
      );
    result = reviewList(process.cwd(), args[1]);
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    process.stderr.write(`review-list: ${error.message}\n`);
    return 2;
  }
  const out = [`review-list: the working tree against ${args[1]} (${result.from})`];
  for (const [heading, items] of [
    ["Changed comments", result.comments],
    ["Comments of touched units", result.unitComments],
    ["Changed tests", result.tests],
    ["New exports", result.exports],
  ]) {
    out.push("", `## ${heading}: ${items.length}`);
    items.forEach((item, at) => out.push(`${at + 1}. ${item}`));
    if (heading === "Changed tests" && items.length > 0 && result.held > 0)
      out.push(
        `${result.held} tests or whole test files ("*") are skipped while they fail. Before you name a test as what ` +
          "guards something, also one of a file you did not change, see that it is none of them: " +
          "node tools/review-list.mjs --held tests/ITS/FILE.test.ts",
      );
    if (heading === "Changed comments" && result.unread.length > 0)
      out.push(
        `Embedded code not read (a template literal with substitutions, escapes, another tag or a syntax error): ${result.unread.join(", ")}`,
      );
  }
  const git = list.gitIn(process.cwd());
  const places = list.readingList({ git, base: result.mergeBase });
  out.push("", list.form(places, git(["rev-parse", "HEAD"]), result.mergeBase));
  if (places.length > 0) out.push("", list.HOW);
  process.stdout.write(`${out.join("\n")}\n`);
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
