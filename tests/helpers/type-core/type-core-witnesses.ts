import { SWEEP } from "../sweep.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

const nested = "let raw = hostValue\nlet root = {nested: {f0: [1, raw][1], f1: [1, raw][1]}}\n";
const copies = `
    D written-target warning 49:52 unknown
    D written-target warning 66:69 unknown
    C copy-type root.nested.f0 [integer] 49:52
    C copy-type root.nested.f1 [integer] 66:69
    B copy-type raw [unknown] 10:19`;
const conditional = `outcome warning-runtime-check
    D written-target warning 31:75 later
    D written-target warning 66:69 unknown
    D integer-use warning 190:196 unknown
    D integer-use warning 207:213 unknown
    C copy-type root.nested.f0 [integer] 31:75
    C copy-type root.nested.f1 [integer] 66:69
    C integer-check box.f0 [integer] 190:196
    C integer-check box.f1 [integer] 207:213
    B copy-type raw [unknown] 10:19`;
const use = "function use(r) {\n  let n: integer = r.f\n  return true\n}\n";
const choices = (call: string): string =>
  `let root = {f: 1}\nfunction bump {\n  root.f = null\n}\nlet a = askChoice [{text: "a", value: root.f}]\n${call}` +
  'let b = askChoice [{text: "b", value: root.f}]\nrepeat a {}\nrepeat b {}\n';

/*
 * The carrier witnesses, each a name, its program before its final `exit` and its exact record: the cells
 * test compares them in both orders, the sharing differential runs them (the cells test's comment lists what each is).
 */
