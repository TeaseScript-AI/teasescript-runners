import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import baseTest from "node:test";

import { continuationAnalysis } from "../../src/plan/continuation-analysis.js";
import { planNames } from "../../src/plan/names.js";
import { regionSlots, temporaryKind } from "../../src/plan/slot-order.js";
import { closing, says, stack, waited } from "../compiler-javascript/played.js";
import { wrongRow } from "../compiler-javascript/waiting/played-rows.js";
import { generatedBuild, playStops, type StopFrame } from "./generated-stops.js";
import { CHILD_BOUND_MS } from "../helpers/child-bound.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/**
 * Loops at the root and in a called function around suspended calls, with default parameters, prepared references and
 * say output, and timer and media blocks that interrupt the waiting functions, each held by a frame at some stop. Each
 * loop header calls a function, so what a continuation needs depends on the loop it runs in.
 */
const SCENARIO = [
  'speaker vera { title: "Miss" }',
  "label again",
  'let record = { total: 0, items: ["", ""] }',
  'function pause(seconds, note = "pause ${seconds}") {',
  "  wait seconds s",
  "  return note",
  "}",
  "function size(value) {",
  "  return value",
  "}",
  "function lap(count) {",
  "  let laps = []",
  "  for index in 1..=size(count) {",
  '    record.items[0] = pause(1, "first")',
  '    say as vera "lap ${index} ${pause(1)}"',
  "    laps.add(index)",
  "  }",
  "  return laps.length",
  "}",
  "let ticks = 0",
  "let t = timer(duration: 2500 ms, async: true, repeat: true) {",
  "  ticks += 1",
  "  wait 1 s",
  "}",
  'let m = playAudio(file: "a.mp3", async: true) {',
  "  at 500 ms {",
  '    say "media ${pause(1)}"',
  "  }",
  "}",
  "function rounds {",
  "  return 2",
  "}",
  "repeat rounds() {",
  "  record.total = lap(1)",
  '  say "total ${record.total}"',
  "}",
  "t.stop()",
  "exit",
].join("\n");

/** The host's observation at `nowMs`, reporting the medium's playback, in step with scene time. */
const observed = (nowMs: number) =>
  `observe ${nowMs} progress=${JSON.stringify([["a.mp3", nowMs]])}`;

