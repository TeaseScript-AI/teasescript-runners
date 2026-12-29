// The form of `probe.mjs --time`'s output (`time.mjs`'s header), on a stub build whose runs say what each input asks.
import assert from "node:assert/strict";
import { test } from "node:test";
import { probeTime } from "./time.mjs";

const conditions = {
  worker: "w1",
  processors: "cpu × 2",
  node: "v26.0.0",
  commit: "abc123",
  job: "j1",
  runs: 2,
};
const play = {
  nextDueMs: () => null,
  describe: (event) => `say: ${event.text}`,
  submitAnswer: () => null,
  maxClockMoves: 10,
};

/**
 * A build whose n-th session says its input's `says[n]` (in turn) once and halts, or which is refused with `refused`.
 */
const build = (refused) => {
  let started = 0;
  return {
    prepare: () => refused ?? {},
    start: (_prepared, fresh) => ({
      said: false,
      view() {
        return { status: this.said ? "halted" : "ready", foregroundAction: null };
      },
      says: fresh.says[started++ % fresh.says.length],
    }),
    advance: (session) => {
      if (session.said) return [];
      session.said = true;
      return session.says.map((text) => ({ kind: "say", text }));
    },
  };
};

const timed = (built, inputs) =>
  probeTime({
    plan: {},
    inputs,
    runs: 2,
    build: built,
    fresh: (input) => ({ says: input.globals }),
    play,
    conditions,
  });

test("--time prints its conditions above a row per input: its lowest time and the end, or each where runs differ", async () => {
  const { text, json } = await timed(build(), [
    { label: "1,000 appends", globals: [["1001"]] },
    { globals: [["1"], []] },
  ]);
  const lines = text.split("\n");
  assert.match(
    lines[0],
    /^Wall time in ms of generated code, the lowest of 2 runs, .* No benchmark and no capacity figure/,
  );
  assert.equal(lines[1], "Worker w1 (cpu × 2), Node v26.0.0, commit abc123, job j1, 2 runs.");
  assert.deepEqual(lines.slice(2, 4), ["", "| input | ms | end |"]);
  assert.match(lines[4], /^\|(?: :?-{3,}:? \|){3}$/);
  assert.match(lines[5], /^\| 1,000 appends \| \d+\.\d \| halted, 1 event, last said 1001 \|$/);
  assert.match(
    lines[6],
    /^\| 1 \| \d+\.\d \| runs differ: halted, 1 event, last said 1 \/ halted, 0 events \|$/,
  );
  assert.equal(lines.length, 7);
  assert.deepEqual(json.conditions, conditions);
  const [first, second] = json.rows;
  assert.equal(first.runsMs.length, 2);
  assert.equal(first.bestMs, Math.min(...first.runsMs));
  assert.deepEqual(first.ends, [
    { status: "halted", events: ["say: 1001"], lastSaid: "1001", answered: 0, refusedAnswer: null },
  ]);
  assert.equal(second.ends.length, 2);
});

test("--time names a build the generator refuses", async () => {
  const refusedRow = await timed(build("form X"), [{ globals: [["1"]] }]);
  assert.equal(refusedRow.text.split("\n").at(-1), "| 0 | not admitted: form X |  |");
  assert.deepEqual(refusedRow.json.rows[0], { input: 0, refused: "form X" });
});
