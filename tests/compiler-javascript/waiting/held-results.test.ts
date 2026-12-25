import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  createFreshGeneratedSession,
  type GeneratedRandomOptions,
  type GeneratedRunResult,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { skipping } from "../../helpers/core-refusals.js";
import { built } from "../../runtime/chain/paused-draws.js";

const test = skipping(baseTest, import.meta.url);

// A timer due at 5 s while a photo, a file or a lock is under way until 7 s: its block starts after the instruction
// that takes the result (V30, Expiry blocks; #8580). So the block sees the result, and a `goto` out of it loses none.

const PHOTO = { kind: "captured", media: { kind: "image", reference: "photo" } };
const NO_CAMERA = { kind: "unavailable", reason: "notFound" };
const LOCK = 'encryptText("t", password: "p", publicKey: false, timeLock: false)';
const OPEN = 'decryptText("bG9jaw==", password: "p", default: "none")';

interface Held {
  readonly declared: string;
  readonly statement: string;
  /** The text that shows whether the result is there, and what it says once it is. */
  readonly shown: string;
  readonly there: string;
  readonly answers: readonly object[];
}

const HELD: Readonly<Record<string, Held>> = {
  "a photo a variable takes": {
    declared: "let photo: string? = null",
    statement: "photo = takePhoto()",
    shown: "${photo}",
    there: "photo",
    answers: [PHOTO],
  },
  "a photo with a fallback that draws": {
    declared: "let photo: string? = null",
    statement: 'photo = takePhoto() otherwise "room${randomInteger(1..=3)}"',
    shown: "${photo}",
    there: "photo",
    answers: [PHOTO],
  },
  "a photo with a question as its fallback": {
    declared: "let photo: string? = null",
    statement: 'photo = takePhoto() otherwise askText("Which?")',
    shown: "${photo}",
    there: "photo",
    answers: [PHOTO],
  },
  "a second photo where the first gives none": {
    declared: "let photo: string? = null",
    statement: "photo = takePhoto() otherwise takePhoto()",
    shown: "${photo}",
    there: "photo",
    answers: [NO_CAMERA, PHOTO],
  },
  "a photo saved at once": {
    declared: "let key = 1",
    statement: 'save takePhoto() as "photo"',
    shown: '${load("photo", default: "none")}',
    there: "photo",
    answers: [PHOTO],
  },
  "a photo added to a list": {
    declared: "let photos: string[] = []",
    statement: 'photos.add(takePhoto() otherwise "none")',
    shown: "${photos.length}",
    there: "1",
    answers: [PHOTO],
  },
  "a photo in an object": {
    declared: "let shot = { photo: null }",
    statement: "shot = { photo: takePhoto() }",
    shown: "${shot.photo}",
    there: "photo",
    answers: [PHOTO],
  },
  "a lock's text joined to a text": {
    declared: 'let text = ""',
    statement: `text += ${LOCK}`,
    shown: "${text}",
    there: "bG9jaw==",
    answers: [{ kind: "locked", text: "bG9jaw==" }],
  },
  "an opened text, its default left": {
    declared: 'let text = ""',
    statement: `text = ${OPEN}`,
    shown: "${text}",
    there: "secret",
    answers: [{ kind: "opened", text: "secret" }],
  },
  "an opened text, its default used": {
    declared: 'let text = ""',
    statement: `text = ${OPEN}`,
    shown: "${text}",
    there: "none",
    answers: [{ kind: "notOpened" }],
  },
};

/** Debug controlling the random outcomes: it may pause at a draw, and does as `kind` says. */
const controlled = (kind: "natural" | "suspend"): GeneratedRandomOptions => ({
  randomControl: { mayPause: true, decide: () => ({ kind }) },
});

/** What the messages of `source`'s play say, `continued` restored at every stop, an answer's settlement included. */
async function said(
  source: string,
  answers: readonly object[],
  form: "release" | "debug",
  continued: boolean,
): Promise<string[]> {
  const build = await built(source, form);
  // Debug that may choose each random outcome stops before each draw, also where a block is due (#8580).
  const options = form === "debug" ? controlled("natural") : undefined;
  let session: GeneratedRuntimeSession = createFreshGeneratedSession(
    build,
    { seed: 7 },
    undefined,
    options,
  );
  const texts: string[] = [];
  const take = ({ events }: GeneratedRunResult): void => {
    for (const event of events) if (event.kind === "say") texts.push(event.text);
  };
  const run = (): void => {
    if (continued) session = restoreGeneratedSession(build, session.exportSave());
    take(session.run(options));
  };
  run();
  take(session.observeTime(7000));
  for (const payload of answers) {
    const { actionId, kind: actionKind } = session.view().foregroundAction!;
    const media = { capturedMedia: { holds: () => true } };
    const completed = session.completeAction({ actionId, actionKind, payload }, media);
    assert.equal(completed.outcome.kind, "completed");
    take(completed);
    run();
  }
  assert.equal(session.view().status, "halted");
  return texts;
}

for (const [name, { declared, statement, shown, there, answers }] of Object.entries(HELD))
  test(`${name} is taken before the block that waited for it starts`, async () => {
    const play = (block: string, after: string) =>
      `${declared}\ntimer(duration: 5 s, async: true) { ${block} }\n${statement}\n${after}`;
    const reads = play(`say "block ${shown}", instant`, `say "after ${shown}", instant\nexit`);
    const leaves = play(
      "goto out",
      `say "missed"\nexit\nlabel out\nsay "out ${shown}", instant\nexit`,
    );
    for (const form of ["release", "debug"] as const)
      for (const continued of [false, true]) {
        assert.deepEqual(await said(reads, answers, form, continued), [
          `block ${there}`,
          `after ${there}`,
        ]);
        assert.deepEqual(await said(leaves, answers, form, continued), [`out ${there}`]);
      }
  });

test("a draw Debug pauses at before the result is taken holds the block back too, live, restored and forked", async () => {
  const build = await built(
    'let photo: string? = null\ntimer(duration: 5 s, async: true) { goto out }\nphoto = "${takePhoto()} ${randomInteger(1..=9)}"\nexit\nlabel out\nsay "out ${photo}", instant\nexit',
    "debug",
  );
  const paused = createFreshGeneratedSession(build, { seed: 7 }, undefined, controlled("suspend"));
  paused.run();
  paused.observeTime(7000);
  const { actionId } = paused.view().foregroundAction!;
  const request = { actionId, actionKind: "capture", payload: PHOTO };
  paused.completeAction(request, { capturedMedia: { holds: () => true } });
  paused.run();
  const { drawId } = paused.view().randomDraw!;
  const copies = [restoreGeneratedSession(build, paused.exportSave()), paused.fork(), paused];
  for (const session of copies) {
    const { events } = session.resumeRandomDraw({ drawId, outcome: { kind: "number", value: 4 } });
    assert.deepEqual(
      events.flatMap((event) => (event.kind === "say" ? event.text : [])),
      ["out photo 4"],
    );
  }
});