export const CARRIER_WITNESSES: readonly (readonly [string, string, string])[] = (() => {
  return [
    [
      "the across-function copy",
      "let raw = hostValue\nraw = 1\nlet root = {f: raw}\nlet box = {f: 0}\nbox = root\nfunction copy {\n  box = root\n}\ncopy()\nrepeat box.f {}\n",
      `outcome warning-runtime-check
      D written-target warning 10:19 later
      D written-target warning 100:104 unknown
      D integer-use warning 121:126 unknown
      C copy-type raw [integer] 10:19
      C copy-type box.f [integer] 100:104
      C integer-check box.f [integer] 121:126
      B copy-type raw [integer] 10:19`,
    ],
    [
      "the reversed copy",
      'let raw = hostValue\nraw = 1\nlet root = {f: raw}\nlet box = {f: null}\nfunction copy {\n  box = root\n}\ncopy()\nbox = root\nbox.f = "word"\nrepeat box.f {}\n',
      `outcome compile-error
      D written-target warning 10:19 later
      D written-target warning 92:96 later
      D written-target error 125:131 -
      C copy-type raw [integer] 10:19
      C copy-type box.f [integer|null] 92:96
      B copy-type raw [integer] 10:19`,
    ],
    [
      "a concatenation's host operand",
      'let out = ([1] + hostValue)[1]\nsay "AFTER"\n',
      `outcome warning-runtime-check
      D written-target warning 17:26 unknown
      D operator warning 17:26 unknown
      C copy-type out [integer] 17:26
      C operand hostValue [list] 17:26
      B copy-type out [integer] 17:26`,
    ],
    [
      "a concatenation's host operand, a later store",
      'let out = ([1] + hostValue)[1]\nout = 1\nsay "AFTER"\n',
      `outcome warning-runtime-check
      D written-target warning 17:26 later
      D operator warning 17:26 unknown
      C copy-type out [integer] 17:26
      C operand hostValue [list] 17:26
      B copy-type out [integer] 17:26`,
    ],
    [
      "an otherwise's host operand",
      'let out = hostValue otherwise 1\nsay "AFTER"\n',
      `outcome warning-runtime-check
      D written-target warning 10:19 unknown
      C copy-type out [integer] 10:19
      B copy-type out [integer] 10:19`,
    ],
    [
      "a choice's host option",
      'let out = askChoice 1, hostValue\nsay "AFTER"\n',
      "outcome valid\nB copy-type out [integer] 23:32",
    ],
    [
      "repeated projected copies",
      `${nested}let box = root.nested\nbox = root.nested\nbox = root.nested\nrepeat box.f0 {}\nrepeat box.f1 {}\n`,
      `outcome warning-runtime-check${copies}
      D integer-use warning 141:147 unknown
      D integer-use warning 158:164 unknown
      C integer-check box.f0 [integer] 141:147
      C integer-check box.f1 [integer] 158:164`,
    ],
    [
      "once-bound projected copies",
      `${nested}let stable = root.nested\nlet box = stable\nbox = stable\nbox = stable\nrepeat box.f0 {}\nrepeat box.f1 {}\n`,
      `outcome warning-runtime-check${copies}
      D integer-use warning 151:157 unknown
      D integer-use warning 168:174 unknown
      C integer-check box.f0 [integer] 151:157
      C integer-check box.f1 [integer] 168:174`,
    ],
    [
      "projected copies around a store below them",
      `${nested}let box = root.nested\nbox = root.nested\nroot.nested.f0 = 1\nbox = root.nested\nrepeat box.f0 {}\nrepeat box.f1 {}\n`,
      `outcome warning-runtime-check
      D written-target warning 31:75 later
      D written-target warning 66:69 unknown
      D written-target warning 86:97 later
      D written-target warning 104:115 later
      D integer-use warning 177:183 unknown
      C copy-type root.nested.f0 [integer] 31:75
      C copy-type root.nested.f1 [integer] 66:69
      C copy-type box.f0 [integer] 86:97
      C copy-type box.f0 [integer] 104:115
      C integer-check box.f1 [integer] 177:183
      B copy-type raw [unknown] 10:19`,
    ],
    [
      "M1, the conditional store before the copies",
      `${nested}let box = {f0: null, f1: null}\nif raw != null {\n  root.nested.f0 = 1\n}\nbox = root.nested\nbox = root.nested\nrepeat box.f0 {}\nrepeat box.f1 {}\n`,
      conditional,
    ],
    [
      "M1, the conditional store between the copies",
      `${nested}let box = {f0: null, f1: null}\nbox = root.nested\nif raw != null {\n  root.nested.f0 = 1\n}\nbox = root.nested\nrepeat box.f0 {}\nrepeat box.f1 {}\n`,
      conditional,
    ],
    [
      "F3, two choice reads around an effectful call",
      choices("bump()\n"),
      "outcome warning-runtime-check\nD integer-use warning 172:173 call\nC null-check b [integer] 172:173",
    ],
    ["F3, two choice reads, no call between", choices(""), "outcome valid"],
    [
      "F3, an argument under its operand's guard",
      `let root = {f: 2.5}\n${use}if root != null and use(root) {\n  say "yes"\n}\n`,
      "outcome warning-runtime-check\nD written-target warning 57:60 branch\nC copy-type n [integer] 57:60",
    ],
    [
      "F3, an argument under no guard",
      `let root = {f: 2.5}\n${use}if use(root) {\n  say "yes"\n}\n`,
      "outcome compile-error\nD written-target error 57:60 -",
    ],
    [
      "a named key read before and after a call storing to it, in one literal",
      "global root = 1\nfunction bump {\n  root = 2.0\n  return 0\n}\nlet box = [root, bump(), root]\nrepeat box[2] {}\n",
      `outcome warning-runtime-check
      D integer-use warning 96:102 call
      C integer-check box.element [integer] 96:102`,
    ],
    [
      "a read after a call registering a handler that stores the key, in one literal (Codex r25 F1)",
      'let n = 1\nfunction register {\n  showPermanentButton "Change" { n = 1.5 }\n  return 0\n}\nlet xs = [n, register(), n]\nrepeat xs[2] {}\n',
      `outcome warning-runtime-check
      D integer-use warning 121:126 member
      C integer-check xs.element [integer] 121:126`,
    ],
    [
      "both reads after the registration (Codex r25 F1's control)",
      'let n = 1\nfunction register {\n  showPermanentButton "Change" { n = 1.5 }\n  return 0\n}\nregister()\nlet xs = [n, 0, n]\nrepeat xs[2] {}\n',
      `outcome warning-runtime-check
      D integer-use warning 123:128 member
      C integer-check xs.element [integer] 123:128`,
    ],
  ];
})();

