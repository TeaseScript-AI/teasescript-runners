import assert from "node:assert/strict";
import test from "node:test";

import { effectScope, nextTick, ref, shallowRef } from "vue";
import { useStandingButton } from "../../player/vue/src/interaction/useStandingButton.js";
import { followQuestionRuns } from "../../player/runtime/question-run.js";
import { playerShownInteraction } from "../../player/runtime/runtime-view.js";
import {
  activatePlayerRuntimeButton,
  completePlayerRuntimeStorageWrite,
  createPlayerRuntimeRestorePoint,
  observePlayerRuntimeTime,
  type PlayerRuntimeSession,
  reportPlayerRuntimeMediaLoad,
} from "../../player/runtime/runtime-adapter.js";
import { generatedStart, restoredFrom } from "../helpers/player/generated-builds.js";

// The `showButton` that stays for the player while its own time runs out and it comes again at once, and the question
// that is another one (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md, #8027), on real sessions.

/** A scene time to observe, or the answer to what the script waits for. */
type Step = number | "loaded" | "not loaded" | "stored" | "pressed";

function take(session: PlayerRuntimeSession, step: Step): PlayerRuntimeSession {
  if (typeof step === "number") return observePlayerRuntimeTime(session, step).session;
  if (step === "pressed") return activatePlayerRuntimeButton(session)!.session;
  const waiting = session.state.foregroundAction;
  if (step === "stored") {
    assert.equal(waiting?.kind, "storageWrite");
    return completePlayerRuntimeStorageWrite(session, waiting.actionId, true).session;
  }
  assert.equal(waiting?.kind, "mediaPlayback");
  return reportPlayerRuntimeMediaLoad(
    session,
    waiting.mediaId,
    step === "loaded" ? { kind: "loaded", durationMs: 200 } : { kind: "failed" },
  ).session;
}

/** A session of `script`, which may go on in the file `next`; it exits at the end. */
const start = (script: string, next = "exit") =>
  generatedStart(
    {
      files: [
        { path: "main.tease", source: `${script}\nexit` },
        { path: "next.tease", source: next },
      ],
    },
    { persistentScriptStorage: true },
  );

/** The publications of `script`: its start, and one after each of `steps`. */
async function played(script: string, steps: readonly Step[], next?: string) {
  const { session } = await start(script, next);
  const shown = [session];
  for (const step of steps) shown.push(take(shown.at(-1)!, step));
  return shown;
}

const stop = (ms: number) => `showButton "Stop", timeout: ${ms} ms\n`;
const sound = 'playAudio async "https://example.org/tick.mp3"\n';
const video = 'playVideo async "https://example.org/clip.mp4"\n';
const save = 'save 1 as "beats"\n';
const line = 'say "Go on.", instant\n';
const loop = (body: string) => `for beat in 1..=9 {\n${body}}\n`;
/** One button asked again and again, `after` each time: for `first` ms, then for `rest` ms. */
const beats = (first: number, rest: number, after = "") =>
  `let ms = ${first} ms\n${loop(`showButton "Stop", timeout: ms\nms = ${rest} ms\n${after}`)}`;
/** `block` interrupts at 1 s. */
const timer = (block: string) => `timer async hidden 1 s {\n${block}\n}\n`;
/** Every 400 ms another round of one block: the first asks, the second does `block`. */
const rounds = (block: string) =>
  `let cycleIndex = 0\ntimer(duration: 400 ms, async: true, repeat: true, display: "hidden") {
    cycleIndex += 1\n    if cycleIndex == 1 {\n${stop(200)}} else {\n${block}\n}\n}\n`;

/**
 * What a script shows at its start and after each step: the same letter is the same button, another letter another
 * question, `-` none. The last text is the file `next`.
 */
