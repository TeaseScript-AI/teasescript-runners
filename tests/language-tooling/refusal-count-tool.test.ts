import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { HELD_MODES } from "../helpers/type-core-held-host.js";
import { REFUSED_KEY, refusedExpression } from "../helpers/type-core/refused-marker.js";

// The compiled test runs from dist/tests; the tool lives in tools/ at the checkout root and reads its dist/.
const tool = fileURLToPath(new URL("../../../tools/refusal-count.mjs", import.meta.url));
/** The operand table's built module, which a fake tree forwards where this checkout builds it apart from the screen. */
const OPERAND_TABLE = ["type-inference/core/slice-syntax/operand-rules.js"].filter((file) =>
  existsSync(fileURLToPath(new URL(`../../src/${file}`, import.meta.url))),
);

// (the --deadline of a run whose child stops at a point, far past the rest of the child's work on a loaded worker, so
// that it cuts that child alone; and that stop, an idle wait of BOUND_MS: a child the outer timeout leaves behind
// ends when its own wait does)
const BOUND_MS = 300_000;
const DEADLINE = "10";
const NEVER = `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${BOUND_MS})`;

const run = (args: readonly string[]) => {
  const child = spawnSync(process.execPath, [tool, ...args], {
    encoding: "utf8",
    // (only a hang reaches it, past the cut runs' DEADLINE)
    timeout: BOUND_MS,
  });
  return { status: child.status, stdout: child.stdout, stderr: child.stderr };
};

// (forms the screen refuses at this writing: a change that opens one picks another; 257 nested blocks pass the
// analysis's depth limit, and a 5,000-term sum is deep for a recursive walk)
const DEEP = 257;
const WIDE = 5000;
const PACKAGES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  clean: { "main.tease": 'player.alias = "x"\nsay "hi"\nexit\n' },
  nested: {
    "main.tease": `let m = playAudio async "a.mp3" {\n  m = m\n  let s = ${refusedExpression()}\n  say s\n}\nlet xs = [1]\nlet r = xs.size()\nlet t = 1${" + 1".repeat(WIDE)}\nlet f = askForm "q", fields: { a: { b: 1 } }\nlet c = askText "q", prefill: 2\nexit\n`,
  },
  operand: { "main.tease": 'playAudio(volume: "loud", file: null)\nexit\n' },
  choice: { "main.tease": "let x = askChoice [{text: [1], value: 1}]\nexit\n" },
  part: {
    // (`("a".trim)(1)`: a computed callee as the source writes it, a grouped method of a shape no text takes, r4-519)
    "main.tease": `let x = 1\nswitch x {\n  case is integer | range { let y = ${refusedExpression()} }\n  default { say "x" }\n}\nlet p = playerProfile.mood\nlet pic = askImage prose(font: toString(("a".trim)(1))) ("Image?")\nlet b = showPermanentButton "Stop" {\n  let c: integer | range = 1\n}\nexit\n`,
    "scenes/other.tease": 'say "scene"\n',
  },
  argument: { "main.tease": 'function f(x) {\n  return x\n}\nsay f(askChoice [1, "a"])\nexit\n' },
  asks: {
    "main.tease": `let x = askText(askChoice [1, "a"])\nlet s = ${refusedExpression()}\nexit\n`,
  },
  limit: {
    "main.tease": `global d: integer | string = ${refusedExpression("b")}, default: ${refusedExpression("c")}\nlet s = ${refusedExpression()}\n${"if true {\n".repeat(DEEP)}say "deep"\n${"}\n".repeat(DEEP)}exit\n`,
  },
  broken: { "main.tease": "let = 1\n" },
};

test("the refusal count gives packages per sentence and form, past a refused construct, with the analysis's counts as lower bounds", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const [name, files] of Object.entries(PACKAGES))
    for (const [path, source] of Object.entries(files)) {
      mkdirSync(join(folder, "packages", name, path, ".."), { recursive: true });
      writeFileSync(join(folder, "packages", name, path), source);
    }
  const counted = run(["count", "--packages", join(folder, "packages")]);
  assert.equal(counted.status, 0, counted.stderr);
  writeFileSync(join(folder, "rows.jsonl"), counted.stdout);
  const summary = run(["summary", join(folder, "rows.jsonl")]);
  assert.equal(summary.status, 0, summary.stderr);
  assert.match(summary.stdout, /^a count at the analysis stage is a lower bound/m);
  const last = JSON.parse(summary.stdout.trim().split("\n").at(-1)!);
  // (each row's deadline, the default's, which the summary names)
  assert.match(summary.stdout, /^packages per deadline \(a package child's CPU time\): 600 s 9$/m);
  assert.deepEqual(last.deadlines, { "600 s": 9 });
  // four traces are the route's own, four forced past the screen; the deep one ends at the limit, not completed
  assert.deepEqual(
    [last.packages, last.planned, last.clean, last.before, last.traceSources, last.traces.limit],
    [9, 1, 1, 1, { own: 4, forced: 4 }, 1],
  );
  // the screen goes on past a store into a play's own name (the marker; its own `s` is no unknown name), a global's
  // values and a button's block, walks an image request's presentation, and
  // after them in the file gives each form with what it is: a callee, a row's part, an ask's name and its prefill's kind
  assert.deepEqual(last.screen, {
    "the name (name) | identifier": 1,
    "this call expression | callExpression (computed callee)": 1,
    "this call expression | callExpression (method)": 1,
    "this ask | interactionExpression askForm": 1,
    "this ask | interactionExpression askText prefill numberLiteral": 1,
    [REFUSED_KEY]: 4,
    "a store into a play's own name inside its block | assignmentStatement": 1,
    "this written type | globalStatement": 1,
    "this written type | letStatement": 1,
    "this written type | switchStatement part": 1,
  });
  const limit = JSON.parse(
    counted.stdout.split("\n").find((line) => line.includes('"name":"limit"'))!,
  );
  assert.equal(limit.screen[REFUSED_KEY], 3);
  // an analysis refusal's form is its owner's position (the choice's nested in its object) or its call's argument,
  // after the ask's form where the refused node is one, its count marked as a lower bound
  const lines = summary.stdout.split("\n");
  for (const key of [
    "an operand its instruction does not take | playMediaStatement volume",
    "an operand its instruction does not take | interactionExpression askChoice.text",
    "this ask | interactionExpression askChoice in callExpression (author function) argument",
    "this ask | interactionExpression askChoice in interactionExpression askText.question",
  ])
    assert.equal(last.stops[key], 1, key);
  assert.ok(
    lines.includes("   ≥ 1 | an operand its instruction does not take | playMediaStatement volume"),
  );
  // a first refusal at the answers is the analysis's too, a screen's count is not
  assert.ok(
    lines.includes(
      "   ≥ 1 | an operand its instruction does not take | playMediaStatement volume (answers)",
    ),
  );
  assert.ok(lines.includes("     1 | this call expression | callExpression (computed callee)"));
  assert.ok(lines.includes("     1 | this written type | switchStatement part (syntax)"));
  // no package's name unless asked
  assert.ok(lines.includes("stopped before the analysis (the compiler's own errors): 1"));
  // `compare` counts as differences the head without the operand package, the part's screen emptied, and the nested
  // askForm's form bare, as an older count gives it; the choice's route written in another order of keys is none
  const reordered = (row: { route: object }) => ({
    ...row,
    route: Object.fromEntries(Object.entries(row.route).reverse()),
  });
  const head = counted.stdout
    .split("\n")
    .filter((line) => !line.includes('"name":"operand"'))
    .map((line) => line.replace("interactionExpression askForm", "interactionExpression"))
    .map((line) =>
      line.includes('"name":"asks"')
        ? line.replace("interactionExpression askChoice in ", "")
        : line,
    )
    .map((line) =>
      line.includes('"name":"part"')
        ? JSON.stringify({ ...JSON.parse(line), screen: {} })
        : line.includes('"name":"choice"')
          ? JSON.stringify(reordered(JSON.parse(line)))
          : // (a row counted before rows gave their deadline)
            line.includes('"name":"clean"')
            ? JSON.stringify({ ...JSON.parse(line), deadline: undefined })
            : line,
    );
  // (the head a gathered folder, beside another tool's rows)
  mkdirSync(join(folder, "head"));
  writeFileSync(join(folder, "head", "rows.jsonl"), head.join("\n"));
  writeFileSync(join(folder, "head", "other.jsonl"), '{"name":null}\nno JSON\n');
  const compare = (...names: string[]) =>
    run(["compare", ...names, join(folder, "rows.jsonl"), join(folder, "head")]).stdout.split("\n");
  const compared = compare();
  assert.match(
    run(["compare", join(folder, "rows.jsonl"), join(folder, "head")]).stderr,
    /passed over .*other\.jsonl: no row/,
  );
  assert.ok(
    compared.includes(
      "   ≥ 1 |    ≥ 0 | an operand its instruction does not take | playMediaStatement volume",
    ),
  );
  assert.ok(
    compared.includes("     1 |      0 | this call expression | callExpression (computed callee)"),
  );
  assert.match(
    compared.join("\n"),
    /^the head's rows .* bare form interactionExpression.* count both sides/m,
  );
  // (the asks package differs in its forced trace alone)
  assert.ok(compared.includes("packages whose refusals differ: 4"));
  assert.ok(
    compared.includes(
      "packages per deadline (a package child's CPU time): base 600 s 9; head 600 s 7, not recorded 1",
    ),
  );
  assert.ok(
    compare("--names").includes("packages whose refusals differ: 4 (asks, nested, operand, part)"),
  );
  // (a row without the modes' or the gates' sites lists no functions, which are the package's text)
  assert.doesNotMatch(counted.stdout + summary.stdout, /playerProfile|"functions"/);
});

/** The folder's packages, written from `files` (a package's name to its files' paths to their sources). */
function packagesIn(
  folder: string,
  files: Readonly<Record<string, Readonly<Record<string, string>>>>,
): string {
  for (const [name, sources] of Object.entries(files))
    for (const [path, source] of Object.entries(sources)) {
      mkdirSync(join(folder, name, path, ".."), { recursive: true });
      writeFileSync(join(folder, name, path), source);
    }
  return folder;
}

