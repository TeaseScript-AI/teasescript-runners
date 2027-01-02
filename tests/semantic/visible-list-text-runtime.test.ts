import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import type { GeneratedEvent } from "../../src/runtime/chain/session.js";
import type { RuntimeFailureSnapshot } from "../../src/runtime/snapshot/state.js";
import {
  createSerializableList,
  createSerializableObject,
  createSerializableSet,
} from "../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { compileValidPlan as compile } from "../helpers/compile-valid-plan.js";
import { playContinued, playToEnd } from "../helpers/runtime/emitted-play.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("interpolation selects one list element at every evaluation", () => {
  // A written union lets one list offer text and a number.
  const template = runSource(
    [
      'let values: list[string | integer] = ["left", 2]',
      'say "Value: ${values}"',
      'say "${values} and ${values}"',
      "exit",
    ].join("\n"),
    { seed: 33, draws: 3 },
  );
  assert.equal(template.failure, null);
  assert.equal(template.randomCalls, 3);
  assert.deepEqual(saidTexts(template.events), ["Value: left", "2 and left"]);

  // Any element that `${...}` shows on its own may be selected.
  const scalars = runSource(
    'let values: list[boolean | duration | null] = [true, null, 90 seconds]\nsay "${values}, ${values}, ${values}"\nexit',
    { seed: 22, draws: 3 },
  );
  assert.equal(scalars.failure, null);
  assert.deepEqual(saidTexts(scalars.events), ["true, null, 1 minute 30 seconds"]);
});

test("say shows lists, sets, and objects in code-like notation without message markup", () => {
  const cases = [
    ['say ["pet", "puppy"]\nexit', '["pet", "puppy"]'],
    ["say [2.5, 3, null]\nexit", "[2.5, 3, null]"],
    ['say [["a"], ["b"]]\nexit', '[["a"], ["b"]]'],
    ['say [{ name: "Bo", age: 3 }]\nexit', '[{ name: "Bo", age: 3 }]'],
    ['say { name: "Bo" }\nexit', '{ name: "Bo" }'],
    ['say ["He said \\"hi\\""]\nexit', '["He said \\"hi\\""]'],
    ["say []\nexit", "[]"],
    ["say {}\nexit", "{}"],
    ["say [90 seconds]\nexit", "[1 minute 30 seconds]"],
    ["say set[2, 1, 2]\nexit", "[2, 1]"],
    ["say [2.50, -0, 1e21]\nexit", "[2.5, 0, 1e+21]"],
    [
      'say ["a\\\\b", "x\\ny\\tz\\r", "\\${name}"]\nexit',
      '["a\\\\b", "x\\ny\\tz\\r", "\\${name}"]',
    ],
    [
      'say ["**bold**", "https://example.com", "# heading", "[link](https://example.com)"]\nexit',
      '["**bold**", "https://example.com", "# heading", "[link](https://example.com)"]',
    ],
  ] as const;
  for (const [source, text] of cases) {
    const execution = runSource(source);
    assert.equal(execution.failure, null, source);
    assert.equal(execution.randomCalls, 0, source);
    const said = execution.events.filter((event) => event.kind === "say");
    assert.deepEqual(
      said.map((event) => [event.text, event.content.blocks]),
      [[text, [{ kind: "paragraph", lines: [{ text, spans: [], ending: "" }] }]]],
      source,
    );
  }

  // A scalar is shown as before, and its text is still message markup.
  const scalar = runSource('say "**bold**"\nexit');
  assert.deepEqual(saidTexts(scalar.events), ["bold"]);
});

test("say notation survives prepared pacing", async () => {
  const source = [
    "function pause {",
    "    return 0 s",
    "}",
    'say [{ a: "**a**", b: [1] }], pause()',
    "exit",
  ].join("\n");
  assert.deepEqual((await playToEnd(source)).said, ['[{ a: "**a**", b: [1] }]']);
});

test("say shows ranges and speakers as code-like notation", () => {
  const cases = [
    ["say 1..5\nexit", "1..5"],
    ["say 1..=5\nexit", "1..=5"],
    ["say [-2..3, 0..=1]\nexit", "[-2..3, 0..=1]"],
    ["say { r: 0..=1 }\nexit", "{ r: 0..=1 }"],
    ["speaker mistress {}\nsay mistress\nexit", "<speaker mistress>"],
    [
      "speaker vera {}\nspeaker mistress {}\nsay [vera, mistress]\nexit",
      "[<speaker vera>, <speaker mistress>]",
    ],
  ] as const;
  for (const [source, text] of cases) {
    const execution = runSource(source);
    assert.equal(execution.failure, null, source);
    assert.deepEqual(saidTexts(execution.events), [text], source);
  }
});

