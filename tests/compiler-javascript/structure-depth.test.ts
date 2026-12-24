import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { skipping } from "../helpers/core-refusals.js";
import { emittedSession, saidTexts } from "../helpers/type-core/emitted-build.js";

const test = skipping(baseTest, import.meta.url);

// The generated module's nesting bound (`docs/RESOURCE-LIMITS.md`, `compiler.generator-structure-depth`): the deepest
// source of each kind of level compiles and generates in both forms; one unit more is `TSC013` at the instruction that
// passes the bound, in its own file, and no plan (owner, 2026-12-03, #5262).

const TEXT =
  "This script nests code too deeply to play: at most 64 levels, and each `if` counts as two. Reduce the nesting here.";

type Files = Readonly<Record<string, string>>;
/** A file's path and the source range of the refused instruction. */
type Place = readonly [path: string, start: number, end: number];

const wrap =
  (open: string, close: string, body = 'say "in", instant\n') =>
  (n: number): string =>
    `${open.repeat(n)}${body}${close.repeat(n)}`;
/** The offset of the `k`th `text` of `source`, from 1. */
function nth(source: string, text: string, k: number): number {
  let at = -1;
  for (let found = 0; found < k; found += 1) at = source.indexOf(text, at + 1);
  assert.ok(at >= 0, `${text} #${k}`);
  return at;
}
/** The range of `text`, the `k`th of the main file, from `skip` characters into it. */
const occurrence =
  (text: string, k: number, skip = 0) =>
  (files: Files): Place => {
    const at = nth(files["main.tease"]!, text, k) + skip;
    return ["main.tease", at, at - skip + text.length];
  };
/** The statement of the main file that starts at the `k`th `start`, to the `}` that closes it. */
const statement =
  (start: string, k: number) =>
  (files: Files): Place => {
    const source = files["main.tease"]!;
    const from = nth(source, start, k);
    let open = 0;
    for (let at = from; at < source.length; at += 1) {
      if (source[at] === "{") open += 1;
      if (source[at] === "}" && --open === 0) return ["main.tease", from, at + 1];
    }
    return assert.fail(start);
  };
/** The line of `path` that starts with `start`. */
const line =
  (start: string, path = "main.tease") =>
  (files: Files): Place => {
    const source = files[path]!;
    const from = source.indexOf(start);
    return [path, from, source.indexOf("\n", from)];
  };