/** One source of `WRITTEN_COPY_MATRIX`: its place, the domain per level and the host values that fit and misfit. */
export interface WrittenCopyCase {
  readonly name: string;
  readonly source: string;
  /** The binding the host value lands in: the written one itself, or its copy. */
  readonly place: string;
  /** The written domain at each level from the place's root down, `null` included where written. */
  readonly levels: readonly (readonly string[])[];
  /** The checked type of the store bringing the host value, as written. */
  readonly checked: string;
  /**
   * The store bringing the host value: its statement's span, and where a bad value stops: its value's, or the host
   * cell's where a literal is stored whole into the written place (r4-509).
   */
  readonly store: string;
  readonly value: string;
  readonly fits: readonly SerializableRuntimeValue[];
  readonly misfits: readonly SerializableRuntimeValue[];
}

/**
 * The written-copy matrix (A4, F17b, ADR 0021 1.3: a place a written type decides, directly or through a copy, admits
 * the written domain at every collection level, `null` included; the kinds stored never narrow it). Each expectation is
 * the declared type's.
 */
export const WRITTEN_COPY_MATRIX: readonly WrittenCopyCase[] = (() => {
  const kinds = {
    integer: { literal: "1", fits: 2, misfits: [2.5, "text"] },
    number: { literal: "1.5", fits: 2.5, misfits: ["text"] },
    string: { literal: '"a"', fits: "b", misfits: [2] },
    boolean: { literal: "true", fits: false, misfits: ["text"] },
  } as const;
  const wrap = (text: string, depth: number): string =>
    "[".repeat(depth) + text + "]".repeat(depth);
  const out: WrittenCopyCase[] = [];
  const add = (
    name: string,
    lines: readonly string[],
    place: string,
    hostLine: string,
    value: string,
    levels: readonly (readonly string[])[],
    checked: string,
    fits: readonly SerializableRuntimeValue[],
    misfits: readonly SerializableRuntimeValue[],
    cellDepth = 0,
  ): void => {
    const source = `${[...lines, 'say "DONE"', "exit"].join("\n")}\n`;
    const start = source.indexOf(`${hostLine}\n`);
    const end = start + hostLine.length;
    out.push({
      name,
      source,
      place,
      levels,
      checked,
      store: `${start}:${end}`,
      value: `${end - value.length + cellDepth}:${end - cellDepth}`,
      fits,
      misfits,
    });
  };
  for (const [kind, { literal, fits, misfits }] of Object.entries(kinds))
    for (const depth of [0, 1, 2, 3])
      for (const nullable of [true, false])
        for (const decision of ["written", "early copy", "later copy"] as const)
          for (const host of ["direct", "named", "index-held"] as const) {
            const type = `${"list[".repeat(depth)}${kind}${nullable ? "?" : ""}${"]".repeat(depth)}`;
            const value = wrap(
              host === "direct" ? "hostValue" : host === "named" ? "h" : "[hostValue][0]",
              depth,
            );
            const lines = [
              ...(host === "named" ? ["let h = hostValue"] : []),
              `let typed: ${type} = ${wrap(literal, depth)}`,
            ];
            const hostLine =
              decision === "written"
                ? `typed = ${value}`
                : decision === "early copy"
                  ? `copy = ${value}`
                  : `let copy = ${value}`;
            if (decision === "written") lines.push(hostLine);
            else if (decision === "early copy") lines.push("let copy = typed", hostLine);
            else lines.push(hostLine, "copy = typed");
            const scalar = nullable ? [kind, "null"] : [kind];
            add(
              `${type}, ${decision}, ${host}`,
              lines,
              decision === "written" ? "typed" : "copy",
              hostLine,
              value,
              [...Array.from({ length: depth }, () => ["list"]), scalar],
              `${"list<".repeat(depth)}${scalar.join("|")}${">".repeat(depth)}`,
              nullable ? [null, fits] : [fits],
              nullable ? misfits : [null, ...misfits],
              decision === "written" ? depth : 0,
            );
          }
  const list = (items: readonly SerializableRuntimeValue[]): SerializableRuntimeValue => ({
    kind: "list",
    items: [...items],
  });
  for (const [order, lines] of [
    ["early copy", ["let copy = typed", "copy = [hostValue]"]],
    ["later copy", ["let copy = [hostValue]", "copy = typed"]],
  ] as const) {
    add(
      `list[integer?] from an empty original, ${order}`,
      ["let typed: list[integer?] = []", ...lines],
      "copy",
      lines[order === "early copy" ? 1 : 0],
      "[hostValue]",
      [["list"], ["integer", "null"]],
      "list<integer|null>",
      [null, 2],
      [2.5, "text"],
    );
    add(
      `list[list[integer]?], an optional inner list, ${order}`,
      ["let typed: list[list[integer]?] = [[1]]", ...lines],
      "copy",
      lines[order === "early copy" ? 1 : 0],
      "[hostValue]",
      [["list"], ["list", "null"], ["integer"]],
      "list<list<integer>|null>",
      [null, list([2])],
      [list([null]), list(["text"]), 2],
    );
    add(
      `list[list[integer?]?], optional elements of an optional inner list, ${order}`,
      ["let typed: list[list[integer?]?] = [[1]]", ...lines],
      "copy",
      lines[order === "early copy" ? 1 : 0],
      "[hostValue]",
      [["list"], ["list", "null"], ["integer", "null"]],
      "list<list<integer|null>|null>",
      [null, list([2]), list([null])],
      [list(["text"]), 2],
    );
  }
  // (`docs/TESTING.md`, "Sampled sweeps": every kind, depth, nullability and decision, their three host forms in turn,
  // so any three axes meet in every way; the fixed shapes after them each time; all under `SWEEP`)
  const host = (at: number): number =>
    ((Math.floor(at / 3) % 3) +
      (Math.floor(at / 9) % 2) +
      (Math.floor(at / 18) % 4) +
      Math.floor(at / 72)) %
    3;
  return out.filter((_, at) => SWEEP || at >= 288 || at % 3 === host(at));
})();

