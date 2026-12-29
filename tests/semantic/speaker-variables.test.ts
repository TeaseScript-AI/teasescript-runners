import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { playValid } from "../helpers/runtime/emitted-play.js";
import { firstStop } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const SPEAKERS = 'speaker vera { title: "Mistress" }\nspeaker anna { title: "Miss" }';

test("a variable, parameter, or loop variable that holds a speaker takes another speaker or null", () => {
  const cases: readonly (readonly [string, readonly string[]])[] = [
    ["let current = vera\ncurrent = anna\nsay current.title\nsay vera.title", ["Miss", "Mistress"]],
    ["let current: speaker? = vera\ncurrent = null\nsay current == null", ["true"]],
    ["let current = null\ncurrent = vera\ncurrent = null\nsay current == null", ["true"]],
    [
      "function greet(who: speaker?) {\n    who = anna\n    say who.title\n    who = null\n    say who == null\n}\ngreet(vera)\nsay vera.title",
      ["Miss", "true", "Mistress"],
    ],
    ["for who in [vera, anna] {\n    who = anna\n    say who.title\n}", ["Miss", "Miss"]],
    [
      "function pick: speaker {\n    return vera\n}\nlet current = pick()\ncurrent = anna\nsay current.title",
      ["Miss"],
    ],
  ];
  for (const [body, said] of cases) {
    const result = playValid(`${SPEAKERS}\n${body}\nexit`);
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

test("a store never gives a speaker a property its block lacks, whatever holds the speaker (V30 §37)", () => {
  const speakers = "global speaker vera { points: 1 }\nglobal speaker anna { badges: 2 }";
  const byName = compileSource(`${speakers}\nanna.points = 7\nexit`).diagnostics;
  assert.deepEqual(
    byName.map(({ severity, code }) => `${severity} ${code}`),
    ["error TSV043"],
  );
  // Each store reaches vera where `hostValue` is 0 and anna where it is 1.
  const stores = {
    "a list's element": "let xs = [vera]\nif hostValue == 1 { xs = [anna] }\nxs[0].points = 7",
    "a dict's value":
      'let d = dict{ "k": vera }\nif hostValue == 1 { d = dict{ "k": anna } }\nd["k"].points = 7',
    "a loop's variable":
      "let xs = [vera]\nif hostValue == 1 { xs = [anna] }\nfor who in xs { who.points = 7 }",
    "an object's property":
      "function award(o) { o.who.points = 7 }\nif hostValue == 0 { award({ who: vera }) }\nif hostValue == 1 { award({ who: anna }) }",
    "a call's result":
      "function pick {\n  if hostValue == 1 { return anna }\n  return vera\n}\npick().points = 7",
  };
  for (const [holder, store] of Object.entries(stores)) {
    const source = `${speakers}\n${store}\nsave "end" as "reached"\nexit`;
    const { plan, diagnostics } = compileSource(source, { globals: ["hostValue"] });
    assert.ok(plan !== null, `${holder}: ${JSON.stringify(diagnostics)}`);
    const play = (hostValue: number) => {
      const { status, events, session } = firstStop(plan, { globals: { hostValue } });
      const { state } = session.inspectState();
      return {
        status,
        failures: events.flatMap((event) =>
          event.kind === "runtimeFailure" ? [[event.code, event.message]] : [],
        ),
        stored: state.scriptStorage.map(({ key }) => key),
        speakers: Object.fromEntries(
          state.speakers.map(({ identifier, properties }) => [
            identifier,
            properties.map(({ name, value }) => `${name}: ${JSON.stringify(value)}`),
          ]),
        ),
      };
    };
    assert.deepEqual(
      play(0),
      {
        status: "halted",
        failures: [],
        stored: ["reached"],
        speakers: { vera: ["points: 7"], anna: ["badges: 2"] },
      },
      holder,
    );
    assert.deepEqual(
      play(1),
      {
        status: "failed",
        // the sentence of the compile error for the store by name
        failures: [["TSR017", byName[0]!.message]],
        stored: [],
        speakers: { vera: ["points: 1"], anna: ["badges: 2"] },
      },
      holder,
    );
  }
});
