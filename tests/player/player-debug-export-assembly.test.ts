import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import {
  assembleDebugExport,
  chooseDebugCategory,
  chooseDebugPhoto,
  debugPhotoUses,
  NO_PERSONAL_CONTENT,
  type DebugCategory,
  type DebugExportCandidate,
  type DebugExportChoices,
} from "../../player/debug/debug-export-assembly.js";
import type { DebugExport, DebugOperation } from "../../player/debug/debug-export-file.js";
import type {
  DebugRecording,
  PreparedExport,
} from "../../player/engine-bridge/session-protocol.js";

/*
 * The page's export assembler on a candidate of the protocol's shape (`DebugExportCandidate`; its sessions, recording
 * and preparation are fixtures): what each category discloses and requires, the photos it offers, and what it removes
 * from readable sections and replay data. The recorder, its replay and the file's reader were today's engine's (#3040).
 */

const reference = "captured-media:11111111-1111-4111-8111-111111111111:1";
const photoBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const SECRET = "marker-only-in-personal-content";
const HASH = "0".repeat(64);

/** A session of today's engine as an export candidate holds it. */
interface Played extends NonNullable<DebugExportCandidate["session"]> {
  readonly snapshot: DebugRecording["anchorSnapshot"];
  /** The checkpoint the host's preparation gives of the state. */
  readonly checkpoint: NonNullable<PreparedExport["checkpoint"]>;
  /** The state at the session's start, where a recording begins there. */
  readonly anchor?: DebugRecording["anchorSnapshot"];
}

const SESSIONS = resolve(process.cwd(), "tests/fixtures/debug-export-sessions/fixture.json");
// EVIDENCE: fixture: `generate.mjs` beside it wrote each session as today's engine played it (its header says how).
const { sessions } = JSON.parse(readFileSync(SESSIONS, "utf8")) as {
  readonly sessions: Readonly<Record<string, Played>>;
};

/** The fixture's session `name`; its script and play are in the generator's `SESSIONS`. */
function played(name: string): Played {
  const session = sessions[name];
  if (session === undefined) throw new Error(`The fixture has no session '${name}'.`);
  return session;
}

/** A session that saves `SECRET` and a photo, says `SECRET`, and fails dividing by zero at line 7. */
const failedSession = () => played("failed");

/** A recorded engine call of the protocol's shape (`DebugOperation`), as the recorder recorded one at the base. */
function recorded(
  seq: number,
  kind: DebugOperation["kind"],
  args: readonly unknown[],
  outcome: string,
  input: DebugOperation["input"] = null,
): DebugOperation {
  return {
    seq,
    kind,
    args,
    admissionQueries: [],
    outcome,
    events: { first: null, count: 0 },
    status: "running",
    thrown: null,
    randomChoices: [],
    pausedAt: null,
    input,
  };
}

/** A recorded interaction's completion (`completeAction`). */
function answered(
  seq: number,
  actionId: number,
  interactionKind: string,
  payload: Readonly<Record<string, string>>,
  input: DebugOperation["input"],
): DebugOperation {
  const request = { actionId, actionKind: "interaction", interactionKind, payload };
  return recorded(seq, "completeAction", [request], "completed", input);
}

/** The recording of a failed session that answered `answer`: from its start, the text answer sent, then the photo. */
function recordingOf(session: Played, answer = SECRET): DebugRecording {
  return {
    plan: session.checkpoint.plan,
    anchorSnapshot: session.anchor!,
    operations: [
      answered(2, 1, "text", { kind: "submittedText", submittedText: answer }, "send"),
      answered(4, 2, "image", { kind: "image", reference }, null),
    ],
    endSnapshot: session.snapshot,
    endFailure: session.failure,
    complete: true,
    reason: null,
  };
}

