// Reports, never limits, the size in characters of what the repository's start route sends each workflow role to read
// before a task (owner, 2026-11-11: reported only, no limit):
//
//   node tools/reading-route-size.mjs [--rev REV] [--base REV]
//
// The route is stated in `AGENTS.md` ("Start and authority" and the sections after it), `README-FIRST.md`
// ("Documentation routing") and `docs/agents/README.md`. `ROUTE` below is this tool's copy of the document part: the
// documents of every role's start, each entering a role's total whole or by the sections the route table gives that
// role; and the documents read only when the task meets their condition, printed with their size and outside every
// total. Topic documents chosen by the task's subject (`README-FIRST.md`'s map) are in no list.
//
// Of the documents in `ROUTE.sectioned`, a document is read by section when the route's table under "Reading before
// starting" in `docs/agents/README.md` names its sections, and whole when it names none of them: the report reads that
// table at the revision, not a copy of it. A section is its heading and its text up to the next heading, so a child
// heading starts a section of its own, and a section is identified by its anchor as the doc-links check makes it
// (`repository-checks/markdown.mjs`). A role's total is each document read whole plus the sections the table marks for
// that role. Earlier revisions are read as they stated the route: a table under "Workflow reading before starting"
// whose first column is "Workflow section" names workflow sections only, and its role A (the light- or minimal-route
// builder, since folded into B) is accepted but has no total; a router with neither heading nor table predates section
// routing, so its roles read every document whole. A heading of one form with the other form's column is refused. A
// row's link is a relative path, or `#anchor` alone for the router's own section (`LINK`); any other form is refused. A
// row of a document outside `ROUTE.sectioned` is refused too, `docs/agents/DIRECT-REPOSITORY.md`'s in an earlier table
// included. A document of `ROUTE.routedOnly` is off a revision's route when the router's text names it nowhere (a
// revision from before it): then it enters no total and is not missing. Wherever the router names it, it is read as any
// other: by its rows, or whole when it has none.
//
// So that the lists follow the route, the report also prints `not classified: <path> (named in <file>)` for each `.md`
// path that `AGENTS.md` or `docs/agents/README.md` names at REV and no list holds (a name resolves from the naming
// file's folder, else from the root; `no such file` when neither exists and no list holds either). A document named
// only in `README-FIRST.md` is not looked for.
//
// A size is the number of Unicode code points in the file's committed blob at REV (default `HEAD`), decoded as UTF-8
// (a byte-order mark counts as one); the working tree is never read, so commit first. With --base, each document's line
// also gives its difference from the base REV (CI passes a pull request's base), `new` where the base
// lacks it, and each role's line its total at the base, read by the base's own table.
//
// Exit status: 0 when every measured document and every section the table names exist at REV, whatever is not
// classified; 1 when one is missing (its line says `missing`, and the totals leave it out); 2 when it cannot run (bad
// arguments, a revision that is no commit, a file it reads that is not UTF-8, a route table it cannot read). What is
// missing at the base is printed and does not change the status.

import { spawnSync } from "node:child_process";
import { posix } from "node:path";

import { anchoredHeadings, headingText, markdownProcessor } from "./repository-checks/markdown.mjs";

/** The start route's document part, as the files named in the header state it. Paths are from the root. */
export const ROUTE = {
  roles: { B: "builder", R: "round reviewer", F: "independent final reviewer", C: "coordinator" },
  everyTask: [
    "AGENTS.md",
    "README-FIRST.md",
    "docs/agents/README.md",
    "docs/agents/BUILDER.md",
    "docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md",
  ],
  workflow: {
    path: "docs/DEVELOPMENT-WORKFLOW.md",
    router: "docs/agents/README.md",
    heading: "Reading before starting",
    /** The heading, first column and extra role letters of the table before it named other documents' sections. */
    legacy: {
      heading: "Workflow reading before starting",
      column: "Workflow section",
      roles: ["A"],
    },
  },
  /** The documents whose sections the table may name; a document it names no section of is read whole. */
  sectioned: [
    "docs/agents/README.md",
    "docs/agents/BUILDER.md",
    "docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md",
    "docs/DEVELOPMENT-WORKFLOW.md",
  ],
  /** The documents on a revision's route only where its router names them. */
  routedOnly: ["docs/agents/BUILDER.md"],
  whenNeeded: [
    { path: "docs/TESTING.md", when: "before adding, removing or materially changing tests" },
    {
      path: "docs/DOCUMENTATION-OWNERSHIP.md",
      when: "for a non-trivial documentation change or review",
    },
    { path: "docs/review-and-audit/AUDIT.md", when: "for an explicitly assigned audit" },
    { path: "CURRENT-DESIGN.md", when: "for architecture-affecting or broad cross-component work" },
    {
      path: "PHASE-STATUS.md",
      when: "for milestone, gate, integration-status or current-capability work",
    },
  ],
};