/*
 * #1188's witnesses, each a name, its program before its final `exit` and its exact record: the cells test compares
 * them in both orders, the sharing differential runs them (the cells test's comment lists what each is).
 */
export const HOT_CANDIDATE_WITNESSES: readonly (readonly [string, string, string])[] = [
  [
    "rule (a) form 1: a list whose elements still disagree after a rejected element is ignored",
    "let count:integer=11\n" +
      'let parcel={meta:{score:count},label:"ok"}\n' +
      'let broken=[{meta:{score:false},label:"ok"},parcel]\n' +
      "let capsule={value:broken.first}\n" +
      "let relay=capsule\n" +
      "let picked=relay.value\n" +
      "let final=[picked.meta,parcel.meta]\n",
    `outcome compile-error
    D written-target error 108:114 -
    D written-target error 213:224 -`,
  ],
  [
    "rule (a) form 2: no warning or check about a rejected value",
    "let unit:integer | string=7\n" +
      "let wide={f:unit}\n" +
      "let wide2={f:unit}\n" +
      "let inner=[{f:true},wide]\n" +
      "let result=[inner.first,wide2]\n",
    `outcome compile-error
    D written-target error 85:89 -
    D written-target error 115:120 -`,
  ],
  [
    "rule (a) form 3: a later store against the surviving type",
    "let count:integer=11\n" +
      "let parcel={score:count}\n" +
      "let broken=[{score:false},parcel]\n" +
      "let capsule={value:broken.first}\n" +
      "let relay=capsule\n" +
      "let final=relay.value\n" +
      "final=parcel\n",
    `outcome compile-error
    D written-target error 72:78 -
    D written-target error 159:165 -`,
  ],
  [
    "rule (a) form 3: a rejected list's surviving value against the receiving place's type",
    "let sample:integer=29\n" +
      "let parcel={weight:sample}\n" +
      "let damaged=[{weight:false},parcel]\n" +
      "let outcome=parcel\n" +
      "outcome=damaged.first\n",
    `outcome compile-error
    D written-target error 77:83 -
    D written-target error 112:125 -`,
  ],
  [
    "a whole cycle split by its two rejected copies",
    "let nvalue:integer=23\n" +
      'let wordvalue:string="s"\n' +
      "let left={f:nvalue}\n" +
      "let right={f:wordvalue}\n" +
      "left=right\n" +
      "right=left\n" +
      "let box={a:left,b:right}\n" +
      "let final=[box.a,box.b]\n",
    `outcome compile-error
    D written-target error 96:101 -
    D written-target error 108:112 -
    D written-target error 155:160 -`,
  ],
  [
    // (the copies widen to `number` at the fraction's store, V30 §12, #4262)
    "a fed cycle whose feeder's fraction widens it",
    "let amount:integer=29\n" +
      "let origin={f:amount}\n" +
      "let fractional={f:1.75}\n" +
      "let inlet=origin\n" +
      "inlet=fractional\n" +
      "let a0=inlet\n" +
      "let a1=a0\n" +
      "let a2=a1\n" +
      "a0=a2\n" +
      "let final=[fractional,a2]\n",
    `outcome valid`,
  ],
  [
    "a literal deciding by a copy its merge place contains",
    "let typed:integer=4\n" +
      "let s={x:1.5}\n" +
      "let y={x:typed}\n" +
      "let d=s\n" +
      "d=y\n" +
      "let b=[y,d]\n",
    `outcome warning-runtime-check
    D written-target warning 68:73 member
    C copy-type b.element.x [integer] 68:73`,
  ],
  [
    "a live nested union",
    "let score:integer | string=13\n" +
      "let source={score:score}\n" +
      "let grid=[{rows:[{score:false}]},{rows:[source]}]\n" +
      "let final=[grid.first.rows.first,source]\n",
    `outcome compile-error
    D written-target error 88:103 -
    D written-target error 138:144 -`,
  ],
  // (the list's type is the one all its elements fit, in either order, #2289: `[a1, a0]` gives the record `[a0, a1]`
  // gave before #2289, one error at `a0` in the list and `a1=a2` an error)
  [
    "a whole-copy ring whose members decide two properties differently, two of them in a list (Astra's review B1 of #1311)",
    "let ti:integer=7\n" +
      'let ts:string="s"\n' +
      "let a0={f:1.5,g:ti}\n" +
      "let a1={f:1.5,g:true}\n" +
      "let a2={f:ts,g:true}\n" +
      "a2=a0\n" +
      "a0=a1\n" +
      "a1=a2\n" +
      "let pair=[a1,a0]\n",
    `outcome compile-error
    D written-target error 101:103 -
    D written-target error 101:103 -
    D written-target error 107:109 -
    D written-target error 113:115 -
    D written-target error 129:131 -`,
  ],
  // (in either order of the list, #2289: the union's copies take its member, so `a2=a0`'s number widens `a2.g` and the
  // list's `g` joins as numbers (V30 §12, #4262); its `f` errs at the later element)
  [
    "the same ring through a written union",
    "let ti:integer=7\n" +
      "let tu:integer | string=7\n" +
      "let a0={f:tu,g:1.5}\n" +
      "let a1={f:true,g:tu}\n" +
      "let a2={f:ti,g:tu}\n" +
      "a0=a1\n" +
      "a1=a2\n" +
      "a2=a0\n" +
      "let pair=[a1,a0]\n",
    `outcome compile-error
    D written-target error 106:108 -
    D written-target error 112:114 -
    D written-target error 134:136 -`,
  ],
  [
    "a load default's contributor beside a shared record in two lists, the first fitting (Astra's PR review B1)",
    "let t:integer=7\n" +
      "let peer={x:t}\n" +
      "let good={x:1}\n" +
      'let bad={x:"bad"}\n' +
      'let first=[load("one", default:good),peer]\n' +
      'let second=[load("two", default:bad),peer]\n',
    `outcome compile-error
    D written-target error 144:148 -
    B copy-type first.element [object] 75:100
    B copy-type second.element [object] 119:143`,
  ],
  [
    "the same two lists in the other order",
    "let t:integer=7\n" +
      "let peer={x:t}\n" +
      "let good={x:1}\n" +
      'let bad={x:"bad"}\n' +
      'let second=[load("two", default:bad),peer]\n' +
      'let first=[load("one", default:good),peer]\n',
    `outcome compile-error
    D written-target error 101:105 -
    B copy-type second.element [object] 76:100
    B copy-type first.element [object] 118:143`,
  ],
  [
    "a fromJson default's contributor in two sets",
    "let t:integer=7\n" +
      "let peer={x:t}\n" +
      "let good={x:1}\n" +
      'let bad={x:"bad"}\n' +
      "let first=set[fromJson(hostValue, default:good, files:false),peer]\n" +
      "let second=set[fromJson(hostValue, default:bad, files:false),peer]\n",
    `outcome compile-error
    D written-target error 192:196 -
    B copy-type first.element [object] 78:124
    B copy-type second.element [object] 146:191`,
  ],
  [
    "a load default's contributor after the shared record in two dicts",
    "let t:integer=7\n" +
      "let peer={x:t}\n" +
      "let good={x:1}\n" +
      'let bad={x:"bad"}\n' +
      'let first=dict{a:peer,b:load("one", default:good)}\n' +
      'let second=dict{a:peer,b:load("two", default:bad)}\n',
    `outcome compile-error
    D written-target error 140:164 -
    B copy-type first.entry [object] 88:113
    B copy-type second.entry [object] 140:164`,
  ],
  [
    "a load default's contributor in a nested position",
    "let t:integer=7\n" +
      "let peer={x:t}\n" +
      "let good={x:1}\n" +
      'let bad={x:"bad"}\n' +
      'let first=[{inner:load("one", default:good)},{inner:peer}]\n' +
      'let second=[{inner:load("two", default:bad)},{inner:peer}]\n',
    `outcome compile-error
    D written-target error 168:180 -
    B copy-type first.element [object] 82:107
    B copy-type second.element [object] 142:166`,
  ],
  [
    "a fromJson default's contributor in a nested position",
    "let t:integer=7\n" +
      "let peer={x:t}\n" +
      "let good={x:1}\n" +
      'let bad={x:"bad"}\n' +
      "let first=[{inner:fromJson(hostValue, default:good, files:false)},{inner:peer}]\n" +
      "let second=[{inner:fromJson(hostValue, default:bad, files:false)},{inner:peer}]\n",
    `outcome compile-error
    D written-target error 210:222 -
    B copy-type first.element [object] 82:128
    B copy-type second.element [object] 163:208`,
  ],
];