function candidate(
  session: Played,
  read: () => Promise<Uint8Array<ArrayBuffer> | null> = async () => photoBytes,
  recording: DebugRecording | null = null,
): DebugExportCandidate {
  const { snapshot, failure, events, transcriptEntries } = session;
  const frozen: Omit<DebugExportCandidate, "photos"> = {
    build: { commit: "abc", dirty: false, mode: "production", appVersion: "0.0.0" },
    package: { id: "development-package:test", version: null },
    release: () => {},
    // What the host's preparation gives: the plan's hash, and the state shown as replay data's checkpoint.
    prepare: async (replay) => ({
      contentHash: HASH,
      checkpoint: replay ? session.checkpoint : null,
      checkpointRole: replay ? "current" : null,
      replay: null,
      anchorRefused: false,
      omissions: [],
    }),
    session: { snapshot, failure, events, transcriptEntries },
    recording,
    hostError: null,
    editedWhileDebugging: null,
    rewoundWhileDebugging: null,
    player: { viewportWidth: 390, userAgent: "Test Browser" },
    host: {
      stage: { status: "unresolved", path: "images/missing-room.png" },
      media: [
        { mediaId: 1, media: "audio", loaded: true, state: "running", source: "sounds/theme.mp3" },
      ],
      notices: [
        {
          key: "unusable-media:sounds/gone.mp3",
          level: "warning",
          message: "A sound could not be played.",
        },
        { key: "audio-blocked", level: "warning", message: "The browser blocked audio." },
      ],
      debugLog: ["Skipped the wait at main.tease:3"],
    },
  };
  return {
    ...frozen,
    photos: [...debugPhotoUses(frozen)].map(([photo, usedBy]) => ({
      reference: photo,
      mimeType: "image/png",
      byteLength: photoBytes.length,
      width: 2,
      height: 1,
      usedBy,
      read,
    })),
  };
}

/** The photos a candidate offers, with their uses. */
function offered(frozen: DebugExportCandidate) {
  return frozen.photos.map((photo) => [photo.reference, photo.usedBy] as const);
}

/** The export with every category and `photos` chosen. */
async function exportedWith(frozen: DebugExportCandidate, photos: readonly string[]) {
  let choices = all(frozen);
  for (const photo of photos) choices = chooseDebugPhoto(choices, photo, true);
  return (await assembleDebugExport(frozen, choices)).exported;
}

/** All of an export, as text: what a reader of the file would see. */
const textOf = (exported: DebugExport) => JSON.stringify(exported);

function all(frozen: DebugExportCandidate): DebugExportChoices {
  let choices = NO_PERSONAL_CONTENT;
  for (const category of [
    "savedValues",
    "answers",
    "sessionText",
    "replay",
    "photos",
    "player",
  ] as const)
    choices = chooseDebugCategory(choices, frozen, category, true);
  return choices;
}

test("by default an export holds the technical report and no personal content", async () => {
  const session = failedSession();
  const { exported, parts } = await assembleDebugExport(
    candidate(session, undefined, recordingOf(session)),
    NO_PERSONAL_CONTENT,
  );
  const text = textOf(exported);
  assert.ok(!text.includes(SECRET), "no answer, saved value, or message text");
  assert.ok(!text.includes(reference), "no photo reference");
  assert.ok(!text.includes("Test Browser"), "no browser details");
  for (const scriptText of ["missing-room", "theme.mp3", "gone.mp3", "Skipped the wait"])
    assert.ok(!text.includes(scriptText), `no ${scriptText}`);
  assert.equal(exported.checkpoint, null);
  assert.equal(exported.replay, null);
  assert.deepEqual(exported.photos, []);
  assert.deepEqual(Object.keys(exported.sections), ["eventsTail", "media", "errors"]);
  // What the Playroom observed is in the technical report as states and kinds.
  assert.deepEqual(exported.sections["media"], {
    stage: { status: "unresolved" },
    media: [{ mediaId: 1, media: "audio", loaded: true, state: "running" }],
  });
  assert.deepEqual(exported.sections["errors"], [
    { kind: "unusable-media", level: "warning" },
    { kind: "audio-blocked", level: "warning" },
  ]);
  const tail = exported.sections["eventsTail"];
  assert.ok(
    Array.isArray(tail) && tail.every((event) => Object.keys(event).join() === "sequence,kind"),
  );
  assert.equal(exported.incident.kind, "runtimeFailure");
  assert.equal(exported.incident.code, session.failure?.code);
  assert.equal(exported.incident.line, 7);
  assert.deepEqual(
    parts.map((part) => part.name),
    ["Technical report"],
  );
  assert.equal(exported.selection.replay, false);
});