/** A row's link: an optional relative `.md` path, then one `#` and an anchor, which the document's headings resolve. */
const LINK = /^((?:\.\.\/)*(?:[\w-]+\/)*[\w.-]+\.md)?#([^#]+)$/u;

/** The route table's first two header cells; its third, the case that sends other roles to a section, is not read. */
const TABLE_HEADER = ["Section", "Startup roles"];

/** The files whose `.md` names the report checks against `ROUTE`. */
const ROUTE_STATEMENTS = ["AGENTS.md", "docs/agents/README.md"];

class UsageError extends Error {}

function git(args) {
  const result = spawnSync("git", args, { maxBuffer: 1 << 28 });
  if (result.error) throw new UsageError(`git could not run: ${result.error.message}`);
  return result;
}

/** The full SHA of `rev`'s commit; a UsageError when it is none. */
function commitOf(rev) {
  const result = git(["rev-parse", "--verify", "--quiet", "--end-of-options", `${rev}^{commit}`]);
  if (result.status !== 0) throw new UsageError(`${rev} is no commit in this repository`);
  return result.stdout.toString("utf8").trim();
}

/** A commit's files: `has(path)`, and `text(path)` of one it has. */
function filesAt(commit) {
  const tree = git(["ls-tree", "-r", "-z", "--full-tree", commit]);
  if (tree.status !== 0)
    throw new UsageError(`git ls-tree failed: ${tree.stderr.toString("utf8").trim()}`);
  const blobs = new Set(
    tree.stdout
      .toString("utf8")
      .split("\0")
      .filter((entry) => /^\d+ blob /u.test(entry))
      .map((entry) => entry.slice(entry.indexOf("\t") + 1)),
  );
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return {
    has: (path) => blobs.has(path),
    text(path) {
      const blob = git(["cat-file", "blob", `${commit}:${path}`]);
      if (blob.status !== 0)
        throw new UsageError(
          `git cat-file failed for ${path}: ${blob.stderr.toString("utf8").trim()}`,
        );
      try {
        return decoder.decode(blob.stdout);
      } catch {
        throw new UsageError(`${path} at ${commit.slice(0, 8)} is not UTF-8`);
      }
    },
  };
}

const codePoints = (text) => [...text].length;

/** A page's sections: each heading's anchor and the text from that heading up to the next one. */
export function sectionsOf(markdown) {
  const headings = anchoredHeadings(markdownProcessor().parse(markdown));
  return new Map(
    headings.map(({ node, anchor }, index) => [
      anchor,
      markdown.slice(node.position.start.offset, headings[index + 1]?.node.position.start.offset),
    ]),
  );
}

/** A table cell's text, every value below it. */
function cellText(node) {
  return node.value ?? (node.children ?? []).map(cellText).join("");
}

/**
 * The route table under `ROUTE.workflow.heading` (or its legacy heading) in the router's `markdown`: one
 * `{ path, anchor, roles }` per row, `path` from the root and `roles` the letters the row names (none for an empty
 * cell, or for the dash earlier revisions wrote there). Undefined when the router has neither heading nor such a
 * table, as before section routing; a UsageError when it has one without the other, or a row it cannot read.
 */
