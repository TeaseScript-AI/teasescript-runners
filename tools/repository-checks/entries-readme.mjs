#!/usr/bin/env node
// Keeps `src/runtime/entries/README.md` an index, so that it does not grow back into a list of the entries' contracts,
// which stand at each entry (the runtime and Playroom coordinator, the page's owner, 2026-11-20; #3217):
//
//   node tools/repository-checks/entries-readme.mjs   (in the repository's top folder; `pnpm run check:entries-readme`)
//
// It runs in `check:pretest`, and in `tools/check-changed.mjs` when a path under `src/runtime/entries/` or this file
// changed. Markdown is read as `markdown.mjs` reads it. The rules:
//
// 1. The page's headings are exactly `# Runtime entries` and `## The calling convention`, in that order.
// 2. Between them stand only the scope paragraph and one list of index items, each `` - `<file>.ts`: … `` and nothing
//    else (no nested block), one for each `.ts` file in `src/runtime/entries/` and for no other name.
// 3. The page holds no table row (GitHub's tables, as `markdown.mjs` reads them).
//
// Exit status: 0 when the page keeps the rules, 1 when it breaks one (each break printed as `page:line: rule N: what`),
// 2 when the check cannot run (the page or its folder cannot be read).

import { readdirSync, readFileSync } from "node:fs";

import { markdownProcessor } from "./markdown.mjs";

const PAGE = "src/runtime/entries/README.md";
const FOLDER = "src/runtime/entries";
const HEADINGS = ["# Runtime entries", "## The calling convention"];
const ITEM = /^- `([^`/]+\.ts)`: /u;

/** The breaks in line order, a line's by rule. */
const sorted = (found) => found.sort((a, b) => a.line - b.line || a.rule - b.rule);

/**
 * The breaks of the rules in the page `text`, given the names of the `.ts` files of its folder, each
 * `{ line, rule, message }` in line order.
 */
export function breaks(text, entryFiles) {
  const lines = text.split("\n");
  const tree = markdownProcessor().parse(text);
  const found = [];
  const refuse = (node, rule, message) =>
    found.push({ line: node.position.start.line, rule, message });
  const source = (node) => lines[node.position.start.line - 1].trimEnd();

  // Rules 1 and 3, over every block, nested ones included.
  const headings = [];
  const visit = (node) => {
    if (node.type === "heading") headings.push(node);
    if (node.type === "table") for (const row of node.children) refuse(row, 3, "a table row");
    else for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
  const only = `the page's headings are \`${HEADINGS[0]}\` and \`${HEADINGS[1]}\``;
  for (const node of headings)
    if (!HEADINGS.includes(source(node))) refuse(node, 1, `heading \`${source(node)}\`: ${only}`);
  const kept = headings.filter((node) => HEADINGS.includes(source(node)));
  if (kept.map(source).join("\n") !== HEADINGS.join("\n"))
    refuse(kept[0] ?? tree, 1, `${only}, once each and in that order`);

  // Rule 2, over the top-level blocks between the two headings, when both stand there in order.
  const at = (heading) =>
    tree.children.findIndex((node) => node.type === "heading" && source(node) === heading);
  const [start, end] = HEADINGS.map(at);
  if (start === -1 || end < start) return sorted(found);
  const [scope, index, ...rest] = tree.children.slice(start + 1, end);
  if (scope?.type !== "paragraph")
    refuse(scope ?? tree.children[end], 2, "the scope paragraph is not the first block");
  if (index?.type !== "list" || index.ordered)
    refuse(index ?? tree.children[end], 2, "the index list is not the second block");
  else {
    const listed = new Set();
    for (const item of index.children) {
      const name = ITEM.exec(source(item))?.[1];
      if (name === undefined || item.children.length !== 1 || item.children[0].type !== "paragraph")
        refuse(item, 2, "an index item is `` - `<file>.ts`: … `` and nothing else");
      else if (listed.has(name)) refuse(item, 2, `a second index item for \`${name}\``);
      else {
        listed.add(name);
        if (!entryFiles.includes(name))
          refuse(item, 2, `an index item for \`${name}\`, which ${FOLDER}/ does not hold`);
      }
    }
    for (const name of entryFiles)
      if (!listed.has(name)) refuse(index, 2, `no index item for \`${name}\``);
  }
  for (const node of rest)
    refuse(node, 2, `a block after the index list, before \`${HEADINGS[1]}\``);
  return sorted(found);
}

function main() {
  let text;
  let entryFiles;
  try {
    text = readFileSync(PAGE, "utf8");
    entryFiles = readdirSync(FOLDER, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
      .map((entry) => entry.name);
  } catch (error) {
    console.error(`entries-readme: ${error.message}`);
    return 2;
  }
  const found = breaks(text, entryFiles);
  for (const { line, rule, message } of found)
    console.log(`${PAGE}:${line}: rule ${rule}: ${message}`);
  return found.length > 0 ? 1 : 0;
}

if (import.meta.main) process.exitCode = main();