/*
 * The bounded admission repairs' witnesses (#1078, #1194), each a name, its program before its final `exit` and its
 * exact record: the cells test compares them in both orders, the sharing differential runs them (the cells test's
 * comment lists what each is).
 */
export const BOUNDED_ADMISSION_WITNESSES: readonly (readonly [string, string, string])[] = [
  [
    "A8: a narrowed selection's identity apart from a class, by first",
    "let normal={x:1,y:1}\n" +
      'let root={x:"bad",y:1}\n' +
      "if root.y is integer {\n" +
      " let out=[normal,[root].first]\n" +
      " say out[1].x\n" +
      "}\n",
    `outcome compile-error
    D written-target error 84:96 -`,
  ],
  [
    "A8: a narrowed selection's identity apart from a class, by first, before the object",
    "let normal={x:1,y:1}\n" +
      'let root={x:"bad",y:1}\n' +
      "if root.y is integer {\n" +
      " let out=[[root].first,normal]\n" +
      " say out[0].x\n" +
      "}\n",
    `outcome compile-error
    D written-target error 90:96 -`,
  ],
  [
    "A8: a narrowed selection's identity apart from a class, by index",
    "let normal={x:1,y:1}\n" +
      'let root={x:"bad",y:1}\n' +
      "if root.y is integer {\n" +
      " let out=[normal,[root][0]]\n" +
      " say out[1].x\n" +
      "}\n",
    `outcome compile-error
    D written-target error 84:93 -`,
  ],
  [
    "A8: a narrowed selection's identity apart from a class, by get",
    "let normal={x:1,y:1}\n" +
      'let root={x:"bad",y:1}\n' +
      "if root.y is integer {\n" +
      " let out=[normal,[root].get(0,default:normal)]\n" +
      " say out[1].x\n" +
      "}\n",
    `outcome compile-error
    D written-target error 84:112 -`,
  ],
  [
    "A8: method results of one class, the object last",
    "let root={f0:1,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let out=[[a0].count(a0),[a1].count(a1),root]\n" +
      "repeat out[0].f0 {}\n",
    `outcome compile-error
    D written-target error 84:88 -
    D member-read error 97:106 -`,
  ],
  [
    "A8: method results of one class, the object first",
    "let root={f0:1,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let out=[root,[a0].count(a0),[a1].count(a1)]\n" +
      "repeat out[0].f0 {}\n",
    `outcome compile-error
    D written-target error 59:73 -
    D written-target error 74:88 -`,
  ],
  [
    "A8: conversions of one class, the object last",
    "let root={f0:1,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let out=[toInteger(a0.f0,default:0),toInteger(a1.f0,default:0),root]\n" +
      "repeat out[0].f0 {}\n",
    `outcome compile-error
    D written-target error 108:112 -
    D member-read error 121:130 -`,
  ],
  [
    "A8: conversions of one class, the object first",
    "let root={f0:1,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let out=[root,toInteger(a0.f0,default:0),toInteger(a1.f0,default:0)]\n" +
      "repeat out[0].f0 {}\n",
    `outcome compile-error
    D written-target error 59:85 -
    D written-target error 86:112 -`,
  ],
  [
    "A8: the object between two results of one class",
    "let root={f0:1,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let out=[[a0].count(a0),root,[a1].count(a1)]\n" +
      "let again=[out[1],root]\n" +
      "repeat out[0].f0 {}\n",
    `outcome compile-error
    D written-target error 69:73 -
    D written-target error 108:112 -
    D member-read error 121:130 -`,
  ],
  [
    "A8: two literals of one class landing in one place",
    "let root={f0:1,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let xs=[[a0].count(a0),root]\n" +
      "xs=[root,[a1].count(a1)]\n" +
      "repeat xs[0].f0 {}\n",
    `outcome compile-error
    D written-target error 68:72 -
    D written-target error 78:82 -
    D written-target error 83:97 -
    D member-read error 106:114 -`,
  ],
  [
    "A8: conversions of one class beside written text, in either order",
    'let word:string="w"\n' +
      "let root={f0:word,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let out=[toInteger(a0.f1,default:0),toInteger(a1.f1,default:0),root.f0]\n" +
      "let back=[root.f0,toInteger(a0.f1,default:0),toInteger(a1.f1,default:0)]\n",
    `outcome compile-error
    D written-target error 131:138 -
    D written-target error 158:184 -
    D written-target error 185:211 -`,
  ],
  [
    "A8: lists of one class beside a list of the object, in either order",
    "let root={f0:1,f1:{g:1}}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let b0=[a0.f1]\n" +
      "let b1=[a1.f1]\n" +
      "let out=[b0,b1,[root]]\n" +
      "let other=[[root],b0,b1]\n" +
      "repeat out[0][0].g {}\n",
    `outcome warning-runtime-check
    D member-read warning 134:145 missing
    D integer-use warning 134:145 missing
    C null-check out.element.element [non-null] 134:145
    C integer-check out.element.element.g [integer] 134:145`,
  ],
  [
    "A8: method results of one class beside an object holding host data",
    "let raw=hostValue\n" +
      "let root={f0:1,f1:raw}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      "let out=[[a0].count(a0),[a1].count(a1),root]\n" +
      "repeat out[2].f1 {}\n",
    `outcome compile-error
    D written-target error 104:108 -
    D member-read error 117:126 -`,
  ],
  [
    "A8: objects of one class holding the object, beside one that differs below, last",
    "let root={f0:1,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      'let out=[{g:a0},{g:a1},{g:{f0:"x",f1:1}}]\n' +
      "repeat out[0].g.f0 {}\n",
    `outcome compile-error
    D written-target error 75:78 -`,
  ],
  [
    "A8: objects of one class holding the object, beside one that differs below, first",
    "let root={f0:1,f1:1}\n" +
      "let a0=root\n" +
      "let a1=root\n" +
      'let out=[{g:{f0:"x",f1:1}},{g:a0},{g:a1}]\n' +
      "repeat out[0].g.f0 {}\n",
    `outcome compile-error
    D written-target error 72:78 -
    D written-target error 79:85 -
    D integer-use error 94:105 -`,
  ],
  [
    "A1, A4: copies of a written type through an optional level",
    "let typed:list[list[list[integer]?]]=[]\n" +
      "let out=typed\n" +
      "out=typed\n" +
      "out=[[null]]\n" +
      'out=[[["x"]]]\n',
    `outcome compile-error
    D written-target error 84:87 -`,
  ],
  [
    "A1, A4: copies of a written type with a union element",
    "let typed:list[list[integer | string]]=[]\n" +
      "let out=typed\n" +
      "out=typed\n" +
      'out=[["two"]]\n' +
      "out=[[true]]\n",
    `outcome compile-error
    D written-target error 86:90 -`,
  ],
  [
    "A1, A4: copies of a written type with an optional leaf",
    "let typed:list[list[integer?]]=[]\n" +
      "let out=typed\n" +
      "out=typed\n" +
      "out=[[null],[2]]\n" +
      'out=[["x"]]\n',
    `outcome compile-error
    D written-target error 81:84 -`,
  ],
  [
    "A1, A4: copies of an open element type and of a deep written type",
    "let typed:list[list]=[]\n" +
      "let out=typed\n" +
      "out=typed\n" +
      "out=[[1]]\n" +
      'out=[["x"]]\n' +
      "let deep:list[list[list[integer]]]=[]\n" +
      "let copy=deep\n" +
      "copy=deep\n" +
      'copy=[[["y"]]]\n',
    // (a copy of the open element type is typed as its value, V30 §12, #4262)
    `outcome compile-error
    D written-target error 64:67 -
    D written-target error 140:143 -`,
  ],
  [
    "A5: copies of one preset, each storing its own property",
    'let flag=askChoice "flag"\n' +
      "let initial={nest:{p0:0,p1:0,p2:0}}\n" +
      "let state=initial\n" +
      "let c0=initial\n" +
      'c0.nest.p0="bad"\n' +
      "if flag {state=c0}\n" +
      "let c1=initial\n" +
      'c1.nest.p1="bad"\n' +
      "if flag {state=c1}\n" +
      "let c2=initial\n" +
      'c2.nest.p2="bad"\n' +
      "if flag {state=c2}\n" +
      "let sink0:integer=state.nest.p0\n" +
      "let sink1:integer=state.nest.p1\n" +
      "let sink2:integer=state.nest.p2\n",
    `outcome compile-error
    D written-target error 106:111 -
    D written-target error 157:162 -
    D written-target error 208:213 -`,
  ],
  [
    "A5: copies storing one property and the object above it",
    'let flag=askChoice "flag"\n' +
      "let initial={nest:{p0:0,p1:0}}\n" +
      "let state=initial\n" +
      "let c0=initial\n" +
      'c0.nest.p0="bad"\n' +
      "if flag {state=c0}\n" +
      "let c1=initial\n" +
      "c1.nest.p0=2\n" +
      "if flag {state=c1}\n" +
      "let c2=initial\n" +
      "c2.nest={p0:true,p1:1}\n" +
      "if flag {state=c2}\n" +
      "let sink0:integer=state.nest.p0\n" +
      "let sink1:integer=state.nest.p1\n" +
      "let whole=state.nest\n",
    `outcome compile-error
    D written-target error 101:106 -
    D written-target error 200:204 -`,
  ],
  [
    "A5: a chain of preset copies joined again",
    'let flag=askChoice "flag"\n' +
      "let initial={nest:{p0:0,p1:0}}\n" +
      "let c0=initial\n" +
      'c0.nest.p1="bad"\n' +
      "let state=c0\n" +
      "let c1=state\n" +
      "c1.nest.p0=false\n" +
      "let other=c1\n" +
      "if flag {other=c0}\n" +
      "let sink0:integer=other.nest.p0\n" +
      "let sink1:integer=other.nest.p1\n",
    `outcome compile-error
    D written-target error 83:88 -
    D written-target error 126:131 -`,
  ],
];
