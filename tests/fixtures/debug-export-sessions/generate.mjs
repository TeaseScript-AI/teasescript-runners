// Plays each session of today's engine (the interpreter) that `tests/player/player-debug-export-assembly.test.ts`
// assembles exports of, from inside a built checkout, and writes what an export candidate holds of it (`MADE_BY`).
// Made once (#1695): the interpreter leaves the repository after it, so the fixture is never regenerated.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The command that made `fixture.json`, at the commit it names. */
const MADE_BY =
  'sx-job submit --name debug-export-sessions --checkout <commit> -- bash -c \'cd "$SX_CHECKOUT" && node tests/fixtures/debug-export-sessions/generate.mjs "$SX_CHECKOUT" "$SX_OUT/fixture.json"\'';

const [root, out] = process.argv.slice(2);
assert.ok(root && out, "usage: generate.mjs <checkout> <out file>");
const load = (path) => import(pathToFileURL(join(root, "dist", path)).href);
const { createPlayerRuntimeSession: start } = await load("player/runtime/compile-project.js");
const adapter = await load("player/runtime/runtime-adapter.js");
const view = await load("player/runtime/runtime-view.js");
const { createCheckpoint } = await load("src/playback.js");

const reference = "captured-media:11111111-1111-4111-8111-111111111111:1";
const SECRET = "marker-only-in-personal-content";
const admits = (stored) => ({ holds: (asked) => asked === stored });

const FAILING = [
  'let name = askText "Name"',
  'save name as "name"',
  'let picture = askImage("Picture", allowCamera: false)',
  'save picture as "picture"',
  'say "Hello ${name}"',
  "let zero = dynamic(0)",
  "let result = 1 / zero",
  "exit",
  "function dynamic(value) {",
  "    return value",
  "}",
].join("\n");

/** The session of `FAILING` that saves `answer` and a photo, says the answer, and fails dividing by zero. */
function failed(answer) {
  let session = start(FAILING);
  session = adapter.submitPlayerRuntimeComposer(session, answer).session;
  session = adapter.answerPlayerRuntimeImage(session, reference, admits(reference)).session;
  // The greeting is read before the division fails.
  session = adapter.advancePlayerRuntimeTime(session, 60_000);
  assert.equal(session.state.status, "failed");
  return session;
}

/** A session of `source` whose answer to its photo request is `photo`, with a button settled after it when `settle`. */
function photographed(source, photo, settle = false) {
  let session = adapter.answerPlayerRuntimeImage(start(source), photo, admits(photo)).session;
  if (settle) session = adapter.activatePlayerRuntimeButton(session).session;
  return session;
}

/** A session of `source` that has run to its end. */
function halted(source, options) {
  const session = adapter.advancePlayerRuntimeTime(start(source, options), 60_000);
  assert.equal(session.state.status, "halted");
  return session;
}

/** A session that waits for a name, with `value` saved under `key` before it starts. */
const saving = (key, value) =>
  start('let name = askText "Name"\nexit', { scriptStorage: [{ key, value }] });