test("a session Debug's storage editor changed or its rewind restored is marked in the export, without personal content", async () => {
  const editedWhileDebugging = { firstEditSceneTimeMs: 123.5, editCount: 2 };
  const rewoundWhileDebugging = { restoredSceneTimeMs: 40.5, rewindCount: 1 };
  const { exported } = await assembleDebugExport(
    { ...candidate(failedSession()), editedWhileDebugging, rewoundWhileDebugging },
    NO_PERSONAL_CONTENT,
  );
  assert.deepEqual(exported.editedWhileDebugging, editedWhileDebugging);
  assert.deepEqual(exported.rewoundWhileDebugging, rewoundWhileDebugging);
});

test("replay data needs each of its prerequisites, and turning one off turns it off", () => {
  const frozen = candidate(failedSession());
  const prerequisites = ["savedValues", "answers", "sessionText"] as const;
  const withOnly = (on: readonly DebugCategory[]) =>
    on.reduce(
      (next, category) => chooseDebugCategory(next, frozen, category, true),
      NO_PERSONAL_CONTENT,
    );
  assert.equal(chooseDebugCategory(NO_PERSONAL_CONTENT, frozen, "replay", true).replay, false);
  for (const missing of prerequisites) {
    const others = withOnly(prerequisites.filter((prerequisite) => prerequisite !== missing));
    assert.equal(
      chooseDebugCategory(others, frozen, "replay", true).replay,
      false,
      `not without ${missing}`,
    );
    const on = chooseDebugCategory(withOnly(prerequisites), frozen, "replay", true);
    assert.equal(on.replay, true);
    assert.equal(
      chooseDebugCategory(on, frozen, missing, false).replay,
      false,
      `off with ${missing}`,
    );
  }
  const choices = chooseDebugCategory(withOnly(prerequisites), frozen, "replay", true);
  // Photos start with none a recorded call used; each offered one can be added and left out.
  const withPhotos = chooseDebugCategory(choices, frozen, "photos", true);
  assert.deepEqual([...withPhotos.photoReferences], []);
  const chosen = chooseDebugPhoto(withPhotos, reference, true);
  assert.deepEqual([...chosen.photoReferences], [reference]);
  assert.deepEqual([...chooseDebugPhoto(chosen, reference, false).photoReferences], []);
  assert.deepEqual([...chooseDebugCategory(chosen, frozen, "photos", false).photoReferences], []);
});

test("a photo the state shown holds without a recorded use is offered without one, and the export carries it", async () => {
  const frozen = candidate(played("photo in a variable and on the Stage"));
  assert.deepEqual(offered(frozen), [[reference, []]]);
  // Photos on starts with the photos a recorded call used; the player can add this one.
  assert.deepEqual([...all(frozen).photoReferences], []);
  const exported = await exportedWith(frozen, [reference]);
  assert.equal(exported.checkpoint?.snapshot.stageImage, reference);
  assert.deepEqual(
    exported.photos.map((photo) => [photo.reference, photo.data, photo.usedBy]),
    [[reference, photoBytes, []]],
  );
});

test("the photos are found in the export's states as they are, so a state too long to write as one text still opens", (context) => {
  const frozen = candidate(played("photo in a variable"));
  // As V8 refuses a text longer than it can hold, which a valid state of large texts can need.
  context.mock.method(JSON, "stringify", () => {
    throw new RangeError("Invalid string length");
  });
  assert.deepEqual(new Map(debugPhotoUses(frozen)), new Map([[reference, []]]));
});

test("a photo only an event or a recorded call the export carries holds is offered, and the export carries it", async () => {
  const edited = "captured-media:22222222-2222-4222-8222-222222222222:1";
  // The answer's variable is gone, and a later button settled.
  const session = played("photo in an event only");
  assert.deepEqual(offered(candidate(session)), [[reference, []]]);
  // A recorded storage edit of Debug's saved a photo that the state shown no longer holds.
  const { snapshot } = session;
  const frozen = candidate(session, undefined, {
    plan: session.checkpoint.plan,
    anchorSnapshot: snapshot,
    operations: [
      recorded(1, "applyExternalStorageEdit", [{ key: "edited", value: edited }], "applied"),
    ],
    endSnapshot: snapshot,
    endFailure: null,
    complete: true,
    reason: null,
  });
  assert.deepEqual(
    new Map(offered(frozen)),
    new Map([
      [reference, []],
      [edited, []],
    ]),
  );
  const exported = await exportedWith(frozen, [reference, edited]);
  assert.deepEqual(
    new Map(exported.photos.map((photo) => [photo.reference, photo.data])),
    new Map([
      [reference, photoBytes],
      [edited, photoBytes],
    ]),
  );
});

