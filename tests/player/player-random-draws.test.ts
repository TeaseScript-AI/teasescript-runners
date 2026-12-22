import assert from "node:assert/strict";
import baseTest, { before } from "node:test";

import {
  advancePlayerRuntimeTime,
  resumePlayerRuntimeRandomDraw,
} from "../../player/runtime/runtime-adapter.js";
import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import {
  listRandomSites,
  type InstructionPlan,
  type RandomDrawView,
  type RandomOutcome,
  type RandomSite,
} from "../../src/index.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { drawCode, fileCode, outcomeLines } from "../../player/debug/random-draw-code.js";
import { loadSourceDebugSidecar } from "../../src/playback.js";
import { createSourceDebugSidecar } from "../../src/index.js";
import { controlledStart } from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/player-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The picker's code and outcome presentation for Debug's random draws (DEBUGGER.md "Random draws"): its code comes from
// the plan's source debug sidecar as the Worker makes it (`drawCode`), lexed by the compiler's own lexer and parser,
// and its outcomes from the engine's draw support.
interface CodeLine {
  readonly number: number;
  readonly segments: readonly {
    readonly text: string;
    readonly kind: string | null;
    readonly mark: boolean;
  }[];
}
interface Presentation {
  /** The picker's code for `site` in `source`, made as the Worker makes it: from the plan's source debug sidecar. */
  randomDrawCode(
    source: string,
    site: RandomSite,
  ): {
    readonly lines: readonly CodeLine[];
    readonly enclosing: {
      readonly kind: string;
      readonly from: number;
      readonly to: number;
    } | null;
  } | null;
  outcomeLines(outcomes: readonly string[], first?: number): readonly CodeLine[];
  randomDrawChoices(
    draw: RandomDrawView,
  ):
    | {
        readonly kind: "buttons";
        readonly outcomes: readonly { readonly outcome: RandomOutcome; readonly label: string }[];
      }
    | {
        readonly kind: "number";
        readonly hint: string;
        readonly refusal: (value: number) => string | null;
      }
    | { readonly kind: "order"; readonly items: readonly string[] };
}
let presentation: Presentation;

before(async () => {
  const shown: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/debug/random/randomDrawPresentation.ts",
  );
  assert.equal(typeof shown.randomDrawChoices, "function");
  presentation = {
    randomDrawCode: (source, site) => {
      const plan = compiled(source);
      const load = loadSourceDebugSidecar(
        createSourceDebugSidecar([{ path: "main.tease", source }], plan),
        plan,
      );
      assert.equal(load.kind, "valid");
      return load.kind === "valid" ? drawCode(fileCode(load.sidecar.files[0]!), site) : null;
    },
    outcomeLines,
    // EVIDENCE: validation: Vite loaded the real source module and the export is callable; this is its tested API.
    randomDrawChoices: shown.randomDrawChoices as Presentation["randomDrawChoices"],
  };
});

function compiled(source: string): InstructionPlan {
  const plan = compilePlayerProject(source).plan;
  assert.ok(plan, "the fixture compiles");
  return plan;
}

