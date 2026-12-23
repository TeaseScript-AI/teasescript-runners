import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, mock, test } from "node:test";
import { fileURLToPath } from "node:url";

import { listTable, Refused } from "./slice-conditions.mjs";

const tool = fileURLToPath(new URL("./slice-conditions.mjs", import.meta.url));
const folders = [];
after(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })));

// (--rows: each form of a row, as the header promises its line; the screen's helpers written as the real file's)
const SCREEN = `const REFUSED = { row: "refused" } as const;
const walk = (children) => ({ walk: children });
const refuse = (span, what) => ({ refuse: { span, what } });
const modelled = (children = (node) => leaves(node)) => ({ row: "modelled", visit: (node) => walk(children(node)) });
const pass = (operands) => {
  checked(operands);
  return {
    row: "pass",
    operands,
    visit: (node) => walk([...statementExpressions(node)]),
  };
};
export const DISPOSITIONS = {
  endStatement: REFUSED,
  exitStatement: modelled(),
  ifStatement: modelled((node) => [node.condition,
    node.thenBlock]),
  waitStatement: pass(checksOf("waitStatement")),
  letStatement: {
    row: "modelled",
    visit: (node) =>
      written(node) !== null ? refuse(node.span, "this written type") : walk([node.initializer]),
  },
  switchStatement: {
    row: "modelled",
    visit: (node) => walk([node.subject, { kind: "refusal", span: node.span, what: \`a case \${node.kind}\` }]),
  },
  "breakStatement": { "row": "modelled", visit: (node) => refuse(node.span, "a  break") },
};
declare function leaves(...args: unknown[]): unknown;
declare function checked(...args: unknown[]): unknown;
declare function checksOf(...args: unknown[]): unknown;
declare function statementExpressions(...args: unknown[]): unknown;
declare function written(...args: unknown[]): unknown;
declare function other(...args: unknown[]): unknown;
`;
const ROWS = [
  "endStatement (line 14): refused",
  "exitStatement (line 15): modelled; walks leaves(node); calls leaves",
  "ifStatement (line 16): modelled; walks [node.condition, node.thenBlock]",
  'waitStatement (line 18): pass; operands checksOf("waitStatement"); walks [...statementExpressions(node)]; calls checked, checksOf, statementExpressions',
  'letStatement (line 19): modelled; walks [node.initializer]; refuses "this written type" at node.span; calls written',
  'switchStatement (line 24): modelled; walks [node.subject, { kind: "refusal", span: node.span, what: `a case ${node.kind}` }]; refuses `a case ${node.kind}` at node.span',
  'breakStatement (line 28): modelled; refuses "a  break" at node.span',
];