test("a photo only a message of the export holds is offered, and one only older events hold is not", async () => {
  // Said as text, then updated messages push the say out of the events the export keeps; the message stays.
  const frozen = candidate(played("photo in a message only"));
  assert.deepEqual(offered(frozen), [[reference, []]]);
  const exported = await exportedWith(frozen, [reference]);
  assert.ok(JSON.stringify(exported.sections["transcriptTail"]).includes(reference));
  assert.deepEqual(
    exported.photos.map((photo) => [photo.reference, photo.data]),
    [[reference, photoBytes]],
  );

  // An answer more events ago than the export keeps, with a button settled since, is in none of its parts.
  const old = "captured-media:33333333-3333-4333-8333-333333333333:1";
  const long = played("photo in older events only");
  assert.ok(JSON.stringify(long.events).includes(old));
  assert.deepEqual(offered(candidate(long)), []);
});

test("with everything chosen, the export carries the session text, the recorded answers, the photo and its uses", async () => {
  const session = failedSession();
  const frozen = candidate(session, undefined, recordingOf(session));
  const { exported, parts } = await assembleDebugExport(frozen, all(frozen));
  assert.equal(exported.photos.length, 1);
  assert.deepEqual(exported.photos[0]?.data, photoBytes);
  assert.deepEqual(
    exported.photos[0]?.usedBy.map((use) => use.relation),
    ["imageAnswer", "savedValue"],
  );
  // Each recorded answer, with how it was given where the Playroom knows it.
  const answers = exported.sections["answers"];
  assert.ok(Array.isArray(answers) && JSON.stringify(answers).includes(SECRET));
  assert.deepEqual(
    answers.map((answer: { input?: unknown }) => answer.input),
    ["send", null],
  );
  assert.ok(JSON.stringify(exported.sections["transcriptTail"]).includes(`Hello ${SECRET}`));
  assert.equal(exported.sections["player"] !== undefined, true);
  assert.deepEqual(
    parts.map((part) => part.name),
    [
      "Technical report",
      "Session text",
      "Debug log",
      "Saved script values",
      "Submitted answers",
      "Playroom and browser details",
      "Engine replay data",
      "Photos",
    ],
  );
  assert.equal(exported.package.contentHash, HASH);

  // A photo whose bytes cannot be read is listed without them, and the export says so.
  const unreadable = await assembleDebugExport(
    candidate(session, async () => null, recordingOf(session)),
    all(frozen),
  );
  assert.equal(unreadable.exported.photos[0]?.data, null);
  assert.ok(unreadable.exported.omissions.some((omission) => omission.includes(reference)));
});

test("credential- and path-like text is removed from readable sections, and replay data containing it is left out", async () => {
  const answer = "/home/player/notes.txt ghp_abcdefghijklmnopqrstuvwx";
  // A failed session as `failedSession`, which answered `answer`.
  const session = played("failed, its answer a path and a token");
  const frozen = candidate(session, undefined, recordingOf(session, answer));
  const { exported } = await assembleDebugExport(frozen, all(frozen));
  const text = textOf(exported);
  assert.ok(!text.includes("/home/player"), "no path");
  assert.ok(!text.includes("ghp_abcdefghijklmnopqrstuvwx"), "no token");
  assert.equal(exported.checkpoint, null);
  assert.equal(exported.replay, null);
  assert.ok(
    exported.omissions.some((omission) => /looks like a credential or a file path/.test(omission)),
  );
  assert.ok(JSON.stringify(exported.sections["answers"]).includes("[removed]"));
});

test("session text shows what the player saw; values that were never said need their own categories", async () => {
  // `hidden`, saved before the session, is loaded as a choice's value, a prefill and the key "kept" is saved under;
  // the player picks and types, and "Done" is said.
  const hidden = "private-value-never-said";
  const frozen = candidate(played("values never said"));
  const exported = async (categories: readonly DebugCategory[]) => {
    let chosen = NO_PERSONAL_CONTENT;
    for (const category of categories) chosen = chooseDebugCategory(chosen, frozen, category, true);
    const result = (await assembleDebugExport(frozen, chosen)).exported;
    return { file: textOf(result), events: JSON.stringify(result.sections["eventsTail"]) };
  };
  // The choice's value, the default, and the storage key all hold the value; none of them was said.
  const textOnly = await exported(["sessionText"]);
  assert.ok(!textOnly.file.includes(hidden), "the whole export");
  assert.ok(textOnly.events.includes("Typed by the player") && textOnly.events.includes("Done"));
  for (const categories of [
    ["sessionText", "savedValues"],
    ["sessionText", "answers"],
  ] as const)
    assert.ok(!(await exported(categories)).events.includes(hidden), categories.join(", "));
  assert.ok((await exported(["sessionText", "savedValues", "answers"])).events.includes(hidden));
});

