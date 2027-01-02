// `askForm` whose `fields:` is a dict of toggles filled in place, on the candidate route (#3770; V30 §14, §20): the
// closed set `toggleDictAsks` decides which answer is a dict of booleans; any other name at `fields:` is no dict of
// toggles to the route (#5696). Each row's answer is stated from V30 before the run.

import assert from "node:assert/strict";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { parse } from "../../../src/parser.js";
import { restoreGeneratedSession } from "../../../src/runtime/chain/session.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { syntaxRefusals } from "../../../src/type-inference/core/slice-syntax.js";
import { toggleDictAsks } from "../../../src/type-inference/form-dicts.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { emittedBuild, emittedSession } from "../../helpers/type-core/emitted-build.js";
import {
  OPTIONS,
  erredAsToday,
  formAsToday,
  type Stated,
} from "../../helpers/type-core/type-core-candidate-asks-setup.js";

/** The answer's shape when the form opens: a dict of booleans (V30 §20), as today's checker gives it. */
const DICT_SHAPE = '{"kind":"dict","numericKind":null,"answer":{"kind":"boolean"}}';

/** A toggle's store. */
const T = (key: string, value = "false") =>
  `f["${key}"] = { value: ${value}, text: "${key.toUpperCase()}" }`;
const ASK = `let r = askForm "Which?", fields: f\nfor k in r {\n    say "\${k} \${r[k]}"\n}`;
const top = (body: string) => `${body}\nexit\n`;
const plain = (before: string, after = "", ask = ASK) =>
  top(`let f = dict{}\n${before}\n${ask}${after === "" ? "" : `\n${after}`}`);

/**
 * The deciding cases. `plan`: the route plans as the compiler does in each held mode, with the same checks, form shapes
 * and runs (`formAsToday`, a check that the modes agree); `other`: `toggleDictAsks` takes none, or `masked`'s count;
 * `earlier`: the route refuses another construct first, so only the decision answers; `error`: V30's compile error, no
 * plan. `masked`: the asks `toggleDictAsks` takes where the route's answer does not show them.
 */
