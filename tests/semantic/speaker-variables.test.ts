import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { playValid } from "../helpers/runtime/emitted-play.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const SPEAKERS = 'speaker vera { title: "Mistress" }\nspeaker anna { title: "Miss" }';

test("a variable, parameter, or loop variable that holds a speaker takes another speaker or null", () => {
  const cases: readonly (readonly [string, readonly string[], (readonly string[])?])[] = [
    [
      "let current = vera\ncurrent = anna\nsay current.title\nsay vera.title",
      ["Miss", "Mistress"],
      ["TSV043", "TSV043"],
    ],
    ["let current: speaker? = vera\ncurrent = null\nsay current == null", ["true"]],
    ["let current = null\ncurrent = vera\ncurrent = null\nsay current == null", ["true"]],
    [
      "function greet(who: speaker?) {\n    who = anna\n    say who.title\n    who = null\n    say who == null\n}\ngreet(vera)\nsay vera.title",
      ["Miss", "true", "Mistress"],
      ["TSV043", "TSV043"],
    ],
    [
      "for who in [vera, anna] {\n    who = anna\n    say who.title\n}",
      ["Miss", "Miss"],
      ["TSV043"],
    ],
    [
      "function pick: speaker {\n    return vera\n}\nlet current = pick()\ncurrent = anna\nsay current.title",
      ["Miss"],
      ["TSV043"],
    ],
  ];
  for (const [body, said, warnings] of cases) {
    const result = playValid(`${SPEAKERS}\n${body}\nexit`, { warnings: warnings ?? [] });
    assert.equal(result.status, "halted", body);
    assert.deepEqual(result.said, said, body);
  }
});

test("a global that holds a speaker takes another speaker", () => {
  const result = playValid(
    `${SPEAKERS}\nglobal current = vera\ncurrent = anna\nsay current.title\nexit`,
  );
  assert.equal(result.status, "halted");
  assert.deepEqual(result.said, ["Miss"]);
});

test("a store through a variable changes the speaker it holds at that moment", () => {
  const result = playValid(
    [
      SPEAKERS,
      "let current = vera",
      'current.title = "Lady"',
      "current = anna",
      'current.title = "Ms"',
      "say vera.title",
      "say anna.title",
      "say current == anna",
      "exit",
    ].join("\n"),
  );

  assert.deepEqual(result.said, ["Lady", "Ms", "true"]);
});

test("a declared speaker's own name cannot be given another speaker", () => {
  const compiled = compileSource(`${SPEAKERS}\nvera = anna\nexit`);
  assert.deepEqual(
    compiled.semanticDiagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
    [["TSV004", "Cannot replace speaker 'vera'."]],
  );
});
