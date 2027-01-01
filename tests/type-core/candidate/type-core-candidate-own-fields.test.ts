// The family of #3979 and #2009: an object's own field named like a built-in member or an internal step, generated over
// spelling class, receiver kind and context, in both sibling orders, with its coverage check.

import assert from "node:assert/strict";
import test from "node:test";

import { analyseCore, coreResult } from "../../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice } from "../../../src/type-inference/core/backend.js";
import { checkedResult } from "../../../src/type-inference/core/check-result/check-result.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { compiledByLine, inMode, MODES, type Mode } from "../../helpers/type-core-oracles.js";
import { SWEEP } from "../../helpers/sweep.js";

/** A name of each spelling class: a selection, a dict's list, a declared member, a length, an internal step. */
const NAMES: readonly (readonly [spelling: string, name: string])[] = [
  ["selection", "first"],
  ["dict list", "values"],
  ["declared member", "year"],
  ["length", "length"],
  ["internal step", "iteration"],
];

/** Each receiver kind, which holds only objects: its declaration and the receiver. */
const RECEIVERS: readonly (readonly [
  kind: string,
  declare: (fields: string) => string,
  receiver: string,
])[] = [
  ["object", (fields) => `let a = {${fields}}\n`, "a"],
  ["copied object", (fields) => `let seed = {${fields}}\nlet a = seed\n`, "a"],
  [
    "object tested, its test stored",
    (fields) => `let a = {${fields}}\nlet flag = a is object\nlet holder = {ok: flag}\n`,
    "a",
  ],
  [
    "optional object",
    (fields) => `let a = {${fields}}\nif hostValue is boolean {\n  a = null\n}\n`,
    "a",
  ],
  ["nested object", (fields) => `let o = {inner: {${fields}}}\n`, "o.inner"],
  [
    "returned object",
    (fields) => `function make {\n  return {${fields}}\n}\nlet a = make()\n`,
    "a",
  ],
  ["loaded object", (fields) => `let a = load("k", default: {${fields}})\n`, "a"],
  [
    "object below a declared object",
    (fields) => `let a: object = {inner: {${fields}}}\n`,
    "a.inner",
  ],
  [
    "cyclic object",
    (fields) =>
      `let a = {${fields}, c: {n: 1}}\na.c = a\nlet other = {last: 1.25}\nsay "\${other.last}"\n`,
    "a",
  ],
];

const SAY = 'say "${out}"\n';

/** Each context: the field's value and the statements that read the receiver's field (`R.N`). */
const CONTEXTS: readonly (readonly [
  context: string,
  value: string,
  body: (read: string) => string,
])[] = [
  ["read", "hostValue", (read) => `let out: integer = ${read}\n${SAY}`],
  [
    "guard",
    "hostValue",
    (read) => `if ${read} is integer {\n  let out: integer = ${read}\n  ${SAY}}\n`,
  ],
  ["descendant", "{k: hostValue}", (read) => `let out: integer = ${read}.k\n${SAY}`],
  [
    "descendant's argument",
    "{k: hostValue}",
    (read) => `function note(v: integer) {\n  say "\${v}"\n}\nnote(${read}.k)\n`,
  ],
  [
    "store below",
    "{k: 1}",
    (read) => `${read}.k = hostValue\nlet out: integer = ${read}.k\n${SAY}`,
  ],
  ["store", "1", (read) => `${read} = hostValue\nlet out: integer = ${read}\n${SAY}`],
  [
    "invalidation",
    "hostValue",
    (read) => `if ${read} is integer {\n  ${read} = 1.5\n  let out: integer = ${read}\n  ${SAY}}\n`,
  ],
  [
    "copied list",
    "[1, 2]",
    (read) => `let kept = ${read}\nkept.add(3)\nlet out = kept.length\n${SAY}`,
  ],
];

/**
 * The sibling orders: the field before or after a list-valued sibling, read after or before it, each compiled in its
 * mode and played with its value of `hostValue` (a fitting and a failing one between them).
 */
const ORDERS: readonly (readonly [order: string, mode: Mode, value: number | string])[] = [
  ["field first", MODES[0]!, 2],
  ["sibling first", MODES[3]!, "bad"],
];

/** How the sibling list is read: by a loop or by a selection, a list's own element. */
const SIBLINGS: readonly (readonly [sibling: string, read: (list: string) => string])[] = [
  ["loop", (list) => `for x in ${list} {\n  say x\n}\n`],
  ["selection", (list) => `say "\${${list}.first}"\n`],
];