test("a lock's text and password never show in readable sections", async () => {
  // The script locks `text` with `password` and opens it, the Playroom answering the lock and its unlock dialog.
  const text = "private-note-only-in-the-lock";
  const password = "corner-password-only-in-the-script";
  const readable = JSON.stringify((await exportedWith(candidate(played("lock")), [])).sections);
  assert.ok(readable.includes("encryptText") && readable.includes("decryptText"));
  assert.ok(!readable.includes(text) && !readable.includes(password));
});

test("credentials and rooted paths are removed from every readable section, and replay data with one is left out", async () => {
  // The session starts with "/srv/private/notes.txt" saved under "notes".
  const frozen: DebugExportCandidate = {
    ...candidate(played("saved notes path")),
    player: { userAgent: "ReviewBrowser ghp_abcdefghijklmnopqrstuvwx /data/private/agent" },
  };
  const { exported } = await assembleDebugExport(frozen, all(frozen));
  const text = textOf(exported);
  for (const removed of ["ghp_abcdefghijklmnopqrstuvwx", "/data/private", "/srv/private"])
    assert.ok(!text.includes(removed), removed);
  assert.equal(exported.checkpoint, null);
  assert.match(JSON.stringify(exported.sections["player"]), /ReviewBrowser +\[removed\]/u);
});

test("replay data is judged by its actual text: escaped whitespace hides nothing, and a URL is no file path", async () => {
  // A session that starts with `saved` saved under "value".
  const exportOf = async (saved: string) => {
    const frozen = candidate(played(`saved: ${saved}`));
    return (await assembleDebugExport(frozen, all(frozen))).exported;
  };
  for (const saved of [
    "prefix\nghp_abcdefghijklmnopqrstuvwx",
    "prefix\tghp_abcdefghijklmnopqrstuvwx",
    "prefix\n/srv/private/notes.txt",
    "\t/srv/private/notes.txt",
    "file:///home/player/notes.txt",
    "https://example.com/?key=ghp_abcdefghijklmnopqrstuvwx",
    // Each kind of rooted path, also right after a URL.
    "C:\\private\\notes.txt",
    "C:/private/notes.txt",
    "\\\\server\\share\\private.txt",
    "//server/share/private.txt",
    "https://example.com/a/b C:/private/notes.txt",
    "https://example.com/a/b \\\\server\\share\\private.txt",
    "https://example.com/a/b /srv/private/notes.txt",
    "https://example.com/a/b //server/share/private.txt",
    "\\server\\share\\private.txt",
  ]) {
    const exported = await exportOf(saved);
    assert.equal(exported.checkpoint, null, JSON.stringify(saved));
    const text = textOf(exported);
    for (const part of [
      "ghp_abcdefghijklmnopqrstuvwx",
      "/srv/private",
      "/home/player",
      "private/notes",
      "private\\\\notes",
      "share",
    ])
      assert.ok(!text.includes(part), `${JSON.stringify(saved)} keeps ${part}`);
  }
  for (const saved of [
    "https://example.com/render?file=/album/photo.jpg",
    "See https://example.com/a/b/c.png (the cover)",
    "images/room.png",
  ]) {
    const exported = await exportOf(saved);
    assert.notEqual(exported.checkpoint, null, saved);
    assert.ok(
      JSON.stringify(exported.sections["storage"]).includes(JSON.stringify(saved).slice(1, -1)),
    );
  }
});

