import assert from "node:assert/strict";
import test from "node:test";

import {
  activatePlayerRuntimeButton,
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  playerRuntimeKeptStateJson,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import { playerRuntimeForeground } from "../../player/runtime/runtime-view.js";
import { compileSource } from "../../src/compiler.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { generatedStart, restoredFrom } from "../helpers/player/generated-builds.js";

const PRELUDE = 'speaker vera {}\nlet name = "Ada"\nlet limit = 5 s\n';

/** The plan as JSON without source positions, which differ between the two spellings. */
function planWithoutSpans(source: string): string {
  return JSON.stringify(
    compileValidPlan(`${PRELUDE}${source}\nexit`),
    (key: string, value: unknown) => (key === "span" || key === "sourceSpan" ? undefined : value),
  );
}

test("showButton with parentheses compiles to the plan of its compact form", () => {
  for (const [bounded, compact] of [
    ['showButton("Go")', 'showButton "Go"'],
    ['showButton("Go", 5 s)', 'showButton "Go", timeout: 5 s'],
    ['showButton(text: "Go", timeout: 5 s)', 'showButton "Go", timeout: 5 s'],
    [
      'showButton as vera (\n  "Go ${name}",\n  limit,\n  background: "gold"\n)',
      'showButton as vera "Go ${name}", timeout: limit, background: "gold"',
    ],
    [
      'let waited = [showButton("Go", background: "gold"), 1 s]',
      'let waited = [(showButton "Go", background: "gold"), 1 s]',
    ],
    ['let waited = showButton("Go") + 1 s', 'let waited = (showButton "Go") + 1 s'],
    // The comma after the inner button's `)` belongs to the command around it.
    [
      'showButton "Go", timeout: showButton("First"), background: "gold"',
      'showButton "Go", timeout: (showButton "First"), background: "gold"',
    ],
    [
      'let pick = askChoice ready: showButton("First"), timeout: "Late"',
      'let pick = askChoice ready: (showButton "First"), timeout: "Late"',
    ],
  ] as const)
    assert.equal(planWithoutSpans(bounded), planWithoutSpans(compact), bounded);
});

test("a button with parentheses is clicked or times out, live and after a restore", async () => {
  const at = (session: PlayerRuntimeSession, milliseconds: number) => {
    const observed = observePlayerRuntimeTime(session, milliseconds);
    assert.equal(observed.outcome.kind, "observed");
    return observed.session;
  };
  const click = (session: PlayerRuntimeSession) => activatePlayerRuntimeButton(session)!.session;
  const wait = (session: PlayerRuntimeSession) => at(session, 5_000);
  for (const [button, end, said] of [
    ['showButton("Go", 5 s)', wait, "5 seconds"],
    ['showButton(text: "Go", timeout: 5 s)', click, "2 seconds"],
  ] as const) {
    const { held, session } = await generatedStart(
      `let waited = ${button}\nsay "\${waited}", instant\nexit`,
    );
    const waiting = at(session, 2_000);
    const restored = restoredFrom(held, createPlayerRuntimeRestorePoint(waiting));
    assert.deepEqual(playerRuntimeForeground(restored), playerRuntimeForeground(waiting), button);
    const live = end(waiting);
    const resumed = end(restored);
    assert.equal(live.transcriptEntries.at(-1)?.text, said, button);
    assert.equal(playerRuntimeKeptStateJson(resumed), playerRuntimeKeptStateJson(live), button);
  }
});

test("showButton with parentheses names what is wrong once and keeps the next statement", () => {
  const inside =
    "showButton(...) takes everything inside its parentheses, as in 'showButton(\"Continue\", timeout: 5 s)'.";
  const needsText = "showButton(...) needs its text, as in 'showButton(\"Continue\")'.";
  for (const [source, code, column, message] of [
    ["showButton()", "TSP032", 0, needsText],
    ['showButton(label: "Go")', "TSP032", 0, needsText],
    [
      'showButton(timeout: 5 s, text: "Go")',
      "TSP032",
      25,
      "showButton(...) does not support an option before 'text:' yet. Write the text first, as in 'showButton(text: \"Continue\", timeout: 5 s)'.",
    ],
    [
      'showButton("Go", text: "Stop")',
      "TSP032",
      17,
      "showButton(...) takes one text. Remove one of the two.",
    ],
    [
      'showButton("Go", 5 s, "gold")',
      "TSP032",
      22,
      "showButton(...) takes only its text and its timeout without a name. Its colour has a name, as in 'background: \"gold\"'.",
    ],
    [
      'showButton("Go", 5 s, timeout: 6 s)',
      "TSP032",
      22,
      "showButton(...) takes one timeout, and the value after the text is one already. Remove one of the two.",
    ],
    ['showButton("Go"), timeout: 5 s', "TSP002", 16, inside],
    // One button with a fault inside its parentheses and one after them.
    ['showButton("Go", timeout:), background: "red"', "TSP012", 25, "Expected an expression."],
    // Inside the parentheses the second command would compile as the timeout of the first.
    [
      'showButton("Yes"), showPopup "Done"',
      "TSP002",
      17,
      "The options of a button, 'background:' and 'timeout:', stand inside its parentheses, as in 'showButton(\"Continue\", timeout: 5 s)'. Another statement stands on a line of its own.",
    ],
    [
      'showButton("Go") + name',
      "TSP002",
      17,
      "showButton(...) takes its whole text inside its parentheses, as in 'showButton(\"Hello \" + name)'.",
    ],
    [
      'let waited = showButton("Go"), timeout = 5 s',
      "TSP002",
      29,
      "'showButton(...)' takes its options inside its parentheses. There, ':' stands between a name and its value, not '=', as in 'showButton(\"Go on\", timeout: 5 s)'.",
    ],
    [
      'showButton("Go") as vera',
      "TSP002",
      17,
      "The 'as speaker' clause must appear immediately after 'showButton'.",
    ],
  ] as const)
    assert.deepEqual(
      compileSource(`${source}\nlet = 1\nexit`).diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.span.start.line,
        diagnostic.span.start.column,
        diagnostic.message,
      ]),
      [
        [code, 0, column, message],
        ["TSP013", 1, 4, "Expected a variable identifier after 'let'."],
      ],
      source,
    );
});