test("say shows a timer handle with its current state, also after checkpoint resume", async () => {
  const source = [
    'let beat = timer(duration: 10 s, async: true, label: "Beat")',
    "let plain = timer(duration: 10 s, async: true)",
    "wait 3 s",
    "say [beat, plain], 0 s",
    "beat.pause()",
    "say beat, 0 s",
    "plain.stop()",
    "say plain, 0 s",
    "beat.resume()",
    "wait 8 s",
    "say beat, 0 s",
    "exit",
  ].join("\n");
  assert.deepEqual((await playContinued(source)).said, [
    '[<timer "Beat", 7 seconds left>, <timer, 7 seconds left>]',
    '<timer "Beat", paused, 7 seconds left>',
    "<timer, stopped>",
    '<timer "Beat", finished>',
  ]);
});

test("say shows a media handle with its current state, also after checkpoint resume", async () => {
  const source = [
    'let music = playAudio(file: "music.mp3", async: true)',
    "wait 2 s",
    "say [music], 0 s",
    "music.pause()",
    "say music, 0 s",
    "music.stop()",
    "say music, 0 s",
    'let beep = playAudio(file: "beep.mp3", async: true)',
    "wait 4 s",
    "say beep, 0 s",
    "exit",
  ].join("\n");
  assert.deepEqual((await playContinued(source, { mediaDurationMs: 3_000 })).said, [
    '[<media "music.mp3", playing at 2 seconds>]',
    '<media "music.mp3", paused at 2 seconds>',
    '<media "music.mp3", stopped>',
    '<media "beep.mp3", finished>',
  ]);
});

test("interpolation checks the whole list before selecting, so the outcome does not depend on the seed", () => {
  // A list `values` from outside the script may hold text and another value (V30 §11: an identity call would type it).
  // `runSource` counts every draw, so one run per list shows that none comes before the check.
  for (const element of [
    createSerializableObject([{ name: "value", value: 1 }]),
    createSerializableList(["nested"]),
    createSerializableSet([1]),
    { kind: "range", start: 1, end: 2, inclusive: false } as const,
  ]) {
    const execution = runSource('say "${values}"\nexit', {
      values: createSerializableList(["ok", element]),
    });
    assert.equal(execution.randomCalls, 0);
    assert.equal(execution.failure?.code, "TSV042");
    assert.deepEqual(saidTexts(execution.events), []);
  }
  const empty = runSource('let values = []\nsay "${values}"\nexit');
  assert.equal(empty.randomCalls, 0);
  assert.equal(empty.failure?.code, "TSV042");
  assert.equal(
    empty.failure?.message,
    "'${values}' shows one random element of a list, but 'values' is empty. Check 'values.length' first.",
  );
  assert.deepEqual(saidTexts(empty.events), []);
});

test("interpolated values the compiler can see are checked when compiling", () => {
  const cases = [
    [
      'say "${[{}]}"\nexit',
      "{}",
      "An interpolated list may contain only text, numbers, true, false, null, durations, angles, date and time values, script references, and regexes, because one element is shown as text.",
    ],
    [
      'let answer = askText "${[]}"\nexit',
      "[]",
      "'${...}' shows one random element of a list, but this list is empty. Check its length first.",
    ],
    [
      'speaker vera {}\nsay "${[vera]}"\nexit',
      "vera",
      "An interpolated list may contain only text, numbers, true, false, null, durations, angles, date and time values, script references, and regexes, because one element is shown as text.",
    ],
    [
      'say "${{ name: "Bo" }}"\nexit',
      '{ name: "Bo" }',
      "'${...}' cannot show an object. Show one of its properties instead.",
    ],
  ] as const;
  for (const [source, at, message] of cases) {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    const start = source.lastIndexOf(at);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.message,
        diagnostic.span.start.offset,
        diagnostic.span.end.offset,
      ]),
      [["TSV042", message, start, start + at.length]],
      source,
    );
  }
});

test("preserves direct scalar visible-text conversion", () => {
  const execution = runSource(["say true", "say null", "say 3.5", "exit"].join("\n"));

  assert.equal(execution.failure, null);
  assert.equal(execution.randomCalls, 0);
  assert.deepEqual(saidTexts(execution.events), ["true", "null", "3.5"]);
});

/**
 * `source` run to its first stop from `seed`, each draw natural and counted, as many as `draws` (none unless given):
 * what it said, its failure, and how many draws it made. Seeds 33 and 22 pick the elements the tests above name.
 */
function runSource(
  source: string,
  {
    seed = 1,
    draws = 0,
    values,
  }: {
    readonly seed?: number;
    readonly draws?: number;
    /** A host global `values`, which each `${values}` warns of and checks when it runs. */
    readonly values?: SerializableRuntimeValue | undefined;
  } = {},
): {
  readonly events: readonly GeneratedEvent[];
  readonly failure: RuntimeFailureSnapshot | null;
  readonly randomCalls: number;
} {
  const plan =
    values === undefined ? compile(source) : compile(source, { globals: ["values"] }, ["TSV042"]);
  let randomCalls = 0;
  const { events, session } = firstStop(
    plan,
    values === undefined ? { seed } : { seed, globals: { values } },
    {
      randomControl: {
        decide() {
          randomCalls += 1;
          return { kind: "natural" };
        },
      },
    },
  );
  assert.equal(randomCalls, draws, `random draws of ${source}`);
  return { events, failure: session.view().failure, randomCalls };
}
