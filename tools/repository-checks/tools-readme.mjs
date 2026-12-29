#!/usr/bin/env node
// Keeps `tools/README.md` the list of every tool in `tools/`, one item each, so that builders know which tools exist
// (the owner, 2026-11-22):
//
//   node tools/repository-checks/tools-readme.mjs   (in the repository's top folder; `pnpm run check:tools-readme`)
//
// It runs in `check:pretest`, and in `tools/check-changed.mjs` when a path under `tools/` or the top `.gitignore`
// changed. The files are those Git lists, tracked or untracked but not ignored, that are files in the worktree.
// Markdown is read as `markdown.mjs` reads it.
//
// What is a tool: each entry directly in `tools/`, a file or a folder taken whole, except a test (`*.test.*`), the page
// itself and the entries `SUPPORT` names below (support modules, fixtures and data, each with what uses it). So a new
// entry is a tool until it is listed on the page or in `SUPPORT`. A support entry holds no command: no file of it, its
// tests left out, starts with `#!` or holds, as text, `import.meta.main` or `require.main` compared with `module`
// (`===` or `==`). Package scripts are not read: what runs a support entry is reviewed where `SUPPORT` names it.
//
// The rules:
//
// 1. Each list item of the page, nested ones included, is `` - `<name>`: … `` and nothing else (no nested block), with
//    `<name>` an entry's file name or a folder's name and `/`, and no two items name one entry.
// 2. Every tool has an item, and every item names a tool.
// 3. Each `SUPPORT` entry exists and holds no command.
// 4. The page is at most `PAGE_LIMIT` bytes, its usage-guide limit (the owner, 2026-11-21), which only main's checkout
//    was measured against: #4447's branch grew it to 5,045 and passed every check.
//
// Exit status: 0 when the rules hold, 1 when one is broken (each break printed as `tools/README.md:line: rule N: what`,
// rule 3's as `tools/repository-checks/tools-readme.mjs: rule 3: what`), 2 when the check cannot run (Git, the page or
// a support entry's file cannot be read).

import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

import { markdownProcessor } from "./markdown.mjs";