const X = "let x = 1\n";
const HG = "let h = randomInteger(0..1) == 1\nlet g = randomInteger(0..1) == 1\n";
const MORE = "let n = 0\nfunction more {\n  wait 1 s\n  n = n + 1\n  return n <= 100\n}\n";
const alternating = (n: number): string => {
  let text = "h";
  for (let at = 0; at < n; at += 1)
    text = `${at % 2 === 0 ? "g" : "h"} ${at % 2 === 0 ? "and" : "or"} (${text})`;
  return text;
};
const otherwiseAnd = (n: number): string => {
  let text = "h";
  for (let at = 0; at < n; at += 1)
    text = at % 2 === 0 ? `b otherwise (${text})` : `h and (${text})`;
  return text;
};
const loads = (n: number): string =>
  `${Array.from({ length: n }, (_, at) => `load("k${at}", default: `).join("")}1${")".repeat(n)}`;

/**
 * Each kind of level: the most units the bound admits (64 ÷ its levels per unit, as the generator's README counts them),
 * its source, where one unit more is refused, and whether it declares host values `h` and `g` (a checked `otherwise`).
 */
const KINDS: readonly (readonly [
  string,
  number,
  (n: number) => Files,
  (files: Files) => Place,
  "host globals"?,
])[] = [
  [
    "if",
    32,
    (n) => ({ "main.tease": `${X}${wrap("if x > 0 {\n", "}\n")(n)}exit` }),
    occurrence("x > 0", 33),
  ],
  [
    "else way",
    32,
    (n) => ({ "main.tease": `${X}${wrap("if x < 0 {\n} else {\n", "}\n")(n)}exit` }),
    occurrence("x < 0", 33),
  ],
  [
    // Its condition stands before the `if`, at the depth around it; here it opens two blocks.
    "an if's condition",
    32,
    (n) => ({ "main.tease": `${X}${wrap("if x > 0 and (x < 9 or x > 0) {\n", "}\n")(n)}exit` }),
    occurrence("x > 0 and (x < 9 or x > 0)", 33),
  ],
  [
    "else if way",
    32,
    (n) => ({ "main.tease": `${X}${wrap("if x < 0 {\n} else if x > 0 {\n", "}\n")(n)}exit` }),
    occurrence("x < 0", 33),
  ],
  [
    "switch case",
    32,
    (n) => ({ "main.tease": `${X}${wrap("switch x {\ncase 1 {\n", "}\n}\n")(n)}exit` }),
    occurrence("case 1", 33, 5),
  ],
  [
    "if in a function",
    32,
    (n) => ({
      "main.tease": `function work {\n${X}${wrap("if x > 0 {\n", "}\n")(n)}}\nwork()\nexit`,
    }),
    occurrence("x > 0", 33),
  ],
  [
    "parameter default, then ifs",
    32,
    (n) => ({
      "main.tease": `function work(a: integer = 1) {\n${wrap("if a > 0 {\n", "}\n")(n)}}\nwork()\nexit`,
    }),
    occurrence("a > 0", 33),
  ],
  [
    // Two loops inside the deepest ifs (`control.test.ts` before #5262).
    "loops inside ifs",
    31,
    (n) => ({
      "main.tease": `${X}${wrap("if x > 0 {\n", "}\n", 'repeat 1 {\nrepeat 1 {\nsay "in", instant\n}\n}\n')(n)}exit`,
    }),
    statement("repeat", 1),
  ],
  [
    // The first way of an `else if` chain, two levels as an `if`'s body, holds ifs and two loops.
    "ifs and loops in an else if chain's first way",
    30,
    (n) => ({
      "main.tease": `${X}if x < 0 {\n${wrap("if x > 0 {\n", "}\n", 'repeat 1 {\nrepeat 1 {\nsay "in", instant\n}\n}\n')(n)}} else if x > 5 {\nsay "g", instant\n}\nexit`,
    }),
    statement("repeat", 1),
  ],
  [
    // The default's instructions stand inside its construct, one level in; the bind is at the parameter.
    "a parameter's default",
    63,
    (n) => ({
      "main.tease": `function work(a: integer = ${loads(n)}) {\nsay a, instant\n}\nwork()\nexit`,
    }),
    (files) => {
      const at = files["main.tease"]!.indexOf("a: integer");
      return ["main.tease", at, at + `a: integer = ${loads(64)}`.length];
    },
  ],
  [
    // A `repeat`'s count and a `for`'s collection stand before the loop, at the depth around it.
    "a repeat's count",
    62,
    (n) => ({
      "main.tease": `${wrap("repeat 1 {\n", "}\n", `repeat ${loads(2)} {\nsay "in", instant\n}\n`)(n)}exit`,
    }),
    statement("repeat load", 1),
  ],
  [
    "a for's collection",
    62,
    (n) => ({
      "main.tease": `${wrap("repeat 1 {\n", "}\n", `for v in [${loads(2)}] {\nsay v, instant\n}\n`)(n)}exit`,
    }),
    statement("for v", 1),
  ],
  [
    "if in a button's block",
    32,
    (n) => ({
      "main.tease": `${X}showPermanentButton "B" {\n${wrap("if x > 0 {\n", "}\n")(n)}}\nexit`,
    }),
    occurrence("x > 0", 33),
  ],
  [
    "repeat",
    64,
    (n) => ({ "main.tease": `${wrap("repeat 1 {\n", "}\n")(n)}exit` }),
    statement("repeat", 65),
  ],
  [
    "while",
    64,
    (n) => ({ "main.tease": `${wrap("while true {\n", "break\n}\n")(n)}exit` }),
    statement("while", 65),
  ],
  [
    // Its condition stands inside the loop, one level deeper than the `while`; here it opens two blocks.
    "a while's condition",
    62,
    (n) => ({ "main.tease": `${HG}${wrap("while h and (g or h) {\n", "break\n}\n")(n)}exit` }),
    statement("while", 63),
  ],
  [
    "while with a place in its head",
    64,
    (n) => ({ "main.tease": `${MORE}${wrap("while more() {\n", "}\n")(n)}exit` }),
    occurrence("more()", 65),
  ],
  [
    "and/or alternating",
    64,
    (n) => ({ "main.tease": `${HG}say ${alternating(n)}, instant\nexit` }),
    line("say "),
  ],
  [
    "otherwise/and alternating",
    64,
    (n) => ({ "main.tease": `${HG}let b: boolean? = null\nsay ${otherwiseAnd(n)}, instant\nexit` }),
    line("say "),
  ],
  [
    "a chain of one operator, one block",
    63,
    (n) => ({
      "main.tease": `${HG}${wrap("repeat 1 {\n", "}\n", "say h and g and h and g, instant\n")(n)}exit`,
    }),
    line("say "),
  ],
  [
    // The check on the whole fallback must run even when h decides it.
    "a checked fallback that needs its own block",
    62,
    (n) => ({
      "main.tease": `let item: integer? = g\n${wrap("repeat 1 {\n", "}\n", "say item otherwise (h otherwise 1), instant\n")(n)}exit`,
    }),
    line("say "),
    "host globals",
  ],
  [
    // Only h is checked. An exit on item can skip h and leave the shared block.
    "a checked leaf in a shared otherwise block",
    63,
    (n) => ({
      "main.tease": `let item: integer? = g\n${wrap("repeat 1 {\n", "}\n", "say (item otherwise h) otherwise 3, instant\n")(n)}exit`,
    }),
    line("say "),
    "host globals",
  ],
  [
    "conversion default",
    64,
    (n) => ({
      "main.tease": `let t = "x"\nsay ${"toInteger(t, default: ".repeat(n)}0${")".repeat(n)}, instant\nexit`,
    }),
    line("say "),
  ],
  [
    "load default",
    64,
    (n) => ({ "main.tease": `let v = ${loads(n)}\nsay v, instant\nexit` }),
    line("let v"),
  ],
  [
    "a global's initializer in another file",
    64,
    (n) => ({
      "main.tease": 'call "other.tease"\nexit',
      "other.tease": `say "other", instant\nglobal v = ${loads(n)}\nsay v, instant\nend`,
    }),
    line("global v", "other.tease"),
  ],
];

/** The plan of `files`, and their errors (with host globals, its warnings of the host values aside). */
const compiled = (files: Files, hosts?: "host globals") => {
  const sources = Object.entries(files).map(([path, source]) => ({ path, source }));
  const result = compileProject(sources, hosts === undefined ? {} : { globals: ["h", "g"] });
  return {
    plan: result.plan,
    errors: result.diagnostics.filter(({ severity }) => severity === "error"),
  };
};

test("the deepest code of each kind compiles and generates; one unit more is TSC013 at its place, in its file", () => {
  for (const [kind, deepest, source, place, hosts] of KINDS) {
    const admitted = compiled(source(deepest), hosts);
    assert.deepEqual(admitted.errors, [], kind);
    for (const form of ["release", "debug"] as const) {
      if (hosts === undefined) {
        generateJavaScript(admitted.plan!, form === "debug" ? { form } : {});
        continue;
      }
      const play = (h: string | number) =>
        emittedSession(admitted.plan!, form, { globals: { g: null, h } });
      const bad = play("red");
      assert.deepEqual(saidTexts(bad.run().events), [], kind);
      assert.equal(bad.view().failure?.code, "TSR058", kind);
      assert.deepEqual(saidTexts(play(4).run().events), ["4"], kind);
    }
    const files = source(deepest + 1);
    const refused = compiled(files, hosts);
    assert.deepEqual(
      {
        errors: refused.errors.map(({ code, path, span, message }) => [
          code,
          path,
          span.start.offset,
          span.end.offset,
          message,
        ]),
        planned: refused.plan !== null,
      },
      { errors: [["TSC013", ...place(files), TEXT]], planned: false },
      kind,
    );
  }
});