test("a network path the script says, as message markup shows it, is removed from session text", async () => {
  // The player's answer "\\server\share\marker-in-a-path.txt" is said.
  const session = played("network path said");
  const said = session.transcriptEntries.at(-1);
  assert.equal(
    said?.kind === "message" ? said.text : null,
    "\\server\\share\\marker-in-a-path.txt",
  );
  const frozen = candidate(session);
  const choices = chooseDebugCategory(NO_PERSONAL_CONTENT, frozen, "sessionText", true);
  const text = textOf((await assembleDebugExport(frozen, choices)).exported);
  assert.ok(!text.includes("marker-in-a-path"), "the path is in the export");
});

test("session text adds the Stage path, media sources, notice messages, and the Debug log", async () => {
  const frozen = candidate(failedSession());
  const choices = chooseDebugCategory(NO_PERSONAL_CONTENT, frozen, "sessionText", true);
  const { exported, parts } = await assembleDebugExport(frozen, choices);
  assert.deepEqual(exported.sections["media"], {
    stage: frozen.host.stage,
    media: frozen.host.media,
  });
  assert.deepEqual(exported.sections["errors"], frozen.host.notices);
  assert.deepEqual(exported.sections["debugLog"], frozen.host.debugLog);
  assert.ok(parts.some((part) => part.name === "Debug log"));
  // Without the Debug menu there is no Debug log, and the export does not pretend one.
  const withoutLog = await assembleDebugExport(
    { ...frozen, host: { ...frozen.host, debugLog: null } },
    choices,
  );
  assert.equal(withoutLog.exported.sections["debugLog"], undefined);
});

test("a changed message's text is session text, and the chat tail shows its current text", async () => {
  // "Waiting" is said, and a second later its text becomes `SECRET`.
  const frozen = candidate(played("changed message"));
  const withoutText = (await assembleDebugExport(frozen, NO_PERSONAL_CONTENT)).exported;
  assert.ok(!textOf(withoutText).includes(SECRET));
  assert.ok(JSON.stringify(withoutText.sections["eventsTail"]).includes('"messageUpdated"'));

  const everything = (await assembleDebugExport(frozen, all(frozen))).exported;
  assert.deepEqual(everything.sections["transcriptTail"], [{ speaker: "narrator", text: SECRET }]);
  const events = JSON.stringify(everything.sections["eventsTail"]);
  assert.ok(events.includes('"kind":"messageUpdated"') && events.includes(SECRET));
});

test("a removed message leaves the chat tail, and its removal is session text", async () => {
  // "Waiting" and "Kept" are said, and a second later "Waiting" is removed.
  const frozen = candidate(played("removed message"));
  const everything = (await assembleDebugExport(frozen, all(frozen))).exported;
  assert.deepEqual(everything.sections["transcriptTail"], [{ speaker: "narrator", text: "Kept" }]);
  assert.ok(JSON.stringify(everything.sections["eventsTail"]).includes('"kind":"messageRemoved"'));
});

test("a photo the state shown saves under two keys is offered once, as a saved value", () => {
  // The session starts with `reference` saved under "picture" and "copy".
  assert.deepEqual(offered(candidate(played("photo under two keys"))), [
    [reference, [{ relation: "savedValue", operation: null, actionId: null }]],
  ]);
});

test("replay data whose anchor cannot be checkpointed fails the export, unless its text already left it out", async () => {
  // Only the replay data's recorded answer may hold credential-like text; the state shown holds none.
  // A session that asked a name and saved the answer "Ann"; the anchor is its state before the answer.
  const ann = played("answered Ann");
  const anchorSnapshot = ann.anchor!;
  const frozen = candidate(ann);
  const exported = (replayed: string) =>
    assembleDebugExport(
      {
        ...frozen,
        // The host's preparation found replay data whose anchor it could not checkpoint.
        prepare: async (replay) => ({
          ...(await frozen.prepare(replay)),
          replay: {
            anchorSnapshot,
            operations: [
              answered(1, 1, "text", { kind: "submittedText", submittedText: replayed }, "send"),
            ],
            complete: true,
            reason: null,
          },
          anchorRefused: true,
        }),
      },
      all(frozen),
    );
  // Credential-like text leaves the replay data out first, so the export is written without it.
  const left = await exported("Bearer abcdefghijklmnopqrstuvwx");
  assert.equal(left.exported.replay, null);
  assert.ok(left.exported.omissions.some((omission) => /looks like a credential/.test(omission)));
  // Replay data kept with that anchor fails the export, as its file could not be written with a valid anchor.
  await assert.rejects(exported("Ann"), /The replay anchor could not be checkpointed\./);
});