/** The mode run on `source` as its --file, with `args`. */
function rows(source, ...args) {
  const root = mkdtempSync(path.join(tmpdir(), "slice-conditions-"));
  folders.push(root);
  writeFileSync(path.join(root, "screen.ts"), source);
  return spawnSync(process.execPath, [tool, "--file", "screen.ts", ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

test("--rows prints each row's line in the file's order, and --row only the rows named", () => {
  const all = rows(SCREEN, "--rows");
  assert.equal(all.status, 0, all.stderr);
  assert.deepEqual(all.stdout.trimEnd().split("\n"), ROWS);
  const named = rows(
    SCREEN,
    "--rows",
    "--row",
    "letStatement",
    "--row",
    "endStatement",
    "--row",
    "breakStatement",
  );
  assert.equal(named.status, 0, named.stderr);
  assert.deepEqual(named.stdout.trimEnd().split("\n"), [ROWS[0], ROWS[4], ROWS[6]]);
});

test("--rows exits 1 on a row in a form it does not read, and 2 on a usage or a file it cannot read as a screen", () => {
  const odd = rows(SCREEN.replace("endStatement: REFUSED,", "endStatement: other(),"), "--rows");
  assert.equal(odd.status, 1);
  assert.match(
    odd.stdout,
    /^endStatement \(line 14\): a form --rows does not read: endStatement: other\(\)$/mu,
  );
  assert.match(
    odd.stdout,
    /^exitStatement \(line 15\): modelled; walks leaves\(node\); calls leaves$/mu,
  );
  for (const [what, source, args] of [
    ["no table", "export const OTHER = {};\n", ["--rows"]],
    ["a kind it does not hold", SCREEN, ["--rows", "--row", "forStatement"]],
    ["--row alone", SCREEN, ["--row", "endStatement"]],
    ["no --rows", SCREEN, []],
    ["an unknown option", SCREEN, ["--rows", "--bogus"]],
    ["--row without its kind", SCREEN, ["--rows", "--row"]],
  ]) {
    const result = rows(source, ...args);
    assert.equal(result.status, 2, what);
    assert.equal(result.stdout, "", what);
  }
});

// (the binding family, #4375's plan: every name a lookup reads is the checker's binding at its use site; each use site
// crossed with each admitted and outside binding form, each refusal once, each case with the result written beside it)
/** The tool run in a folder holding `files` (path to text, or `{ link }` to a symbolic link), on the `list`, with `args`. */
function project(files, list, ...args) {
  const root = mkdtempSync(path.join(tmpdir(), "slice-conditions-"));
  folders.push(root);
  for (const [file, text] of Object.entries(files))
    if (typeof text === "string") writeFileSync(path.join(root, file), text);
    else symlinkSync(text.link, path.join(root, file));
  return spawnSync(process.execPath, [tool, ...list.flatMap((file) => ["--file", file]), ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

/** The refused lists that go through the command: a binding, a name declared twice, a statement. */
const COMMANDED = new Set([
  "a listed file reached by another path",
  "two bodies of an own function",
  "a `let`",
]);

/**
 * `project`'s `--rows` run, read in this process: its status, its rows after anything printed while the list is read,
 * which the command would print too, and a refusal's reason alone, with the paths it was read by.
 */
function read(files, list) {
  const root = mkdtempSync(path.join(tmpdir(), "slice-conditions-"));
  folders.push(root);
  for (const [file, text] of Object.entries(files))
    if (typeof text === "string") writeFileSync(path.join(root, file), text);
    else symlinkSync(text.link, path.join(root, file));
  let stdout = "";
  const printed = mock.method(process.stdout, "write", (text) => {
    stdout += text;
    return true;
  });
  try {
    const table = listTable(
      list.map((file) => ({ file: path.join(root, file), text: files[file] })),
    );
    stdout += `${table.lines.join("\n")}\n`;
    return { status: table.read ? 0 : 1, stdout, stderr: "" };
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { status: 2, stdout, stderr: error.message };
  } finally {
    printed.mock.restore();
  }
}

const AMBIENT =
  "declare function walk(...args: unknown[]): unknown;\ndeclare function refuse(...args: unknown[]): unknown;\n";

test("a list of two files is read as one: a name both declare, or `DISPOSITIONS` in both, cannot run", () => {
  const table = `export const DISPOSITIONS = { identifier: { row: "modelled", visit: (node) => (named(node) ? walk([]) : refuse(node.span, "n")) } };\n${AMBIENT}import { named } from "./other.js";\n`;
  const files = {
    "t.ts": table,
    // (an overload's signatures, as `operand-rules.ts` has them, declare no name of their own)
    "other.ts":
      'function pair(name: "a"): string;\nfunction pair(name: string): string;\nfunction pair(name: string) { return name; }\nexport function named(node) { return pair(node.name) === "y"; }\n',
  };
  const both = project(files, ["t.ts", "other.ts"], "--rows");
  assert.equal(both.status, 0, both.stderr);
  // (a `const` of the same name: the list's names are its `const` names too)
  const twice = project(
    { ...files, "twice.ts": "export const named = 1;\n" },
    ["t.ts", "other.ts", "twice.ts"],
    "--rows",
  );
  assert.equal(twice.status, 2, twice.stdout);
  assert.match(twice.stderr, /'named' is declared in other\.ts and twice\.ts/u);
  const tables = project({ ...files, "twice.ts": table }, ["t.ts", "twice.ts"], "--rows");
  assert.equal(tables.status, 2, tables.stdout);
  assert.match(tables.stderr, /DISPOSITIONS is in t\.ts and twice\.ts/u);
});

/** The binding forms of a call of `target`: the declarations each adds and the call. */
const FORMS = {
  "own function": {
    own: 'function target(node) { return node.k === "own function"; }\n',
    call: "target(node)",
  },
  "own const arrow": {
    own: 'const target = (node) => node.k === "own arrow";\n',
    call: "target(node)",
  },
  "named import of a listed function": {
    own: 'import { target } from "./lib.js";\n',
    lib: 'export function target(node) { return node.k === "listed"; }\n',
    call: "target(node)",
  },
  "outside import, a listed decoy": {
    own: 'import { target } from "./out.js";\n',
    lib: 'export function target(node) { return node.k === "decoy"; }\n',
    out: 'export function target(node) { return node.k === "outside"; }\n',
    call: "target(node)",
  },
  "inner binding shadowing a listed name": {
    own: 'function target(node) { return node.k === "shadowed"; }\n',
    call: "[node].some((target) => target(node))",
  },
};
/** The use sites: the table file around a call, and what the row's line prints after its form. */
const SITES = {
  "helper body": (call) => ({
    rows: rowsTableOf(`${call};`, "node"),
    line: "walks node; calls target",
  }),
  "row argument": (call) => ({ rows: rowsTableOf("", call), line: `walks ${call}; calls target` }),
};
/** A `--rows` table whose one row calls `helper`, its body holding `body` and its argument returning `argument`. */
function rowsTableOf(body, argument) {
  return `const walk = (children) => ({ walk: children });
const refuse = (span, what) => ({ refuse: { span, what } });
const helper = (arg) => {
  ${body}
  return { row: "modelled", visit: (node) => walk(arg(node)) };
};
export const DISPOSITIONS = {
  identifier: helper((node) => ${argument}),
};
`;
}

test("each use site binds each form of a call where it stands, and --rows lists the call by its spelling", () => {
  for (const [site, at] of Object.entries(SITES))
    for (const [form, { own, lib, out, call }] of Object.entries(FORMS)) {
      const placed = at(call);
      const files = {
        "t.ts": `${placed.rows}${own}`,
        "lib.ts": lib ?? "export const placeholder = 0;\n",
        ...(out === undefined ? {} : { "out.ts": out }),
      };
      const what = `${site} × ${form}`;
      const run = read(files, ["t.ts", "lib.ts"]);
      assert.equal(run.status, 0, `${what}: ${run.stderr}`);
      assert.equal(run.stdout, `identifier (line 8): modelled; ${placed.line}\n`, what);
    }
  // (a call in the row's argument binds where it stands, so an import spelled as the helper's parameter is listed)
  const spelled = project(
    {
      "t.ts": `${rowsTableOf("", "arg(node)")}import { arg } from "./out.js";\n`,
      "out.ts": "export function arg(node) { return node; }\n",
    },
    ["t.ts"],
    "--rows",
  );
  assert.equal(
    spelled.stdout,
    "identifier (line 8): modelled; walks arg(node); calls arg\n",
    spelled.stderr,
  );
  // (`walk` and `refuse` by their binding: a callback's own `walk`, and an unlisted module's `refuse`, are calls)
  const roles = rowsTableOf(
    '[0].forEach((walk) => walk(0));\n  refuse(1, "outside");',
    "node",
  ).replace(
    "const refuse = (span, what) => ({ refuse: { span, what } });",
    'import { refuse } from "./out.js";',
  );
  const role = read(
    { "t.ts": roles, "out.ts": "export function refuse(span, what) { return 0; }\n" },
    ["t.ts"],
  );
  assert.equal(
    role.stdout,
    "identifier (line 9): modelled; walks node; calls refuse, walk\n",
    role.stderr,
  );
});

test("a row's helper and constant bind where the row stands: an outside one is a row --rows does not read, an unadmitted one cannot run", () => {
  const row = (value, own, files = {}) =>
    read(
      {
        "t.ts": `export const DISPOSITIONS = {\n  identifier: ${value},\n};\n${own}`,
        "lib.ts": "export const placeholder = 0;\n",
        ...files,
      },
      ["t.ts", "lib.ts"],
    );
  const own = row("R", 'const R = { row: "refused" };\n');
  assert.equal(own.stdout, "identifier (line 2): refused\n", own.stderr);
  const outsideHelper = row("help((node) => node)", 'import { help } from "./out.js";\n', {
    "out.ts": 'export function help(visit) { return { row: "modelled", visit }; }\n',
    "lib.ts": 'export const help = (visit) => ({ row: "pass", visit });\n',
  });
  assert.equal(outsideHelper.status, 1, outsideHelper.stderr);
  assert.equal(
    outsideHelper.stdout,
    "identifier (line 2): a form --rows does not read: identifier: help((node) => node)\n",
  );
  for (const [what, value, declared, files] of [
    [
      "an outside constant",
      "R",
      'import { R } from "./out.js";\n',
      {
        "out.ts": 'export const R = { row: "refused" };\n',
        "lib.ts": 'export const R = { row: "modelled" };\n',
      },
    ],
    [
      "an own function as a helper",
      "help((node) => node)",
      'function help(visit) { return { row: "modelled", visit }; }\n',
      {},
    ],
  ]) {
    const run = row(value, declared, files);
    assert.equal(run.status, 2, what);
    assert.equal(run.stdout, "", what);
    assert.match(run.stderr, /a declaration form its purpose does not admit/u, what);
  }
  // (a helper's own parameters are no calls, whether an argument supplies them or not, plain or destructured; a call in
  // any argument is the row's, a destructured or rest parameter's too)
  for (const [what, helper, value, line] of [
    [
      "an optional one left out",
      '(arg) => ({ row: "modelled", visit: () => arg?.() })',
      "helper()",
      "modelled",
    ],
    [
      "a destructured one supplied",
      '({ arg }) => ({ row: "modelled", visit: () => arg() })',
      "helper({ arg: () => checked() })",
      "modelled; calls checked",
    ],
    [
      "a rest one supplied",
      '(...args) => ({ row: "modelled", visit: args[1] })',
      "helper(() => 1, () => checked())",
      "modelled; calls checked",
    ],
    [
      "a trailing default no argument supplies",
      '(visit, tail = () => checked()) => ({ row: "modelled", visit: () => tail() })',
      "helper(() => 0)",
      "modelled; calls checked",
    ],
  ]) {
    const run = row(value, `const helper = ${helper};\nimport { checked } from "./out.js";\n`, {
      "out.ts": "export function checked() { return 1; }\n",
    });
    assert.equal(run.stdout, `identifier (line 2): ${line}\n`, `${what}: ${run.stderr}`);
  }
});

test("every other route to a declaration, and every other top-level statement, cannot run, named with its reason and no output", () => {
  const table = (call, own) =>
    `export const DISPOSITIONS = { identifier: { row: "modelled", visit: (node) => (${call} ? walk([]) : refuse(node.span, "n")) } };\n${AMBIENT}${own}`;
  const listedTarget = 'export function target(node) { return node.k === "listed"; }\n';
  for (const [what, call, own, files, reason] of [
    ["an unresolved name", "target(node)", "", {}, "'target': no declaration binds it"],
    [
      "a type-only import called",
      "target(node)",
      'import type { target } from "./lib.js";\n',
      { "lib.ts": listedTarget },
      "a type-only binding used as a value",
    ],
    [
      "an aliased import",
      "t(node)",
      'import { target as t } from "./lib.js";\n',
      { "lib.ts": listedTarget },
      "an aliased import",
    ],
    [
      "a default import",
      "t(node)",
      'import t from "./out.js";\n',
      { "out.ts": "export default function (node) { return node; }\n" },
      "a default import",
    ],
    [
      "a namespace import as a callee",
      "t(node)",
      'import * as t from "./out.js";\n',
      { "out.ts": listedTarget },
      "a namespace import as a callee",
    ],
    [
      "an unlisted barrel forwarding a listed function",
      "target(node)",
      'import { target } from "./out.js";\n',
      { "out.ts": 'export { target } from "./lib.js";\n', "lib.ts": listedTarget },
      "a route through an export list or a re-export",
    ],
    [
      "an unlisted star forwarding",
      "target(node)",
      'import { target } from "./out.js";\n',
      { "out.ts": 'export * from "./lib.js";\n', "lib.ts": listedTarget },
      "a route through an export list or a re-export",
    ],
    [
      "a name its module does not export",
      "target(node)",
      'import { target } from "./out.js";\n',
      { "out.ts": "export function another() {}\n" },
      "its module or name does not resolve to a declaration",
    ],
    [
      "two bodies of an own function",
      "target(node)",
      "function target(n) { return 1; }\nfunction target(n) { return 2; }\n",
      {},
      "'target': a name with two value declarations",
    ],
    [
      "a listed file reached by another path",
      "target(node)",
      'import { target } from "./link.js";\n',
      { "lib.ts": listedTarget, "link.ts": { link: "lib.ts" } },
      "'target': a listed file reached by another path",
    ],
    [
      "an inner class called",
      "(() => { class target {} return target(); })()",
      "",
      {},
      "'target': a declaration form its purpose does not admit (ClassDeclaration)",
    ],
    [
      "an own const value called",
      "target(node)",
      "const target = 1;\n",
      {},
      "a declaration form its purpose does not admit",
    ],
    [
      "an import of a listed const arrow",
      "target(node)",
      'import { target } from "./lib.js";\n',
      { "lib.ts": "export const target = (node) => node;\n" },
      "a declaration form its purpose does not admit",
    ],
    [
      "a `let`",
      "true",
      "let target = 1;\n",
      {},
      "a top-level statement the scan does not read (VariableStatement)",
    ],
    // (its declaration list's flags hold the `const` bit too)
    [
      "an `await using`",
      "true",
      "await using target = { [Symbol.asyncDispose]() {} };\n",
      {},
      "a top-level statement the scan does not read (VariableStatement)",
    ],
    [
      "a `const` pattern",
      "true",
      "const { target } = { target: 1 };\n",
      {},
      "a top-level statement the scan does not read (VariableStatement)",
    ],
    [
      "a class",
      "true",
      "class Target {}\n",
      {},
      "a top-level statement the scan does not read (ClassDeclaration)",
    ],
    [
      "an enum",
      "true",
      "enum Target { A }\n",
      {},
      "a top-level statement the scan does not read (EnumDeclaration)",
    ],
    [
      "an export list",
      "true",
      "export { walk };\n",
      {},
      "a top-level statement the scan does not read (ExportDeclaration)",
    ],
    [
      "an `import x =`",
      "true",
      'import target = require("./out.js");\n',
      { "out.ts": listedTarget },
      "a top-level statement the scan does not read (ImportEqualsDeclaration)",
    ],
    [
      "an expression statement",
      "true",
      "walk([]);\n",
      {},
      "a top-level statement the scan does not read (ExpressionStatement)",
    ],
  ]) {
    // (one of each kind of refusal through the command, the symbolic link among them, as the command's list names its
    // files from its folder)
    const run = (COMMANDED.has(what) ? project : read)(
      { "t.ts": table(call, own), "lib.ts": "export const placeholder = 0;\n", ...files },
      ["t.ts", "lib.ts"],
      "--rows",
    );
    assert.equal(run.status, 2, `${what}: ${run.stdout}`);
    assert.equal(run.stdout, "", what);
    assert.ok(run.stderr.includes(reason), `${what}: ${run.stderr}`);
  }
});