const runs: readonly (readonly [string, string, readonly Step[], string, string?])[] = [
  [
    "a loop's beats, which count",
    loop('showButton "Stop ${beat + 8}", timeout: 300 ms\n'),
    [300, 600, 900],
    "aaaa",
  ],
  ["a sound that starts", loop(stop(300) + sound), [300, "loaded"], "aaa"],
  ["a sound that does not start", loop(stop(300) + sound), [300, "not loaded"], "aaa"],
  ["a save", loop(stop(300) + save), [300, "stored"], "aaa"],
  ["a sign that stays", loop('showButton "♥", timeout: 300 ms\n'), [300], "aa"],
  [
    "a line and the same text, then another number",
    `let count = 1\n${loop(`showButton "Stop \${count}", timeout: 300 ms\nif beat == 1 {\n${line}} else {\ncount = 2\n}\n`)}`,
    [300, 600],
    "aaa",
  ],
  ["a function", `function ask {\n${stop(300)}}\n${loop("ask()\n")}`, [300, 600], "aaa"],
  ["another file", loop('call "next.tease"\n'), [300, 600], "aaa", `${stop(300)}end`],
  ["a silent block", timer("let x = 1") + stop(5000), [1000], "aa"],
  ["a block with a line", timer(line) + stop(5000), [1000], "aa"],
  ["a block that starts a sound", timer(sound) + stop(5000), [1000, "loaded"], "aaa"],
  [
    "a silent block after a save",
    timer("let x = 1") + beats(995, 300, save),
    [995, 1000, "stored"],
    "aaaa",
  ],

  ["an answer", loop(stop(300)), ["pressed"], "ab"],
  [
    "another text",
    `let text = "Stop"\n${loop('showButton text, timeout: 300 ms\ntext = "Now"\n')}`,
    [300],
    "ab",
  ],
  ["a number alone", loop('showButton "${beat}", timeout: 300 ms\n'), [300], "ab"],
  ["the next statement, after a sound", stop(300) + sound + stop(300), [300, "loaded"], "aab"],
  [
    "a function that another place calls",
    `function ask {\n${stop(300)}}\nask()\nask()`,
    [300],
    "ab",
  ],
  [
    "a line and another number, then the first number",
    `let count = 1\n${loop(`showButton "Stop \${count}", timeout: 300 ms\nif beat == 1 {\n${line}count = 2\n} else {\ncount = 1\n}\n`)}`,
    [300, 600],
    "abb",
  ],
  ["a paced line", beats(300, 60_000, 'say "Go on."\n'), [300, 9000], "a-b"],
  ["a wait", loop(`${stop(300)}wait 50 ms\n`), [300, 350], "a-b"],
  [
    "a button that came and went before a save",
    beats(300, 50, `if beat == 1 {\nwait 50 ms\n} else {\n${save}}\n`),
    [400, "stored"],
    "a-b",
  ],
  ["a video that starts", loop(stop(300) + video), [300, "loaded"], "a-b"],
  ["another question", `${stop(300)}let answer = askChoice "Stop", "Go on"`, [300], "ab"],
  ["a block's question, and back", timer(stop(300)) + stop(5000), [1000, 1300], "abc"],
  ["a block's question at the end", timer(stop(300)) + beats(1000, 300), [1000], "ab"],
  [
    "a block's question after a save, and on",
    timer(stop(300)) + beats(995, 300, save),
    [995, 1000, "stored", 1300],
    "aaabc",
  ],
  [
    "a second block's question after a save",
    // The first block's 300 ms are added to the time of the button it interrupts.
    `${timer(stop(300))}timer async hidden 2 s {\n${stop(300)}\n}\n${beats(1695, 300, save)}`,
    [1000, 1300, 1995, 2000, "stored"],
    "abcccd",
  ],
  ["a block's wait, and back", timer("wait 50 ms") + stop(5000), [1000, 1050], "a-b"],
  [
    "a second round's question, with no event since the first one's return",
    rounds(stop(300)) + stop(5000),
    [400, 600, 800],
    "abcd",
  ],
  [
    "a second round's question, with only a save since the first one's return",
    `timer(duration: 400 ms, async: true, repeat: true, display: "hidden") {\n${stop(200)}}\nwait 395 ms\n${save}${save}`,
    [395, 400, "stored", 600, 800, "stored"],
    "---a--b",
  ],
  [
    "a second round's silent call",
    rounds('call "next.tease"') + beats(900, 300),
    [400, 600, 800, 1100],
    "abccc",
    "end",
  ],
  [
    "a second round's silent jump, with the same events",
    rounds('call "next.tease"') + beats(900, 300),
    [400, 600, 800, 1100],
    "abcdd",
    "goto there\nlabel there\nend",
  ],
  ["a block's jump", `${timer("goto again")}label again\n${stop(5000)}`, [1000], "ab"],
  [
    "a block's jump after a save",
    `${timer("goto again")}label again\n${beats(995, 300, save)}`,
    [995, 1000, "stored"],
    "aaab",
  ],
  [
    "a jump within a file that a block calls",
    timer('call "next.tease"') + stop(5000),
    [1000],
    "ab",
    "goto next\nlabel next\nend",
  ],
  [
    "a jump back to the button",
    `let turn = 1\nlabel again\n${stop(300)}if turn == 1 {\nturn = 2\ngoto again\n}`,
    [300],
    "ab",
  ],
  [
    "a jump, then a line and another number",
    `let count = 1\nlet turn = 1\nlabel again\nif turn == 2 {\ntimer async hidden 50 ms {\n${line}}\n}\n${loop('showButton "Stop ${count}", timeout: 300 ms\nif turn == 1 {\nturn = 2\ngoto again\n}\ncount = 2\n')}`,
    [300, 350, 600],
    "abbc",
  ],
  [
    "a block's question, then a line and another number",
    // The line comes 50 ms after the button is back, which stood still for 300 ms.
    `let count = 1\n${timer(stop(300))}timer async hidden 1350 ms {\n${line}}\n${loop('showButton "Stop ${count}", timeout: 1100 ms\ncount = 2\n')}`,
    [1000, 1350, 1400],
    "abcd",
  ],
];