export function routeSections(markdown) {
  const nodes = markdownProcessor().parse(markdown).children;
  const { heading, legacy } = ROUTE.workflow;
  const headerOf = (node) =>
    [0, 1].map((index) => cellText(node.children[0].children[index] ?? {}));
  const tableColumn = (node) => {
    if (node.type !== "table") return undefined;
    const [first, second] = headerOf(node);
    if (second !== TABLE_HEADER[1]) return undefined;
    return [TABLE_HEADER[0], legacy.column].includes(first) ? first : undefined;
  };
  /** The first column that goes with each heading. */
  const columnOf = { [heading]: TABLE_HEADER[0], [legacy.heading]: legacy.column };
  const start = nodes.findIndex(
    (node) => node.type === "heading" && [heading, legacy.heading].includes(headingText(node)),
  );
  if (start === -1) {
    if (nodes.some((node) => tableColumn(node) !== undefined))
      throw new UsageError(`route table without its heading "${heading}"`);
    return undefined;
  }
  const end = nodes.findIndex(
    (node, index) => index > start && node.type === "heading" && node.depth <= nodes[start].depth,
  );
  const table = nodes
    .slice(start + 1, end === -1 ? undefined : end)
    .find((node) => tableColumn(node) === columnOf[headingText(nodes[start])]);
  if (table === undefined)
    throw new UsageError(`no route table under "${headingText(nodes[start])}"`);
  const isLegacy = tableColumn(table) === legacy.column;
  const allowed = isLegacy ? [ROUTE.workflow.path] : ROUTE.sectioned;
  const letters = [...Object.keys(ROUTE.roles), ...(isLegacy ? legacy.roles : [])];
  const rows = table.children.slice(1).map((row) => {
    const [section, startup] = row.children;
    const link = section?.children.find((node) => node.type === "link");
    const match = LINK.exec(link?.url ?? "");
    const [, target, anchor] = match ?? [];
    const path =
      match === null
        ? undefined
        : target === undefined
          ? ROUTE.workflow.router
          : posix.join(posix.dirname(ROUTE.workflow.router), target);
    const cell = startup === undefined ? undefined : cellText(startup).trim();
    const roles = cell === "" || cell === "\u2014" ? [] : (cell ?? "").split(/\s+/u);
    const valid =
      path !== undefined &&
      allowed.includes(path) &&
      roles.every((role) => letters.includes(role)) &&
      new Set(roles).size === roles.length;
    if (!valid) throw new UsageError(`unreadable route table row: ${cellText(row)}`);
    return { path, anchor, roles };
  });
  if (new Set(rows.map(({ path, anchor }) => `${path}#${anchor}`)).size !== rows.length)
    throw new UsageError("a section appears twice in the route table");
  return rows;
}

/** A revision's route: its documents' sizes, its table's rows or none, and its sectioned documents' sections. */
function routeAt(files, paths) {
  const sizes = new Map();
  for (const path of paths.filter((candidate) => files.has(candidate)))
    sizes.set(path, codePoints(files.text(path)));
  const rows = files.has(ROUTE.workflow.router)
    ? routeSections(files.text(ROUTE.workflow.router))
    : undefined;
  const sections = new Map(
    ROUTE.sectioned
      .filter((path) => files.has(path))
      .map((path) => [path, sectionsOf(files.text(path))]),
  );
  const router = files.has(ROUTE.workflow.router) ? files.text(ROUTE.workflow.router) : "";
  const offRoute = new Set(
    ROUTE.routedOnly.filter(
      (path) => !router.includes(posix.relative(posix.dirname(ROUTE.workflow.router), path)),
    ),
  );
  return { sizes, rows, sections, offRoute };
}

/** The sections a revision's table names and its documents lack. */
function missingSections({ rows, sections }) {
  return (rows ?? [])
    .filter(({ path, anchor }) => !sections.get(path)?.has(anchor))
    .map(({ path, anchor }) => `${path}#${anchor}`);
}

/** A role's characters before starting: each document whole, or the sections the table marks for the role. */
function roleTotal({ sizes, rows, sections, offRoute }, role) {
  return [...ROUTE.everyTask, ROUTE.workflow.path].reduce((total, path) => {
    if (offRoute.has(path)) return total;
    const own = (rows ?? []).filter((row) => row.path === path);
    if (own.length === 0) return total + (sizes.get(path) ?? 0);
    return own
      .filter(({ roles }) => roles.includes(role))
      .reduce((sum, { anchor }) => sum + codePoints(sections.get(path)?.get(anchor) ?? ""), total);
  }, 0);
}

/** A line for each `.md` name in the route statements that no list of `ROUTE` holds. */
function unclassified(files) {
  const classified = new Set([
    ...ROUTE.everyTask,
    ROUTE.workflow.path,
    ...ROUTE.whenNeeded.map((document) => document.path),
  ]);
  const lines = new Set();
  for (const file of ROUTE_STATEMENTS.filter((statement) => files.has(statement))) {
    for (const [name] of files.text(file).matchAll(/[\w./-]+\.md\b/gu)) {
      const candidates = [posix.join(posix.dirname(file), name), posix.normalize(name)];
      const path = candidates.find((candidate) => files.has(candidate));
      if (path === undefined) {
        if (!candidates.some((candidate) => classified.has(candidate)))
          lines.add(`not classified: ${name} (named in ${file}; no such file)`);
      } else if (!classified.has(path)) lines.add(`not classified: ${path} (named in ${file})`);
    }
  }
  return [...lines];
}

