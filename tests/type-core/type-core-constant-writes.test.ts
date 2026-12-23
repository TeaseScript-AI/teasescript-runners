import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A write through a constant (V30 §12, Constants): into its data an error, one that may reach a speaker or a handle
// instead a warning and a check when it runs, one that reaches either allowed.

const OPTIONS = { globals: ["outside"] };

/** Each diagnostic of `source`: its severity, its code and the text it stands at. */
function found(source: string): string[] {
  return compileSource(source, OPTIONS).diagnostics.map(
    ({ severity, code, span }) =>
      `${severity} ${code} ${source.slice(span.start.offset, span.end.offset)}`,
  );
}

test("the error names the write, the constant and its declaration, in another file too", () => {
  const copy = "Copy it into a 'let' variable to make changes.";
  const messages = (...sources: string[]) =>
    compileProject(
      sources.map((source, file) => ({ path: file === 0 ? "main.tease" : "setup.tease", source })),
    ).diagnostics.map(({ code, message }) => [code, message]);
  const settings = "const settings = { rounds: 3, locked: false }";
  assert.deepEqual(messages(`${settings}\nsettings.locked = true\nexit`), [
    [
      "TSV004",
      `Cannot change 'settings.locked' because 'settings' was declared with 'const' on line 1. ${copy}`,
    ],
  ]);
  assert.deepEqual(messages("settings.locked = true\nexit", `global ${settings}`), [
    [
      "TSV004",
      `Cannot change 'settings.locked' because 'settings' was declared with 'const' on line 1 of setup.tease. ${copy}`,
    ],
  ]);
});

test("each change of a constant's data is an error at what it changes", () => {
  for (const [source, ...expected] of [
    ["const groups = [[1, 2], [3, 4]]\ngroups[0][1] = 9\nexit", "error TSV004 groups[0][1]"],
    ["const xs = [1]\nxs[0] += 1\nexit", "error TSV004 xs[0]"],
    ["const xs = [2, 1]\nxs.sort()\nexit", "error TSV004 xs"],
    ['const d = dict{ a: 1 }\nd.remove("a")\nexit', "error TSV004 d"],
    // (a write to the name leaves the constant its value and its type)
    ["const rounds = 3\nrounds = 2.5\nrepeat rounds {}\nexit", "error TSV004 rounds"],
    [
      "const active = false\nif active { repeat 0.5 {} }\nfunction on { active = true }\nexit",
      "error TSV004 active",
      "warning TSV011 0.5",
    ],
    // (a set has no `addAll`: the call's own mistake)
    ["const s = set[1]\ns.addAll([2])\nexit", "error TSV043 s.addAll([2])"],
    // (the host gives data alone, V30 §25)
    ["const o = outside\no.n = 1\nexit", "error TSV004 o.n", "warning TSV043 o.n"],
    // (in a function that sees the constant, and in a timer's block that shares it)
    ["const o = { n: 1 }\nfunction f {\n    o.n = 2\n}\nf()\nexit", "error TSV004 o.n"],
    [
      "const o = { n: 1 }\ntimer async hidden 1 s {\n    o.n = 2\n}\nwait 2 s\nexit",
      "error TSV004 o.n",
    ],
    // (a change of a copy is lost before it can reach the constant, V30 §16)
    ["const s = set[[1]]\ns.first[0] = 2\nexit", "error TSV067 s.first[0]"],
    ["const s = set[[1]]\n(s.first).clear()\nexit", "error TSV067 (s.first)"],
  ])
    assert.deepEqual(found(source!), expected, source);
});

test("a write in code that cannot run is a warning", () => {
  // (ADR 0021 rule 1.11)
  assert.ok(
    found("const o = { n: 1 }\nfunction f {\n    o.n = 2\n}\nexit").includes("warning TSV004 o.n"),
  );
});

test("a handle can change through a constant", () => {
  assert.deepEqual(found('const m = say("a", instant)\nm.text = "b"\nexit'), []);
});

test("a write that may reach a handle or data is a warning, and its store names the constant", () => {
  const source =
    "function hurry(x) {\n    const own = x\n    own.remaining = 1 s\n}\nlet t = timer async hidden 30 s\nhurry(t)\nhurry({ remaining: 5 s })\nexit";
  const { plan, diagnostics } = compileSource(source);
  assert.deepEqual(
    diagnostics.flatMap((each) => (each.code === "TSV004" ? [[each.severity, each.message]] : [])),
    [
      [
        "warning",
        "'own' was declared with 'const' on line 2, so only a speaker or a handle, such as a timer's, can change through it. If 'own.remaining' belongs to other data here, the Tease stops with an error at this line. Copy 'own' into a 'let' variable to make changes.",
      ],
    ],
  );
  assert.deepEqual(
    plan!.instructions.flatMap((each) => (each.kind === "assign" ? [each.constantWrite] : [])),
    [{ path: "own.remaining", name: "own", line: 2, file: null }],
  );
});

test("a write through a constant says what it says through a variable, and its own beside it", () => {
  const hurry = (body: string, type: string, ...given: string[]) =>
    `function hurry(x${type}) {\n    const own = x\n    ${body}\n}\nlet t = timer async hidden 30 s\n${["t", ...given].map((each) => `hurry(${each})\n`).join("")}exit`;
  for (const [source, ...own] of [
    // (a property it does not have, and a value that does not fit it)
    ["const o = { n: 1 }\no.m = 2\no.n = true\nexit", "error TSV004 o.m", "error TSV004 o.n"],
    // (a read on the way, and a fault inside the value)
    ['const o = { child: 1 }\no.other.name = "b"\nexit', "error TSV004 o.other.name"],
    ['const o = { n: 2 }\no.n = [1, "b"].length\nexit', "error TSV004 o.n"],
    // (a timer's property that no script may set)
    [hurry("own.elapsed = 0 s", "", "{ elapsed: 5 s }"), "warning TSV004 own.elapsed"],
    // (a timer or null holds no data)
    [hurry("own.remaining = 1 s", ": timer?", "null")],
    [
      hurry("own.remaining = 1 s", "", "null", "{ remaining: 5 s }"),
      "warning TSV004 own.remaining",
    ],
  ]) {
    const variable = found(source!.replace("const", "let"));
    assert.notDeepEqual(variable, [], source);
    assert.deepEqual(found(source!).sort(), [...variable, ...own].sort(), source);
  }
});

test("the error stands where the analysis refuses the script for another form", () => {
  // (a speaker's alias, which the compiler does not take yet: the write's error is what the author can repair)
  assert.deepEqual(
    found(
      'const o = { n: 1 }\no.n = 2\nspeaker vera { firstName: "Vera" }\nlet p = vera\np.firstName = "Ada"\nexit',
    ),
    ["error TSV004 o.n"],
  );
});