interface Row {
  readonly id: string;
  readonly source: string;
  readonly expect: "plan" | "other" | "earlier" | "error";
  readonly code?: string;
  readonly hosts?: readonly (number | null)[];
  readonly masked?: 0 | 1;
  readonly stated?: Stated;
}
const ROWS: readonly Row[] = [
  {
    id: "a1 two stores, the ask after",
    source: plain(`${T("a")}\n${T("b", "true")}`),
    expect: "plan",
  },
  {
    id: "a2 fields: in parentheses",
    source: plain(T("a"), "", ASK.replace("fields: f", "fields: (f)")),
    expect: "plan",
  },
  {
    id: "a3 the descriptor and its value in parentheses",
    source: plain(`f["a"] = ({ text: "A", value: (true) })`),
    expect: "plan",
  },
  {
    id: "a4 a guard by f.length, a read of it in a message",
    source: plain(T("a"), "", `say "\${f.length}"\nif f.length > 0 {\n${ASK}\n}`),
    expect: "plan",
  },
  {
    id: "a5 the let, stores and ask in a function body",
    source: top(
      `function pick(x) {\n    let f = dict{}\n    ${T("a")}\n    let r = askForm "Which?", fields: f\n    return r["a"]\n}\nsay "\${pick(1)}"`,
    ),
    expect: "plan",
  },
  {
    id: "a6 the let, stores and ask in an if block",
    source: top(`if hostValue == null {\n    let f = dict{}\n    ${T("a")}\n    ${ASK}\n}`),
    expect: "plan",
  },
  {
    id: "a7 a static false branch around a store, another store before",
    source: plain(`${T("a")}\nif false {\n    ${T("b")}\n}`),
    expect: "plan",
    stated: { warns: [`TSV065 «${T("b")}»`] },
  },
  {
    id: "a8 a store under a condition only: empty or not as it opens (TSR052 when empty)",
    source: plain(`if hostValue == 2 {\n    ${T("a")}\n}`),
    expect: "plan",
    hosts: [2, null],
    stated: { ends: ["halted", "TSR052"] },
  },
  {
    id: "a9 the name as a label elsewhere: a property, a member",
    source: plain(`let o = { f: 1 }\nsay "\${o.f}"\n${T("a")}`),
    expect: "plan",
  },
  {
    id: "a10 a dict named fields",
    source: top(
      `let fields = dict{}\nfields["a"] = { value: false, text: "A" }\nlet r = askForm "Which?", fields: fields\nsay "\${r["a"]}"`,
    ),
    expect: "plan",
  },
  {
    id: "a11 hint:, submit:, outro:",
    source: plain(
      T("a"),
      "",
      ASK.replace("fields: f", `hint: "h", fields: f, submit: "Go", outro: "o"`),
    ),
    expect: "plan",
  },
  {
    id: "a12 the ask's answer read straight through get",
    source: plain(T("a"), "", `say "\${(askForm "Which?", fields: f).get("a", default: false)}"`),
    expect: "plan",
  },
  {
    id: "a13 the name as a call's named argument elsewhere",
    source: top(
      `let files = dict{}\nfiles["a"] = { value: false, text: "A" }\nsay toJson(1, files: false)\nlet r = askForm "Which?", fields: files\nsay "\${r["a"]}"`,
    ),
    expect: "plan",
  },
  {
    id: "r1 a typed let",
    source: plain(T("a")).replace("let f = dict{}", "let f: dict[string, object] = dict{}"),
    expect: "other",
  },
  {
    id: "r2 a dict written with an entry",
    source: plain(T("a")).replace(
      "let f = dict{}",
      `let f = dict{ z: { value: false, text: "Z" } }`,
    ),
    expect: "other",
  },
  {
    id: "r3 a copy read at fields:",
    source: top(
      `let f = dict{}\n${T("a")}\nlet g = f\nlet r = askForm "Which?", fields: g\nsay "\${r["a"]}"`,
    ),
    expect: "other",
  },
  {
    id: "r4 a copy taken of it",
    source: plain(`${T("a")}\nlet g = f\nsay "\${g.length}"`),
    expect: "other",
  },
  {
    id: "r5 a parameter",
    source: top(
      `function ask(f) {\n    let r = askForm "Which?", fields: f\n    return r["a"]\n}\nlet d = dict{}\nd["a"] = { value: false, text: "A" }\nsay "\${ask(d)}"`,
    ),
    expect: "other",
  },
  {
    id: "r6 a function's result, then a store",
    source: top(
      `function build(x) {\n    let d = dict{}\n    d["a"] = { value: false, text: "A" }\n    return d\n}\nlet f = build(1)\n${T("b")}\n${ASK}`,
    ),
    expect: "other",
  },
  { id: "r7 no text:", source: plain(`f["a"] = { value: false }`), expect: "other" },
  {
    id: "r8 description:",
    source: plain(`f["a"] = { value: false, text: "A", description: "d" }`),
    expect: "other",
  },
  {
    id: "r9 type:",
    source: plain(`f["a"] = { type: "boolean", value: false, text: "A" }`),
    expect: "other",
  },
  {
    id: "r10 value: a name",
    source: plain(`let b = true\nf["a"] = { value: b, text: "A" }`),
    expect: "other",
  },
  { id: "r11 value: a number", source: plain(`f["a"] = { value: 5, text: "A" }`), expect: "other" },
  {
    id: "r12 one toggle, one other descriptor",
    source: plain(`${T("a")}\nf["b"] = { value: 5, text: "B" }`),
    expect: "other",
  },
  {
    id: "r13 a descriptor not written in place",
    source: plain(`let d = { value: false, text: "A" }\nf["a"] = d`),
    expect: "other",
  },
  { id: "r14 a whole store", source: plain(`${T("a")}\nf = dict{}\n${T("b")}`), expect: "other" },
  { id: "r15 a deeper store", source: plain(`${T("a")}\nf["a"]["value"] = true`), expect: "other" },
  {
    id: "r16 remove",
    source: plain(`${T("a")}\n${T("b")}\nlet gone = f.remove("b")`),
    expect: "earlier",
  },
  { id: "r17 iterated", source: plain(`${T("a")}\nfor k in f {\n    say k\n}`), expect: "other" },
  { id: "r18 an element shown", source: plain(`${T("a")}\nsay "\${f["a"]}"`), expect: "other" },
  {
    id: "r19 two asks read it",
    source: plain(T("a"), `let s = askForm "Again?", fields: f\nsay "\${s["a"]}"`),
    expect: "other",
    masked: 0,
  },
  {
    id: "r20 sibling blocks declare the name",
    source: top(
      `if hostValue == null {\n    let f = dict{}\n    ${T("a")}\n    ${ASK}\n} else {\n    let f = dict{}\n    ${T("b")}\n    ${ASK}\n}`,
    ),
    expect: "other",
  },
  {
    id: "r21 a loop variable of the name in a sibling block",
    source: top(
      `if hostValue == null {\n    let f = dict{}\n    ${T("a")}\n    ${ASK}\n}\nfor f in [1] {\n    say "\${f}"\n}`,
    ),
    expect: "other",
  },
  {
    id: "r22 the let at the top level, its store and the ask in a function",
    source: top(
      `let f = dict{}\nfunction ask(x) {\n    ${T("a")}\n    let r = askForm "Which?", fields: f\n    return r["a"]\n}\nsay "\${ask(1)}"`,
    ),
    expect: "other",
  },
  {
    id: "r23 the ask in a button's block",
    source: top(`let f = dict{}\n${T("a")}\nshowPermanentButton "Ask" {\n    ${ASK}\n}\nwait 1 s`),
    expect: "earlier",
  },
  { id: "r24 no store", source: plain(""), expect: "other" },
  {
    id: "r25 cancel: (the decision takes it)",
    source: plain(T("a"), "", ASK.replace("fields: f", `fields: f, cancel: "No"`)),
    expect: "other",
    masked: 1,
  },
  {
    id: "r26 timeout: (the decision takes it)",
    source: plain(
      T("a"),
      "",
      ASK.replace("fields: f", `fields: f, timeout: 20 s, onTimeout: "submit"`),
    ),
    expect: "other",
    masked: 1,
  },
  {
    id: "r27 in a list",
    source: plain(`${T("a")}\nlet xs = [f]\nsay "\${xs.length}"`),
    expect: "other",
  },
  {
    id: "r28 an element read of it",
    source: plain(`${T("a")}\nlet x = f["a"]\nsay "\${x.value}"`),
    expect: "other",
  },
  {
    id: "r29 another member of it",
    source: plain(`${T("a")}\nsay f.keys.join()`),
    expect: "other",
  },
  {
    id: "r30 the name at another argument of the ask",
    source: plain(T("a"), "", ASK.replace("fields: f", "fields: f, hint: f")),
    expect: "other",
  },
  {
    id: "r31 a two-property descriptor without text:",
    source: plain(`f["a"] = { value: false, type: "boolean" }`),
    expect: "other",
  },
  {
    id: "r32 a store that adds to it",
    source: plain(`${T("a")}\nf["a"] += { value: true, text: "A" }`),
    expect: "other",
  },
  {
    id: "r33 the ask before the let in its list",
    source: top(`if hostValue == 2 {\n    ${ASK}\n}\nlet f = dict{}\n${T("a")}`),
    expect: "error",
    code: "TSV002",
  },
  {
    id: "r34 a store from a function of the file, which sees the file's variables",
    source: plain(`function add(k) {\n    f[k] = { value: true, text: k }\n}\n${T("a")}\nadd("b")`),
    expect: "other",
  },
  {
    id: "r35 a store in a button's block",
    source: plain(`showPermanentButton "More" {\n    ${T("m", "true")}\n}\n${T("a")}`),
    expect: "earlier",
  },
  {
    id: "r36 the only store after the ask, the answer into a boolean",
    source: top(
      `let f = dict{}\nlet r = askForm "Pick?", fields: f\n${T("a")}\nlet b: boolean = r["a"]\nsay "\${b}"`,
    ),
    expect: "other",
  },
  { id: "r38 one store before, one after the ask", source: plain(T("a"), T("b")), expect: "other" },
  {
    id: "r39 a store after the ask in its loop",
    source: top(
      `let f = dict{}\n${T("a")}\nfor k in ["b", "c"] {\n    let r = askForm "Pick?", fields: f\n    f[k] = { value: true, text: k }\n    say "\${r.length}"\n}`,
    ),
    expect: "other",
  },
  { id: "r40 a label of the name", source: plain(`${T("a")}\nlabel f`), expect: "earlier" },
  {
    id: "r41 its length called, in parentheses",
    source: plain(`${T("a")}\n(f.length)()`),
    expect: "earlier",
  },
  {
    id: "r42 a global function stores into it",
    source: plain(`global function add(k) {\n    f[k] = { value: true, text: k }\n}\n${T("a")}`),
    expect: "error",
    code: "TSV056",
  },
  { id: "r43 a store to its length", source: plain(`${T("a")}\nf.length = 1`), expect: "other" },
  {
    id: "r44 a third property outside a field's",
    source: plain(`f["a"] = { value: false, text: "A", zz: 1 }`),
    expect: "other",
  },
  {
    id: "r45 a sibling block after the ask's declares the name",
    source: top(
      `if hostValue == null {\n    let f = dict{}\n    ${T("a")}\n    ${ASK}\n}\nif hostValue != null {\n    let f = dict{}\n    say f.length\n}`,
    ),
    expect: "other",
  },
  {
    id: "r46 a sibling block before the ask's declares the name",
    source: top(
      `if hostValue != null {\n    let f = dict{}\n    say f.length\n}\nif hostValue == null {\n    let f = dict{}\n    ${T("a")}\n    ${ASK}\n}`,
    ),
    expect: "other",
  },
];