function source(
  declare: (fields: string) => string,
  receiver: string,
  name: string,
  at: number,
  sibling: (list: string) => string,
): string[] {
  return CONTEXTS.map(([, value, body]) => {
    const own = `${name}: ${value}`;
    const fields = at === 0 ? `${own}, xs: [3]` : `xs: [3], ${own}`;
    const reads = [body(`${receiver}.${name}`), sibling(`${receiver}.xs`)];
    return `${declare(fields)}${(at === 0 ? reads : reads.reverse()).join("")}exit\n`;
  });
}

/** The core's checked result in `mode`. */
function checked(text: string, mode: Mode): string | null {
  const request = coreRequest([{ path: "main.tease", source: text }]);
  return request === null
    ? null
    : inMode(mode, () => JSON.stringify(checkedResult(analyseCore(request), request)));
}

/** A source compiled on the candidate route and played with `hostValue` (`compiledByLine`), or its refusal. */
function played(text: string, mode: Mode, value: number | string): string {
  const files = [{ path: "main.tease", source: text }];
  try {
    return JSON.stringify(
      compiledByLine(files, mode, ["hostValue"], "refused", { hostValue: value }),
    );
  } catch (error) {
    return refusal(error);
  }
}

/** A refusal of the candidate route by its reason and site; any other error is thrown. */
function refusal(error: unknown): string {
  if (error instanceof CandidateOutsideSlice)
    return `refused: ${error.what} at ${error.site.file}:${error.site.start}:${error.site.end}`;
  throw error;
}

/**
 * V30 §§12, 13, ADR 0021 rules 1.3, 1.4, 5.4: an object's field of any name owes what a plain name of its length owes,
 * at the core and played (each spelling in one context, by turns), a refusal alike. Each combination, but 19 costly ones
 * only under `SWEEP`.
 */
test("an object's own field named like a member or an internal step owes what a plain name owes (#3979, #2009, #5346)", () => {
  const wrong: string[] = [];
  const covered = new Set<string>();
  const left = new Set<string>();
  // (two names of one length have the same twin)
  const plainly = new Map<string, string | null>();
  const checkedTwin = (text: string, order: string, mode: Mode): string | null => {
    const key = `${order}\n${text}`;
    if (!plainly.has(key)) plainly.set(key, checked(text, mode));
    return plainly.get(key)!;
  };
  NAMES.forEach(([spelling, name], turn) => {
    const plain = "z".repeat(name.length);
    for (const [kind, declare, receiver] of RECEIVERS)
      for (const [sibling, read] of SIBLINGS)
        ORDERS.forEach(([order, mode, value], at) => {
          const named = source(declare, receiver, name, at, read);
          const twins = source(declare, receiver, plain, at, read);
          named.forEach((text, index) => {
            const where = `${spelling} | ${kind} | ${CONTEXTS[index]![0]} | ${order} | ${sibling}`;
            // (an object that holds itself, invalidated, takes some 20 s a cell, a thousand times any other, #7071: one
            // of its 20 cells, which cost alike, and all of them under `SWEEP`)
            const costly = kind === "cyclic object" && CONTEXTS[index]![0] === "invalidation";
            if (costly && !SWEEP && (turn !== 0 || at !== 0 || sibling !== "loop")) {
              left.add(where);
              return;
            }
            const got = checked(text, mode);
            if (got !== checkedTwin(twins[index]!, order, mode)?.replaceAll(plain, name))
              wrong.push(`${where}: not the twin's analysis\n${text}`);
            else covered.add(where);
            if (index % NAMES.length !== turn) return;
            const run = played(text, mode, value);
            const twin = played(twins[index]!, mode, value).replaceAll(plain, name);
            if (run !== twin) wrong.push(`${where}\n${text}  got:  ${run}\n  twin: ${twin}`);
          });
        });
  });
  assert.deepEqual(wrong, []);
  const missing = NAMES.flatMap(([spelling]) =>
    RECEIVERS.flatMap(([kind]) =>
      CONTEXTS.flatMap(([context]) =>
        ORDERS.flatMap(([order]) =>
          SIBLINGS.map(([sibling]) => `${spelling} | ${kind} | ${context} | ${order} | ${sibling}`),
        ).filter((where) => !covered.has(where) && !left.has(where)),
      ),
    ),
  );
  assert.deepEqual(missing, []);
  assert.equal(left.size, SWEEP ? 0 : 19);
});

