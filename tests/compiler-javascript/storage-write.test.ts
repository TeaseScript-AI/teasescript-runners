import assert from "node:assert/strict";
import test from "node:test";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { list, type State } from "../helpers/expected-play/expected-state.js";
import { loadPlay, type PlayStep, playTrace } from "../helpers/expected-play/trace.js";
import { moduleBindings } from "./bindings.js";
import { compiled } from "./literals.js";
import { closing, type Expected, fault, says, wrongTrace } from "./played.js";

// Script storage's writes in main.tease's root region and in functions (V30 §25), played on generated code: each at
// once and with no event (`docs/runtime/VALUES-AND-STORAGE.md`, "Script storage").

const RUN: readonly PlayStep[] = [{ kind: "run" }];

/** Where `body`'s play, to which this appends `exit`, does not give `lines` and `state`, a message saying so. */
async function wrongOf(
  body: string,
  lines: readonly Expected[],
  state: State,
  {
    globals = {},
    operations = RUN,
  }: {
    readonly globals?: Readonly<Record<string, string | number>>;
    readonly operations?: readonly PlayStep[];
  } = {},
): Promise<string | null> {
  const source = `${body}\nexit`;
  const plan = compiled(source, { globals: Object.keys(globals) });
  if (plan === null) return `${body}: does not compile`;
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7, globals },
    operations,
  });
  const message = wrongTrace(trace, { "main.tease": source }, lines, state);
  return message === null ? null : `${body}: ${message}`;
}

test("a save creates or replaces its key and a delete removes it, at once; a key that is not text fails before storage changes", async () => {
  assert.equal(
    await wrongOf(
      'let xs = [1, 2]\nsave xs as h\nsave "two" as "b"\nsave "three" as "b"\ndelete h',
      [closing()],
      { way: "plain", variables: { xs: list(1, 2) }, storage: { b: "three" } },
      { globals: { h: "a" } },
    ),
    null,
  );
  // The fault is at the key, after its value (TSR054).
  assert.equal(
    await wrongOf(
      "save 1 as h",
      [fault("TSR054", "key", "as «h»")],
      { way: "plain" },
      { globals: { h: 3 } },
    ),
    null,
  );
});

// Writes inside an if's ways, scope blocks and loop bodies (`storageWriteCode`), of a root and of a function.
const NESTED: readonly (readonly [
  name: string,
  body: string,
  lines: readonly Expected[],
  state: Omit<State, "way">,
])[] = [
  [
    "an if's two ways, a scope block, a for and a while body in a root",
    'let n = 1\nif n > 0 {\n  save 1 as "a"\n} else {\n  delete "a"\n}\nif n < 0 {\n  say "t", instant\n} else {\n  delete "a"\n}\nswitch n {\n  default {\n    save [1, 2] as "b"\n  }\n}\nfor x in [1, 2] {\n  let xs = [x, 7]\n  save xs as "${xs.removeFirst()}"\n  say load("${x}", default: [0]), instant\n  if x > 1 {\n    delete "b"\n  }\n}\nlet i = 0\nwhile i < 2 {\n  i = i + 1\n  save i as "d"\n}',
    [...says("[1, 7]"), ...says("[2, 7]"), closing()],
    // The value before the key: `[x, 7]` under the key its `removeFirst()` gives. The loops' variables are their bodies'.
    { variables: { n: 1, i: 2 }, storage: { 1: list(1, 7), 2: list(2, 7), d: 2 } },
  ],
  [
    "an if in a loop in a function",
    'function keep(xs) {\n  for x in xs {\n    if x > 0 {\n      save x as "k"\n    } else {\n      delete "k"\n    }\n  }\n}\nkeep([1, 0, 2])\nsay load("k", default: -1), instant',
    [...says("2"), closing()],
    { variables: {}, storage: { k: 2 } },
  ],
];

test("a save and a delete in the if ways, scope blocks and loop bodies of a root or a function write what V30 gives", async () => {
  for (const [name, body, lines, state] of NESTED)
    assert.equal(await wrongOf(body, lines, { way: "plain", ...state }), null, name);
});

test("a save writes an ask's answer, said in the chat as by say (V30 §20), and the run goes on past it", async () => {
  const answer: PlayStep = (before) => {
    // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, whose `foregroundAction` is the one waited for.
    const { foregroundAction } = before.at(-1)!.state as { foregroundAction: { actionId: number } };
    return {
      kind: "completeAction",
      request: {
        actionId: foregroundAction.actionId,
        actionKind: "interaction",
        interactionKind: "text",
        payload: { kind: "submittedText", submittedText: "Ana" },
      },
    };
  };
  const stored = { q: "Ana" };
  assert.equal(
    await wrongOf(
      'let n = 1\nif n > 0 {\n  save askText("Q?") as "q"\n}\nsay load("q", default: ""), instant',
      [
        ...says("Q?"),
        'request interaction interactionKind="text" expectedResult="string" target="standardChat" ui={"accessibleName":{"key":"answer","kind":"localizedDefault"},"hint":null,"kind":"text"}',
        'complete interaction text {"kind":"submittedText","submittedText":"Ana"}',
        'transcript standardChat "Ana"',
        'completed interaction completed interactionKind="text" result="Ana" transcriptText="Ana"',
        "run",
        ...says("Ana"),
        closing(),
      ],
      { way: "plain", variables: { n: 1 }, storage: stored, views: [{}, {}, stored] },
      { operations: [...RUN, answer, ...RUN] },
    ),
    null,
  );
});

test("a value of 70,000 operations generates, and 2,000 writes stay within the native bindings", () => {
  // A list of 70,000 negations: statements per element, more than one `push` takes as spread arguments.
  const value = Array.from({ length: 70_000 }, () => "-1").join(", ");
  assert.match(
    generateJavaScript(compiled(`save [${value}] as "k"\nexit`)!).module,
    /rt\.storageWrite\(/u,
  );
  const writes = Array(2_000).fill('save x as "k"').join("\n");
  const { module } = generateJavaScript(compiled(`let x = [1]\n${writes}\nexit`)!);
  assert.ok(moduleBindings(module).most <= NATIVE_BINDINGS);
});