test("a1: an askForm over a dict of toggles plans alike in each mode, and every name at fields: outside the closed set is no dict of toggles (V30 §14, §20)", () => {
  for (const row of ROWS) {
    if (row.expect === "plan") formAsToday(row.source, row.hosts ?? [null], DICT_SHAPE, row.stated);
    else if (row.expect === "other")
      assert.equal(toggleDictAsks(parse(row.source).program).size, row.masked ?? 0, row.id);
    else if (row.expect === "error") erredAsToday(row.source.replace(/\nexit\n$/, ""), row.code!);
  }
});

test("toggleDictAsks answers alone where the route's answer does not show its decision", () => {
  for (const row of ROWS)
    if (row.expect === "earlier")
      assert.equal(toggleDictAsks(parse(row.source).program).size, row.masked ?? 0, row.id);
});

/**
 * Each block that holds code as the source writes it (#3770's plan addendum 1: the places of `src/ast.ts` that hold a
 * `Block`), around its content, and whether it is a body of its own (a function's, a handler's: V30 §11, §14).
 */
const BLOCKS: Readonly<Record<string, readonly [(content: string) => string, boolean]>> = {
  "a function's body": [(c) => `function g(x) {\n${c}\nreturn 1\n}\nsay "\${g(1)}"`, true],
  "a timer statement's": [(c) => `timer async 1 s {\n${c}\n}`, true],
  "a timer expression's": [(c) => `let t = timer async 1 s {\n${c}\n}`, true],
  "a permanent button statement's": [(c) => `showPermanentButton "B" {\n${c}\n}`, true],
  "a permanent button expression's": [(c) => `let b = showPermanentButton "B" {\n${c}\n}`, true],
  "a play statement's block": [(c) => `playAudio async "a.mp3" {\n${c}\n}`, true],
  "a play expression's block": [(c) => `let m = playAudio async "a.mp3" {\n${c}\n}`, true],
  ...Object.fromEntries(
    ["at 1 s", "beforeEnd 1 s", "finish"].flatMap((cue) => [
      [
        `a play statement's ${cue}`,
        [(c: string) => `playAudio async "a.mp3" {\n${cue} {\n${c}\n}\n}`, true],
      ],
      [
        `a play expression's ${cue}`,
        [(c: string) => `let m = playVideo async "a.mp4" {\n${cue} {\n${c}\n}\n}`, true],
      ],
    ]),
  ),
  "an if's": [(c) => `if hostValue == 2 {\n${c}\n}`, false],
  "an else": [(c) => `if hostValue == 2 {\nsay "x"\n} else {\n${c}\n}`, false],
  "a for's": [(c) => `for k in [1] {\n${c}\n}`, false],
  "a while's": [(c) => `let n = 0\nwhile n < 1 {\nn += 1\n${c}\n}`, false],
  "a repeat's": [(c) => `repeat 1 {\n${c}\n}`, false],
  "a switch case's": [(c) => `switch hostValue {\ncase 2 {\n${c}\n}\n}`, false],
  "a switch default's": [(c) => `switch hostValue {\ndefault {\n${c}\n}\n}`, false],
};
/** Which of the `let`, a toggle's store and the ask stand in the block: each contiguous run of them, in source order. */
const INSIDE: readonly (readonly number[])[] = [
  [],
  ...[0, 1, 2].flatMap((start) =>
    [0, 1, 2]
      .filter((end) => end >= start)
      .map((end) => Array.from({ length: end - start + 1 }, (_, i) => start + i)),
  ),
];