test("each mode's exit, by case: a crashed walk fails it, a deadline cuts without failing, an unreadable input is a usage error", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const packages = packagesIn(join(folder, "packages"), {
    query: { "main.tease": `let s = ${refusedExpression()}\nexit\n` },
  });
  // (trees of the built modules whose walk, past its first refusal, throws or waits past DEADLINE, the second cut there;
  // one without the walk, before #3788; one not built)
  const built = (file: string) =>
    JSON.stringify(new URL(`../../src/${file}`, import.meta.url).href);
  const screen = built("type-inference/core/slice-syntax.js");
  const treeOf = (name: string, syntax: string) => {
    const src = join(folder, name, "dist", "src");
    for (const file of [
      "compiler.js",
      "type-inference/core/backend.js",
      "language-facts.js",
      "parser.js",
      ...OPERAND_TABLE,
    ]) {
      mkdirSync(join(src, file, ".."), { recursive: true });
      writeFileSync(join(src, file), `export * from ${built(file)};\n`);
    }
    writeFileSync(
      join(src, "type-inference/core/slice-syntax.js"),
      `export * from ${screen};\n${syntax}`,
    );
    return join(folder, name);
  };
  const past = (then: string) =>
    `import { syntaxRefusals as own } from ${screen};\n` +
    `export function* syntaxRefusals(files, globals) {\n  yield own(files, globals).next().value;\n  ${then}\n}\n`;
  const count = (...args: string[]) => run(["count", "--packages", packages, ...args]);
  const whole = count();
  assert.equal(whole.status, 0, whole.stderr);
  const crashed = count(
    "--tree",
    treeOf("crashing", past('throw new Error("past the first refusal");')),
  );
  const cut = count("--tree", treeOf("hanging", past(`${NEVER};`)), "--deadline", DEADLINE);
  const rows = (name: string, text: string) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  };
  const [wholeRows, crashedRows, cutRows, twice, broken] = [
    rows("whole.jsonl", whole.stdout),
    rows("crashed.jsonl", crashed.stdout),
    rows("cut.jsonl", cut.stdout),
    rows("twice.jsonl", whole.stdout + whole.stdout),
    rows("broken.jsonl", '{"name":'),
  ];
  const unbuilt = join(folder, "unbuilt");
  mkdirSync(unbuilt);
  // (`compare` counts a package once for each side it crashed on)
  const crash = /^the screen walk crashed: [12]$/m;
  const usage = (message: RegExp) => ({ status: 2, lines: [message], stdout: "" });
  // (each case's run, its exit status and the lines that name it, on stdout or stderr)
  const CASES: readonly {
    readonly name: string;
    readonly result: {
      readonly status: number | null;
      readonly stdout: string;
      readonly stderr: string;
    };
    readonly status: number;
    readonly lines: readonly RegExp[];
    readonly stdout?: string;
  }[] = [
    {
      name: "count, a crashed walk",
      result: crashed,
      status: 1,
      lines: [
        /"screenCut":"exit \d+"/,
        /^refusal-count: the screen walk crashed in 1 package\(s\)$/m,
        /^refusal-count: a package: Error$/m,
      ],
    },
    { name: "count, a deadline", result: cut, status: 0, lines: [/"screenCut":"deadline"/] },
    {
      name: "count, a tree without the walk",
      result: count("--tree", treeOf("older", "export const syntaxRefusals = undefined;\n")),
      ...usage(
        /has no export syntaxRefusals: an older tree is counted by its own tools\/refusal-count\.mjs$/m,
      ),
    },
    {
      name: "count, a tree not built",
      result: count("--tree", unbuilt),
      ...usage(
        /^refusal-count: cannot load the built tree .*unbuilt \(ERR_MODULE_NOT_FOUND\): build it first$/m,
      ),
    },
    {
      name: "summary, a crashed walk",
      result: run(["summary", crashedRows]),
      status: 1,
      lines: [crash],
    },
    {
      name: "summary, a deadline",
      result: run(["summary", cutRows]),
      status: 0,
      lines: [/^screens cut off \(a deadline or a crash in the walk\): 1$/m],
    },
    {
      name: "summary, a package twice",
      result: run(["summary", twice]),
      ...usage(/: a package is twice among the rows read/),
    },
    { name: "summary, a line no JSON", result: run(["summary", broken]), ...usage(/is no JSON/) },
    {
      name: "summary, a malformed row",
      result: run(["summary", rows("malformed.jsonl", '{"name":"query","route":{}}')]),
      ...usage(/has no string name or route\.outcome$/m),
    },
    ...(
      [
        ["at the base", crashedRows, wholeRows],
        ["at the head", wholeRows, crashedRows],
        ["on both sides alike", crashedRows, crashedRows],
      ] as const
    ).map(([side, base, head]) => ({
      name: `compare, a crashed walk ${side}`,
      result: run(["compare", base, head]),
      status: 1,
      lines: [crash],
    })),
    {
      name: "compare, a deadline",
      result: run(["compare", wholeRows, cutRows]),
      status: 1,
      lines: [
        /^[0-9a-f]{12} \| screen \| answered \| deadline$/m,
        /^packages whose refusals differ: 0$/m,
        /^NOTHING WAS COMPARED: none of the 1 packages /m,
      ],
    },
    {
      name: "compare, a package twice",
      result: run(["compare", "--names", wholeRows, twice]),
      ...usage(/: query is twice among the rows read/),
    },
    {
      name: "compare, a line no JSON",
      result: run(["compare", broken, wholeRows]),
      ...usage(/is no JSON/),
    },
  ];
  for (const { name, result, status, lines, stdout } of CASES) {
    assert.equal(result.status, status, `${name}: ${result.stderr}`);
    for (const line of lines) assert.match(result.stdout + result.stderr, line, name);
    if (stdout !== undefined) assert.equal(result.stdout, stdout, name);
  }
});

/** A `count --modes` row as the comparison reads it. */
interface ModesRow {
  name: string;
  digest: string;
  work?: Record<string, number>;
  modes: Record<
    string,
    {
      answer: string;
      refusal?: { readonly what: string; readonly sentence: string };
      diagnostics?: unknown[];
      plan?: { hash?: string; checks: { readonly field: string }[] };
    }
  >;
}