function parseArguments(argv) {
  const options = { rev: "HEAD", base: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if ((name === "--rev" || name === "--base") && index + 1 < argv.length) {
      options[name.slice(2)] = argv[(index += 1)];
    } else {
      throw new UsageError(
        `unknown or incomplete argument ${name}; usage: reading-route-size.mjs [--rev REV] [--base REV]`,
      );
    }
  }
  return options;
}

/** The report's lines and its exit status. */
function report(argv) {
  const options = parseArguments(argv);
  const head = commitOf(options.rev);
  const base = options.base === undefined ? undefined : commitOf(options.base);
  const wholeDocuments = [...ROUTE.everyTask, ROUTE.workflow.path];
  const paths = [...wholeDocuments, ...ROUTE.whenNeeded.map((document) => document.path)];
  const files = filesAt(head);
  const route = routeAt(files, paths);
  const baseRoute = base === undefined ? undefined : routeAt(filesAt(base), paths);
  const unrouted = (path) => route.offRoute.has(path);

  const difference = (size, baseSize) => {
    if (baseRoute === undefined) return "";
    if (baseSize === undefined) return `${"new".padStart(8)}  `;
    const delta = size - baseSize;
    return `${(delta > 0 ? `+${delta}` : String(delta)).padStart(8)}  `;
  };
  const line = (path, suffix = "") => {
    const size = route.sizes.get(path);
    if (size === undefined)
      return `  ${"missing".padStart(7)}  ${baseRoute === undefined ? "" : " ".repeat(10)}${path}${suffix}`;
    return `  ${String(size).padStart(7)}  ${difference(size, baseRoute?.sizes.get(path))}${path}${suffix}`;
  };

  const lines = [
    `Reading route at ${options.rev} (${head.slice(0, 8)}), in characters` +
      (base === undefined
        ? ""
        : `, with the difference from ${options.base} (${base.slice(0, 8)})`),
    "Documents (of one the table names sections of, only the sections a role reads enter its total):",
    ...wholeDocuments
      .filter((path) => !(unrouted(path) && !route.sizes.has(path)))
      .map((path) => line(path)),
    "Read only when the task needs it, in no total:",
    ...ROUTE.whenNeeded.map((document) => line(document.path, `: ${document.when}`)),
    "Before starting, by role:",
    ...Object.entries(ROUTE.roles).map(([role, name]) => {
      const total = roleTotal(route, role);
      const before = baseRoute === undefined ? undefined : roleTotal(baseRoute, role);
      return (
        `  ${role} ${name}: ${total}` +
        (before === undefined ? "" : ` (before ${before}, change ${total - before})`)
      );
    }),
    route.rows === undefined
      ? "Sections: none, every document is read whole."
      : "Sections, with the roles that read them before starting:",
    ...(route.rows ?? []).map(({ path, anchor, roles }) => {
      const section = route.sections.get(path)?.get(anchor);
      const size = section === undefined ? "missing" : String(codePoints(section));
      return `  ${size.padStart(7)}  ${(roles.join(" ") || "none").padEnd(9)}  ${path}#${anchor}`;
    }),
    ...unclassified(files),
  ];
  const missing = [
    ...paths.filter((path) => !route.sizes.has(path) && !unrouted(path)),
    ...missingSections(route),
  ];
  if (missing.length > 0)
    lines.push(
      `missing at ${options.rev}: ${missing.join(", ")}; update ROUTE in tools/reading-route-size.mjs or the route table`,
    );
  const missingAtBase = baseRoute === undefined ? [] : missingSections(baseRoute);
  if (missingAtBase.length > 0)
    lines.push(`missing at ${options.base}, left out of its totals: ${missingAtBase.join(", ")}`);
  return { lines, status: missing.length > 0 ? 1 : 0 };
}

function main() {
  try {
    const { lines, status } = report(process.argv.slice(2));
    console.log(lines.join("\n"));
    process.exitCode = status;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`reading-route-size: ${error.message}`);
    process.exitCode = 2;
  }
}

if (import.meta.main) main();