test("toggleDictAsks takes an ask only with its let and stores in the ask's body, for each block that holds code", () => {
  const parts = [
    "let f = dict{}",
    T("a", "true"),
    'let r = askForm "Which?", fields: f\nsay "${r.length}"',
  ];
  let rows = 0;
  for (const [name, [wrap, own]] of Object.entries(BLOCKS))
    for (const inside of INSIDE) {
      const first = inside[0] ?? parts.length;
      const last = inside.at(-1) ?? parts.length - 1;
      const within = inside.length === 0 ? 'say "y"' : parts.slice(first, last + 1).join("\n");
      const source = [
        ...parts.slice(0, first),
        wrap(within),
        ...parts.slice(last + 1),
        "exit",
        "",
      ].join("\n");
      const parsed = parse(source);
      assert.deepEqual(parsed.diagnostics, [], `${name} [${inside.join(",")}]`);
      // (in a body of its own: all three inside or none; in an inline block: not the `let` inside and the ask outside)
      const taken = own ? inside.length % 3 === 0 : !(inside.includes(0) && !inside.includes(2));
      assert.equal(
        toggleDictAsks(parsed.program).size,
        taken ? 1 : 0,
        `${name} [${inside.join(",")}]`,
      );
      rows += 1;
    }
  assert.equal(rows, 20 * 7, "the 20 blocks by the 7 placements");
});

