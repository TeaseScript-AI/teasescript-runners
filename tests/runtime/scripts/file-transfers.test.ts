import assert from "node:assert/strict";
import baseTest from "node:test";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import { createXorShift32State, nextXorShift32 } from "../../../src/runtime/random/random.js";
import {
  freshPlay,
  playContinued,
  type PlayOptions,
  playValid,
} from "../../helpers/runtime/emitted-play.js";
import { compiled, outputs, project } from "../../helpers/runtime/file-transfers-host.js";
import { copySpan } from "../../../src/plan/source-location.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** What `files` said on generated code, which ends without waiting. */
function said(files: Parameters<typeof playValid>[0], options: PlayOptions = {}): string[] {
  const played = playValid(files, options);
  assert.equal(played.status, "halted");
  return outputs(played.events);
}

/** What `files` said on generated code across its waits, also restored and forked at each stop (`playContinued`). */
const saidAcross = async (...played: Parameters<typeof playContinued>) =>
  outputs((await playContinued(...played)).events);

test("goto naming a file starts it afresh from its top", () => {
  assert.deepEqual(
    said(
      project('let mood = "main"\ngoto "rooms/hall.tease"', {
        "rooms/hall.tease": 'let mood = "hall"\nsay mood\ngoto "rooms/yard.tease"\n',
        "rooms/yard.tease": 'let mood = "yard"\nsay mood\nexit',
      }),
    ),
    ["hall", "yard", "exit"],
  );
});

test("call runs a file and continues after it when the file ends, in loops and functions too", () => {
  assert.deepEqual(
    said(
      project(
        [
          "let rounds = 0",
          "function visit(name) {",
          "    repeat 2 {",
          '        call "corner.tease"',
          "        rounds += 1",
          "    }",
          '    return "${name} ${rounds}"',
          "}",
          'say visit("first")',
          'say "after"',
          "exit",
        ].join("\n"),
        {
          // The called file has its own variables, fresh on every call; end in its function ends the file.
          "corner.tease": [
            "let count = 1",
            "function leave { end }",
            'say "corner ${count}"',
            "count += 1",
            "leave()",
            'say "never"',
            "end",
          ].join("\n"),
        },
      ),
    ),
    ["corner 1", "corner 1", "first 2", "after", "exit"],
  );
});

test("a goto back in a called file sets that file's variables anew", () => {
  assert.deepEqual(
    said(
      project('let n = 10\ncall "count.tease"\nsay "main ${n}"\nexit', {
        "count.tease": [
          "let n = 0",
          "label again",
          "let next = n + 1",
          "n = next",
          "if n < 3 { goto again }",
          'say "count ${n}"',
          "end",
        ].join("\n"),
      }),
    ),
    ["count 3", "main 10", "exit"],
  );
});

test("a goto in a called file replaces it, and the call still returns", () => {
  assert.deepEqual(
    said(
      project('call "a.tease"\nsay "back in main"\nexit', {
        "a.tease": 'say "a"\ngoto "b.tease"',
        "b.tease": 'say "b"\nend',
      }),
    ),
    ["a", "b", "back in main", "exit"],
  );
});

test("a block of a file the session left sees that file's variables, and its goto brings that file back", async () => {
  assert.deepEqual(
    await saidAcross(
      project(
        [
          'let owner = "main"',
          'let beat = timer(duration: 1 s, async: true, display: "hidden", persist: true) {',
          '    say "beat for ${owner}"',
          "    goto resumed",
          "}",
          'goto "wait.tease"',
          "label resumed",
          'say "main again with ${owner}"',
          "exit",
        ].join("\n"),
        { "wait.tease": 'let owner = "wait"\nwait 5 s\nsay "never"\nexit' },
      ),
    ),
    ["beat for main", "main again with main", "exit"],
  );
});

test("a block's goto abandons the file its activation called and keeps that activation's callers", async () => {
  assert.deepEqual(
    await saidAcross(
      project('call "middle.tease"\nsay "main continues"\nexit', {
        "middle.tease": [
          "let step = 7",
          'let alarm = timer(duration: 1 s, async: true, display: "hidden", persist: true) {',
          "    goto interrupted",
          "}",
          'call "slow.tease"',
          'say "never"',
          "end",
          "label interrupted",
          'say "interrupted at ${step}"',
          "end",
        ].join("\n"),
        "slow.tease": 'wait 5 s\nsay "never slow"\nend',
      }),
      // The persistent timer could fire after middle.tease returned, and then its end would have no call to return to.
      { warnings: ["TSV071"] },
    ),
    ["interrupted at 7", "main continues", "exit"],
  );
});