test("the picker's code is the whole file, its draw marked, with the range Show whole fits around the default lines", () => {
  const source = [
    "// Dice.",
    "",
    "function rollTwice {",
    "    let first = randomInteger(1..=6)",
    '    say "First: ${first}"',
    "    let second = randomInteger(1..=6)",
    '    say "Second: ${second}"',
    "}",
    "",
    "rollTwice()",
    "exit",
  ].join("\n");
  const plan = compiled(source);
  const site = listRandomSites(plan)[0]!;
  const code = presentation.randomDrawCode(source, site)!;
  assert.equal(code.lines.length, 11);
  const draw = code.lines[site.line - 1]!;
  assert.equal(
    draw.segments
      .filter((segment) => segment.mark)
      .map((segment) => segment.text)
      .join(""),
    "randomInteger(1..=6)",
  );
  assert.equal(code.lines[0]!.segments[0]!.kind, "comment", "a comment between tokens");
  assert.equal(draw.segments.find((segment) => segment.text === "let")?.kind, "keyword");
  // The function is lines 3–8; the 7 lines around line 4 begin at line 1, which stays shown.
  assert.deepEqual(code.enclosing, { kind: "function", from: 1, to: 8 });
  // Source nested deeper than a recursive walk could follow still gets its code.
  const depth = 4096;
  const nested = `let value = ${"[".repeat(depth)}chance(50)${"]".repeat(depth)}\nshowButton "Done"\nexit`;
  const deep = presentation.randomDrawCode(nested, listRandomSites(compiled(nested))[0]!)!;
  assert.equal(
    deep.lines[0]!.segments.filter((segment) => segment.mark)
      .map((segment) => segment.text)
      .join(""),
    "chance(50)",
  );
  // Each draw marks only itself, also in a file drawn in before, and leaves the code shown for another draw as it was.
  const second = listRandomSites(plan)[1]!;
  const markedLines = (shown: { readonly lines: readonly CodeLine[] }) =>
    shown.lines
      .filter((line) => line.segments.some((segment) => segment.mark))
      .map((line) => line.number);
  assert.deepEqual(markedLines(presentation.randomDrawCode(source, second)!), [second.line]);
  assert.deepEqual(markedLines(code), [site.line]);
  assert.deepEqual(presentation.randomDrawCode(source, site), code);
});

test("the picker's code has the compiler's classes, lexed as the parser reads the file", () => {
  // After a message mode, a slash starts a regex (V30 §8), which the lexer alone reads as a division and a problem.
  const source = ["say prose /[a-z]+/", "let roll = randomInteger(1..=6)", "exit"].join("\n");
  const [say, roll] = presentation.randomDrawCode(
    source,
    listRandomSites(compiled(source))[0]!,
  )!.lines;
  assert.deepEqual(
    say!.segments.map(({ text, kind }) => [text, kind]),
    [
      ["say", "keyword"],
      [" ", null],
      ["prose", "keyword"],
      [" ", null],
      ["/[a-z]+/", "regex"],
    ],
  );
  // A built-in function is a name: the themes have no colour of their own for it.
  assert.equal(roll!.segments.find((segment) => segment.text === "randomInteger")?.kind, "name");
});

test("Show whole block fits the smallest statement or block around the draw that the default lines do not show whole", () => {
  const say = (count: number, indent = "  ") =>
    Array.from({ length: count }, (_, index) => `${indent}say "Step ${index + 1}", instant`);
  const enclosing = (lines: readonly string[]) => {
    const source = [...lines, "exit"].join("\n");
    return presentation.randomDrawCode(source, listRandomSites(compiled(source))[0]!)!.enclosing;
  };
  // A draw in an `if` block of lines 9–19, inside a `repeat` of lines 1–32.
  const nested = (inside: number) => [
    "repeat 3 {",
    ...say(7),
    "  if true {",
    ...say(inside, "    "),
    "    let hit = chance(50)",
    ...say(inside, "    "),
    "  }",
    ...say(12),
    "}",
  ];
  assert.deepEqual(enclosing(nested(4)), { kind: "block", from: 9, to: 19 });
  // An `if` block of lines 9–13 shows whole in the default lines 8–14, so the `repeat` around it is next.
  assert.deepEqual(enclosing(nested(1)), { kind: "block", from: 1, to: 26 });
  // A block the default lines show whole, with none around it, leaves nothing to show.
  assert.equal(enclosing(["if true {", "  let hit = chance(50)", "}"]), null);
  // A draw in a statement of one line, outside any block, fits the whole file.
  assert.deepEqual(enclosing([...say(10, ""), "let hit = chance(50)", ...say(10, "")]), {
    kind: "file",
    from: 1,
    to: 22,
  });
});