test("toggleDictAsks takes no ask where a store stands in a play's cue as well as in the ask's body, and the screen refuses neither", () => {
  const source = `let f = dict{}\n${T("a")}\nplayAudio async "a.mp3" {\nat 1 s {\n${T("b")}\n}\n}\n${ASK}\nexit\n`;
  const files = [{ path: "main.tease", program: parse(source).program, source, picks: new Map() }];
  assert.deepEqual(
    [...syntaxRefusals(files, new Set(["hostValue"]))].map((refusal) => refusal.what),
    [],
  );
  assert.equal(toggleDictAsks(files[0]!.program).size, 0);
});

// The constructs the form brings into reach, with the corpus's forms: the stores (and the ways out of their loop) by
// the guards around the ask, and the answer's uses and misfits.
const PRODUCERS: Readonly<Record<string, string>> = {
  "a for, its store under an if (the corpus's)": `for k in ["rope", "gag", "cuffs"] {\n    if load("toys.\${k}", default: null) == null {\n        f[k] = { value: false, text: names[i] }\n    }\n}`,
  straight: `f["rope"] = { value: false, text: "Rope" }\nf["gag"] = { value: true, text: "Gag" }`,
  "for, a break": `for k in ["rope", "gag", "cuffs"] {\n    if k == "cuffs" { break }\n    f[k] = { value: true, text: k }\n}`,
  "for, a continue": `for k in ["rope", "gag", "cuffs"] {\n    if k == "gag" { continue }\n    f[k] = { value: false, text: k }\n}`,
  "while with a count": `let n = 0\nwhile n < 2 {\n    f["t\${n}"] = { value: false, text: "T\${n}" }\n    n += 1\n}`,
  repeat: `repeat 2 {\n    f["t\${f.length}"] = { value: true, text: "T" }\n}`,
  "if / else": `if hostValue == 2 {\n    f["a"] = { value: true, text: "A" }\n} else {\n    f["b"] = { value: false, text: "B" }\n}`,
  switch: `switch hostValue {\ncase 2 {\n    f["a"] = { value: true, text: "A" }\n}\ndefault {\n    f["b"] = { value: false, text: "B" }\n}\n}`,
  "while true, a break": `while true {\n    f["t\${f.length}"] = { value: false, text: "T" }\n    if f.length == 2 { break }\n}`,
};
const GUARDS: Readonly<Record<string, (ask: string) => string>> = {
  none: (ask) => ask,
  "if f.length > 0": (ask) => `if f.length > 0 {\n${ask}\n}`,
  "f.length == 0, exit": (ask) => `if f.length == 0 {\n    exit\n}\n${ask}`,
  "if f.length > 0 else": (ask) => `if f.length > 0 {\n${ask}\n} else {\n    say "none"\n}`,
};
const reached = (fill: string, guard: (ask: string) => string, use: string) =>
  top(
    `let names = ["Rope", "Gag", "Cuffs"]\nlet i = 1\nlet f = dict{}\n${fill}\n${guard(`let r = askForm as player "Which?", fields: f\n${use}`)}`,
  );