test("a block's goto that leaves a called file keeps the caller's finished timers' waiting blocks", async () => {
  // The caller's one-shot timer finishes at 1 s while middle.tease's block waits, so its block waits too; the goto then
  // leaves only middle.tease, whose own finished timer's block goes.
  assert.deepEqual(
    await saidAcross(
      project(
        [
          'timer(duration: 1 s, async: true, display: "hidden") { say "main a" }',
          'call "middle.tease"',
          'say "back in main"',
          "wait 5 s",
          "exit",
        ].join("\n"),
        {
          "middle.tease": [
            'timer(duration: 500 ms, async: true, display: "hidden") {',
            "    wait 2 s",
            "    goto there",
            "}",
            'timer(duration: 1 s, async: true, display: "hidden") { say "middle a" }',
            "wait 10 s",
            "end",
            "label there",
            'say "middle there"',
            "wait 5 s",
            "end",
          ].join("\n"),
        },
      ),
    ),
    ["main a", "middle there", "back in main", "exit"],
  );
});

test("a timer of a file that called another fires during the call, and its goto continues that file", async () => {
  // The owner's example on #570: main's timer ends the corner time and continues main with its own variables.
  assert.deepEqual(
    await saidAcross(
      project(
        [
          "let score = 3",
          "timer async 60 s { goto timeUp }",
          'call "corner.tease"',
          'say "corner done"',
          "exit",
          "label timeUp",
          'say "time is up with ${score}"',
          "exit",
        ].join("\n"),
        { "corner.tease": 'say "corner"\nwait 120 s\nsay "never"\nend' },
      ),
    ),
    ["corner", "time is up with 3", "exit"],
  );
});

test("a non-persistent timer goes when the file entry that started it is left; a call leaves nothing", async () => {
  assert.deepEqual(
    await saidAcross(
      project(
        [
          'timer async 3 s { say "main timer" }',
          'let kept = timer(duration: 4 s, async: true, display: "hidden", persist: true) { say "kept" }',
          'call "short.tease"',
          "wait 5 s",
          'goto "last.tease"',
        ].join("\n"),
        {
          // The called file's own timers go when it ends or goes elsewhere.
          "short.tease": 'timer async 2 s { say "short timer" }\nwait 1 s\ngoto "shorter.tease"',
          "shorter.tease": 'timer async 1 s { say "shorter timer" }\nend',
          "last.tease": 'timer async 1 s { say "last timer" }\nwait 2 s\nexit',
        },
      ),
    ),
    ["main timer", "kept", "last timer", "exit"],
  );
});

test("calling files without end is bounded by the call depth", () => {
  const files = project('call "a.tease"\nexit', {
    "a.tease": 'call "b.tease"\nend',
    "b.tease": 'call "a.tease"\nend',
  });
  assert.deepEqual(outputs(playValid(files, { maxCallDepth: 8 }).events), ["failure TSR047"]);
});

test("a file call over the limit, counting function calls, fails before its target draws", async () => {
  const files = project(
    [
      'let rooms = [script("a.tease"), script("b.tease")]',
      "function visit {",
      "    call (rooms.random())",
      "}",
      "visit()",
      "exit",
    ].join("\n"),
    { "a.tease": 'say "room"\nend', "b.tease": 'say "room"\nend' },
  );
  // In `visit` the call is the second one running: a limit of 2 holds it.
  assert.deepEqual(outputs(playValid(files, { maxCallDepth: 2 }).events), ["room", "exit"]);
  // A limit of 1 refuses it at the call, with the generator not drawn for the target.
  const { session } = await freshPlay(files, { maxCallDepth: 1 });
  const seed = session.inspectState().state.rng;
  session.run();
  const call = compiled(files).instructions.find((instruction) => instruction.kind === "transfer")!;
  assert.deepEqual(session.view().failure, {
    code: "TSR047",
    message:
      "Calls are nested 1 deep, the most this session allows. End the recursion sooner, or use a loop instead.",
    path: "main.tease",
    span: copySpan(call.span),
  });
  assert.deepEqual(session.inspectState().state.rng, seed);
});

test("each glob target that runs draws its file once", () => {
  const files = project(
    ["repeat 8 {", '    call "rooms/*.tease"', "}", 'goto "ends/*.tease"'].join("\n"),
    {
      "rooms/a.tease": 'say "a"\nend',
      "rooms/b.tease": 'say "b"\nend',
      "rooms/c.tease": 'say "c"\nend',
      "ends/calm.tease": 'say "calm end"\nexit',
      "ends/strict.tease": 'say "strict end"\nexit',
    },
  );
  // Every draw happens at a run of a glob target.
  const seed = 12345;
  const result = playValid(files, { seed });
  assert.equal(result.status, "halted");
  const texts = outputs(result.events);
  assert.equal(texts.length, 10);
  assert.ok(texts.slice(0, 8).every((text) => ["a", "b", "c"].includes(text)));
  assert.ok(["calm end", "strict end"].includes(texts[8]!));
  assert.equal(texts[9], "exit");
  // Eight calls and the goto draw once each.
  const expected = createXorShift32State(seed);
  for (let draw = 0; draw < 9; draw += 1) nextXorShift32(expected);
  assert.equal(result.session.inspectState().state.rng.state, expected.state);
});