/** Each session by its name in the test, with the source it starts from when a recording begins at its start. */
const SESSIONS = {
  failed: { session: () => failed(SECRET), anchor: FAILING },
  "failed, its answer a path and a token": {
    session: () => failed("/home/player/notes.txt ghp_abcdefghijklmnopqrstuvwx"),
    anchor: FAILING,
  },
  "photo in a variable and on the Stage": {
    session: () =>
      photographed(
        'let picture = askImage("Picture")\nshowImage picture\nshowButton "First"\nexit',
        reference,
      ),
  },
  "photo in a variable": {
    session: () =>
      photographed('let picture = askImage("Picture")\nshowButton "First"\nexit', reference),
  },
  "photo in an event only": {
    // The answer's variable is gone, and a later button settled.
    session: () =>
      photographed(
        'if true {\n    let picture = askImage("Picture")\n}\nshowButton "First"\nshowButton "Second"\nexit',
        reference,
        true,
      ),
  },
  "photo in a message only": {
    // Said as text, then updated messages push the say out of the events the export keeps; the message stays.
    session: () =>
      photographed(
        'if true {\n    let picture = askImage("Picture")\n    say "Kept ${picture}", instant\n}\nlet counter = say "Turn 0", instant\nfor turn in 1..=300 {\n    counter.text = "Turn ${turn}"\n}\nshowButton "Next"\nshowButton "Done"\nexit',
        reference,
        true,
      ),
  },
  "photo in older events only": {
    // An answer more events ago than the export keeps, with a button settled since.
    session: () =>
      photographed(
        'if true {\n    let picture = askImage("Picture")\n}\nfor turn in 1..=300 {\n    say "Turn ${turn}", instant\n}\nshowButton "Next"\nshowButton "Done"\nexit',
        "captured-media:33333333-3333-4333-8333-333333333333:1",
        true,
      ),
  },
  "values never said": {
    session: () => {
      let session = start(
        [
          'let secret = load("private", default: "")',
          'let pick = askChoice [{ text: "Pick", value: secret }]',
          'let typed = askText("Name", prefill: secret)',
          'save "kept" as secret',
          'say "Done"',
          "exit",
        ].join("\n"),
        {
          persistentScriptStorage: true,
          scriptStorage: [{ key: "private", value: "private-value-never-said" }],
        },
      );
      const choices = view.playerRuntimeForeground(session);
      assert.equal(choices?.kind, "choose");
      session = adapter.selectPlayerRuntimeChoice(session, choices.options[0].id).session;
      session = adapter.submitPlayerRuntimeComposer(session, "Typed by the player").session;
      const write = view.pendingPlayerRuntimeStorageWrite(session.state);
      session = adapter.completePlayerRuntimeStorageWrite(session, write.actionId, true).session;
      session = adapter.advancePlayerRuntimeTime(session, 60_000);
      assert.equal(session.state.status, "halted");
      return session;
    },
  },
  lock: {
    session: () => {
      let session = start(
        [
          'let locked = encryptText("private-note-only-in-the-lock", password: "corner-password-only-in-the-script", publicKey: false, timeLock: false)',
          'let opened = decryptText(locked, default: "closed")',
          'say "Done"',
          "exit",
        ].join("\n"),
        { wallClockMs: Date.UTC(2026, 9, 14) },
      );
      // The lock, the unlock dialog that the player answers, and the opening, as the Playroom answers them.
      for (const answer of [
        { kind: "locked", text: "VFNMSwEBAgAA" },
        { kind: "ask" },
        { kind: "submitted" },
        { kind: "opened", text: "private-note-only-in-the-lock" },
      ]) {
        const action = view.activePlayerRuntimeLock(session.state);
        assert.ok(action, answer.kind);
        session = adapter.answerPlayerRuntimeLock(session, action.actionId, answer).session;
      }
      session = adapter.advancePlayerRuntimeTime(session, 60_000);
      assert.equal(session.state.status, "halted");
      return session;
    },
  },
  "network path said": {
    session: () =>
      adapter.submitPlayerRuntimeComposer(
        start('let name = askText "Name"\nsay "${name}"\nexit'),
        "\\\\server\\share\\marker-in-a-path.txt",
      ).session,
  },
  "changed message": {
    session: () =>
      halted(
        ['let line = say "Waiting", instant', "wait 1 s", `line.text = "${SECRET}"`, "exit"].join(
          "\n",
        ),
      ),
  },
  "removed message": {
    session: () =>
      halted(
        [
          'let line = say "Waiting", instant',
          'say "Kept", instant',
          "wait 1 s",
          "line.remove()",
          "wait 1 s",
          "exit",
        ].join("\n"),
      ),
  },
  "photo under two keys": {
    session: () =>
      start('showButton "Done"\nexit', {
        scriptStorage: [
          { key: "picture", value: reference },
          { key: "copy", value: reference },
        ],
      }),
  },
  "answered Ann": {
    session: () =>
      adapter.submitPlayerRuntimeComposer(
        start('let name = askText "Name"\nsave name as "name"\nshowButton "Done"\nexit'),
        "Ann",
      ).session,
    anchor: 'let name = askText "Name"\nsave name as "name"\nshowButton "Done"\nexit',
  },
  "saved notes path": { session: () => saving("notes", "/srv/private/notes.txt") },
};
// Replay data judged by its actual text: one session per saved value.
for (const saved of [
  "prefix\nghp_abcdefghijklmnopqrstuvwx",
  "prefix\tghp_abcdefghijklmnopqrstuvwx",
  "prefix\n/srv/private/notes.txt",
  "\t/srv/private/notes.txt",
  "file:///home/player/notes.txt",
  "https://example.com/?key=ghp_abcdefghijklmnopqrstuvwx",
  "C:\\private\\notes.txt",
  "C:/private/notes.txt",
  "\\\\server\\share\\private.txt",
  "//server/share/private.txt",
  "https://example.com/a/b C:/private/notes.txt",
  "https://example.com/a/b \\\\server\\share\\private.txt",
  "https://example.com/a/b /srv/private/notes.txt",
  "https://example.com/a/b //server/share/private.txt",
  "\\server\\share\\private.txt",
  "https://example.com/render?file=/album/photo.jpg",
  "See https://example.com/a/b/c.png (the cover)",
  "images/room.png",
])
  SESSIONS[`saved: ${saved}`] = { session: () => saving("value", saved) };

/** What an export candidate holds of a session, and the checkpoint the host's preparation gives of its state. */
function frozen({ session: play, anchor }) {
  const session = play();
  const snapshot = adapter.playerRuntimeSnapshot(session);
  return {
    snapshot,
    failure: session.state.failure,
    events: session.events,
    transcriptEntries: session.transcriptEntries,
    checkpoint: createCheckpoint(session.plan, snapshot),
    ...(anchor === undefined ? {} : { anchor: adapter.playerRuntimeSnapshot(start(anchor)) }),
  };
}

const commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const generator = createHash("sha256")
  .update(readFileSync(new URL(import.meta.url)))
  .digest("hex");
// One session to a line, so the file stays short to read.
const lines = Object.entries(SESSIONS).map(
  ([name, played]) => `    ${JSON.stringify(name)}: ${JSON.stringify(frozen(played))}`,
);
writeFileSync(
  out,
  [
    "{",
    `  "header": ${JSON.stringify(`Sessions of today's engine that tests/player/player-debug-export-assembly.test.ts assembles exports of, each as an export candidate holds it (its snapshot, failure, events and transcript entries), with the checkpoint the host's preparation gives of its state and, where a recording begins at its start, that state (anchor). Made once by: ${MADE_BY.replace("<commit>", commit)}`)},`,
    `  "commit": ${JSON.stringify(commit)},`,
    `  "node": ${JSON.stringify(process.version)},`,
    `  "generator": ${JSON.stringify(generator)},`,
    '  "sessions": {',
    lines.join(",\n"),
    "  }",
    "}",
    "",
  ].join("\n"),
);
console.log(`${lines.length} sessions at ${commit}`);
