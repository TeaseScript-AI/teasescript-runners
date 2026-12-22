#!/usr/bin/env node
// The repository names that maps, the start route, the ownership map, the reading maps of the runtime, testing and the
// Playroom UI, the tools list and the READMEs under `src/` give, in inline code, name tracked files or folders.
//
//   node tools/repository-checks/readme-paths.mjs       (in the repository's top folder; `pnpm run check:readme-paths`)
//
// It runs in `check:pretest` and in `tools/check-changed.mjs`, for every change. The documents are `DOCUMENTS` below: a
// listed one must exist, and an entry with a `pattern` stands for every tracked file it matches, of which there must be
// one. Of `docs/ORCHESTRATION.md` only "Repository ownership" and of `docs/runtime/README.md`, `docs/TESTING.md` and
// `docs/ui/PLAYROOM-UI.md` only "Reading map" is read, each up to the next heading of its level. Markdown is read as
// `markdown.mjs` reads it, and only inline code (`inlineCode`) is checked, never fenced code. The tracked files and
// folders are Git's (`git ls-files --cached`), a folder counting when it holds one, the top folder as `.`.
//
// The Playroom READMEs, whose names are paths: a span is checked when its text has no whitespace, does not start with `/`
// (a URL route, as `/player/`), `@` (a package, as `@vueuse/core`), `~` or a scheme (`https:`), is not a link's whole
// text (`doc-links.mjs` checks the link's target), is not a suffix alone (a kind of file, as `.tease`: #3329), and
// contains `/` or ends in `.ts`, `.vue`, `.mjs`, `.js`, `.json`, `.md` or `.css`. Its text, less one trailing `/`, must
// name a tracked file or folder from the README's folder or from the top folder. So a script name such as `main.tease`
// is not checked there.
//
// The route and ownership documents and the tools list, which also name files by their bare name: a span is checked
// under the same exclusions, link text included, when its text before any `#` contains `/`, ends in any `.suffix`, or
// is a glob (`*`, `?`, `[`, `{`). That text, less a trailing `/` and the `#` fragment (whose heading `doc-links.mjs` checks only
// in links), resolves when:
//
// - it names a tracked file or folder from the document's folder or the top folder, or, when it names none and is a
//   glob, matches one from there;
// - it is bare (no `/` but a trailing one, after any leading `./`) and names one under a folder that an earlier span of
//   the same paragraph, heading or table cell resolved to, however that span was written (`src/plan`, `./src/plan/`,
//   `plan/` under another such folder), the latest folder first: so "`src/plan` (`model.ts` and `./validation/`)" names
//   `src/plan/model.ts` and `src/plan/validation/`;
// - it is bare and exactly one tracked file or folder has that name, or, when none has it and it is a glob, at least
//   one name matches it.
//
// The READMEs under `src/` (`sourceSuffixes`) resolve their spans by the route rules but check only the spans the
// Playroom READMEs check, since their other bare words with a dot are members (`Values.valueItems`, `rt.EXIT`) or
// scripts (`main.tease`), not files.
//
// A name is read as itself before it is read as a glob, so a tracked `name[1].ts` names that file; the Playroom READMEs'
// spans are never read as globs.
//
// Not checked: commands, package scripts and tool names without a suffix (`check-changed`), URLs and paths outside the
// repository, and whether a name that resolves is the one the prose meant: a name true from any of the places above
// passes. The decision index (`docs/decisions/README.md`) is not a covered document: its file references are links,
// which `doc-links.mjs` checks, and its code spans are syntax and file types; a routing document that names files bare
// or in inline code belongs in `DOCUMENTS`.
//
// Exit status: 0 when every checked span resolves, 1 when one does not (each printed as `document:line: \`text\``), 2
// when the check cannot run (Git fails, a document or the ownership heading is missing, a pattern matches no file).

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";

import { headingText, markdownProcessor } from "./markdown.mjs";

/**
 * The checked documents; `bareNames` marks those whose spans follow the route and ownership rules above, and
 * `sourceSuffixes` those of them that check only the Playroom READMEs' spans.
 */
export const DOCUMENTS = [
  { path: "player/README.md" },
  { path: "player/vue/src/README.md" },
  { path: "README-FIRST.md", bareNames: true },
  { path: "docs/agents/README.md", bareNames: true },
  { path: "docs/ORCHESTRATION.md", bareNames: true, section: "Repository ownership" },
  { path: "docs/runtime/README.md", bareNames: true, section: "Reading map" },
  { path: "docs/TESTING.md", bareNames: true, section: "Reading map" },
  { path: "docs/ui/PLAYROOM-UI.md", bareNames: true, section: "Reading map" },
  { path: "tools/README.md", bareNames: true },
  { pattern: "src/**/README.md", bareNames: true, sourceSuffixes: true },
];