const PAGE = "tools/README.md";
const PAGE_LIMIT = 5000;
const CHECK = "tools/repository-checks/tools-readme.mjs";
const ITEM = /^- `([^`]+)`: \S/u;
const TEST = /\.test\.[^/]+$/u;
const COMMAND =
  /import\.meta\.main\b|require\.main\s*===?\s*module\b|\bmodule\s*===?\s*require\.main\b/u;

/** The entries directly in `tools/` that are no tool, each with what uses it. */
export const SUPPORT = {
  "activation-work-checks.mjs": "the Playroom's session-work census test",
  "armed-test/": "armed-test.mjs and the tests of its lists, whose steps it holds",
  "check-changed-test-support.mjs": "check-changed's tests",
  "clean-compiled-tests.mjs": "build-typescript.mjs",
  "compiler-replay/": "compiler-replay.mjs, whose steps it holds",
  "count-run.mjs":
    "refusal-count.mjs and analysis-sites.mjs, whose run it holds, and moment-table/ (its jobs)",
  "count-run-kept.mjs": "count-run.mjs, whose kept base it holds",
  "failure-artifacts.mjs": "the Playroom's browser tools",
  "find-chromium.mjs": "the Playroom's browser smoke run",
  "fixture-git.mjs": "the tools' tests",
  "form-count-forms.mjs": "form-count.mjs, whose forms it holds",
  "player-preview-server.mjs": "player-preview-checks.mjs, which starts it",
  "pnpm-install.mjs": "check-changed.mjs",
  "player-texts/": "player-texts.mjs, whose extractor it holds",
  "probe-route.mjs": "probe.mjs, whose --route mode it holds",
  "probe/":
    "probe.mjs, whose --time, --summary, --compare-route and --judge modes it holds, and refusal-count.mjs and moment-table/ (their cases)",
  "refusal-count-gates.mjs": "refusal-count.mjs, whose --gates counts it holds",
  "refusal-count-hashed.mjs": "refusal-count.mjs, whose --hash-names rows it holds",
  "refusal-count-modes.mjs":
    "refusal-count.mjs, whose --modes comparison it holds, and form-count.mjs and moment-table/ (hashOf)",
  "refusal-count-packages.mjs":
    "refusal-count.mjs, analysis-sites.mjs, form-count.mjs and moment-table/, the packages they read and their children",
  "refusal-count-uses.mjs": "refusal-count.mjs, whose --uses it holds",
  "runner-test-support.mjs": "the tests of tools that start processes",
  "session-work-census.mjs": "the Playroom's session-work census test",
};

/** The entry directly in `tools/` that holds the path `file` (from `tools/`): its name, a folder's with `/`. */
const entryOf = (file) => (file.includes("/") ? `${file.slice(0, file.indexOf("/"))}/` : file);

/**
 * The breaks of the rules, each `{ line, rule, message }` (`line` the page's, or `null` for `SUPPORT`'s), the page's in
 * line order: for the page `text`, the paths `files` from `tools/`, and `read(file)` giving one's text.
 */
export function breaks(text, files, read) {
  const found = [];
  const lines = text.split("\n");
  const refuse = (node, rule, message) =>
    found.push({ line: node.position.start.line, rule, message });
  const tools = new Set();
  for (const file of files)
    if (file !== "README.md" && !(entryOf(file) === file && TEST.test(file)))
      tools.add(entryOf(file));

  // Rule 3; each support entry leaves the tools here.
  for (const [entry, user] of Object.entries(SUPPORT)) {
    if (!tools.delete(entry)) {
      found.push({ line: null, rule: 3, message: `\`${entry}\` (${user}) is no entry of tools/` });
      continue;
    }
    for (const file of files.filter((file) => entryOf(file) === entry && !TEST.test(file))) {
      const code = read(file);
      if (code.startsWith("#!") || COMMAND.test(code))
        found.push({ line: null, rule: 3, message: `\`${entry}\` holds a command, \`${file}\`` });
    }
  }

  // Rules 1 and 2, over every list item.
  const listed = new Set();
  const visit = (node) => {
    if (node.type === "listItem") {
      const name = ITEM.exec(lines[node.position.start.line - 1].trimEnd())?.[1];
      if (name === undefined || node.children.length !== 1 || node.children[0].type !== "paragraph")
        refuse(node, 1, "an item is `` - `<name>`: … `` and nothing else");
      else if (listed.has(name)) refuse(node, 1, `a second item for \`${name}\``);
      else {
        listed.add(name);
        if (!tools.has(name))
          refuse(node, 2, `an item for \`${name}\`, which is no tool in tools/`);
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  const tree = markdownProcessor().parse(text);
  visit(tree);
  for (const name of [...tools].sort())
    if (!listed.has(name)) refuse(tree, 2, `no item for the tool \`${name}\``);
  const size = Buffer.byteLength(text, "utf8");
  if (size > PAGE_LIMIT)
    refuse(
      tree,
      4,
      `${size} bytes, over its ${PAGE_LIMIT}: shorten an item, or move detail to the tool's header`,
    );
  return found.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || a.rule - b.rule);
}

function main() {
  let text;
  let files;
  let found;
  try {
    text = readFileSync(PAGE, "utf8");
    files = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "tools"],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    )
      .split("\0")
      .filter((path) => path !== "" && statSync(path, { throwIfNoEntry: false })?.isFile())
      .map((path) => path.slice("tools/".length));
    found = breaks(text, files, (file) => readFileSync(`tools/${file}`, "utf8"));
  } catch (error) {
    console.error(`tools-readme: ${error.message}`);
    return 2;
  }
  for (const { line, rule, message } of found)
    console.log(`${line === null ? CHECK : `${PAGE}:${line}`}: rule ${rule}: ${message}`);
  return found.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exitCode = main();