test("a block changes the variables of a file the session left, also across a file call", async () => {
  assert.deepEqual(
    await saidAcross(
      project(
        [
          "let data = [7]",
          "let scores = { first: 7 }",
          "function later {",
          '    call "pause.tease"',
          "    return 9",
          "}",
          'let t = timer(duration: 1 s, async: true, display: "hidden", persist: true) {',
          "    data[0] = 9",
          "    scores.first = later()",
          '    say "${data[0]} ${scores.first}"',
          "}",
          'goto "wait.tease"',
        ].join("\n"),
        { "wait.tease": "wait 5 s\nexit", "pause.tease": "wait 1 s\nend" },
      ),
      // The timer runs `later`, whose call of pause.tease would fail if the timer fired while pause.tease runs.
      { warnings: ["TSV073"] },
    ),
    ["9 9", "exit"],
  );
});

test("a loop of a calling file stays with its call while the called file runs", () => {
  // The same loop of a recursive call is another loop, so the call depth limit ends the recursion.
  const recursive = project('call "a.tease"\nexit', {
    "a.tease": 'repeat 1 { call "b.tease" }\nend',
    "b.tease": 'repeat 1 { call "a.tease" }\nend',
  });
  assert.deepEqual(outputs(playValid(recursive, { maxCallDepth: 4 }).events), ["failure TSR047"]);
});

test("a timer block may change a loop condition while a called file runs", async () => {
  assert.deepEqual(
    await saidAcross(
      project(
        [
          "let x: integer? = 1",
          "timer async 1 s { x = null }",
          "x = 1",
          'while x != null { call "delay.tease" }',
          'say "stopped"',
          "exit",
        ].join("\n"),
        { "delay.tease": "wait 1 s\nend" },
      ),
    ),
    ["stopped", "exit"],
  );
});

test("entering main.tease again skips the start values, which run once", () => {
  assert.deepEqual(
    said(
      project(
        [
          "global count = 0",
          "count += 1",
          'say "round ${count}"',
          'if count < 3 { goto "main.tease" }',
          "exit",
        ].join("\n"),
      ),
    ),
    ["round 1", "round 2", "round 3", "exit"],
  );
});

test("a photo taken in a called file or a global function of another file survives a save", async () => {
  const { session, restore } = await freshPlay(
    project(
      'call "booth.tease"\nsay "first ${shot}"\nlet second = snap()\nsay "second ${second}"\nexit',
      {
        "booth.tease":
          "global shot: string? = null\nglobal function snap {\n  return takePhoto()\n}\nshot = takePhoto()\nend\n",
      },
    ),
  );
  const photo = "captured-media:photo:1";
  const admission = { holds: (reference: string) => reference === photo };
  /** The events of answering `waiting`'s capture with the photo and running on. */
  const answer = (waiting: GeneratedRuntimeSession) => {
    const action = waiting.view().foregroundAction;
    assert.equal(action?.kind, "capture");
    const completed = waiting.completeAction(
      {
        actionId: action.actionId,
        actionKind: "capture",
        payload: { kind: "captured", media: { kind: "image", reference: photo } },
      },
      { capturedMedia: admission },
    );
    assert.equal(completed.outcome.kind, "completed");
    return [...completed.events, ...waiting.run().events];
  };
  // Waiting inside the called file, then inside the global function called from main.tease.
  session.run();
  const inFile = session.exportSave();
  answer(session);
  const inFunction = session.exportSave();
  const fromFile = restore(inFile);
  const fromFunction = restore(inFunction);
  assert.equal(fromFile.exportSave(), inFile);
  assert.equal(fromFunction.exportSave(), inFunction);
  const events = [...answer(fromFile), ...answer(fromFile)];
  const resumed = answer(fromFunction);
  assert.deepEqual(fromFunction.inspectState(), fromFile.inspectState());
  assert.deepEqual(outputs(events), [`first ${photo}`, `second ${photo}`, "exit"]);
  assert.deepEqual(outputs(resumed), [`second ${photo}`, "exit"]);
});

test("destinations compare by their values, and a pick holds plain destinations only", () => {
  const plan = compiled(
    project('goto "ends/*.tease"', { "ends/a.tease": "exit", "ends/b.tease": "exit" }),
  );
  // The same destinations written with their keys in another order.
  const reordered: InstructionPlan = {
    ...plan,
    instructions: plan.instructions.map((instruction) =>
      instruction.kind === "transfer" && "pick" in instruction.destination
        ? {
            ...instruction,
            destination: {
              pick: instruction.destination.pick.map(({ file, target }) => ({ target, file })),
            },
          }
        : instruction,
    ),
  };
  assert.deepEqual(validateInstructionPlan(reordered).errors, []);

  // A pick nested in a pick is malformed, however deep.
  type Nested = { readonly file: number; readonly target: number } | { readonly pick: Nested[] };
  let nested: Nested = { file: 0, target: 0 };
  for (let depth = 0; depth < 12_000; depth += 1) nested = { pick: [nested] };
  const deep = {
    ...plan,
    instructions: plan.instructions.map((instruction) =>
      instruction.kind === "transfer" ? { ...instruction, destination: nested } : instruction,
    ),
  };
  assert.equal(validateInstructionPlan(deep).valid, false);
});