/** V30 §§12, 13: a receiver of a function's own calls, one a test proves, one of any value, one that takes outside data. */
test("a field owes what a plain name owes wherever its receiver, as it arrives at the read, is no list (#9605)", () => {
  for (const source of [
    "function depth(node) {\n  if node == null {\n    return 0\n  }\n  return 1 + depth(node.first)\n}\nsay depth({first: {first: null}})\nexit\n",
    'function show(p) {\n  say "${p.first}"\n}\nshow({first: "Ada"})\nshow("Bea")\nexit\n',
    "let o = {first: hostValue}\nif o.first is date {\n  let d = o.first\n  say d.year\n}\nexit\n",
    "let o = {first: null}\nif o.first != null {\n  let n: string = o.first\n  say n\n}\nexit\n",
    'function show(p) {\n  if p is object {\n    say "${p.first}"\n  }\n}\nshow({first: "Ada"})\nshow(["Bea"])\nexit\n',
    'let o = {first: "Ada"}\no = hostValue\nlet t = o.first\nt = hostValue\nsay t\nexit\n',
    'let people: list = [{first: "Ada"}]\nfor person in people {\n  say "${person.first}"\n}\nexit\n',
    "function show(p: object) {\n  if p.first is string {\n    let t: string = p.first\n    say t\n  }\n}\nshow(hostValue)\nexit\n",
    'let xs: list = [{m: {first: "Ada"}}, {k: 1}]\nlet r = xs[0]\nif r is object and r.m.first is string {\n  r.m.first = hostValue\n  say "${r.m.first}"\n}\nexit\n',
    'let xs = [{first: ["Ada"]}, ["x"]]\nlet r = xs[0]\nif r is object {\n  r.first.add("Bo")\n}\nexit\n',
    'function show(p) {\n  if p is object {\n    p.first.n = hostValue\n    say "${p.first.n}"\n  }\n}\nshow({first: {n: "Ada"}})\nshow(["x"])\nexit\n',
    'function show(p) {\n  if p is object {\n    p.first.s = {n: hostValue}\n    say "${p.first.s.n}"\n  }\n}\nshow(3)\nshow({first: {s: {n: "Ada"}}})\nexit\n',
    'function show(p) {\n  if p is object {\n    p.first.first.n = hostValue\n    say "${p.first.first.n}"\n  }\n}\nshow({first: {first: {n: "Ada"}}})\nshow(hostValue)\nexit\n',
  ])
    assert.equal(
      played(source, MODES[0]!, 2),
      played(source.replaceAll("first", "zzzzz"), MODES[0]!, 2).replaceAll("zzzzz", "first"),
      source,
    );
});

/**
 * V30 §§13, 16: where the receiver may be a list, `first` stays its element, with a warning and a check wherever the
 * kind matters, also after the element changed; a list that outside data brings below an object is stopped at the read.
 */
test("a read whose receiver may be a list keeps the list's reading and its check (#5346)", () => {
  for (const [source, expected] of [
    [
      'function show(o) {\n  say "${o.first}"\n}\nshow({first: "Ada"})\nshow(["Bea"])\nexit\n',
      ["say Ada", "say Bea"],
    ],
    [
      'function show(o) {\n  if o is object {\n    o.first.add("Cy")\n    say "${o.first.length}"\n  }\n}\nshow({first: ["Ada", "Bea"]})\nshow(["x"])\nexit\n',
      ["say 3"],
    ],
    [
      'function show(o) {\n  let n: string = o.first\n  say n\n}\nshow({first: "Ada"})\nshow(hostValue)\nexit\n',
      ["say Ada", "TSR058 at line 2"],
    ],
    [
      'let t = {r: {first: "Ada"}}\nlet xs = [t]\nxs.add({r: hostValue})\nlet n: string = xs[1].r.first\nsay n\nexit\n',
      ["TSR058 at line 3"],
    ],
    [
      'function show(o) {\n  if o.first is integer {\n    o[0] = "x"\n    let n: integer = o.first\n    say n\n  }\n}\nshow(hostValue)\nshow({first: 2})\nexit\n',
      ["main.tease:4 warning TSV041", "TSR058 at line 4"],
    ],
    [
      'if hostValue.first is integer {\n  hostValue[0] = "x"\n  let n: integer = hostValue.first\n  say n\n}\nexit\n',
      ["main.tease:3 warning TSV041", "TSR058 at line 3"],
    ],
  ] as const)
    for (const mode of MODES) {
      const got = compiledByLine([{ path: "main.tease", source }], mode, ["hostValue"], "refused", {
        hostValue: { kind: "list", items: [7] },
      });
      for (const each of expected)
        assert.ok(
          [...got.diagnostics, ...(got.run ?? [])].includes(each),
          JSON.stringify([each, mode, got]),
        );
    }
});

