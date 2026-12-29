import assert from "node:assert/strict";
import test from "node:test";
import { Project, ts } from "ts-morph";

import { messageWordDiagnostics } from "./check-message-words.mjs";

const FILE = "src/type-inference/core/result.ts";
const HEAD = [
  'interface Found { readonly message: string; readonly what: "key" | "bound"; readonly code: string }',
  "interface Owed { readonly target: string; readonly on?: string }",
  "declare const d: Found, e: Found, owed: Owed;",
  "declare const seen: Set<string>;",
];

/** The findings in `lines`, each by its line in them, with `listed` as the check's list. */
function reported(lines, listed = []) {
  const project = new Project({
    useInMemoryFileSystem: true,
    compilerOptions: { strict: true, target: ts.ScriptTarget.ES2023, lib: ["lib.es2023.d.ts"] },
  });
  project.createSourceFile(`/repo/${FILE}`, [...HEAD, ...lines, "export {};"].join("\n"));
  return messageWordDiagnostics(project.getProgram().compilerObject, "/repo", listed).map(
    ({ line, message }) => (line === 1 ? message : line - HEAD.length),
  );
}
const each = (lines) => lines.map((_, index) => index + 1);

test("refuses a comparison with a message, a refusal or a check's label, a search in one and a key made of one", () => {
  const lines = [
    'export const a = d.message === "Use it";',
    'export const b = d.message.includes("outside") || true;',
    "export const c = /outside/.test(d.message);",
    'export const f = owed.target.startsWith("n");',
    "export const g = d.message.length > 330;",
    "export const h = d.message[0];",
    "export const i = seen.has(`${d.code} ${d.message}`);",
    'export const j = ["a b"].includes(d.message);',
    "export const k = [d, e].sort((x, y) => (x.message < y.message ? -1 : 1));",
    'export const l = [d].map((x) => x.message).includes("a b");',
    "export const m = { sentence: d.message }.sentence.length;",
    'export function n(x: Found) { switch (x.message) { case "a b": return 1; } return 0; }',
  ];
  assert.deepEqual(
    reported(lines).filter((line, index, all) => all.indexOf(line) === index),
    each(lines),
  );
});

test("follows a message through a variable, a parameter, a result and a getter", () => {
  assert.deepEqual(
    reported([
      "const { message: words } = d;",
      'export const a = words.endsWith(".");',
      "function same(text: string) {",
      '  return text === "a b";',
      "}",
      "export const b = same(e.message);",
      "const wordsOf = (x: Found) => `${x.message}!`;",
      "export const c = wordsOf(d).length;",
      "class Row { constructor(readonly found: Found) {} get said() { return this.found.message; } }",
      "export const f = new Row(d).said.length;",
      "export const g = [d].map(wordsOf);",
      "class Kept { constructor(readonly words: string) {} }",
      'export const h = new Kept(d.message).words.includes("a b");',
      "const count = (of: (x: Found) => string) => of(d).length;",
      "export const i = count(wordsOf);",
    ]).sort((a, b) => a - b),
    [2, 4, 8, 10, 11, 13, 14],
  );
});

test("follows a sentence from the name that is put into a message, and one behind another type, name or cast", () => {
  assert.deepEqual(
    reported([
      'declare const problem: string, both: { readonly code: string } & Pick<Found, "message">;',
      "export const report = (text: string): Found => ({ ...d, message: text });",
      "export function place(said: string) {",
      '  if (said.startsWith("A call only")) return null;',
      "  return report(said);",
      "}",
      'export const a = both.message.includes("a b");',
      "const same = (left: unknown, right: unknown) => left === right;",
      "export const b = same(d.message, e.message);",
      'export const c = (d.message as "a b" | "c d") === "a b";',
      "export const tell = (say: (code: string, message: string) => void) => say(d.code, d.message);",
      "tell((code, message) => { if (message.endsWith(code)) throw new Error(code); });",
      'export const f = (x: unknown) => x instanceof Error && x.message.includes("not cover");',
    ])
      .filter((line, index, all) => all.indexOf(line) === index)
      .sort((x, y) => x - y),
    [4, 7, 8, 10, 12, 13],
  );
});

test("follows a message through a field, an assignment and a wider type, and back from a write", () => {
  const lines = [
    'export const a = { target: owed.target }.target.endsWith("n");',
    'export const b = { ...owed, target: owed.target }.target.endsWith("n");',
    'export const c = (kept.message = owed.target).endsWith("n");',
    'const e1: unknown = d.message; export const e2 = e1 === "a b";',
    'const f1 = (): unknown => d.message; export const f2 = f1() === "a b";',
    'const g1 = function g3() { return d.message; }; export const g2 = g1() === "a b";',
    'class H { readonly text = d.message; } export const h = new H().text === "a b";',
    'export const i = (said: string) => { kept.message = said; return said === "a b"; };',
    'export const j = (said: string): unknown => said === "a b" && { message: said satisfies string };',
    "export const k = (by: (text: string) => boolean) => by(d.message);",
    "export const l = { [d.message]: 1 };",
    'export class M { constructor(readonly what: string) { if (what === "a b") throw this; } }',
  ];
  assert.deepEqual(
    reported(["declare const kept: { message: string };", ...lines]).sort((x, y) => x - y),
    each(lines).map((line) => line + 1),
  );
});

test("lets a message be carried on, asked for, and a closed list of tags be compared", () => {
  assert.deepEqual(
    reported([
      'export const a = d.what === "key";',
      "export const b = { ...d, message: `${d.message} The end.` };",
      "export const c = owed.on === undefined ? null : owed;",
      "const said = (message: string): Found => ({ ...d, message });",
      "export const f = said(e.message);",
      "export const g = new Error(d.message);",
      'export const h = said([d.message, e.message].join(" ") || "None.");',
      'export const i = said([d, e].map((x) => x.message).join(" "));',
      'export const j = d.message === "" || owed.on == null ? null : said(d.message);',
      "interface Jump { readonly text: string }",
      "export const k = (jump: Jump, target: string) => (jump.text === target ? { target } : null);",
      "export const l = (x: RangeError) => { const { message } = x; return /call stack/.test(message); };",
    ]),
    [],
  );
});

test("a listed use passes, and its entry goes once the use is gone", () => {
  const use = [FILE, "early", "d.message < e.message", "6"];
  const lines = ["export const early = () => d.message < e.message;"];
  assert.deepEqual(reported(lines, [use]), []);
  // (each entry holds one use)
  assert.deepEqual(
    reported([...lines, ...lines.map((l) => l.replace("early", "late"))], [use]),
    [2],
  );
  assert.match(reported([], [use])[0], /no longer decides by a message: remove its entry/);
});