const CORPUS_USE = `for k in r {\n    save r[k] as "toys.\${k}"\n}`;

test("a dict of toggles filled in each way the loops and branches allow, each guard of the ask among them, plans as today", () => {
  // (each producer with one guard in turn, the corpus's producer with its own, `if f.length > 0`)
  const guards = Object.values(GUARDS);
  Object.values(PRODUCERS).forEach((fill, index) =>
    formAsToday(
      reached(fill, guards[(index + 1) % guards.length]!, CORPUS_USE),
      [2, null],
      DICT_SHAPE,
    ),
  );
});

/** The answer's uses as the packages write them and around them, each planned as today. */
const USES: readonly string[] = [
  `for k in r {\n    save r[k] as "toys.\${k}"\n}\nfor k in r {\n    let owned: boolean = load("toys.\${k}", default: false)\n    say "\${k} \${owned}"\n}`,
  `for k, v in r {\n    say "\${k}: \${v}"\n}`,
  `for k in r {\n    let b: boolean = r[k]\n    say "\${b}"\n}`,
  `for k in r {\n    if r[k] == true or not r[k] {\n        say k\n    }\n}`,
  `for k in r {\n    if r[k] is boolean {\n        say k\n    }\n}`,
  `if r.contains("rope") {\n    say "yes"\n}`,
  `say "\${r.length}"`,
  `for k in r {\n    r[k] = true\n}\nsay "\${r.length}"`,
  `save r as "all"\nlet back: dict[string, boolean] = load("all", default: dict{})\nsay "\${back.length}"`,
  `let c = r\nfor k in c {\n    say "\${c[k]}"\n}`,
  `for k in r {\n    if r[k] {\n        break\n    }\n    say k\n}`,
  `for k in r {\n    if not r[k] {\n        continue\n    }\n    say k\n}`,
  `for k in r {\n    if r[k] {\n        exit\n    }\n}\nsay "end"`,
  `let q: dict[string, boolean] = r\nsay "\${q.length}"`,
];
/** Misfits of the answer, each today's compile error on the route too. */
const MISFITS: readonly (readonly [string, string])[] = [
  [`for k in r {\n    let x: integer = r[k]\n    say "\${x}"\n}`, "TSV041"],
  [`for k in r {\n    say "\${r[k] + 1}"\n}`, "TSV043"],
  [`for k in r {\n    r[k] = 5\n}`, "TSV041"],
  [`let q: dict[string, integer] = r\nsay "\${q.length}"`, "TSV041"],
  [`let q: object = r\nsay "x"`, "TSV041"],
];