/**
 * V30 §§12, 13, ADR 0021 rules 1.3, 5: a test of `first` where the receiver may be an object or a list proves what the
 * read gives, so its copy is a text; a write to the field ends the proof, so the text it is read into is checked.
 */
test("a test of a field whose receiver may be a list holds for its copy until the field is written (#9632)", () => {
  const read = "xs[0].first";
  const copy = `let t = ${read}; t = hostValue; say "\${t}"`;
  const use = `let t = ${read}; let s: string = t; say "\${s}"`;
  const written = `${read} = hostValue`;
  const change = `function change {; ${written}; return true; }; `;
  // (each statement on a line of its own)
  const script = (start: string, test: string, body: string): string =>
    `${start}if ${test} {; ${body}; }; exit`.replaceAll("; ", "\n").concat("\n");
  const beside = (other: string): string => `let xs: list = [{first: "Ada"}, ${other}]; `;
  for (const [source, stop] of [
    [script(beside("hostOther"), `${read} is string`, copy), 4],
    [script(beside("[9]"), `${read} is string`, copy), 4],
    [script(beside("hostOther"), `${read} is string? and ${read} != null`, copy), 4],
    [script(beside("hostOther"), `${read} is string`, `${written}; ${use}`), 5],
    [script(beside("hostOther") + change, `${read} is string`, `change(); ${use}`), 9],
    [script(beside("hostOther") + change, `${read} is string and change()`, use), 8],
    [
      script(
        beside("hostOther"),
        `${read} is string`,
        `timer async hidden 1 s {; ${written}; }; wait 2 s; ${use}`,
      ),
      8,
    ],
  ] as const)
    for (const mode of MODES) {
      const play = (hostValue: string | number): readonly string[] =>
        compiledByLine(
          [{ path: "main.tease", source }],
          mode,
          ["hostValue", "hostOther"],
          "refused",
          { hostValue, hostOther: "Lin" },
        ).run ?? [];
      const [number, text] = [play(7), play("Joy")];
      assert.ok(number.includes(`TSR058 at line ${stop}`), JSON.stringify([source, number]));
      assert.ok(text.includes("say Joy"), JSON.stringify([source, text]));
    }
});

/**
 * V30 §15, ADR 0021 rules 1.3, 1.4: the property a store changes is the one its path names, whatever a test proved of
 * the receiver around the store, the test or the read; a copy holds what was stored, and a sibling's store ends nothing.
 */
test("a store below a field reaches every read of it, however each sees the receiver (#9659)", () => {
  const start = 'let xs: list = [{first: {n: "Ada", k: "Bo"}, k: 0}, hostOther]\n';
  const entry = "let r = xs[0]\n";
  const use = 'let s: string = r.first.n\nsay "${s}"\n';
  for (const [body, stop] of [
    [
      `${entry}if r is object {\nr.first = {n: "Ada", k: "Bo"}\nr.k = 1\nr.first.n = hostValue\nlet q: object = r\n${use.replace("r.", "q.")}}`,
      8,
    ],
    [
      `${entry}if r is object and r.first.n is string {\nr.k = 1\nr.first.n = hostValue\n${use}}`,
      6,
    ],
    [`${entry}if r.first.n is string {\nif r is object {\nr.first.n = hostValue\n}\n${use}}`, 7],
    [
      `if xs[0].first.n is string {\nif xs.first is object {\nxs.first.first.n = hostValue\n}\n${use.replace("r.", "xs[0].")}}`,
      6,
    ],
    [
      `${entry}if r.first.n is string {\nr.first.k = "Hi"\nlet t = r.first.n\nt = hostValue\nsay "\${t}"\n}`,
      6,
    ],
    [
      `function show(r) {\nif r is object {\nr.first = {n: hostValue}\n}\n${use}}\nshow(xs[0])\nshow(xs[1])`,
      6,
    ],
    [
      `${entry}if r.first.n is string {\nr.k = 1\nif r is object {\nr.first.n = hostValue\n}\nif r is object {\nlet t = r.first.n\nlet s: string = t\nsay "\${s}"\n}\n}`,
      10,
    ],
    [
      `${entry}if r is object {\nr.first = {n: "Ada", k: "Bo"}\nif r.first.n is string {\nr.k = 1\nr.first.n = "Hi"\nlet q = r\nlet t = q.first.n\nt = hostValue\nsay "\${t}"\n}\n}`,
      10,
    ],
    [
      `let o: list = [{year: {n: "Ada"}, k: 0}, hostOther]\nlet r = o[0]\nif r is object and r.year.n is string {\nr.k = 1\nr.year.n = "Bo"\nif r is object {\nlet t = r.year.n\nt = hostValue\nsay "\${t}"\n}\n}`,
      9,
    ],
  ] as const)
    for (const mode of MODES) {
      const play = (hostValue: string | number): readonly string[] =>
        compiledByLine(
          [{ path: "main.tease", source: `${start}${body}\nexit\n` }],
          mode,
          ["hostValue", "hostOther"],
          "refused",
          { hostValue, hostOther: "Lin" },
        ).run ?? [];
      const [number, text] = [play(7), play("Joy")];
      assert.ok(number.includes(`TSR058 at line ${stop}`), JSON.stringify([body, number]));
      assert.ok(text.includes("say Joy"), JSON.stringify([body, text]));
    }
});