/** `ids` as letters in the order they come, `-` for none. */
const lettersOf = (ids: readonly unknown[]) => {
  const seen = [...new Set(ids)].filter((id) => id !== undefined);
  return ids.map((id) => (id === undefined ? "-" : "abcd"[seen.indexOf(id)])).join("");
};

test("a button is the one that stood there where only its own time ran out, however the publications come", async () => {
  for (const [name, script, steps, letters, next] of runs) {
    const shown = await played(script, steps, next);
    const inView = shown.map(({ state }) => playerShownInteraction(state) !== null);
    // Every way to leave out publications before the last: what they brought comes with the next one, or, where that is
    // the first the page shows, as after Continue, before it.
    for (let left = 0; left < 2 ** (shown.length - 1); left += 1) {
      const kept = shown.flatMap((_, index) => ((left >> index) % 2 === 1 ? [] : [index]));
      const follow = followQuestionRuns();
      const ids = kept.map((index, at) => follow(shown[index]!, at === 0)?.id);
      // Between two beats, a button that no publication showed does not stand there.
      const expected = kept.map((index, at) => {
        const letter = letters[index];
        const offered = kept.slice(0, at + 1).some((one) => inView[one] && letters[one] === letter);
        return letter === "-" || !offered ? undefined : letter;
      });
      assert.equal(lettersOf(ids), lettersOf(expected), `${name}, publications ${kept.join()}`);
    }
  }
});

test("a question starts anew for another session and after a hold", async () => {
  const [session] = await played(stop(300), []);
  const follow = followQuestionRuns();
  const first = follow(session!, true);
  assert.deepEqual(follow(session!, false), first);
  assert.notEqual(follow(session!, true)?.id, first?.id);
});

test("a button that Continue shows goes on with its own statement only", async () => {
  for (const [script, same] of [
    [loop(stop(300)), true],
    [stop(300) + stop(300), false],
  ] as const) {
    const { held, session } = await start(script);
    const restored = restoredFrom(held, createPlayerRuntimeRestorePoint(session));
    const follow = followQuestionRuns();
    assert.equal(follow(restored, true)?.id === follow(take(restored, 300), false)?.id, same);
  }
});

test("a button does not go on where an event since it was asked is missing", async () => {
  // The page starts with the button already asked and the line said, as after Continue.
  const [, first, second] = await played(timer(line) + beats(1500, 300), [1000, 1500]);
  const goesOn = (events: PlayerRuntimeSession["events"]) => {
    const follow = followQuestionRuns();
    return follow(first!, true)?.id === follow({ ...second!, events }, false)?.id;
  };
  assert.equal(goesOn(second!.events), true);
  assert.equal(goesOn(second!.events.filter(({ kind }) => kind !== "say")), false);
});