test("earlier outcomes read like code", () => {
  const [order] = presentation.outcomeLines(['["red", "blue"]']);
  assert.deepEqual(
    order!.segments.filter((segment) => segment.kind === "string").map((segment) => segment.text),
    ['"', "red", '"', '"', "blue", '"'],
  );
});

/** A session of `source`'s debug build paused at its first draw, and that draw. */
async function pausedAtDraw(source: string) {
  const { session } = await controlledStart(`${source}\nexit`, {});
  const draw = session.state.randomDraw;
  assert.ok(draw !== null, source);
  return { session, draw };
}

test("the picker offers engine outcomes through buttons, number fields and shuffle, and reports the engine's refusal for typed numbers", async () => {
  // The outcome each button's label names, by the draw's source.
  const labelled: Readonly<Record<string, Readonly<Record<string, RandomOutcome>>>> = {
    "let x = chance(25)": {
      true: { kind: "boolean", value: true },
      false: { kind: "boolean", value: false },
    },
    "let x = chance(0)": { false: { kind: "boolean", value: false } },
    "let x = randomInteger(1..=3)": {
      1: { kind: "number", value: 1 },
      2: { kind: "number", value: 2 },
      3: { kind: "number", value: 3 },
    },
    'let x = ["a", "b", "c"].random': {
      '"a"': { kind: "index", index: 0 },
      '"b"': { kind: "index", index: 1 },
      '"c"': { kind: "index", index: 2 },
    },
    'let x = randomWeighted(dict{ "x": 3, "y": 0, "z": 1 })': {
      '"x"': { kind: "index", index: 0 },
      '"z"': { kind: "index", index: 2 },
    },
    "let x = randomNormal(10, 0)": { 10: { kind: "number", value: 10 } },
  };
  const resume = async (source: string, outcome: RandomOutcome) => {
    const { session, draw } = await pausedAtDraw(source);
    return resumePlayerRuntimeRandomDraw(session, { drawId: draw.drawId, outcome }).outcome;
  };
  const resolved = { kind: "resolved", forced: true };
  // A continuous draw or a large range: a field that takes what the engine takes, and refuses the rest with the message
  // the engine refuses it with. Typed text that is no finite number gets the draw's message too; the engine refuses
  // such a request before it reads the outcome.
  const fields: readonly [source: string, accepted: number[], refused: number[]][] = [
    ["let x = random()", [0, 0.5], [1, -0.5]],
    ["let x = randomInteger(1..=100)", [1, 100], [0, 101, 2.5]],
    ["let x = randomNormal(10, 2)", [-1e6, 10], []],
    ["let x = randomBeta(2, 5)", [0, 1], [1.5, -0.5]],
    ["let x = randomPert(1, 2, 3)", [1, 3], [0.5, 3.5]],
  ];
  for (const [source, accepted, refused] of fields) {
    const choices = presentation.randomDrawChoices((await pausedAtDraw(source)).draw);
    assert.ok(choices.kind === "number", source);
    for (const value of accepted) {
      assert.equal(choices.refusal(value), null, `${source}: ${value}`);
      assert.deepEqual(
        await resume(source, { kind: "number", value }),
        resolved,
        `${source}: ${value}`,
      );
    }
    for (const value of refused) {
      const outcome = await resume(source, { kind: "number", value });
      assert.ok(outcome.kind === "invalidOutcome", `${source}: ${value}`);
      assert.equal(choices.refusal(value), outcome.message, `${source}: ${value}`);
    }
    for (const value of [Number.NaN, Infinity])
      assert.equal(
        choices.refusal(value),
        refused.length === 0 ? "randomNormal takes a finite number." : choices.refusal(refused[0]!),
        `${source}: ${value}`,
      );
  }
  // A draw with few outcomes: a button for each the engine takes, and none for an outcome it refuses.
  const buttons: readonly [source: string, labels: string[], refused: RandomOutcome[]][] = [
    ["let x = chance(25)", ["true", "false"], []],
    ["let x = chance(0)", ["false"], [{ kind: "boolean", value: true }]],
    [
      "let x = randomInteger(1..=3)",
      ["1", "2", "3"],
      [
        { kind: "number", value: 0 },
        { kind: "number", value: 4 },
      ],
    ],
    ['let x = ["a", "b", "c"].random', ['"a"', '"b"', '"c"'], [{ kind: "index", index: 3 }]],
    [
      'let x = randomWeighted(dict{ "x": 3, "y": 0, "z": 1 })',
      ['"x"', '"z"'],
      [{ kind: "index", index: 1 }],
    ],
    ["let x = randomNormal(10, 0)", ["10"], [{ kind: "number", value: 11 }]],
  ];
  for (const [source, labels, refused] of buttons) {
    const choices = presentation.randomDrawChoices((await pausedAtDraw(source)).draw);
    assert.ok(choices.kind === "buttons", source);
    assert.deepEqual(
      choices.outcomes.map((button) => button.label),
      labels,
      source,
    );
    for (const { outcome } of choices.outcomes)
      assert.deepEqual(
        await resume(source, outcome),
        resolved,
        `${source}: ${JSON.stringify(outcome)}`,
      );
    // Each button gives the outcome its label names; a weighted choice's by its authored index.
    assert.deepEqual(
      choices.outcomes.map(({ label, outcome }) => [label, outcome]),
      labels.map((label) => [label, labelled[source]![label]]),
      source,
    );
    for (const outcome of refused)
      assert.equal(
        (await resume(source, outcome)).kind,
        "invalidOutcome",
        `${source}: ${JSON.stringify(outcome)}`,
      );
  }
  // A shuffle: its items to reorder, any order of which the engine takes.
  const shuffle = 'let items = ["a", "b"]\nitems.shuffle()';
  const order = presentation.randomDrawChoices((await pausedAtDraw(shuffle)).draw);
  assert.ok(order.kind === "order");
  assert.deepEqual(order.items, ['"a"', '"b"']);
  for (const moved of [
    [0, 1],
    [1, 0],
  ])
    assert.deepEqual(await resume(shuffle, { kind: "order", order: moved }), resolved);
});