/** V30 §16: a list below such a field gives its element, whose own field of that name is read as the element's. */
test("a list in an object's own field `first`, whose element has a field `first` too, is read right at every step (#9605)", () => {
  const source =
    'let o = {first: [{first: [{first: "Ada"}]}]}\nsay "${o.first.first.first.first.first}"\nexit\n';
  for (const mode of MODES) {
    const { diagnostics, run } = compiledByLine([{ path: "main.tease", source }], mode);
    assert.deepEqual(diagnostics, []);
    assert.ok(run?.includes("say Ada"), JSON.stringify([mode, run]));
  }
});

/**
 * The analysis that ended before the receivers' reads were known counts apart, so the last one alone is held to a
 * limit; there is one of them, however many such fields stand below each other.
 */
test("a script plans at a work limit its last analysis needs, whatever the ones before it took (#5346)", () => {
  const request = coreRequest([
    {
      path: "main.tease",
      source:
        'let a = {first: {first: {first: {first: "Ada"}}}}\nsay a.first.first.first.first\nexit\n',
    },
  ])!;
  const answers = analyseCore(request);
  const limited = analyseCore({
    ...request,
    options: { ...request.options, typeAnalysisWorkLimit: answers.budget.total },
  });
  assert.deepEqual(coreResult(limited), coreResult(answers));
  const ended = answers.work.apartCounts().get("ownershipAttempt")!;
  assert.ok(ended > answers.budget.total / 2 && ended < answers.budget.total * 1.5);
});

test("a script whose receivers hold no object is analysed once (#9605)", () => {
  for (const source of [
    "let left = null\nif left != null {\n  say left.length\n}\nexit\n",
    "function show(p) {\n  say p.length\n}\nshow(player.mood)\nshow(null)\nexit\n",
  ]) {
    const { work } = analyseCore(coreRequest([{ path: "main.tease", source }])!);
    assert.equal(work.apartCounts().has("ownershipAttempt"), false, source);
  }
});

/**
 * The compile's later known values (a lifted region's presentation, read after the route) are answered inside the
 * decision, so the sealed ledger is never charged after it (#7643); in four modes.
 */
test("a script with an object's own field answers the compile's later known values inside the decision, through regional lift (#3979)", () => {
  const locals = Array.from(
    { length: 4 },
    (_, i) => `  let n${i}: integer = ${i}\n  say n${i}\n`,
  ).join("");
  const source = `function pair(a, b) {\n  let local = a\n  say local\n  return a + b\n}\nfunction show(p) {\n  let o = [5]\n  say o.length\n${locals}  let k = p + p\n  say k\n  say pair(p, 2)\n}\nlet z = {length: 9}\nsay z.length\nshow(3)\nsay pair("x", "y")\nexit\n`;
  for (const mode of MODES) {
    const got = compiledByLine([{ path: "main.tease", source }], mode, ["hostValue"], "refused", {
      hostValue: 0,
    });
    assert.ok((got.run ?? []).includes("say 9"), JSON.stringify([mode, got]));
  }
});