test("--modes: each mode's answer on the route, and each pair's transition counted by fixed categories, a missing row, mode or answer counted and never passed", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const SOURCES = {
    "zq-plan":
      'let x = load("k", default: 1)\nlet b = false and askBoolean("q")\nsay x + 1\nexit\n',
    "zq-name": "let p = playerProfile.mood\nexit\n",
    "zq-operand": 'playAudio(volume: "loud", file: null)\nexit\n',
    "zq-errors": 'let n: integer = "x"\nexit\n',
  };
  const files = (names: readonly (keyof typeof SOURCES)[]) =>
    Object.fromEntries(names.map((name) => [name, { "main.tease": SOURCES[name] }]));
  const packages = packagesIn(
    join(folder, "packages"),
    files(["zq-plan", "zq-name", "zq-operand", "zq-errors"]),
  );
  const counted = run(["count", "--modes", "--packages", packages]);
  assert.equal(counted.status, 0, counted.stderr);
  const rows = new Map(
    counted.stdout
      .trim()
      .split("\n")
      .map((line): ModesRow => JSON.parse(line))
      .map((row) => [row.name, row]),
  );
  // every mode of `HELD_MODES`, each its own compile; a refusal at each stage with its site, an error and a warning by
  // their sites, the plan's checks by field
  const owed = HELD_MODES.map((mode) => mode.name);
  const site = (name: keyof typeof SOURCES, text: string) => {
    const start = SOURCES[name].indexOf(text);
    return { path: "main.tease", start, end: start + text.length };
  };
  for (const mode of owed) {
    const answer = (name: keyof typeof SOURCES) => rows.get(name)!.modes[mode]!;
    assert.deepEqual(answer("zq-name").refusal, {
      what: "the name 'playerProfile'",
      sentence: "the name (name)",
      stage: "syntax",
      ...site("zq-name", "playerProfile"),
    });
    assert.deepEqual(answer("zq-operand").refusal, {
      what: "an operand its instruction does not take",
      sentence: "an operand its instruction does not take",
      stage: "answers",
      ...site("zq-operand", '"loud"'),
    });
    assert.deepEqual(answer("zq-errors"), {
      answer: "errors",
      diagnostics: [{ severity: "error", code: "TSV041", ...site("zq-errors", '"x"') }],
    });
    assert.deepEqual(
      answer("zq-plan")
        .plan!.checks.map((check) => check.field)
        .sort(),
      ["repair", "storageLoad.type", "storageTypes", "typeCheck"],
    );
    assert.deepEqual(answer("zq-plan").diagnostics, [
      { severity: "warning", code: "TSV077", ...site("zq-plan", 'askBoolean("q")') },
    ]);
  }
  for (const row of rows.values()) assert.deepEqual(Object.keys(row.modes), owed);
  // (each mode's work: the units its compile's largest work ledger charged, some where the analysis ran)
  for (const row of rows.values()) {
    assert.deepEqual(Object.keys(row.work!), owed);
    assert.ok(Object.values(row.work!).every((units) => Number.isInteger(units) && units >= 0));
  }
  const planWork = rows.get("zq-plan")!.work!;
  assert.ok(
    owed.every((mode) => planWork[mode]! > 0),
    JSON.stringify(planWork),
  );
  const planHash = createHash("sha256").update("zq-plan").digest("hex").slice(0, 12);

  /** The rows with `change` made to a copy of them, written to a file of their own. */
  let written = 0;
  const rowsWith = (change: (rows: Map<string, ModesRow>) => void) => {
    const copy = new Map([...rows].map(([name, row]) => [name, structuredClone(row)] as const));
    change(copy);
    written += 1;
    const file = join(folder, `rows-${written}.jsonl`);
    writeFileSync(file, [...copy.values()].map((row) => JSON.stringify(row)).join("\n"));
    return file;
  };
  const every = (row: ModesRow, change: (answer: ModesRow["modes"][string]) => void) =>
    Object.values(row.modes).forEach(change);
  const base = rowsWith(() => {});
  // (one package's head on a tree whose second mode waits past DEADLINE, cut there)
  const alone = packagesIn(join(folder, "alone"), files(["zq-plan"]));
  const held = new URL("../helpers/type-core-held-host.js", import.meta.url).href;
  const hanging = join(folder, "hanging", "dist");
  for (const file of [
    "src/compiler.js",
    "src/type-inference/core/backend.js",
    "src/type-inference/core/slice-syntax.js",
    "src/language-facts.js",
    "src/parser.js",
    ...OPERAND_TABLE.map((file) => `src/${file}`),
  ]) {
    mkdirSync(join(hanging, file, ".."), { recursive: true });
    writeFileSync(
      join(hanging, file),
      `export * from ${JSON.stringify(new URL(`../../${file}`, import.meta.url).href)};\n`,
    );
  }
  mkdirSync(join(hanging, "tests", "helpers"), { recursive: true });
  writeFileSync(
    join(hanging, "tests", "helpers", "type-core-held-host.js"),
    `import { HELD_MODES as held } from ${JSON.stringify(held)};\n` +
      `const never = () => ${NEVER};\n` +
      "export const HELD_MODES = held.map((mode, at) => (at === 1 ? { ...mode, run: never } : mode));\n",
  );
  const cut = run([
    "count",
    "--modes",
    "--packages",
    alone,
    "--tree",
    join(folder, "hanging"),
    "--deadline",
    DEADLINE,
  ]);
  assert.equal(cut.status, 0, cut.stderr);
  assert.match(
    cut.stderr,
    /^refusal-count: a deadline or a crash cut the modes off in 1 package\(s\)$/m,
  );
  writeFileSync(join(folder, "cut.jsonl"), cut.stdout);
  // (without `--modes` in the comparison too, the cut modes are named, here beside a side that counted none, Q-791)
  const { modes: _modes, ...plain } = JSON.parse(cut.stdout);
  delete plain.modesCut;
  writeFileSync(join(folder, "plain.jsonl"), JSON.stringify(plain));
  const unasked = run(["compare", join(folder, "plain.jsonl"), join(folder, "cut.jsonl")]);
  assert.equal(unasked.status, 0, unasked.stderr);
  assert.match(unasked.stdout, /^[0-9a-f]{12} \| modes \| none counted \| deadline$/m);
  assert.match(unasked.stdout, /^packages that did not move: 1$/m);

  // (each case's sides, its exit status and the counts it names)
  const CASES: readonly {
    readonly name: string;
    readonly base?: string;
    readonly head: string;
    readonly packages?: string;
    readonly args?: readonly string[];
    readonly status: number;
    readonly counts: Readonly<Record<string, unknown>>;
    readonly lines?: readonly string[];
  }[] = [
    {
      name: "alike, whatever the keys' order",
      head: rowsWith((copy) => {
        const row = copy.get("zq-errors")!;
        for (const [mode, answer] of Object.entries(row.modes))
          row.modes[mode] = {
            ...Object.fromEntries(Object.entries(answer).reverse()),
            answer: answer.answer,
          };
      }),
      status: 0,
      counts: {
        pairs: 16,
        undecided: 0,
        transitions: {
          "plan → plan, alike": 4,
          "errors → errors, alike": 4,
          "refused → refused, alike": 8,
        },
      },
    },
    {
      name: "a changed sentence, an answer refused and a lost check",
      head: rowsWith((copy) => {
        every(copy.get("zq-name")!, (answer) => {
          answer.refusal = {
            ...answer.refusal,
            what: "another sentence",
            sentence: "another sentence",
          };
        });
        copy.get("zq-errors")!.modes = copy.get("zq-name")!.modes;
        every(copy.get("zq-plan")!, (answer) => {
          answer.plan!.checks = answer.plan!.checks.filter((check) => check.field !== "typeCheck");
        });
      }),
      status: 0,
      counts: {
        refusedToRefused: { "the name (name) → another sentence": 4 },
        answeredToRefused: { "another sentence": 4 },
        checks: { "lost | typeCheck": 4 },
      },
    },
    {
      name: "a swap that keeps each sentence's total",
      head: rowsWith((copy) => {
        const [named, operand] = [copy.get("zq-name")!, copy.get("zq-operand")!];
        [named.modes, operand.modes] = [operand.modes, named.modes];
      }),
      status: 0,
      counts: {
        refusedToRefused: {
          "the name (name) → an operand its instruction does not take": 4,
          "an operand its instruction does not take → the name (name)": 4,
        },
      },
    },
    {
      name: "a refusal that becomes a plan",
      head: rowsWith((copy) => {
        copy.get("zq-name")!.modes = copy.get("zq-plan")!.modes;
      }),
      status: 0,
      counts: { refusedToAnswered: { "the name (name) → plan": 4 } },
    },
    {
      name: "a refusal that becomes errors",
      head: rowsWith((copy) => {
        copy.get("zq-operand")!.modes = copy.get("zq-errors")!.modes;
      }),
      status: 0,
      counts: { refusedToAnswered: { "an operand its instruction does not take → errors": 4 } },
    },
    {
      name: "a warning that becomes an error",
      head: rowsWith((copy) =>
        every(copy.get("zq-plan")!, (answer) => {
          answer.diagnostics = [
            { severity: "error", code: "TSV077", ...site("zq-plan", 'askBoolean("q")') },
          ];
          answer.answer = "errors";
          delete answer.plan;
        }),
      ),
      status: 0,
      counts: {
        transitions: {
          "plan → errors": 4,
          "errors → errors, alike": 4,
          "refused → refused, alike": 8,
        },
        sites: { "warning TSV077 → error TSV077": 4 },
        warningToError: 4,
      },
    },
    {
      // (and by function, where a malformed answer names no site: #7095)
      name: "a missing mode and malformed answers",
      head: rowsWith((copy) => {
        delete copy.get("zq-plan")!.modes[owed[1]!];
        delete copy.get("zq-plan")!.modes[owed[2]!]!.plan!.hash;
        copy.get("zq-errors")!.modes[owed[3]!]!.diagnostics = [null];
        // (a value no row's type allows: set as the JSON a reader may meet, by key)
        Reflect.set(copy.get("zq-name")!.modes[owed[0]!]!, "refusal", null);
      }),
      args: ["--function", "zNone"],
      status: 1,
      counts: {
        undecided: 4,
        transitions: {
          "plan → no mode": 1,
          "plan → malformed": 1,
          "plan → plan, alike": 2,
          "errors → errors, alike": 3,
          "errors → malformed": 1,
          "refused → malformed": 1,
          "refused → refused, alike": 7,
        },
      },
      lines: [
        "## by function (--function zNone; rows of sites without a function list, counted before #7095: base 0, head 0; malformed answers, no site counted: base 0, head 3): the modes' answers: sites base | head | packages base | head | function | answer",
      ],
    },
    {
      // (a value of another JSON type in a field a check tests as text or reads as a key, which coerced it before
      // #7095: a check's field of no text, a code in a list, an answer's name in a list)
      name: "fields of another type, malformed",
      head: rowsWith((copy) => {
        Reflect.set(copy.get("zq-plan")!.modes[owed[0]!]!.plan!.checks, 0, {
          field: { toString: null },
        });
        const errors = copy.get("zq-errors")!.modes;
        errors[owed[0]!]!.diagnostics = [
          Object.assign({}, errors[owed[0]!]!.diagnostics![0], { code: ["TSV041"] }),
        ];
        Reflect.set(errors[owed[1]!]!, "answer", ["errors"]);
      }),
      args: ["--function", "zNone"],
      status: 1,
      counts: {
        undecided: 3,
        transitions: {
          "plan → malformed": 1,
          "plan → plan, alike": 3,
          "errors → malformed": 2,
          "errors → errors, alike": 2,
          "refused → refused, alike": 8,
        },
      },
      lines: [
        "## by function (--function zNone; rows of sites without a function list, counted before #7095: base 0, head 0; malformed answers, no site counted: base 0, head 3): the modes' answers: sites base | head | packages base | head | function | answer",
        "     4 |      2 |      1 |      1 | (top level) | error TSV041",
      ],
    },
    {
      name: "a missing row, a row of no package and a row of other input",
      head: rowsWith((copy) => {
        copy.get("zq-plan")!.name = "zq-other";
        copy.get("zq-errors")!.digest = "0";
      }),
      status: 1,
      counts: {
        undecided: 8,
        foreign: { base: 0, head: 1 },
        transitions: {
          "plan → no row": 4,
          "errors → input apart": 4,
          "refused → refused, alike": 8,
        },
      },
    },
    {
      name: "work past the factor, either way",
      head: rowsWith((copy) => {
        const work = copy.get("zq-plan")!.work!;
        work[owed[0]!] = planWork[owed[0]!]! * 3;
        work[owed[1]!] = Math.floor(planWork[owed[1]!]! / 4);
      }),
      status: 0,
      counts: {
        work: {
          factor: 2,
          measured: 16,
          unmeasured: 0,
          // (the larger ratio first)
          beyond: [
            {
              package: planHash,
              mode: owed[1],
              base: planWork[owed[1]!],
              head: Math.floor(planWork[owed[1]!]! / 4),
            },
            {
              package: planHash,
              mode: owed[0],
              base: planWork[owed[0]!],
              head: planWork[owed[0]!]! * 3,
            },
          ],
        },
      },
      lines: [
        `${planHash} | ${owed[0]} | ${planWork[owed[0]!]} → ${planWork[owed[0]!]! * 3} | ×3.00`,
      ],
    },
    {
      // (a factor given, met exactly either way, where 10,000 × 1.14 rounds below 11,400, and passed by one unit)
      name: "work at a decimal factor given, and past it",
      base: rowsWith((copy) => {
        Object.assign(copy.get("zq-plan")!.work!, {
          [owed[0]!]: 10_000,
          [owed[1]!]: 11_400,
          [owed[2]!]: 10_000,
        });
      }),
      head: rowsWith((copy) => {
        Object.assign(copy.get("zq-plan")!.work!, {
          [owed[0]!]: 11_400,
          [owed[1]!]: 10_000,
          [owed[2]!]: 11_401,
        });
      }),
      args: ["--work-factor", "1.14"],
      status: 0,
      counts: {
        work: {
          factor: 1.14,
          measured: 16,
          unmeasured: 0,
          beyond: [{ package: planHash, mode: owed[2], base: 10_000, head: 11_401 }],
        },
      },
    },
    {
      name: "a timeout",
      base: rowsWith((copy) => {
        for (const name of copy.keys()) if (name !== "zq-plan") copy.delete(name);
      }),
      head: join(folder, "cut.jsonl"),
      packages: alone,
      status: 1,
      // (the hanging tree has no work meter: its one answer's work is unmeasured)
      counts: {
        undecided: 3,
        transitions: { "plan → plan, alike": 1, "plan → deadline": 3 },
        work: { factor: 2, measured: 0, unmeasured: 1, beyond: [] },
      },
      lines: [
        `packages per deadline (a package child's CPU time): base 600 s 1; head ${DEADLINE} s 1`,
      ],
    },
  ];
  for (const {
    name,
    base: from = base,
    head,
    packages: of = packages,
    args = [],
    status,
    counts,
    lines = [],
  } of CASES) {
    const result = run(["compare", "--modes", "--packages", of, ...args, from, head]);
    assert.equal(result.status, status, `${name}: ${result.stderr}`);
    const got: Record<string, unknown> = JSON.parse(result.stdout.trim().split("\n").at(-1)!).modes;
    for (const [key, value] of Object.entries(counts))
      assert.deepEqual(got[key], value, `${name}: ${key}`);
    for (const line of lines)
      assert.ok(result.stdout.split("\n").includes(line), `${name}: ${line}`);
    assert.doesNotMatch(result.stdout, /zq-|playerProfile/, name);
  }
  // (a factor of 1 or less lists every change, and work is compared only with the modes)
  for (const args of [
    ["--modes", "--packages", packages, "--work-factor", "1"],
    ["--work-factor", "3"],
  ]) {
    const refused = run(["compare", ...args, base, base]);
    assert.deepEqual([refused.status, refused.stdout], [2, ""], args.join(" "));
    assert.match(refused.stderr, /--work-factor/);
  }
});

