import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { MediaProgressReport } from "../../../src/runtime/operations/observe-time.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { ComparedSession } from "../../helpers/generated-play/generated-side.js";
import { lines, played, type StatedPlay, statedSide } from "./stated-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// What the stated plays' drive sends the host side in each of its modes, stated from its contract (`played`), so a row
// cannot pass through a wrong drive. Plays without blocks, on generated code.

interface DriveRow extends Pick<StatedPlay, "presses" | "mediaMs" | "late"> {
  readonly source: string;
  readonly fresh?: Omit<FreshRuntimeOptions, "seed">;
  /** Each host input but `run`: `load <ms>`, `observe <now> [<progress>, …]`, `complete <kind> <payload>`, `press <id>`. */
  readonly sends: readonly string[];
  readonly timeline: readonly string[];
}

const ROWS: Readonly<Record<string, DriveRow>> = {
  "a blocking play, loaded with mediaMs and its wait met at its end": {
    source: lines('playAudio "a.mp3"', 'say "after", instant', "exit"),
    mediaMs: 1000,
    sends: ["load 1000", "observe 1000 [1000]"],
    timeline: ["1000 after"],
  },
  "an async play started at 1 s: progress since its start at each delay, capped at its end": {
    source: lines("wait 1 s", 'playAudio async "a.mp3"', "wait 2 s", "wait 4 s", "exit"),
    sends: ["observe 1000 []", "load 5000", "observe 3000 [2000]", "observe 7000 [5000]"],
    timeline: [],
  },
  "late: a delay met without progress, then the progress at its deadline stamped earlier": {
    source: lines('playAudio async "a.mp3"', "wait 2 s", "exit"),
    late: 500,
    sends: ["load 5000", "observe 2000 []", "observe 1500 [2000]"],
    timeline: [],
  },
  "a persistent save stored, then a warning and a say stamped after their operations": {
    source: lines(
      'save 1 as "k"',
      'say "saved", instant',
      "playAudio async null",
      "wait 1 s",
      'say "x", instant',
      "exit",
    ),
    fresh: { persistentScriptStorage: true },
    sends: ["complete storageWrite stored", "observe 1000 []"],
    timeline: ["0 stored", "0 saved", "0 TSW011", "1000 x"],
  },
  "a text ask answered A1": {
    source: lines('let a = askText("q")', "say a, instant", "exit"),
    sends: ["complete interaction submittedText"],
    timeline: ["0 q", "0 A1"],
  },
  // A click's block interrupts at the next boundary (V30 §28), which the drive's next operation, the observation at
  // 1 s, reaches: the press itself runs nothing.
  "a button pressed at the first stop": {
    source: lines('showPermanentButton "Go" {', '    say "go", instant', "}", "wait 1 s", "exit"),
    presses: [1],
    sends: ["press 1", "observe 1000 []"],
    timeline: ["1000 go"],
  },
};

/** `side` recording each host input but `run` in `sends`. */
function recording(side: ComparedSession, sends: string[]): ComparedSession {
  return {
    ...side,
    run: () => side.run(),
    state: () => side.state(),
    observeTime: (nowMs: number, reports: readonly MediaProgressReport[]) => {
      sends.push(`observe ${String(nowMs)} [${reports.map((r) => r.progressMs).join(", ")}]`);
      return side.observeTime(nowMs, reports);
    },
    reportMediaLoad: (mediaId: number, report: unknown) => {
      // EVIDENCE: the drive reports a load only as `{ kind: "loaded", durationMs }` (`played`).
      sends.push(`load ${String((report as { readonly durationMs: number }).durationMs)}`);
      return side.reportMediaLoad(mediaId, report);
    },
    completeAction: (request: unknown, options) => {
      // EVIDENCE: the drive completes only a storage write and a text ask, each with its `actionKind` and `payload`.
      const { actionKind, payload } = request as {
        readonly actionKind: string;
        readonly payload: { readonly kind: string };
      };
      sends.push(`complete ${actionKind} ${payload.kind}`);
      return side.completeAction(request, options);
    },
    pressPermanentButton: (buttonId: number) => {
      sends.push(`press ${String(buttonId)}`);
      return side.pressPermanentButton(buttonId);
    },
  };
}

test("the stated plays' drive sends what its contract says in each mode", async () => {
  for (const [name, row] of Object.entries(ROWS)) {
    const plan = compileProject([{ path: "main.tease", source: row.source }]).plan!;
    const sends: string[] = [];
    const side = await statedSide(
      generateJavaScript(plan),
      plan,
      { ...row.fresh, seed: 7 },
      {},
      { restoreAtStops: false, forkRestored: false, forkAtStops: false },
    );
    const play = played(recording(side, sends), row);
    assert.deepEqual(
      { sends, timeline: play.timeline, ending: play.ending },
      { sends: row.sends, timeline: row.timeline, ending: "halted" },
      name,
    );
  }
});