test("the answer, a dict of booleans: its uses plan as today, its misfits are today's compile errors", () => {
  const fill = PRODUCERS["a for, its store under an if (the corpus's)"]!;
  const guard = GUARDS["if f.length > 0"]!;
  // (the first use reads each toggle back from storage, which may hold another value: its warning)
  for (const use of USES)
    formAsToday(
      reached(fill, guard, use),
      [null],
      DICT_SHAPE,
      use === USES[0] ? { warns: ['TSV041 «load("toys.${k}", default: false)»'] } : {},
    );
  for (const [use, code] of MISFITS)
    erredAsToday(reached(fill, guard, use).replace(/\nexit\n$/, ""), code);
});

test("the form, one plan in every held mode, opens with the stores' fields in their order and gives each toggle as the player leaves it, straight and restored", () => {
  const source = top(
    `let f = dict{}\nf["z"] = { value: true, text: "First" }\nf["a"] = { value: false, text: "A" }\nlet r = askForm "Which?", fields: f\nsay "\${r["z"]} \${r["a"]}"`,
  );
  const files = [{ path: "main.tease", source }];
  const [plan, ...others] = HELD_MODES.map(
    (mode) => mode.run(() => compileProjectWithBackend(files, OPTIONS, CORE_BACKEND)).plan,
  );
  assert.ok(plan);
  for (const other of others) assert.ok(isDeepStrictEqual(other, plan), "a mode's plan differs");
  for (const restored of [false, true]) {
    const at = restored ? "restored" : "straight";
    let session = emittedSession(plan, "release", { globals: { hostValue: null } });
    // (restored: the session saved and restored before each toggle, the submit and the run after it)
    const kept = () => {
      if (!restored) return;
      const save = session.exportSave();
      session = restoreGeneratedSession(emittedBuild(plan), save);
      assert.equal(session.exportSave(), save, at);
    };
    session.run();
    const action = session.view().foregroundAction;
    assert.ok(action?.kind === "interaction" && action.ui.kind === "form", at);
    assert.deepEqual(
      action.ui.fields.map((field, index) => [
        field.id,
        field.text,
        field.kind,
        action.form?.values[index],
      ]),
      [
        ["z", "First", "boolean", true],
        ["a", "A", "boolean", false],
      ],
      `${at}: the form as it opens`,
    );
    // (each toggle turned to its other state: option 0 is off, option 1 on)
    for (const [fieldId, optionIndex] of [
      ["z", 0],
      ["a", 1],
    ] as const) {
      kept();
      const step = session.updateInteraction({
        actionId: action.actionId,
        actionKind: "interaction",
        interactionKind: "form",
        update: { kind: "select", fieldId, optionIndex },
      });
      assert.equal(step.outcome.kind, "updated", `${at}: ${JSON.stringify(step.outcome)}`);
    }
    kept();
    const done = session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "form",
      payload: { kind: "submit" },
    });
    assert.equal(done.outcome.kind, "completed", at);
    kept();
    const events = [...done.events, ...session.run().events];
    assert.deepEqual(
      events.flatMap((event) =>
        event.kind === "playerTranscript"
          ? [`player: ${event.text}`]
          : event.kind === "say"
            ? [event.text]
            : [],
      ),
      ["player: ✗ First, ✓ A", "false true"],
      `${at}: the transcript and the answer`,
    );
    assert.equal(session.view().status, "halted", at);
  }
});