/** The button of `script`, shown publication by publication, and the presses it gave. */
async function standing(script: string, next?: string) {
  const { session } = await start(script, next);
  let current = session;
  const lineage = {};
  let revision = 0;
  const publication = () => ({ ...current, lineage, revision: (revision += 1) });
  const shown = shallowRef(publication());
  const held = ref(false);
  const presses: string[] = [];
  const host = { epoch: 0 };
  const scope = effectScope();
  const button = scope.run(() =>
    useStandingButton({
      session: () => shown.value,
      reset: () => 0,
      held: () => held.value,
      epoch: () => host.epoch,
      resumes: () => 0,
      press: (input) => presses.push(input),
    }),
  )!;
  const settled = async () => {
    await nextTick();
    await nextTick();
  };
  return {
    button,
    presses,
    host,
    held,
    settled,
    stop: () => scope.stop(),
    async show(step: Step) {
      current = take(current, step);
      shown.value = publication();
      await settled();
    },
  };
}

type Turn = Step | "refused" | "held" | "ended";

/** How many presses reached a button after each of `turns`, while the answer to a press at the start is under way. */
async function late(script: string, turns: readonly Turn[]) {
  const page = await standing(script);
  page.button.answering();
  const given = [];
  for (const turn of turns) {
    if (turn === "refused") page.button.refused(true);
    else if (turn === "held") page.held.value = !page.held.value;
    else if (turn === "ended") page.host.epoch += 1;
    else await page.show(turn);
    await page.settled();
    given.push(page.presses.length);
  }
  page.stop();
  return given;
}

test("a press that came too late goes to the button's next beat once, in whatever order they come", async () => {
  const plain = loop(stop(300));
  const saved = beats(300, 300, `if beat == 1 {\n${save}}\n`);
  assert.deepEqual(await late(plain, ["refused", 300, 600]), [0, 1, 1]);
  assert.deepEqual(await late(plain, [300, "refused", 600]), [0, 1, 1]);
  assert.deepEqual(await late(saved, ["refused", 300, "stored", 600]), [0, 0, 1, 1]);
  assert.deepEqual(await late(saved, [300, "refused", "stored", 600]), [0, 0, 1, 1]);
  assert.deepEqual(await late(saved, [300, "stored", "refused", 600]), [0, 0, 1, 1]);
  // A block interrupts the button to start a sound: the press goes to the button at once, which keeps it meanwhile.
  const block = timer(sound) + stop(5000);
  assert.deepEqual(await late(block, [1000, "refused", "loaded"]), [0, 1, 1]);
});

test("a press that came too late ends where its button did", async () => {
  const jump = `${timer("goto again")}label again\n${beats(5000, 300)}`;
  const asked = timer(stop(300)) + stop(5000);
  const other = stop(300) + save + stop(300);
  for (const [script, step, next] of [
    [jump, 1000, 1300],
    [asked, 1000, 1300],
    [other, 300, "stored"],
  ] as const) {
    assert.deepEqual(await late(script, ["refused", step, next]), [0, 0, 0]);
    assert.deepEqual(await late(script, [step, "refused", next]), [0, 0, 0]);
  }
  for (const end of ["held", "ended"] as const)
    assert.deepEqual(await late(loop(stop(300)), ["refused", end, 300]), [0, 0, 0], end);
});

test("a press between two beats waits for the next one, with what the player used", async () => {
  const page = await standing(loop(stop(300) + save));
  const { button, presses } = page;
  const [key, since] = [button.controlsKey.value, button.presentedAt.value];
  await page.show(300);
  assert.equal(button.between.value, true);
  button.press("preselectedKey");
  await page.settled();
  assert.deepEqual(presses, []);
  await page.show("stored");
  assert.deepEqual(presses, ["preselectedKey"]);
  assert.equal(button.between.value, false);
  assert.deepEqual([button.controlsKey.value, button.presentedAt.value], [key, since]);
  page.stop();
});

test("a button does not stand between two beats while an answer to it is under way", async () => {
  const page = await standing(loop(stop(300) + save));
  page.button.answering();
  await page.show(300);
  assert.equal(page.button.between.value, false);
  page.button.refused(true);
  assert.equal(page.button.between.value, true);
  page.stop();
});

test("a question that stays in view behind a block keeps its controls, and gets new ones after a hold", async () => {
  for (const [block, next] of [
    [video, undefined],
    ['call "next.tease"', "goto there\nlabel there\nend"],
  ] as const) {
    const page = await standing(timer(block) + stop(5000), next);
    const { controlsKey, presentedAt } = page.button;
    const [key, since] = [controlsKey.value, presentedAt.value];
    await page.show(1000);
    assert.deepEqual([controlsKey.value, presentedAt.value], [key, since], block);
    page.held.value = true;
    await page.settled();
    assert.notEqual(controlsKey.value, key);
    page.stop();
  }
});
