import assert from "node:assert/strict";
import baseTest from "node:test";

import type { PlayStep } from "../../helpers/expected-play/trace.js";
import { outcomeAt, played, RUN, said, selected, stateAt, submitted } from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** Completes the pending interaction by its second option, its activation, or its unchanged default answer. */
const ANSWER_SECOND: PlayStep = (before) => {
  const action = stateAt({ operations: before }).foregroundAction!;
  // EVIDENCE: invariant: a pending interaction's projected UI holds its kind and, for text and number, its prefill.
  const ui = action.ui as { kind: string; prefill?: string };
  return {
    kind: "completeAction",
    request: {
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: action.interactionKind,
      payload:
        ui.kind === "text" || ui.kind === "number"
          ? submitted(ui.prefill!)
          : ui.kind === "choice"
            ? selected(1)
            : { kind: "activate" },
    },
  };
};

const SCENARIOS = [
  {
    name: "a choice with written values in a loop",
    source:
      'for pair in [["Low", "High"], ["Plug", "Clamps"]] {\n    let pick = askChoice 0: pair[0], 1: pair[1]\n    say "Picked ${pick}"\n}\nexit',
    said: ["Picked 1", "Picked 1"],
  },
  {
    name: "a choice in a function called twice",
    source:
      'function ask(first, second) {\n    return askChoice first, second\n}\nlet x = ask("A", "B")\nlet y = ask("C", "D")\nsay "${x} ${y}"\nexit',
    said: ["B D"],
  },
  {
    name: "a choice from lists of different lengths in a loop",
    source:
      'for options in [["Low", "High"], ["Plug", "Clamps", "Rope"]] {\n    let pick = askChoice options\n    say "Picked ${pick}"\n}\nexit',
    said: ["Picked High", "Picked Clamps"],
  },
  {
    name: "a computed button label in a loop",
    source: 'for word in ["Go", "Run"] {\n    showButton word\n}\nsay "done"\nexit',
    said: ["done"],
  },
  {
    name: "a computed default answer in a loop",
    source:
      'for minutes in [10, 20] {\n    let answer = askNumber "Minutes?", prefill: minutes * 2\n    say "Answered ${answer}"\n}\nexit',
    // Each run asks its question again.
    said: ["Minutes?", "Answered 20", "Minutes?", "Answered 40"],
  },
] as const;

test("an interaction reached a second time completes, also restored from its save while it waits", async () => {
  for (const scenario of SCENARIOS) {
    const trace = await played(scenario.source, [RUN, ANSWER_SECOND, RUN, ANSWER_SECOND, RUN]);
    assert.deepEqual(
      [outcomeAt(trace, 1), outcomeAt(trace, 3)],
      ["completed", "completed"],
      scenario.name,
    );
    assert.equal(stateAt(trace).status, "halted", scenario.name);
    assert.deepEqual(said(trace), scenario.said, scenario.name);
  }
});