test("a duration draw's field says no unit, as its number counts in the unit the script wrote", async () => {
  // A ranged wait and a repeating timer's later rounds draw the number of the unit after the range.
  for (const [unit, unitMs] of [
    ["ms", 1],
    ["s", 1000],
    ["min", 60_000],
  ] as const) {
    const source = `wait (1..=100) ${unit}\nsay "Done", instant`;
    const { session, draw } = await pausedAtDraw(source);
    assert.equal(draw.kind, "duration");
    const choices = presentation.randomDrawChoices(draw);
    assert.ok(choices.kind === "number");
    assert.equal(choices.hint, "Whole number from 1 through 100.", unit);
    assert.equal(choices.refusal(101), "This draw takes a whole number from 1 through 100.");
    const resumed = resumePlayerRuntimeRandomDraw(session, {
      drawId: draw.drawId,
      outcome: { kind: "number", value: 20 },
    }).session;
    const waiting = advancePlayerRuntimeTime(resumed, 20 * unitMs - 1);
    assert.deepEqual(waiting.transcriptEntries, [], unit);
    const done = advancePlayerRuntimeTime(waiting, 20 * unitMs);
    assert.deepEqual(
      done.transcriptEntries.map((entry) => entry.text),
      ["Done"],
      unit,
    );
  }
  // A repeating timer draws each later round when the round before it ends.
  const repeating = advancePlayerRuntimeTime(
    (
      await controlledStart(
        "let t = timer(duration: (1..=100) ms, async: true, repeat: true)\nwait 1 s\nexit",
        { filter: { kinds: ["timerRepeat"] } },
      )
    ).session,
    1000,
  ).state.randomDraw;
  assert.ok(repeating?.kind === "timerRepeat");
  const choices = presentation.randomDrawChoices(repeating);
  assert.ok(choices.kind === "number" && choices.hint === "Whole number from 1 through 100.");
});