test("--gates: each gate the analysis meets in source order, the first held gate marked (#5952), a gate behind it counted with it, and in compare what a lifted refusal uncovers", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (in one package, two gates of the answers and a relayed argument's diagnostic, which the publication lists; in
  // another, a choice that the route refuses first, and behind it, earlier in the source, a check at a
  // parameter without a written type, then a load whose default two calls type, whose refusal ends what the analysis can
  // go on with)
  const SOURCES = {
    "zg-two":
      'playAudio(volume: "loud", file: null)\nlet shape = { name: { type: "text" } }\nlet c = askForm "Q", fields: shape\nfunction f(n: integer) {\n  return n\n}\nfunction g(u) {\n  say f(u)\n}\ng("x")\nexit\n',
    "zg-behind":
      'function f(x) {\n  return x + 1\n}\nsay f(load("d", default: 1))\nlet a = load("k", default: 0)\nfunction g(p) {\n  let b = load("k", default: p)\n}\ng(1)\ng("x")\nlet c = askText(askChoice [1, "a"])\nexit\n',
    // (an add's refusal names its reason, #3706, and an operand's, #5691)
    "zr-copy": 'let ys = []\nlet xs = [2]\nxs = ys\nys.add("a")\nxs.add(3)\nexit\n',
    // (an operand held by a kind outside its domain, the function's own `null` and not its parameter's `true`, beside a
    // proved `default:`)
    "zr-null":
      'function f(v, fallback = true) {\n  if v == 1 {\n    return null\n  }\n  if v == 0 {\n    return fallback\n  }\n  return v\n}\nsay "${toInteger(f(3), default: 10)}"\nexit\n',
    // (a diagnostic taken from a function's transfers that the answer over all calls cannot stand in for: held, beside
    // zg-two's, which it can)
    "zh-held":
      'function wrap(a) {\n  let ys = [a]\n  ys = load("k${a}", default: [])\n  say "${ys.length}"\n}\nwrap(1)\nwrap("x")\nexit\n',
    // (a lifted gate the route meets before a held one: `first` marks the held one, where the route refuses)
    "zf-first":
      'global key = "k"\nfunction f(x) {\n  return x + 1\n}\nsay f(load("d", default: 1))\nlet ok = [1, load(key, default: 2) * 3][0] == 1\nsay ok, instant\nexit\n',
    // (the same within one stage: a lifted argument the publication meets before a held storage key)
    "zs-same":
      'function f(x) {\n  return x + 1\n}\nsay f(load("d", default: 1))\nlet a = load("k", default: 0)\nfunction g(p) {\n  let b = load("k", default: p)\n}\ng(1)\ng("x")\nexit\n',
  };
  const packages = packagesIn(
    join(folder, "packages"),
    Object.fromEntries(
      Object.entries(SOURCES).map(([name, source]) => [name, { "main.tease": source }]),
    ),
  );
  const counted = run(["count", "--gates", "--packages", packages]);
  assert.equal(counted.status, 0, counted.stderr);
  const all = counted.stdout.trim().split("\n");
  const rows = all.filter((line) => !/"name":"z[rhfs]-/.test(line));
  const gates = (name: keyof typeof SOURCES) =>
    JSON.parse(all.find((line) => line.includes(`"name":"${name}"`))!).gates;
  const at = (name: keyof typeof SOURCES, text: string) => {
    const start = SOURCES[name].indexOf(text);
    return { path: "main.tease", start, end: start + text.length };
  };
  const OPERAND = "an operand its instruction does not take";
  // (the held reason names the kinds that hold the site alone, with their items' marks and writers)
  const nullAt = SOURCES["zr-null"].indexOf("null\n");
  const ownNull = `a kind outside its domain: null | called | return@0:${nullAt}-${nullAt + "null".length}`;
  assert.deepEqual(
    gates("zr-null").met.map((gate: { because?: string }) => gate.because),
    [ownNull],
  );
  const PLACE =
    "a check or a diagnostic at a function's parameter or result without a written type";
  const CHOICE = "this ask";
  const FORM = "a form's fields the analysis does not list";
  const fields = at("zg-two", "fields: shape");
  const DERIVED = "a diagnostic that depends on an answer taken from a function's transfers";
  const relayed = SOURCES["zg-two"].indexOf("f(u)") + "f(".length;
  // (a play's volume has a row since #5691: a written text is held by its kind)
  const loud = at("zg-two", '"loud"');
  const LOUD = `a kind outside its domain: string | unmarked | literal@0:${loud.start}-${loud.end}`;
  assert.deepEqual(gates("zg-two"), {
    met: [
      {
        sentence: OPERAND,
        stage: "answers",
        ...loud,
        order: 0,
        first: true,
        lift: "held",
        because: LOUD,
      },
      {
        sentence: FORM,
        stage: "answers",
        ...fields,
        start: fields.start + "fields: ".length,
        order: 1,
        lift: "held",
      },
      {
        sentence: DERIVED,
        stage: "publication",
        path: "main.tease",
        start: relayed,
        end: relayed + 1,
        order: 2,
        // (an error over all calls is each call's: `"x"` into `integer`)
        lift: "checked",
        because: "an error (store) @positionalArgument TSV041",
      },
    ],
    end: null,
  });
  const held = gates("zh-held").met.filter(
    (gate: { sentence: string }) => gate.sentence === DERIVED,
  );
  assert.deepEqual(
    held.map((gate: { lift: string }) => gate.lift),
    ["held"],
  );
  // (each lists the lifted gate first, in source order and in the route's)
  const KEYS = "a storage key whose load's type the analysis did not settle";
  for (const [name, second] of [
    ["zf-first", "a literal cell whose complete type is not established"],
    ["zs-same", KEYS],
  ] as const)
    assert.deepEqual(
      gates(name).met.map(
        (gate: { sentence: string; lift: string; first?: true; order: number }) => [
          gate.sentence,
          gate.lift,
          gate.first === true,
          gate.order,
        ],
      ),
      [
        [PLACE, "unowed", false, 0],
        [second, "held", true, 1],
      ],
      name,
    );
  assert.deepEqual(gates("zg-behind"), {
    met: [
      {
        sentence: PLACE,
        stage: "publication",
        ...at("zg-behind", 'load("d", default: 1)'),
        order: 1,
        // (stored data into a parameter without a written type owes no check there: its use checks it)
        lift: "unowed",
        because: "owes no check, outside data @positionalArgument obligation",
      },
      {
        sentence: KEYS,
        stage: "publication",
        ...at("zg-behind", 'load("k", default: p)'),
        order: 2,
        lift: "held",
      },
      {
        sentence: CHOICE,
        stage: "answers",
        ...at("zg-behind", 'askChoice [1, "a"]'),
        order: 0,
        first: true,
        lift: "held",
      },
    ],
    end: "gate",
    endedIn: "publication",
  });
  // (the first gate is the refusal the route throws, the fixture's one choice, though another gate stands before
  // it in the source)
  const behind = JSON.parse(rows.find((line) => line.includes('"name":"zg-behind"'))!);
  assert.deepEqual([behind.route.outcome, behind.route.what], ["refused", CHOICE]);
  // (zf-first's and zs-same's traces name the lifted gate they went past; the first-refusal counts here are zg-behind's)
  // (and zg-two's first gate alone, its reason given two lines, joined by "; " as #6900 joins them, for the reasons by
  // line)
  const twoLines = JSON.parse(rows.find((line) => line.includes('"zg-two"'))!);
  twoLines.name = "zg-lines";
  twoLines.gates.met = [{ ...twoLines.gates.met[0], because: `${LOUD}; another line` }];
  writeFileSync(
    join(folder, "base.jsonl"),
    [...all.filter((line) => !/"name":"z[fs]-/.test(line)), JSON.stringify(twoLines)].join("\n"),
  );
  // the first-refusal counts miss the gate behind; the gates' counts have it, with its pair
  const summary = run(["summary", join(folder, "base.jsonl")]);
  assert.equal(summary.status, 0, summary.stderr);
  const last = JSON.parse(summary.stdout.trim().split("\n").at(-1)!);
  assert.equal(
    last.stops[
      `${CHOICE} | interactionExpression askChoice in interactionExpression askText.question`
    ],
    1,
  );
  assert.ok(!Object.keys(last.stops).some((key) => key.startsWith(PLACE)));
  assert.equal(last.gates.packages[`${PLACE} (publication)`], 1);
  // (zg-two's and zg-behind's pairs; zh-held adds its own)
  for (const [pair, packages] of Object.entries({
    [`${OPERAND} (answers) → ${FORM} (answers)`]: 1,
    [`${OPERAND} (answers) → ${DERIVED} (publication)`]: 1,
    [`${CHOICE} (answers) → ${PLACE} (publication)`]: 1,
    [`${CHOICE} (answers) → ${KEYS} (publication)`]: 1,
  }))
    assert.equal(last.gates.pairs[pair], packages, pair);
  // (a gate the route met before the first held one is not behind it, in an earlier stage or the same one)
  writeFileSync(
    join(folder, "earlier.jsonl"),
    all.filter((line) => /"name":"z[fs]-/.test(line)).join("\n"),
  );
  const earlier = run(["summary", join(folder, "earlier.jsonl")]);
  assert.equal(earlier.status, 0, earlier.stderr);
  assert.deepEqual(JSON.parse(earlier.stdout.trim().split("\n").at(-1)!).gates.pairs, {});
  const RECEIVER =
    "an add to a list or set other than one started empty and changed only by its own adds";
  const reason = "started filled | assigned + stored | element settled | no collection";
  const hash = createHash("sha256").update("zr-copy").digest("hex").slice(0, 12);
  assert.deepEqual(last.reasons[`${RECEIVER} (publication) | held | ${reason}`], {
    sites: 1,
    packages: [hash],
    first: [hash],
  });
  const two = createHash("sha256").update("zg-two").digest("hex").slice(0, 12);
  assert.deepEqual(last.reasons[`${OPERAND} (answers) | held | ${LOUD}`], {
    sites: 1,
    packages: [two],
    first: [two],
  });
  // (per package by its hash, its held gates in their order, a gate that names no reason too, #6909)
  const behindHash = createHash("sha256").update("zg-behind").digest("hex").slice(0, 12);
  assert.deepEqual(last.perPackage[behindHash], {
    route: "refused",
    screen: [],
    end: "gate",
    held: [`${KEYS} (publication) | (none)`, `${CHOICE} (answers) | (none)`],
  });
  // (held apart from lifted, within one sentence)
  const derived = Object.keys(last.reasons).filter((key) =>
    key.startsWith(`${DERIVED} (publication) | `),
  );
  assert.deepEqual([...new Set(derived.map((key) => key.split(" | ")[1]))].sort(), [
    "checked",
    "held",
  ]);
  // by line: a reason of two lines counts at each line, a line two reasons share once in each (whole, apart, above)
  const linesHash = createHash("sha256").update("zg-lines").digest("hex").slice(0, 12);
  const both = [two, linesHash].sort();
  assert.deepEqual(last.reasonLines[`${OPERAND} (answers) | held | ${LOUD}`], {
    sites: 2,
    packages: both,
    first: both,
  });
  assert.deepEqual(last.reasonLines[`${OPERAND} (answers) | held | another line`], {
    sites: 1,
    packages: [linesHash],
    first: [linesHash],
  });
  assert.match(summary.stdout, /^## the gates' reasons by line: /m);
  // `compare`: the head lifts the choice, and its first refusal is the gate behind; undecided, a head that meets
  // the base's first sentence at another site (a construct lists its first refused part alone); not compared, a cut
  // list, which leaves the package neither moved nor alike (Q-791); and
  // zh-held's first gate lifted at its own site, so no longer held there (#5952)
  const copy = JSON.stringify({
    ...JSON.parse(rows.find((line) => line.includes('"zg-two"'))!),
    name: "zg-copy",
  });
  const heldRow = all.find((line) => line.includes('"name":"zh-held"'))!;
  writeFileSync(join(folder, "base.jsonl"), [...rows, copy, heldRow].join("\n"));
  const head = [...rows, copy, heldRow].map((line) => {
    const row = JSON.parse(line);
    if (row.name === "zh-held") {
      for (const gate of row.gates.met)
        if (gate.sentence === DERIVED) {
          gate.lift = "checked";
          delete gate.first;
        }
      return JSON.stringify(row);
    }
    const [first] = row.gates.met;
    row.gates =
      row.name === "zg-behind"
        ? { met: [{ ...first, first: true, lift: "held" }], end: null }
        : row.name === "zg-two"
          ? { met: [{ ...first, start: 0, end: 1, first: true }], end: null }
          : { met: [], end: "deadline" };
    return JSON.stringify(row);
  });
  writeFileSync(join(folder, "head.jsonl"), head.join("\n"));
  const compared = run(["compare", join(folder, "base.jsonl"), join(folder, "head.jsonl")]);
  assert.equal(compared.status, 0, compared.stderr);
  const lines = compared.stdout.split("\n");
  assert.ok(
    lines.some((line) =>
      /^### uncovered at the head: of the 2 packages .*; undecided: 1:/.test(line),
    ),
    compared.stdout,
  );
  const cutHash = createHash("sha256").update("zg-copy").digest("hex").slice(0, 12);
  assert.ok(lines.includes(`${cutHash} | gates | answered | deadline`), compared.stdout);
  assert.equal(lines.filter((line) => line.startsWith(`${cutHash} | `)).length, 1, compared.stdout);
  assert.ok(lines.includes("packages that did not move: 0"), compared.stdout);
  assert.ok(lines.includes(`     1 | ${PLACE} (publication)`), compared.stdout);
  assert.ok(lines.includes(`     1 | ${DERIVED} (publication) | held → checked`), compared.stdout);
  // (each package that moved by its hash, with the held gates that left: one alone)
  const moved = createHash("sha256").update("zh-held").digest("hex").slice(0, 12);
  const left = lines.filter((line) => line.startsWith(`${moved} | held gates | `));
  assert.equal(left.length, 1, compared.stdout);
  assert.ok(left[0]!.endsWith(`| 1 → 0 | - gate ${DERIVED} (publication) ×1`), left[0]);
  const alike = run(["compare", join(folder, "base.jsonl"), join(folder, "base.jsonl")]);
  assert.match(alike.stdout, /\n## packages that moved: .*\npackages that did not move: \d+\n/);
  assert.doesNotMatch(summary.stdout + compared.stdout, /z[fghrs]-/);
  // a self-comparison moves nothing, where two gates of one sentence share a site lifted apart (a site's diagnostics);
  // of a site's gates that do not cancel, a rest that pairs one way moves, any other is ambiguous
  const twin = (name: string, lifts: string[]) => {
    const row = { ...JSON.parse(copy), name };
    const derived = row.gates.met.find((gate: { sentence: string }) => gate.sentence === DERIVED);
    row.gates.met = [
      ...row.gates.met.filter((gate: { sentence: string }) => gate !== derived),
      ...lifts.map((lift, at) => ({ ...derived, lift, order: derived.order + at })),
    ];
    return JSON.stringify(row);
  };
  const comparing = (base: string[], head: string[]) => {
    writeFileSync(join(folder, "x-base.jsonl"), base.join("\n"));
    writeFileSync(join(folder, "x-head.jsonl"), head.join("\n"));
    const result = run(["compare", join(folder, "x-base.jsonl"), join(folder, "x-head.jsonl")]);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const UNCOVERED = /^### uncovered at the head: of the (\d+) .*; undecided: (\d+):/m;
  const MOVES = /^### sites both sides list .*; ambiguous sites' gates: (\d+)$/m;
  const own = [...rows, heldRow, twin("zc-twin", ["checked", "held"])];
  const self = comparing(own, own);
  assert.deepEqual(self.match(UNCOVERED)!.slice(1), ["0", "0"], self);
  // (every gate with both sides' counts, where no count differs)
  const everyGate = self
    .slice(self.indexOf("\n### every gate, both sides: ") + 1)
    .split("\n\n")[0]!
    .split("\n");
  const operand = everyGate.find((line) => line.endsWith(` | ${OPERAND} (answers)`));
  assert.ok(operand !== undefined, self);
  const [packagesBase, packagesHead, sitesBase, sitesHead] = operand.split(" | ").map(Number);
  assert.ok(packagesBase! > 0 && packagesBase === packagesHead && sitesBase === sitesHead, operand);
  assert.match(self, /^### per gate: .*\n\n/m);
  assert.deepEqual(self.match(MOVES)!.slice(1), ["0"], self);
  assert.equal(self.slice(self.match(MOVES)!.index).trim().split("\n").length, 1, self);
  const apart = comparing(
    [twin("zc-one", ["held", "checked"]), twin("zc-two", ["held", "unowed"])],
    [twin("zc-one", ["checked", "checked"]), twin("zc-two", ["checked", "named"])],
  );
  assert.deepEqual(apart.match(MOVES)!.slice(1), ["2"], apart);
  assert.deepEqual(apart.slice(apart.match(MOVES)!.index).trim().split("\n").slice(1), [
    `     1 | ${DERIVED} (publication) | held → checked`,
  ]);
  // rows counted before #5952, whose gates lack `lift` or `order` or mark `first` on a gate not held (when it meant
  // the first listed), are refused by name before anything prints, in either report: round 2's two inputs, a compare
  // whose base mixes such a row with marked ones, and a summary of a row whose `first` is a lifted gate
  const unmarked = (line: string, ...marks: ("lift" | "order")[]) => {
    const row = JSON.parse(line);
    for (const gate of row.gates.met) for (const mark of marks) delete gate[mark];
    return JSON.stringify(row);
  };
  const zf = JSON.parse(all.find((line) => line.includes('"name":"zf-first"'))!);
  delete zf.gates.met[1].first;
  // (a counted row that holds a gate and has its sole `first` taken off)
  const firstless = JSON.stringify(zf);
  zf.gates.met[0].first = true;
  // (a `first` on a held gate the route met after another held one)
  const later = JSON.parse(rows.find((line) => line.includes('"name":"zg-behind"'))!);
  for (const gate of later.gates.met) gate.first = gate.sentence === KEYS || undefined;
  for (const [name, args, lacking] of [
    [
      "mixed",
      [
        [heldRow, unmarked(copy, "lift", "order")],
        [head.at(-1)!, copy],
      ],
      // (its `first` carries no `lift`, so is not known held)
      "lift 1, order 1, first 1",
    ],
    ["lifted first", [[unmarked(JSON.stringify(zf), "order")]], "order 1, first 1"],
    ["no first", [[firstless]], "first 1"],
    ["later first", [[JSON.stringify(later)]], "first 1"],
  ] as const) {
    const files = args.map((lines, at) => {
      const path = join(folder, `old-${at}.jsonl`);
      writeFileSync(path, lines.join("\n"));
      return path;
    });
    const result = run([files.length === 1 ? "summary" : "compare", ...files]);
    assert.deepEqual([result.status, result.stdout], [2, ""], name);
    assert.match(
      result.stderr,
      new RegExp(
        `^refusal-count: rows of .*old-0\\.jsonl lack the gates' marks \\(#5952\\), rows per mark: ${lacking}; count their commit again`,
        "m",
      ),
      name,
    );
  }
});

test("--gates: a literal cell's refusal is listed at its own stage, the route's last (#4461)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const source =
    'global key = "k"\nlet ok = [1, load(key, default: 2) * 3][0] == 1\nsay ok, instant\nexit\n';
  const packages = packagesIn(join(folder, "packages"), { "zl-cell": { "main.tease": source } });
  const counted = run(["count", "--gates", "--packages", packages]);
  assert.equal(counted.status, 0, counted.stderr);
  const cell = "load(key, default: 2) * 3";
  const start = source.indexOf(cell);
  assert.deepEqual(JSON.parse(counted.stdout.trim()).gates, {
    met: [
      {
        sentence: "a literal cell whose complete type is not established",
        stage: "literal cells",
        path: "main.tease",
        start,
        end: start + cell.length,
        order: 0,
        first: true,
        lift: "held",
      },
    ],
    end: null,
  });
});

test("a folder of links to packages, or a cases file of them, counts as the packages' folders do, with --modes; a link to no folder, a link in a package, no package or a malformed case is refused without a name (#4963)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (names no message may hold without --names, and a package of no file, which a folder can hold)
  const sources = { "zq-clean": PACKAGES.clean!, "zq-empty": {}, "zq-part": PACKAGES.part! };
  const packages = packagesIn(join(folder, "packages"), sources);
  mkdirSync(join(packages, "zq-empty"));
  const links = join(folder, "links");
  mkdirSync(links);
  for (const name of Object.keys(sources)) symlinkSync(join(packages, name), join(links, name));
  // (the cases in another order, and a case's files too, than a folder's sorted names)
  const cases = join(folder, "cases.json");
  const caseList = Object.entries(sources)
    .reverse()
    .map(([name, files]) => ({
      name,
      files: Object.entries(files)
        .reverse()
        .map(([path, source]) => ({ path, source })),
    }));
  writeFileSync(cases, JSON.stringify(caseList));
  const counted = run(["count", "--modes", "--packages", packages]);
  assert.equal(counted.status, 0, counted.stderr);
  assert.equal(counted.stdout.trim().split("\n").length, 3);
  const rows = join(folder, "rows.jsonl");
  writeFileSync(rows, counted.stdout);
  for (const given of [
    ["--packages", links],
    ["--cases", cases],
  ]) {
    const again = run(["count", "--modes", ...given]);
    assert.equal(again.status, 0, `${given[0]}: ${again.stderr}`);
    assert.equal(again.stdout, counted.stdout, given[0]);
    const compared = run(["compare", "--modes", ...given, rows, rows]);
    assert.equal(compared.status, 0, `${given[0]}: ${compared.stdout}${compared.stderr}`);
  }

  // (the packages with a text that matches, in each form of the input, divided into shards after that)
  const [partRow] = counted.stdout.split("\n").filter((line) => line.includes('"zq-part"'));
  const matching = ["--matching", "^switch "];
  const partRows = join(folder, "part.jsonl");
  for (const given of [
    ["--packages", packages],
    ["--cases", cases],
  ]) {
    const some = run(["count", "--modes", ...given, ...matching, "--shard", "0/2"]);
    assert.deepEqual(
      JSON.parse(some.stdout),
      { ...JSON.parse(partRow!), matching: matching[1] },
      `${given[0]}: ${some.stderr}`,
    );
    writeFileSync(partRows, some.stdout);
  }
  const matched = ["compare", "--modes", "--packages", packages, partRows, partRows];
  const parted = run(matched);
  assert.equal(parted.status, 0, parted.stdout + parted.stderr);
  assert.match(
    parted.stdout,
    /^packages: base 1, head 1; [^\n]*\nonly the packages with a text that matches \^switch \n/,
  );
  assert.match(run(["summary", partRows]).stdout, /^packages per --matching: \^switch  1$/m);
  const mixed = run(["compare", rows, partRows]);
  assert.equal(mixed.status, 2, mixed.stdout);
  assert.match(
    mixed.stderr,
    /several parts \(every package 3, \^switch  1\): count both sides alike/,
  );

  /** A folder of packages, `sources`', with `change` made to it, or a cases file of `text`. */
  let made = 0;
  const folderWith = (change: (at: string) => void) => {
    made += 1;
    const at = packagesIn(join(folder, `case-${made}`), sources);
    change(at);
    return ["--packages", at];
  };
  const casesOf = (text: string) => {
    made += 1;
    writeFileSync(join(folder, `case-${made}.json`), text);
    return ["--cases", join(folder, `case-${made}.json`)];
  };
  const one = (name: string, files: unknown) => ({ name, files });
  const file = { path: "main.tease", source: "exit\n" };
  const inner = (at: string, link: string) =>
    symlinkSync(join(at, "zq-clean", "main.tease"), join(at, "zq-part", link));
  // (each refusal in `count`; one of each input form in `compare --modes` too, which refuses through the same reader)
  for (const [given, message, compared = false] of [
    [
      folderWith((at) => symlinkSync(join(at, "gone"), join(at, "zq-broken"))),
      /is a symbolic link to nothing: a package is a folder or a link to one$/m,
      true,
    ],
    [
      folderWith((at) => symlinkSync(join(at, "zq-clean", "main.tease"), join(at, "zq-file"))),
      /is a symbolic link to no folder/,
    ],
    [
      folderWith((at) => {
        for (const name of Object.keys(sources))
          rmSync(join(at, name), { recursive: true, force: true });
      }),
      /holds no package$/m,
    ],
    [casesOf("[]"), /: it holds no case$/m],
    [casesOf('{"name":"zq-a"}'), /: a case file is a JSON array of cases\.$/m],
    [casesOf("[{"), /^refusal-count: cannot read .* as JSON \(SyntaxError\)$/m, true],
    [
      casesOf(JSON.stringify([one("zq-a", [file]), one("zq-a", [file])])),
      /: case 1 has a name an earlier case has$/m,
    ],
    [casesOf(JSON.stringify([one("zq-a", [file, file])])), /: case 0 has a path twice$/m],
    [
      casesOf(JSON.stringify([one("zq-a", "main.tease")])),
      /: case 0 has not exactly one of a source and files of \{ path, source \}\.$/m,
    ],
    [casesOf(JSON.stringify([{ files: [file] }])), /: case 0 has no name\.$/m],
    [
      ["--packages", packages, "--matching", "no such text"],
      /^refusal-count: none of the 3 packages matches \/no such text\/m$/m,
    ],
    [["--packages", packages, "--matching", "("], /: --matching takes a regular expression, /],
    [["--hash-nmaes", ...casesOf("[]")], /^refusal-count: count does not take --hash-nmaes$/m],
  ] as const) {
    for (const mode of compared ? [["count"], ["compare", "--modes"]] : [["count"]]) {
      const at = `${mode[0]} ${given.join(" ")}`;
      const refused = run([...mode, ...given, ...(mode[0] === "compare" ? [rows, rows] : [])]);
      assert.equal(refused.status, 2, `${at}: ${refused.stderr}`);
      assert.match(refused.stderr, message, at);
      assert.doesNotMatch(refused.stderr, /zq-/, at);
      assert.equal(refused.stdout, "", at);
    }
  }
  // (a link inside a package stops the count at that package, the row before it printed)
  const stopped = run(["count", ...folderWith((at) => inner(at, "zq-linked.tease"))]);
  assert.equal(stopped.status, 2, stopped.stderr);
  assert.match(
    stopped.stderr,
    /^refusal-count: a package \(--names names it\) of .* holds a symbolic link: link the package's folder/m,
  );
  assert.doesNotMatch(stopped.stderr, /zq-/);
  assert.match(stopped.stdout, /^\{"name":"zq-clean",[^\n]*\n$/);
  // (with --names, the link and its package by name)
  const named = run(["count", "--names", ...folderWith((at) => inner(at, "x.tease"))]);
  assert.match(named.stderr, /^refusal-count: "zq-part" of .* holds a symbolic link, x\.tease: /m);
});

test("a warning where the route plans past a gate is counted by code, kind and gate, in each row, the summary and compare (#5691)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (a case of text on a whole number: the route plans past "this case" with TSV078; a package with no such gate)
  const packages = packagesIn(join(folder, "packages"), {
    "zw-case": {
      "main.tease":
        'let v = toInteger("2", default: 0)\nswitch v {\n  case "a" { say "t" }\n  default { say "o" }\n}\nexit\n',
    },
    "zw-clean": { "main.tease": 'say "hi"\nexit\n' },
  });
  const counted = run(["count", "--packages", packages]);
  assert.equal(counted.status, 0, counted.stderr);
  const KEY = "TSV078 | checker lacks a rule | this case";
  // (one row per line, each with `name` and `route`: the tool's header)
  const rows: {
    name: string;
    route: Record<string, unknown>;
    warnings?: Record<string, number>;
  }[] = counted.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    rows.map(({ name, route }) => [name, route]),
    [
      ["zw-case", { outcome: "plan", runChecks: { [KEY]: 1 } }],
      ["zw-clean", { outcome: "plan" }],
    ],
  );
  const head = join(folder, "head.jsonl");
  const base = join(folder, "base.jsonl");
  writeFileSync(head, counted.stdout);
  writeFileSync(
    base,
    rows
      .map(({ route: { runChecks: _, ...route }, ...row }) =>
        JSON.stringify({ ...row, route, warnings: {} }),
      )
      .join("\n"),
  );
  const summarized = run(["summary", head]);
  assert.equal(summarized.status, 0, summarized.stderr);
  assert.match(summarized.stdout, /plans past a gate, .*: checker lacks a rule 1; /);
  assert.match(
    summarized.stdout,
    new RegExp(`\\n {5}1 \\| {6}1 \\| ${KEY.replaceAll("|", "\\|")}\\n`),
  );
  const compared = run(["compare", base, head]);
  assert.equal(compared.status, 0, compared.stderr);
  assert.match(compared.stdout, /\(by kind: checker lacks a rule 0 → 1\)/);
  assert.match(
    compared.stdout,
    new RegExp(`\\n {5}0 \\| {6}1 \\| ${KEY.replaceAll("|", "\\|")}\\n`),
  );
  // each package that moved names the warnings it gained, by code and sentence; the other is counted
  const warnings = Object.entries(rows[0]!.warnings!);
  assert.deepEqual(
    warnings.map(([warning, n]) => [warning.slice(0, 7), n]),
    [
      ["TSV065 ", 1],
      ["TSV078 ", 1],
    ],
  );
  const hash = createHash("sha256").update("zw-case").digest("hex").slice(0, 12);
  const lines = compared.stdout.split("\n");
  assert.ok(
    lines.includes(
      `${hash} | route, warnings | plan → plan | - | ${warnings.map(([warning]) => `+ warning ${warning} ×1`).join("; ")}`,
    ),
    compared.stdout,
  );
  assert.ok(lines.includes("packages that did not move: 1"), compared.stdout);
  // a side counted before rows held warnings is read, and named as not compared in them
  const earlier = join(folder, "earlier.jsonl");
  writeFileSync(earlier, rows.map(({ warnings: _, ...row }) => JSON.stringify(row)).join("\n"));
  const old = run(["compare", earlier, head]);
  assert.equal(old.status, 0, old.stderr);
  assert.match(old.stdout, /\n## packages that moved: .*\(warnings not compared in 2 packages, /);
  assert.match(old.stdout, /\npackages that did not move: 2\n/);
  assert.match(
    old.stdout,
    /\nNO WARNINGS WERE COMPARED: .*\n.*: base 0 \(0 warnings\), head 0 \(0 warnings\)\npackages whose row lacks its warnings on a side, not compared: 2 /,
  );
});

test("compare counts warnings by kind over the packages both sides compiled, and says when it compared none (#7991)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  type Warnings = Readonly<Record<string, number>>;
  const write = (name: string, packages: Readonly<Record<string, Warnings | null>>) => {
    const file = join(folder, name);
    // (a package with no warnings held is a refused one)
    const rows = Object.entries(packages).map(([name, warnings]) =>
      JSON.stringify({
        name,
        screen: {},
        ...(warnings === null
          ? { route: { outcome: "refused", what: "x", form: "y", stage: "syntax" } }
          : { route: { outcome: "plan" }, warnings }),
      }),
    );
    writeFileSync(file, rows.join("\n"));
    return file;
  };
  const section = (base: string, head: string) => {
    const compared = run(["compare", base, head]);
    assert.equal(compared.status, 0, compared.stderr);
    return compared.stdout.split("\n\n").find((part) => part.startsWith("## warnings by kind"));
  };
  const TITLE =
    "## warnings by kind: sites base | head | packages base | head | code and first sentence";
  // (`D.` keeps its sites and moves to more packages, so it is no kind with the same counts)
  const base = write("base.jsonl", {
    one: { "TSV041 A.": 3, "TSV043 B.": 1, "TSV078 D.": 2 },
    two: { "TSV041 A.": 1 },
    lifted: null,
    lost: { "TSV043 B.": 2 },
  });
  const head = write("head.jsonl", {
    one: { "TSV041 A.": 1, "TSV043 B.": 1, "TSV078 D.": 1 },
    two: { "TSV078 C.": 1, "TSV078 D.": 1 },
    lifted: { "TSV041 A.": 5 },
    lost: null,
  });
  assert.equal(
    section(base, head),
    [
      TITLE,
      "packages compiled on both sides: 2 of 4; their warnings: base 7, head 5",
      "     4 |      1 |      2 |      1 | TSV041 A.",
      "     0 |      1 |      0 |      1 | TSV078 C.",
      "     2 |      2 |      1 |      2 | TSV078 D.",
      "kinds with the same counts on both sides: 1",
      "packages compiled on one side alone, not compared: base 1 (2 warnings), head 1 (5 warnings)",
    ].join("\n"),
  );
  const refused = write("refused.jsonl", { one: null, two: null, lifted: null, lost: null });
  assert.equal(
    section(refused, head),
    [
      TITLE,
      "NO WARNINGS WERE COMPARED: none of the 4 packages compiled on both sides with its warnings counted",
      "packages compiled on one side alone, not compared: base 0 (0 warnings), head 3 (10 warnings)",
    ].join("\n"),
  );
  assert.match(
    run(["summary", head]).stdout,
    /\n## warnings by kind, 10 in the 3 of 4 packages with their warnings counted: .*\n {5}6 \| {6}2 \| TSV041 A\.\n/,
  );
});

test("--function: each mode's answers and each gate by the function their site stands in, named where --function takes it, in summary and compare (#7095)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (an error in a helper, in another function and at the top level; a choice refused in a helper, a gate there; a
  // function nested in a helper, which the language refuses there, its error the inner function's)
  const SOURCES = {
    "zf-errors":
      'global function helperOne(x) {\n  let n: integer = "x"\n  return x\n}\nfunction zOther(y) {\n  let m: integer = "y"\n  return y\n}\nlet t: integer = "z"\nsay helperOne(1)\nsay zOther(2)\nexit\n',
    "zf-choice":
      'global function helperTwo(x) {\n  let c = askText(askChoice [1, "a"])\n  return c\n}\nsay helperTwo(1)\nexit\n',
    "zf-nested":
      "global function helperThree(x) {\n  function zInner(y) {\n    return y\n  }\n  return x\n}\nsay helperThree(1)\nexit\n",
  };
  const packages = packagesIn(
    join(folder, "packages"),
    Object.fromEntries(
      Object.entries(SOURCES).map(([name, source]) => [name, { "main.tease": source }]),
    ),
  );
  const counted = run(["count", "--modes", "--gates", "--packages", packages]);
  assert.equal(counted.status, 0, counted.stderr);
  const lines = counted.stdout.trim().split("\n");
  const errors = JSON.parse(lines.find((line) => line.includes('"name":"zf-errors"'))!);
  const text = SOURCES["zf-errors"];
  assert.deepEqual(errors.functions, [
    { name: "helperOne", path: "main.tease", start: 0, end: text.indexOf("\nfunction zOther") },
    {
      name: "zOther",
      path: "main.tease",
      start: text.indexOf("function zOther"),
      end: text.indexOf("\nlet t"),
    },
  ]);
  const rows = join(folder, "rows.jsonl");
  writeFileSync(rows, counted.stdout);
  const summary = run(["summary", "--function", "helper*", rows]);
  assert.equal(summary.status, 0, summary.stderr);
  const { byFunction } = JSON.parse(summary.stdout.trim().split("\n").at(-1)!);
  const pairs = { sites: 4, pairs: 4, packages: 1 };
  for (const key of [
    "helperOne | error TSV041",
    "another function | error TSV041",
    "(top level) | error TSV041",
    "helperTwo | refused: this ask",
    "another function | error TSV016",
  ])
    assert.deepEqual(byFunction.modes[key], pairs, key);
  assert.deepEqual(byFunction.gates["helperTwo | this ask (answers) | held"], {
    sites: 1,
    packages: 1,
  });
  assert.equal(byFunction.without, 0);
  // (a function --function does not take is named with --names alone)
  assert.doesNotMatch(summary.stdout, /zOther|zInner|zf-/);
  const named = run(["summary", "--names", "--function", "helperOne,helperTwo", rows]);
  assert.match(named.stdout, /^ +4 \| +4 \| +1 \| zOther \| error TSV041$/m);
  // compare: each side's sites in its own functions; a head row of sites without the list (counted before #7095) is
  // counted, one whose modes and gates hold none too
  const head = join(folder, "head.jsonl");
  writeFileSync(
    head,
    lines
      .map((line) => {
        const row = JSON.parse(line);
        if (row.name === "zf-errors" || row.name === "zf-nested") delete row.functions;
        if (row.name === "zf-nested")
          Object.assign(row, { modes: {}, gates: { met: [], end: null } });
        return JSON.stringify(row);
      })
      .join("\n"),
  );
  const compared = run(["compare", "--function", "helper*", rows, head]);
  assert.equal(compared.status, 0, compared.stderr);
  assert.match(
    compared.stdout,
    /^## by function \(--function helper\*; .*: base 0, head 2; malformed answers, no site counted: base 0, head 0\)/m,
  );
  for (const line of [
    "     4 |      0 |      1 |      0 | helperOne | error TSV041",
    "     0 |     12 |      0 |      1 | (no function list) | error TSV041",
    "     4 |      4 |      1 |      1 | helperTwo | refused: this ask",
  ])
    assert.ok(compared.stdout.split("\n").includes(line), `${line}\n${compared.stdout}`);
  for (const mode of ["summary", "compare"]) {
    const refused = run([mode, "--function", ",", rows, ...(mode === "compare" ? [rows] : [])]);
    assert.deepEqual([refused.status, refused.stdout], [2, ""], mode);
    assert.match(refused.stderr, /--function takes NAMES/);
  }
});

test("--uses: each gate's use, function, declarations and parameter, the node at a span its wrapper shares the value's, in summary and compare (#7739)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (a written union read as an argument, whose `positionalArgument` has its span; an add alone as a statement, whose
  // `expressionStatement` has the call's; `x` read as a button's label and in a form's argument, a part of the
  // parser's tree without a `kind`)
  const source =
    'function f(x) {\n  say "${x}"\n  showButton x\n  let b = askForm "q", fields: x\n  x = 1\n  return x\n}\nfunction g(y: number | string): number | string {\n  return y\n}\nlet v: number | string = 1\nf(v)\nlet w = g(v)\nlet ys: list = [1]\nys.add("a")\nlet xs = [1]\nxs.zMethod(zArgument: v)\nexit\n';
  const packages = packagesIn(join(folder, "packages"), { "zu-uses": { "main.tease": source } });
  assert.deepEqual(run(["count", "--uses", "--packages", packages]).status, 2);
  const counted = run(["count", "--gates", "--uses", "--packages", packages]);
  assert.equal(counted.status, 0, counted.stderr);
  const met: { start: number; use: unknown }[] = JSON.parse(counted.stdout.trim()).gates.met;
  const at = (text: string, from = 0) =>
    met.find((gate) => gate.start === source.indexOf(text, from))?.use;
  const union = [{ kind: "let", type: "number | string" }];
  assert.deepEqual(at("v)\nlet w"), {
    node: "identifier",
    at: "author function f argument #1",
    function: null,
    declared: union,
    parameter: {
      type: null,
      uses: [
        "${…}",
        "showButtonStatement .label",
        "interactionExpression .formArguments.value",
        "assignment target =",
        "return value (untyped result)",
      ],
    },
  });
  assert.deepEqual(at("g(v)\nlet"), {
    node: "callExpression",
    at: "let initializer (no type)",
    function: null,
    declared: [{ kind: "result", type: "number | string" }],
  });
  assert.deepEqual(at('ys.add("a")'), {
    node: "callExpression",
    at: "expressionStatement .expression",
    function: null,
  });
  assert.deepEqual(at("y\n}"), {
    node: "identifier",
    at: "return value (typed result)",
    function: "g",
    declared: [{ kind: "parameter", type: "number | string" }],
  });
  const rows = join(folder, "rows.jsonl");
  writeFileSync(rows, counted.stdout);
  const key = (name: string) =>
    `this read of a written union (answers) | held | in (top level) | author function ${name} argument #1 | declared let number|string | parameter untyped`;
  const summary = run(["summary", "--function", "f", rows]);
  assert.equal(summary.status, 0, summary.stderr);
  assert.deepEqual(JSON.parse(summary.stdout.trim().split("\n").at(-1)!).uses.keys[key("f")], {
    sites: 1,
    packages: 1,
  });
  const unnamed = run(["summary", rows]).stdout;
  assert.ok(unnamed.split("\n").includes(`     1 |      1 | ${key("another function")}`));
  // (a method's and its named argument's names are the package's)
  assert.match(unnamed, /\| \.\(name\) argument \(name\): \|/);
  assert.doesNotMatch(unnamed, /zMethod|zArgument/);
  // compare: a base counted without --uses has its gates counted without one
  const base = join(folder, "base.jsonl");
  const row = JSON.parse(counted.stdout);
  for (const gate of row.gates.met) delete gate.use;
  writeFileSync(base, JSON.stringify(row));
  const compared = run(["compare", base, rows]);
  assert.equal(compared.status, 0, compared.stderr);
  assert.ok(
    compared.stdout.includes(
      `gates without one: base ${met.length}, head 0; keys alike on both sides: 0)`,
    ),
  );
  assert.ok(
    compared.stdout
      .split("\n")
      .includes(`     0 |      1 |      0 |      1 | ${key("another function")}`),
  );
});

test("a comparison in which no package was analysed on either side says so and exits 1, one with some counts them; a case's host values, its own or a domain file's, are given to its compile (#7593)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const write = (name: string, text: string) => {
    writeFileSync(join(folder, name), text);
    return join(folder, name);
  };
  const reading = (name: string, more: { globals?: string[]; inputs?: unknown[] } = {}) => ({
    name,
    source: `let n: integer = ${name}\nsay n\nexit\n`,
    ...more,
  });
  const domain = write("domain.json", JSON.stringify([{ globals: { fed: 1 } }]));
  const cases = write(
    "cases.json",
    JSON.stringify([
      reading("fed"),
      reading("listed", { globals: ["listed"] }),
      reading("own", { inputs: [{ globals: { own: 1 } }] }),
      { name: "called", source: "say pick(2)\nexit\n", hostFunctions: { pick: "argument" } },
      reading("undeclared", { globals: ["fed"] }),
    ]),
  );
  const count = (...args: readonly string[]) => {
    const counted = run(["count", "--cases", cases, ...args]);
    assert.equal(counted.status, 0, counted.stderr);
    return counted.stdout;
  };
  const outcomes = (rows: string) =>
    Object.fromEntries(
      rows
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .map(({ name, reached, route }) => [name, reached ?? route.outcome]),
    );
  const fed = count("--domain", domain, "--modes");
  const plans = { called: "plan", listed: "plan", own: "plan" };
  assert.deepEqual(outcomes(fed), { ...plans, fed: "plan", undeclared: false });
  const unfed = count();
  assert.deepEqual(outcomes(unfed), { ...plans, fed: false, undeclared: false });
  const [fedRows, unfedRows] = [write("fed.jsonl", fed), write("unfed.jsonl", unfed)];
  const some = run(["compare", unfedRows, unfedRows]);
  assert.equal(some.status, 0, some.stderr);
  assert.match(some.stdout, /^packages analysed on neither side, so not compared: 2 of 5$/m);
  // (a pair of modes needs the packages' own options: the domain file the count had)
  const modes = run(["compare", "--modes", "--cases", cases, "--domain", domain, fedRows, fedRows]);
  assert.equal(modes.status, 0, modes.stdout + modes.stderr);
  const { modes: counts } = JSON.parse(modes.stdout.trim().split("\n").at(-1)!);
  assert.deepEqual(
    [counts.transitions, counts.work.measured, counts.unreached],
    [{ "plan → plan, alike": 16, "errors → errors, analysed on neither side": 4 }, 16, 4],
  );
  const stopped = (rows: string, names: readonly string[]) =>
    rows
      .trim()
      .split("\n")
      .filter((line) => names.includes(JSON.parse(line).name))
      .join("\n");
  // (stopped before the analysis, or a child that ended before it gave a row)
  const none = write(
    "none.jsonl",
    `${stopped(unfed, ["fed", "undeclared"])}\n{"name":"gone","route":{"outcome":"exit 3"}}\n`,
  );
  const nothing = run(["compare", none, none]);
  assert.equal(nothing.status, 1, nothing.stdout);
  assert.match(nothing.stdout, /^NOTHING WAS COMPARED: none of the 3 packages was analysed/m);
});

test("count --hash-names: a row holds no name or text of its package in any field, and summary and compare read it as they read a plain one (#7593)", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "refusal-count-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  // (each name and text of the packages' own holds `zq`: a folder, a file, a function, a parameter, a member, a variable
  // and a form's field; one meets gates in a function, one plans with a check)
  const packages = packagesIn(join(folder, "packages"), {
    "zq-gates": {
      "main.tease":
        'function zqAdds(zqValue) {\n  let zqList = []\n  zqList.add(zqValue)\n  say zqValue.zqMember.zqDeep\n  return zqList\n}\nlet a = zqAdds("a")\nlet b = zqAdds(zqValue: 1)\nexit\n',
      "scenes/zq-scene.tease": 'let zqForm = askForm "q", fields: { zqField: { zq: 1 } }\nexit\n',
    },
    // (a quote in a comment of a warned operand, before a period: the message quotes it)
    "zq-comment": {
      "main.tease":
        'function zqF(x) {\n  say (x /* \' zqSecret. */ + 1).zqField\n  return x\n}\nlet a = zqF(1)\nlet b = zqF("test")\nexit\n',
    },
    "zq-plan": {
      "main.tease":
        'let zqForm = askForm "q", fields: {zqField: askText "x"}\nsay zqForm.zqField\nexit\n',
    },
  });
  const count = (...args: readonly string[]) => {
    const counted = run(["count", "--modes", "--gates", "--uses", "--packages", packages, ...args]);
    assert.equal(counted.status, 0, counted.stderr);
    const file = join(folder, `rows${args.join("")}.jsonl`);
    writeFileSync(file, counted.stdout);
    const rows = counted.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    return { file, text: counted.stdout, rows };
  };
  const [plain, hashed] = [count(), count("--hash-names")];
  // (not vacuous: a plain row holds them in its sites' functions, uses, refusals and checks)
  for (const held of ["zqAdds", ".zqDeep", "'zqField'", "scenes/zq-scene.tease"])
    assert.ok(plain.text.includes(held), held);
  assert.doesNotMatch(hashed.text, /zq|\.tease/i);
  assert.ok(plain.rows.some(({ warnings = {} }) => Object.keys(warnings).length > 0));
  for (const { warnings = {} } of plain.rows)
    assert.doesNotMatch(Object.keys(warnings).join(), /zq/);
  assert.deepEqual(
    hashed.rows.map(({ name }) => name).sort(),
    ["zq-comment", "zq-gates", "zq-plan"]
      .map((name) => createHash("sha256").update(name).digest("hex").slice(0, 12))
      .sort(),
  );
  for (const row of hashed.rows) {
    const { hashed: mark, ...fields } = row;
    assert.equal(mark, true);
    const own = plain.rows.find(({ digest }) => digest === row.digest);
    assert.deepEqual(Object.keys(fields).sort(), Object.keys(own).sort());
  }
  // (the same counts, a gate's use and a package's hash included)
  const summaries = [plain, hashed].map(({ file }) => run(["summary", file]).stdout);
  assert.equal(summaries[0], summaries[1]);
  const compared = run(["compare", "--modes", "--packages", packages, hashed.file, hashed.file]);
  assert.equal(compared.status, 0, compared.stdout + compared.stderr);
  assert.match(compared.stdout, /= 12 pairs, 0 undecided; .*: base 0, head 0$/m);
  for (const [args, message] of [
    [["compare", plain.file, hashed.file], /some rows are of count --hash-names and some are not/],
    [["count", "--names", "--hash-names", "--packages", packages], /one of --names and --hash-/],
    [["count", "--packages", packages, "--packages", folder], /--packages is given twice/],
  ] as const) {
    const refused = run(args);
    assert.deepEqual([refused.status, refused.stdout], [2, ""], args.join(" "));
    assert.match(refused.stderr, message);
  }
});