test("restores loops at the root and in a called function around interrupted calls", async () => {
  const { plan, build } = await generatedBuild({ "main.tease": SCENARIO });
  // The media's block, as its cues name it.
  const cueId = plan.functions.find((definition) => definition.handler === "media")!.id;
  // With no reading time, the media's cue at 500 ms interrupts the first pause and waits in a pause
  // of its own; the timer's rounds at 2.5 s and 5 s interrupt the pauses then waiting, the second at the deadline it
  // shares with the main path's wait, whose action is younger (`docs/runtime/TIME-AND-MEDIA.md`: by scene time, phase
  // and action ID). Each interrupted wait stands still while its block runs.
  const lap = ["lap", "lap(1)"] as const;
  const first = ["pause", 'pause(1, "first")'] as const;
  const inSay = ["pause", '"lap ${index} ${«pause(1)»}"'] as const;
  const cue = ["media cue", '{\n    say "media ${pause(1)}"\n  }', "media"] as const;
  const tick = ["timer expiry", "{\n  ticks += 1\n  wait 1 s\n}", "timer"] as const;
  const suspended = (deadlineMs: number, atMs: number) =>
    `suspended delay deadlineMs=${deadlineMs} display="hidden" at ${atMs}`;
  const said = 'say "lap 1 pause 1" as vera "Miss"';
  assert.equal(
    await wrongRow({
      files: SCENARIO,
      fresh: { seed: 7, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 },
      lines: [
        'request timer timer(repeat=true roundDurationMs=2500 repeatDurationMs=2500 display="visible")',
        `request media media(media="audio" source="a.mp3" state="running" startAtMs=0 volume=1 repeat={"kind":"once"} cues=[{"kind":"at","offsetMs":500,"functionId":${cueId}}] positionMs=0 elapsedMs=0)`,
        'request mediaPlayback until="loaded"',
        'media "a.mp3" running 1 0 null 0',
        'load {"kind":"loaded","durationMs":10000}',
        'completed mediaPlayback completed outcome="loaded"',
        'media "a.mp3" running 1 0 10000 0',
        // The first round.
        waited(1000)[0],
        stack(lap, first),
        observed(1000),
        // The cue's arrival commits as the host's report reaches it; its block starts at the next run.
        'media "a.mp3" running 1 500 10000 500',
        waited(1500)[0],
        stack(lap, first, cue, ["pause", '"media ${«pause(1)»}"']),
        suspended(1000, 500),
        observed(1500),
        waited(1500)[2],
        ...says("media pause 1"),
        stack(lap, first),
        "resumed",
        observed(2000),
        waited(2000)[2],
        waited(3000)[0],
        stack(lap, inSay),
        observed(3000),
        waited(3500)[0],
        stack(lap, inSay, tick),
        suspended(3000, 2500),
        observed(3500),
        waited(3500)[2],
        stack(lap, inSay),
        "resumed",
        observed(4000),
        waited(4000)[2],
        said,
        ...says("total 1"),
        // The second.
        waited(5000)[0],
        stack(lap, first),
        observed(5000),
        waited(6000)[0],
        stack(lap, first, tick),
        suspended(5000, 5000),
        observed(6000),
        waited(6000)[2],
        waited(6000)[2],
        waited(7000)[0],
        stack(lap, inSay),
        "resumed",
        observed(7000),
        waited(7000)[2],
        said,
        ...says("total 1"),
        "completed timer stopped",
        closing(),
        "stack",
        'media "a.mp3" stopped 1 7000 10000 7000',
      ],
      // A speaker is set up at the session's start as a global of its name is (V30 §12, §37).
      stores: { globals: { vera: { kind: "speakerReference", identifier: "vera" } } },
      ways: ["-", "RF", "A"],
    }),
    null,
  );
  // Each kind of state is held at a stop while a call made from inside another call waits, read from the chain of a
  // play of generated code restored at every stop.
  const names = planNames(plan);
  const analysis = continuationAnalysis(plan);
  const handler = ({ region }: StopFrame) =>
    region.kind === "function"
      ? plan.functions.find((definition) => definition.id === region.functionId)
      : undefined;
  const holds = (
    frame: StopFrame,
    pick: (slot: ReturnType<typeof regionSlots>[number]) => boolean,
  ) =>
    regionSlots(plan, names, frame.region).some(
      (slot, index) => pick(slot) && !isUnset(frame.slots[index]),
    );
  const preparedSay = new Set(["preparedSpeaker", "preparedContextualSpeaker", "preparedText"]);
  const covered = new Set<string>();
  playStops(plan, build, ({ frames }) => {
    if (frames.length < 3) return;
    const loops = frames.filter((frame) => holds(frame, (slot) => slot.kind === "loop"));
    if (loops.some((frame) => frame.region.kind === "root")) covered.add("root");
    if (loops.some((frame) => handler(frame)?.name === "lap")) covered.add("function");
    // A callee's omitted parameter bound by its default.
    if (
      frames.some(
        (frame) =>
          handler(frame)?.name === "pause" &&
          regionSlots(plan, names, frame.region).some(
            (slot, index) =>
              slot.kind === "variable" &&
              slot.variable.name === "note" &&
              frame.slots[index] === "pause 1",
          ),
      )
    )
      covered.add("defaults");
    const temporary = (kinds: (kind: string) => boolean) =>
      frames.some((frame) =>
        holds(
          frame,
          (slot) => slot.kind === "temporary" && kinds(temporaryKind(analysis, slot.id).kind),
        ),
      );
    if (temporary((kind) => kind === "preparedReference")) covered.add("ref");
    if (temporary((kind) => preparedSay.has(kind))) covered.add("say");
    const blocks = frames.flatMap((frame) =>
      frame.kind === "block" ? [handler(frame)?.handler] : [],
    );
    if (blocks.includes("timer") && loops.length === 2) covered.add("timer");
    if (blocks.includes("media")) covered.add("media");
  });
  assert.deepEqual([...covered].sort(), [
    "defaults",
    "function",
    "media",
    "ref",
    "root",
    "say",
    "timer",
  ]);
});

/** Whether a frame's slot is unset. */
const isUnset = (slot: unknown): boolean =>
  typeof slot === "object" && slot !== null && "unset" in slot;

test("a wide list in a prepared reference is analysed without exhausting the native stack", () => {
  // Wider than a native call can spread on this stack: as the root of a reference, and in one that extends another. The
  // store changes a speaker that the list holds, as a store into any other element of a literal is a compile error.
  // The child reads the plan alone: it compiles each source and analyses its plan (`continuationAnalysis`).
  const compilerUrl = new URL("../../src/compiler.js", import.meta.url).href;
  const analysisUrl = new URL("../../src/plan/continuation-analysis.js", import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { compileSource } from ${JSON.stringify(compilerUrl)};
    import { continuationAnalysis } from ${JSON.stringify(analysisUrl)};
    const width = 40000;
    const vera = 'speaker vera {\\n    mood: "calm"\\n}\\n';
    for (const source of [
      vera + '[' + Array(width).fill('vera').join(',') + '][0].mood = "changed"\\nexit',
      vera + 'function k {\\n    return 0\\n}\\n[[vera],' + Array(width - 1).fill('[]').join(',') + '][k()][0].mood = "changed"\\nexit',
    ]) {
      const compiled = compileSource(source);
      assert.deepEqual(compiled.diagnostics, []);
      assert.ok(continuationAnalysis(compiled.plan).preparedReferenceTemporaries.size > 0);
    }
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: CHILD_BOUND_MS },
  );
  assert.equal(child.status, 0, child.stderr || String(child.error));
});