const SOURCE = /\.(?:ts|vue|mjs|js|json|md|css)$/u;
const SUFFIX = /\.[\w-]+$/u;
const GLOB = /[*?[{]/u;
/** The blocks whose spans share folder context: an earlier span's folder is context for the later ones. */
const CONTEXT_BLOCKS = new Set(["paragraph", "heading", "tableCell"]);

/** Why the check cannot run: exit 2. */
export class CannotRun extends Error {}

/** The tracked `files` (paths from the top folder) as the check looks them up. */
export function trackedPaths(files) {
  const folders = new Set(["."]);
  for (const file of files)
    for (let folder = posix.dirname(file); folder !== "."; folder = posix.dirname(folder))
      folders.add(folder);
  const paths = new Set([...files, ...folders]);
  const byName = Map.groupBy(
    [...paths].filter((path) => path !== "."),
    (path) => posix.basename(path),
  );
  return { paths, folders, byName };
}

function gitFiles() {
  try {
    return execFileSync("git", ["ls-files", "-z", "--cached"], {
      encoding: "utf8",
      maxBuffer: 1024 * 1024 * 1024,
    })
      .split("\0")
      .filter(Boolean);
  } catch (error) {
    throw new CannotRun(`readme-paths: cannot list the tracked files with Git: ${error.message}`);
  }
}

/** Whether a span's text, its fragment removed for `bareNames`, is one the check reads. */
function isChecked(text, bareNames) {
  if (/\s/u.test(text) || /^[/@~]|^[a-z][\w+.-]*:|^\.[\w-]+$/iu.test(text)) return false;
  return (
    text.includes("/") || SOURCE.test(text) || (bareNames && (SUFFIX.test(text) || GLOB.test(text)))
  );
}

/**
 * The tracked path `name` names from `folder`, else, when `globs` holds and `name` is a glob, the pattern when it
 * matches a tracked path; undefined when neither.
 */
function lookUp({ paths }, folder, name, globs) {
  const path = posix.normalize(posix.join(folder, name));
  if (path === ".." || path.startsWith("../")) return undefined;
  if (paths.has(path)) return path;
  if (!globs || !GLOB.test(path)) return undefined;
  return [...paths].some((candidate) => posix.matchesGlob(candidate, path)) ? path : undefined;
}

/** The tracked path a span's `name` resolves to, under the document's rule; undefined when it resolves to none. */
function resolve(tracked, document, name, folders) {
  if (document.bareNames && !name.replace(/^(?:\.\/)+/u, "").includes("/")) {
    for (const folder of folders.toReversed()) {
      const path = lookUp(tracked, folder, name, true);
      if (path !== undefined) return path;
    }
  }
  for (const place of [posix.dirname(document.path), "."]) {
    const path = lookUp(tracked, place, name, document.bareNames);
    if (path !== undefined) return path;
  }
  if (!document.bareNames || name.includes("/")) return undefined;
  const named = tracked.byName.get(name);
  if (named !== undefined) return named.length === 1 ? named[0] : undefined;
  if (!GLOB.test(name)) return undefined;
  return [...tracked.byName.keys()].some((candidate) => posix.matchesGlob(candidate, name))
    ? name
    : undefined;
}

/** The nodes of `markdown` the document reads: all, or its section's. */
function readNodes(markdown, document) {
  const nodes = markdownProcessor().parse(markdown).children;
  if (document.section === undefined) return nodes;
  const start = nodes.findIndex(
    (node) => node.type === "heading" && headingText(node) === document.section,
  );
  if (start === -1)
    throw new CannotRun(`readme-paths: ${document.path} has no heading "${document.section}"`);
  const end = nodes.findIndex(
    (node, index) => index > start && node.type === "heading" && node.depth <= nodes[start].depth,
  );
  return nodes.slice(start + 1, end === -1 ? undefined : end);
}

/** The checked spans of one document and those that resolve to no tracked file or folder, each with its line. */
export function checkDocument(tracked, document, markdown) {
  let checked = 0;
  const problems = [];
  const visit = (node, parent, folders) => {
    if (CONTEXT_BLOCKS.has(node.type)) folders = [];
    if (node.type !== "inlineCode") {
      for (const child of node.children ?? []) visit(child, node, folders);
      return;
    }
    const linkText =
      (parent?.type === "link" || parent?.type === "linkReference") && parent.children.length === 1;
    const text = node.value;
    const name = document.bareNames ? text.split("#", 1)[0] : text;
    if (
      (linkText && !document.bareNames) ||
      !isChecked(name, document.bareNames && !document.sourceSuffixes)
    )
      return;
    checked += 1;
    const path = resolve(tracked, document, name.replace(/\/$/u, ""), folders);
    if (path === undefined) problems.push({ line: node.position.start.line, text });
    else if (document.bareNames && tracked.folders.has(path)) folders.push(path);
  };
  for (const node of readNodes(markdown, document)) visit(node, undefined, []);
  return { checked, problems };
}

/** `DOCUMENTS` with each pattern replaced by the tracked `files` it matches, in Git's order. */
export function documentsOf(files) {
  return DOCUMENTS.flatMap((document) => {
    if (document.pattern === undefined) return [document];
    const { pattern, ...rule } = document;
    const matched = files.filter((file) => posix.matchesGlob(file, pattern));
    if (matched.length === 0)
      throw new CannotRun(`readme-paths: no tracked file matches ${pattern}`);
    return matched.map((path) => ({ path, ...rule }));
  });
}

function main() {
  const files = gitFiles();
  const tracked = trackedPaths(files);
  const documents = documentsOf(files);
  let checked = 0;
  const problems = [];
  for (const document of documents) {
    let markdown;
    try {
      markdown = readFileSync(document.path, "utf8");
    } catch (error) {
      throw new CannotRun(`readme-paths: cannot read ${document.path}: ${error.message}`);
    }
    const result = checkDocument(tracked, document, markdown);
    checked += result.checked;
    for (const { line, text } of result.problems)
      problems.push(`${document.path}:${line}: \`${text}\` names no tracked file or folder`);
  }
  if (problems.length === 0) {
    console.log(
      `readme-paths: all ${checked} checked names in ${documents.length} documents name a tracked file or folder`,
    );
    return 0;
  }
  for (const problem of problems) console.error(problem);
  console.error(
    `readme-paths: ${problems.length} checked names resolve to no tracked file or folder: write each as its current path from the document's folder or the top folder`,
  );
  return 1;
}

if (import.meta.main) {
  try {
    process.exitCode = main();
  } catch (error) {
    if (!(error instanceof CannotRun)) throw error;
    console.error(error.message);
    process.exitCode = 2;
  }
}
