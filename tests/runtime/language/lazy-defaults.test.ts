import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { freshPlay, playContinued, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * Every `default:` runs only when it is used (owner decision, 2026-10-16): a list's or dict's `get` for a position or
 * key it does not have, a conversion for a value it cannot convert, and `toRegex`, `fromBase64`, and `fromJson` for
 * text that does not read; `fileFromBase64` is in stored-files.test.ts. The default runs after the call's own work,
 * whether it is an expression or runs instructions, such as a call, a wait, or an ask.
 */

interface Construct {
  readonly name: string;
  /** The calls, with `@` for the default. */
  readonly used: string;
  readonly unused: string;
  readonly found: string;
  readonly fallback: readonly [string, string];
  /** The result of the call with an unused default is saved and read back from storage, not said. */
  readonly saved?: true;
}

const CONSTRUCTS: readonly Construct[] = [
  {
    name: "list get",
    used: "names.get(5, default: @)",
    unused: "names.get(0, default: @)",
    found: "a",
    fallback: ['"x"', "x"],
    saved: true,
  },
  {
    name: "dict get",
    // (drawn, so that the compiler does not know the key)
    used: 'ages.get(["kim"].random(), default: @)',
    unused: 'ages.get("sam", default: @)',
    found: "3",
    fallback: ["0", "0"],
  },
  {
    name: "toNumber",
    used: 'toNumber(same("five"), default: @)',
    unused: 'toNumber("5", default: @)',
    found: "5",
    fallback: ["0", "0"],
  },
  {
    name: "toInteger",
    used: 'toInteger(same("five"), default: @)',
    unused: 'toInteger("5.5", default: @)',
    found: "5",
    fallback: ["0", "0"],
  },
  {
    name: "toBoolean",
    used: 'toBoolean(same("yes"), default: @)',
    unused: 'toBoolean("true", default: @)',
    found: "true",
    fallback: ["false", "false"],
  },
  {
    name: "toDate",
    used: 'toDate(same("soon"), default: @)',
    unused: 'toDate("2026-10-16", default: @)',
    found: "2026-10-16",
    fallback: ['toDate("2020-01-01")', "2020-01-01"],
  },
  {
    name: "toRegex",
    used: 'toRegex(same("("), default: @)',
    unused: 'toRegex("a+", default: @)',
    found: "/a+/",
    fallback: ["/b/", "/b/"],
  },
  {
    name: "fromBase64",
    used: 'fromBase64(same("!!"), default: @)',
    unused: 'fromBase64("aGk=", default: @)',
    found: "hi",
    fallback: ['"b"', "b"],
  },
  {
    name: "fromJson without files",
    used: 'fromJson(same("{"), default: @, files: false)',
    unused: 'fromJson("1", default: @, files: false)',
    found: "1",
    fallback: ["2", "2"],
  },
  {
    name: "fromJson",
    used: 'fromJson(same("{"), default: @)',
    unused: 'fromJson("1", default: @)',
    found: "1",
    fallback: ["2", "2"],
  },
];

const SETUP = [
  "function same(value) {",
  "    return value",
  "}",
  "function note(value) {",
  '    say "default"',
  "    return value",
  "}",
  "function slow(value) {",
  "    wait 1 s",
  '    say "default"',
  "    return value",
  "}",
  'let names = ["a"]',
  "let ages = dict{ sam: 3 }",
  'let nine = load("nine", default: 9)',
];

const withDefault = (call: string, fallback: string): string => call.replace("@", fallback);

test("a default that calls a function runs only when the call needs it, after the call's own work", () => {
  for (const { name, used, unused, found, fallback, saved } of CONSTRUCTS) {
    const call = `note(${fallback[0]})`;
    const result = playValid(
      [
        ...SETUP,
        // The jump past the unused default lands on the save's write.
        ...(saved === true
          ? [`save ${withDefault(unused, call)} as "kept"`, 'say load("kept" + "", default: null)']
          : [`say ${withDefault(unused, call)}`]),
        `say ${withDefault(used, call)}`,
        "exit",
      ].join("\n"),
    );
    assert.equal(result.failure, null, name);
    assert.deepEqual(result.said, [found, "default", fallback[1]], name);
  }
});

test("a default expression runs only when the call needs it", () => {
  for (const { name, used, unused, found, fallback } of CONSTRUCTS) {
    // Reading index 9 of a list of one element fails, so the default fails where it runs.
    const failing = `[${fallback[0]}][nine]`;
    const source = [
      ...SETUP,
      `say ${withDefault(unused, failing)}`,
      `say ${withDefault(used, failing)}`,
      "exit",
    ].join("\n");
    const result = playValid(source);
    assert.deepEqual(result.said, [found], name);
    assert.equal(result.failure?.code, "TSR025", name);
    const usedLine = source.split("\n").length - 2;
    assert.deepEqual(
      [result.failure?.span.start.line, result.failure?.span.start.column],
      [usedLine, source.split("\n")[usedLine]!.indexOf(failing) + failing.indexOf("nine")],
      name,
    );
  }
});

test("a default that waits runs only when the call needs it and resumes from every save", async () => {
  for (const { name, used, unused, found, fallback } of CONSTRUCTS) {
    const call = `slow(${fallback[0]})`;
    const result = await playContinued(
      [...SETUP, `say ${withDefault(unused, call)}`, `say ${withDefault(used, call)}`, "exit"].join(
        "\n",
      ),
      { scenarioName: name },
    );
    assert.deepEqual(result.said, [found, "default", fallback[1]], name);
  }
});

test("an ask in a default asks only when the call needs it, and resumes from a save while it waits", async () => {
  const source = [
    'let names: list[string] = load("names", default: [])',
    "let ages = dict{ sam: 3 }",
    'let name = names.get(0, default: askText "Your name?")',
    'let age = ages.get(name, default: askNumber "Your age?")',
    'say "${name} ${age}"',
    "exit",
  ].join("\n");
  // A list with an element and a dict with the key ask nothing.
  const known = playValid(source, {
    scriptStorage: [{ key: "names", value: { kind: "list", items: ["sam"] } }],
  });
  assert.equal(known.status, "halted");
  assert.deepEqual(known.said, ["sam 3"]);

  const { session: first, restore } = await freshPlay(source);
  first.run();
  let session = first;
  const said: string[] = [];
  const answers = [
    { interactionKind: "text", payload: { kind: "submittedText", submittedText: "Ada" } },
    { interactionKind: "number", payload: { kind: "submittedText", submittedText: "41" } },
  ] as const;
  for (const answer of answers) {
    // Each ask is answered on the session restored from the save taken while it waits.
    const save = session.exportSave();
    session = restore(save);
    assert.equal(session.exportSave(), save);
    const action = session.view().foregroundAction;
    assert.ok(action?.kind === "interaction" && action.interactionKind === answer.interactionKind);
    const completed = session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      ...answer,
    });
    assert.equal(completed.outcome.kind, "completed");
    for (const event of [...completed.events, ...session.run().events])
      if (event.kind === "say") said.push(event.text);
  }
  assert.equal(session.view().status, "halted");
  // The second ask's question, said when the first answer resumes the script, then the result.
  assert.deepEqual(said, ["Your age?", "Ada 41"]);
});

test("a default that runs only when it is used still decides the type of the result", () => {
  const prefix = 'let names = ["a"]\n';
  assert.deepEqual(
    compileSource(`${prefix}let name: string = names.get(0, default: askText "Name?")\nexit`)
      .diagnostics,
    [],
  );
  assert.deepEqual(
    compileSource(
      `${prefix}let name: string = names.get(0, default: askNumber "Age?")\nexit`,
    ).diagnostics.map(({ severity, code }) => `${severity} ${code}`),
    // The warning on the result beside the default's error is #6398's.
    ["warning TSV041", "error TSV041"],
  );
  // A default may still decide the element type of a list that no value decided yet (V30 §16).
  assert.deepEqual(
    compileSource(
      'let scores = []\nscores.add(scores.get(0, default: askNumber "Score?") + 1)\nscores.add("x")\nexit',
    ).diagnostics.map((diagnostic) => diagnostic.code),
    ["TSV041"],
  );
});
