import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import ts from "typescript";

import { BridgeRequestError, connectBridge } from "../../player/engine-bridge/client.js";
import { nodeWorkerPort } from "../../player/engine-bridge/node-client.js";
import {
  playerBridgeOps,
  playerOpsContext,
  type PackageBuild,
  type PrepareResult,
  type PrepareSource,
} from "../../player/engine-bridge/player-ops.js";
import type { HostSessions } from "../../player/engine-bridge/worker-host.js";
import { transferOps } from "../../player/engine-bridge/ops/transfer.js";
import { PlayerBridge } from "../../player/runtime/player-bridge.js";
import {
  createPlayerRuntimeRestorePoint,
  playerRuntimeKeptStateJson,
  type PlayerRuntimeSession,
} from "../../player/runtime/runtime-adapter.js";
import {
  sessionTransferFile,
  sessionTransferText,
  type SessionTransfer,
  type SessionTransferMedium,
} from "../../player/persistence/session-transfer.js";
import {
  readPlayerTransferText,
  restoreSessionTransfer,
} from "../../player/persistence/session-transfer-read.js";
import {
  storageTransferFile,
  type StorageBundle,
} from "../../player/persistence/storage-transfer.js";
import { serializeValidatedRuntimeJson } from "../../src/runtime/snapshot/checkpoint-json.js";
import {
  FIXTURE,
  generatedTransferCases,
  type Refusal,
} from "../helpers/player/generated-transfer-cases.js";
import { waitingPlan } from "../helpers/generated-waiting/waiting-side.js";
import { isReleaseName } from "../../playground/package-catalog.js";
import {
  formObligations,
  malformedArguments,
  type ArgumentForm,
} from "../helpers/bridge/argument-forms.js";
import { deliveredRun } from "../helpers/bridge/delivered-run.js";
import { untypedClient } from "../helpers/bridge/untyped.js";
import {
  buildId,
  buildOfPlan,
  buildsOf,
  generatedBuildOf,
  generatedSessionOf,
  heldBuildOf,
} from "../helpers/player/generated-builds.js";

/*
 * The reading of an exported file or text in the engine host (`ops/transfer.ts`): the parse, the validation and a
 * session's restore.
 */

const BUILD = { commit: null, dirty: null, mode: null, appVersion: null };
const PLAYER_WORKER = new URL("../../player/engine-bridge/node-worker.js", import.meta.url);
const SCOPE = "development-package:story";
const photo = "captured-media:11111111-1111-4111-8111-111111111111:1";
const SOURCE = `let picture = "${photo}"\nsay "Hello", instant\nlet name = askText "Your name?"\nsay "Hi \${name}", instant\nexit`;
/** `SOURCE`'s generated build, which the Workers here are given, and its `prepare`. */
const SOURCE_BUILD = generatedBuildOf(SOURCE);
const SOURCE_PACKAGE: PrepareSource = {
  kind: "package",
  id: buildId(SOURCE_BUILD),
  plan: buildId(SOURCE_BUILD),
};
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const MEDIA: SessionTransferMedium[] = [
  {
    reference: photo,
    kind: "image",
    type: "image/png",
    width: 2,
    height: 2,
    durationMs: null,
    bytes: PNG,
  },
];

/** `session`, of `SOURCE` at its question, with a saved value that holds its photo. */
function transferAt(session: PlayerRuntimeSession): SessionTransfer {
  return {
    scope: SCOPE,
    release: null,
    name: "Story",
    session: createPlayerRuntimeRestorePoint(session),
    entries: [{ key: "photo", value: photo }],
    media: MEDIA,
  };
}

/** A transfer of a session of `SOURCE`'s build at its question, begun with the saved value (`transferAt`). */
const generatedTransfer = async (): Promise<SessionTransfer> =>
  transferAt(
    await generatedSessionOf(SOURCE_BUILD, { scriptStorage: [{ key: "photo", value: photo }] }),
  );

async function prepared(
  bridge: PlayerBridge,
  source: PrepareSource = SOURCE_PACKAGE,
): Promise<string> {
  const reply = await bridge.client.request("prepare", { source });
  // EVIDENCE: validation: `prepare` replies from the same build with its result.
  const result = reply.result as PrepareResult;
  assert.equal(result.kind, "prepared");
  return result.kind === "prepared" ? result.plan : "";
}

/** The waiting fixture's generated build in the development package bundle shape. */
const packageBuild = (): PackageBuild => buildOfPlan(waitingPlan(FIXTURE));
const PACKAGE: PrepareSource = { kind: "package", id: FIXTURE };

const worker = async () =>
  new PlayerBridge(
    await connectBridge(
      nodeWorkerPort(PLAYER_WORKER, BUILD, {
        [FIXTURE]: packageBuild(),
        ...buildsOf(SOURCE_BUILD),
      }),
      BUILD,
    ),
  );

/** Runs `body` on a Node Worker; terminates the Worker after. */
async function onWorker<T>(body: (bridge: PlayerBridge) => Promise<T>): Promise<T> {
  const remote = await worker();
  try {
    return await body(remote);
  } finally {
    remote.client.terminate();
  }
}

/** `value`, checked to be an object. */
function objectOf(value: unknown): object {
  assert.ok(typeof value === "object" && value !== null);
  return value;
}

/** The ticket of a session `readTransfer` read. */
function ticketIn(result: unknown): string {
  const value = objectOf(result);
  assert.ok("ticket" in value && typeof value.ticket === "string");
  return value.ticket;
}

test("a session read, reviewed and committed in the host gives what the main realm's restore gives, in a Worker", async () => {
  const release = "20261212-120000-abcdef12";
  assert.ok(isReleaseName(release));
  const transfer = { ...(await generatedTransfer()), release };
  const text = await sessionTransferText(transfer, false);
  // The oracle: the reader and the restore against the build in the main realm.
  const read = await readPlayerTransferText(text);
  assert.ok(read.kind === "session");
  const expected = {
    snapshotJson: playerRuntimeKeptStateJson(
      await restoreSessionTransfer(read.session, SCOPE, async () => heldBuildOf(SOURCE_BUILD)),
    ),
    eventsJson: read.session.session.events.map(serializeValidatedRuntimeJson),
  };
  const played = await onWorker(async (bridge) => {
    const plan = await prepared(bridge, SOURCE_PACKAGE);
    // EVIDENCE: fixture: `readTransfer` of a session answers its plain parts and a ticket, checked below.
    const answer = (await bridge.client.request("readTransfer", { text })).result as {
      readonly kind: string;
      readonly ticket: string;
    };
    assert.deepEqual(Object.keys(answer).sort(), [
      "entries",
      "events",
      "kind",
      "media",
      "name",
      "release",
      "scope",
      "ticket",
    ]);
    // The checkpoint stays in the host.
    assert.equal(
      JSON.stringify(answer).includes(transfer.session.checkpointJson.slice(0, 200)),
      false,
    );
    await bridge.client.request("reviewTransfer", { ticket: answer.ticket, scope: SCOPE, plan });
    const committed = (await bridge.client.request("transferCommit", { ticket: answer.ticket }))
      .result;
    assert.deepEqual(committed, expected);
    const { ticket: _ticket, ...rest } = answer;
    return rest;
  });
  assert.deepEqual(played, {
    kind: "session",
    scope: SCOPE,
    release,
    name: "Story",
    entries: read.session.entries,
    media: read.session.media,
    events: read.session.session.events,
  });
});

test("saved data comes back whole from the host, as the main realm's reader gives it", async () => {
  const bundle: StorageBundle = {
    scripts: [
      { scope: SCOPE, name: null, photos: [photo], entries: [{ key: "photo", value: photo }] },
    ],
    images: [{ reference: photo, bytes: PNG }],
  };
  const bytes = new Uint8Array(await (await storageTransferFile(bundle, false)).arrayBuffer());
  const played = await onWorker(
    async (bridge) => (await bridge.client.request("readTransfer", { bytes })).result,
  );
  assert.deepEqual(played, { kind: "savedData", bundle });
});

/*
 * The transfer ops' family: each op of `transferOps` with each of its declared outcomes and every malformed argument its
 * forms give (`ARGUMENTS`). Refusal messages are written here; commit contents are compared with a direct-reader result.
 * The coverage check accounts for each explicit `StorageTransferError` message pattern through an expected row message or
 * an `UNREACHED` entry.
 */

/** Each transfer op's outcomes; a row names one, and each is some row's. */
const OUTCOMES = {
  readTransfer: ["session", "savedData", "refused", "malformed"],
  reviewTransfer: [
    "reviewed",
    "reviewedAgain",
    "refused",
    "unknownTicket",
    "unknownPlan",
    "malformed",
  ],
  transferCommit: ["committed", "committedAgain", "unreviewed", "unknownTicket", "malformed"],
  releaseTransfer: ["released", "unknownTicket", "malformed"],
} as const satisfies Record<keyof ReturnType<typeof transferOps>, readonly string[]>;
type TransferOp = keyof typeof OUTCOMES;

/** Refusals of the reader's source no row reaches, by their words, and why. */
const UNREACHED: Readonly<Record<string, string>> = {
  "This session needs Debug, which isn't available right now. Try again later.":
    "a save at a debug stop, which no row's is; `player-parent-transfers.test.ts` reviews one on both mounts",
};

/** What a row answers: its op's result, projected, or the refusal's name and words, with a checkpoint error's code and path. */
type Answer = { readonly answer: Answered } | Refusal;
/** An op's result as a row compares it: a read's kind, a commit's strings, or `null`. */
type Answered = string | Committed | null;
interface Committed {
  readonly snapshotJson: string;
  readonly eventsJson: readonly string[];
}

interface Row {
  readonly op: TransferOp;
  readonly outcome: string;
  /** What the row's input is, where it names more than its op and outcome. */
  readonly label?: string;
  /** A malformed row's argument form, as `malformedArguments` names it. */
  readonly form?: string;
  /** Makes the row's requests on `bridge`; its answer is the last one's. */
  readonly run: (bridge: PlayerBridge) => Promise<Answer>;
  readonly expected: Answer;
}

/** The answer of `request`, its result projected by `project`, or its refusal. */
async function answerOf(
  request: Promise<{ readonly result: unknown }>,
  project: (result: unknown) => Answered = nullOf,
): Promise<Answer> {
  try {
    return { answer: project((await request).result) };
  } catch (error) {
    assert.ok(error instanceof Error);
    const info = error instanceof BridgeRequestError ? error.info : undefined;
    return {
      name: error.name,
      message: error.message,
      ...(typeof info === "object" &&
        info !== null &&
        "code" in info &&
        typeof info.code === "string" &&
        "path" in info &&
        typeof info.path === "string" && { code: info.code, path: info.path }),
    };
  }
}

const refusedWith = (message: string): Answer => ({ name: "StorageTransferError", message });
/** Damage, whose reader's words `_cause` stay the refusal's cause: the page gets the sentence alone (84933). */
const damaged = (_cause: string): Answer =>
  refusedWith(
    "This session is damaged, so it can't continue. Export it again in the browser where it was played.",
  );
const OTHER_SCRIPT = refusedWith(
  "This session belongs to another Tease, Story. Open that Tease and import it there.",
);
// A refusal outside the session reader's closed list reads this one sentence (`playerRefusal`).
const UNREADABLE =
  "This session could not be read. Export it again, then try importing the new file or text.";
const EVENT = refusedWith(UNREADABLE);
const OTHER_VERSION = refusedWith(
  "This session comes from another version of this Tease or of the Playroom, so it can't continue here. Continue it where it was exported.",
);
const MALFORMED = (op: string): Answer => ({
  name: "BridgeRefusal",
  message: `Malformed arguments for '${op}'.`,
});
const NO_TICKET = {
  name: "Error",
  message: "No session read for an import is held under this ticket.",
};
/** A read's kind. */
function kindOf(result: unknown): string {
  const value = objectOf(result);
  assert.ok("kind" in value && typeof value.kind === "string");
  return value.kind;
}
/** A result that is none. */
function nullOf(result: unknown): null {
  assert.equal(result, null);
  return null;
}
/** A commit's state and events' JSON. */
function committedOf(result: unknown): Committed {
  const value = objectOf(result);
  assert.ok("snapshotJson" in value && typeof value.snapshotJson === "string");
  assert.ok("eventsJson" in value && isStringArray(value.eventsJson));
  return { snapshotJson: value.snapshotJson, eventsJson: value.eventsJson };
}
const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/** The exported session's document, as JSON: of `transfer`, else of a fresh session of `SOURCE`'s build. */
const exportedDocument = async (transfer?: SessionTransfer): Promise<Record<string, unknown>> =>
  // EVIDENCE: fixture: an exported session is a JSON object.
  JSON.parse(await sessionTransferText(transfer ?? (await generatedTransfer()), false)) as Record<
    string,
    unknown
  >;

/** The first medium of the exported session's document. */
const mediumOf = (document: Record<string, unknown>) => {
  const media = document.media;
  assert.ok(Array.isArray(media));
  return { ...objectOf(media[0]) };
};

const UNUSED = "captured-media:22222222-2222-4222-8222-222222222222:1";

/** A document read: `change` makes it from the exported session's. */
const readRow = (
  outcome: string,
  change: (document: Record<string, unknown>) => object,
  expected: Answer,
  label?: string,
): Row =>
  readTextRow(
    outcome,
    async () => JSON.stringify(change(await exportedDocument())),
    expected,
    label,
  );

/** The read of the text `text` makes, which answers its kind or refusal. */
const readTextRow = (
  outcome: string,
  text: () => Promise<string>,
  expected: Answer,
  label?: string,
): Row => ({
  op: "readTransfer",
  outcome,
  ...(label !== undefined && { label }),
  run: async (bridge) =>
    answerOf(bridge.client.request("readTransfer", { text: await text() }), kindOf),
  expected,
});

/** A text's session read, which must succeed, then reviewed by `target`'s build as script `scope`. */
const reviewRow = (
  outcome: string,
  text: () => Promise<string>,
  expected: Answer,
  {
    scope = SCOPE,
    target = SOURCE_PACKAGE,
    label,
  }: { scope?: string; target?: PrepareSource; label?: string } = {},
): Row => ({
  op: "reviewTransfer",
  outcome,
  ...(label !== undefined && { label }),
  run: async (bridge) => {
    const plan = await prepared(bridge, target);
    const ticket = ticketIn(
      (await bridge.client.request("readTransfer", { text: await text() })).result,
    );
    return answerOf(bridge.client.request("reviewTransfer", { ticket, scope, plan }));
  },
  expected,
});

const plainText = async () => sessionTransferText(await generatedTransfer(), false);

/** A session read and reviewed, its ticket and plan, on `bridge`. */
async function reviewed(bridge: PlayerBridge): Promise<{ ticket: string; plan: string }> {
  const plan = await prepared(bridge);
  const ticket = ticketIn(
    (await bridge.client.request("readTransfer", { text: await plainText() })).result,
  );
  await bridge.client.request("reviewTransfer", { ticket, scope: SCOPE, plan });
  return { ticket, plan };
}

/** What a reviewed session's commit gives, by the main realm's restore. */
async function committedOracle() {
  const read = await readPlayerTransferText(await plainText());
  assert.ok(read.kind === "session");
  return {
    snapshotJson: playerRuntimeKeptStateJson(
      await restoreSessionTransfer(read.session, SCOPE, async () => heldBuildOf(SOURCE_BUILD)),
    ),
    eventsJson: read.session.session.events.map(serializeValidatedRuntimeJson),
  };
}

async function transferRows(): Promise<Row[]> {
  const committed = { answer: await committedOracle() };
  const bundle: StorageBundle = {
    scripts: [
      { scope: SCOPE, name: null, photos: [photo], entries: [{ key: "photo", value: photo }] },
    ],
    images: [{ reference: photo, bytes: PNG }],
  };
  const bundleBytes = new Uint8Array(
    await (await storageTransferFile(bundle, false)).arrayBuffer(),
  );
  const medium =
    (change: (medium: Readonly<Record<string, unknown>>) => object) =>
    (document: Record<string, unknown>) => ({ ...document, media: [change(mediumOf(document))] });
  return [
    // readTransfer
    {
      op: "readTransfer",
      outcome: "session",
      run: async (bridge) =>
        answerOf(bridge.client.request("readTransfer", { text: await plainText() }), kindOf),
      expected: { answer: "session" },
    },
    {
      op: "readTransfer",
      outcome: "session",
      run: async (bridge) =>
        answerOf(
          bridge.client.request("readTransfer", {
            bytes: new Uint8Array(
              await (await sessionTransferFile(await generatedTransfer(), true)).arrayBuffer(),
            ),
          }),
          kindOf,
        ),
      expected: { answer: "session" },
    },
    {
      op: "readTransfer",
      outcome: "savedData",
      run: (bridge) =>
        answerOf(bridge.client.request("readTransfer", { bytes: bundleBytes }), kindOf),
      expected: { answer: "savedData" },
    },
    {
      op: "readTransfer",
      outcome: "refused",
      run: (bridge) => answerOf(bridge.client.request("readTransfer", { text: "not json" })),
      expected: refusedWith("This text is not saved data or a session exported from a Playroom."),
    },
    {
      op: "readTransfer",
      outcome: "refused",
      run: (bridge) => answerOf(bridge.client.request("readTransfer", { text: "{not json" })),
      expected: refusedWith(
        "This is not saved data or a session exported from a Playroom: it is not valid JSON.",
      ),
    },
    {
      op: "readTransfer",
      outcome: "refused",
      run: (bridge) =>
        answerOf(bridge.client.request("readTransfer", { bytes: new Uint8Array([1, 2, 3]) })),
      expected: refusedWith(
        "This is not saved data or a session exported from a Playroom: it is not valid JSON.",
      ),
    },
    {
      op: "readTransfer",
      outcome: "refused",
      // A file whose JSON is no object; a text of one starts with no brace, which the first refusal row refuses.
      run: (bridge) =>
        answerOf(bridge.client.request("readTransfer", { bytes: new TextEncoder().encode("[]") })),
      expected: refusedWith("This is not saved data or a session exported from a Playroom."),
    },
    readRow(
      "refused",
      () => ({ format: "teasescript-checkpoint" }),
      refusedWith("This is not saved data or a session exported from a Playroom."),
    ),
    readRow(
      "refused",
      (d) => ({ ...d, version: 3 }),
      refusedWith("This Playroom can't read this version of the exported session."),
    ),
    readRow("refused", (d) => ({ ...d, extra: true }), refusedWith(UNREADABLE)),
    readRow(
      "refused",
      ({ release: _release, ...d }) => d,
      refusedWith(UNREADABLE),
      "v2 missing release",
    ),
    readRow("refused", (d) => ({ ...d, version: 1 }), refusedWith(UNREADABLE), "v1 with release"),
    readRow(
      "refused",
      (d) => ({ ...d, release: "invalid" }),
      damaged("Invalid session release."),
      "invalid release",
    ),
    readRow("refused", (d) => ({ ...d, scope: 1 }), refusedWith(UNREADABLE)),
    readRow("refused", (d) => ({ ...d, name: 1 }), refusedWith(UNREADABLE)),
    readRow("refused", (d) => ({ ...d, checkpoint: null }), refusedWith(UNREADABLE)),
    readRow("refused", (d) => ({ ...d, events: null }), refusedWith(UNREADABLE)),
    readRow("refused", (d) => ({ ...d, entries: null }), refusedWith(UNREADABLE)),
    // Today's event, saved-value and media-use checks, through `unestablished`.
    readRow("refused", (d) => ({ ...d, events: [{ kind: "damaged" }] }), EVENT),
    readRow("refused", (d) => ({ ...d, entries: [{ key: 1, value: 1 }] }), refusedWith(UNREADABLE)),
    readRow("refused", (d) => ({ ...d, media: {} }), refusedWith(UNREADABLE)),
    readRow("refused", (d) => ({ ...d, media: [{}] }), refusedWith(UNREADABLE)),
    readRow(
      "refused",
      medium((m) => ({ ...m, reference: "photo" })),
      refusedWith(UNREADABLE),
    ),
    readRow(
      "refused",
      (d) => ({ ...d, media: [mediumOf(d), mediumOf(d)] }),
      refusedWith("Photo or file 2 is listed twice."),
    ),
    readRow(
      "refused",
      medium((m) => ({ ...m, reference: UNUSED })),
      refusedWith(UNREADABLE),
    ),
    readRow(
      "refused",
      medium((m) => ({ ...m, byteLength: -1 })),
      refusedWith(UNREADABLE),
    ),
    readRow(
      "refused",
      medium((m) => ({ ...m, data: "***" })),
      refusedWith(UNREADABLE),
    ),
    readRow(
      "refused",
      medium((m) => ({ ...m, byteLength: PNG.length + 1 })),
      refusedWith(
        `Photo or file 1 is damaged or incomplete: it has ${PNG.length} bytes instead of ${PNG.length + 1}.`,
      ),
    ),
    readRow(
      "refused",
      medium((m) => ({ ...m, kind: "audio" })),
      refusedWith(UNREADABLE),
    ),
    // reviewTransfer
    reviewRow("reviewed", plainText, { answer: null }),
    reviewRow("refused", plainText, OTHER_SCRIPT, { scope: "development-package:other" }),
    {
      op: "reviewTransfer",
      outcome: "reviewedAgain",
      // Refused for another script, then reviewed for this one: the ticket holds its session for a retry.
      run: async (bridge) => {
        const plan = await prepared(bridge);
        const ticket = ticketIn(
          (await bridge.client.request("readTransfer", { text: await plainText() })).result,
        );
        assert.deepEqual(
          await answerOf(
            bridge.client.request("reviewTransfer", {
              ticket,
              scope: "development-package:other",
              plan,
            }),
          ),
          OTHER_SCRIPT,
        );
        return answerOf(bridge.client.request("reviewTransfer", { ticket, scope: SCOPE, plan }));
      },
      expected: { answer: null },
    },
    {
      op: "reviewTransfer",
      outcome: "unknownTicket",
      run: async (bridge) =>
        answerOf(
          bridge.client.request("reviewTransfer", {
            ticket: "t0",
            scope: SCOPE,
            plan: await prepared(bridge),
          }),
        ),
      expected: NO_TICKET,
    },
    {
      op: "reviewTransfer",
      outcome: "unknownPlan",
      run: async (bridge) => {
        const ticket = ticketIn(
          (await bridge.client.request("readTransfer", { text: await plainText() })).result,
        );
        return answerOf(
          bridge.client.request("reviewTransfer", { ticket, scope: SCOPE, plan: "p0" }),
        );
      },
      expected: { name: "Error", message: "No plan 'p0' is held." },
    },
    // transferCommit
    {
      op: "transferCommit",
      outcome: "committed",
      run: async (bridge) =>
        answerOf(
          bridge.client.request("transferCommit", { ticket: (await reviewed(bridge)).ticket }),
          committedOf,
        ),
      expected: committed,
    },
    {
      op: "transferCommit",
      outcome: "committedAgain",
      // An import that failed after its commit commits again on its retry.
      run: async (bridge) => {
        const { ticket } = await reviewed(bridge);
        await bridge.client.request("transferCommit", { ticket });
        return answerOf(bridge.client.request("transferCommit", { ticket }), committedOf);
      },
      expected: committed,
    },
    {
      op: "transferCommit",
      outcome: "unreviewed",
      run: async (bridge) =>
        answerOf(
          bridge.client.request("transferCommit", {
            ticket: ticketIn(
              (await bridge.client.request("readTransfer", { text: await plainText() })).result,
            ),
          }),
        ),
      expected: { name: "Error", message: "This session was not reviewed for an import." },
    },
    {
      op: "transferCommit",
      outcome: "unknownTicket",
      run: (bridge) => answerOf(bridge.client.request("transferCommit", { ticket: "t0" })),
      expected: NO_TICKET,
    },
    // releaseTransfer
    {
      op: "releaseTransfer",
      outcome: "released",
      // Let go of, the ticket holds nothing: its commit finds no session.
      run: async (bridge) => {
        const { ticket } = await reviewed(bridge);
        await bridge.client.request("releaseTransfer", { ticket });
        return answerOf(bridge.client.request("transferCommit", { ticket }));
      },
      expected: NO_TICKET,
    },
    {
      op: "releaseTransfer",
      outcome: "unknownTicket",
      run: (bridge) => answerOf(bridge.client.request("releaseTransfer", { ticket: "t0" })),
      expected: { answer: null },
    },
    ...(await readRefusalRows()),
    ...(await generatedRefusalRows()),
    ...malformedRows(),
  ];
}

type Change = (document: Record<string, unknown>) => object;
/** An exported session of `SOURCE`'s build changed, each refused at its reading. */
async function readRefusalRows(): Promise<Row[]> {
  const read = (label: string, change: Change, expected: Answer) =>
    readRow("refused", change, expected, label);
  const unused = "captured-media:44444444-4444-4444-8444-444444444444:1";
  const medium =
    (change: Record<string, unknown>): Change =>
    (d) => ({ ...d, media: [{ ...mediumOf(d), ...change }] });
  return [
    read(
      "a format version that is none",
      (d) => ({ ...d, version: null }),
      damaged("This Playroom can't read this version of the exported session."),
    ),
    read(
      "an unused photo whose data is damaged",
      medium({ reference: unused, data: "+" }),
      refusedWith(UNREADABLE),
    ),
    read("a width that is none", medium({ width: 0 }), refusedWith(UNREADABLE)),
  ];
}

/** A session of generated code's import refusals (`generated-transfer-cases.ts`), each at its stage. */
async function generatedRefusalRows(): Promise<Row[]> {
  const { text, cases } = await generatedTransferCases();
  return [
    reviewRow(
      "reviewed",
      async () => text,
      { answer: null },
      { target: PACKAGE, label: "a session of generated code" },
    ),
    ...cases.map(({ name, stage, text: changedText, expected }) =>
      stage === "read"
        ? readTextRow("refused", async () => changedText, expected, name)
        : reviewRow("refused", async () => changedText, expected, { target: PACKAGE, label: name }),
    ),
  ];
}

/** Each transfer op's argument forms: one or more alternatives, each its fields with their value classes. */
const ARGUMENTS = {
  readTransfer: [{ required: { text: "string" } }, { required: { bytes: "bytes" } }],
  reviewTransfer: [{ required: { ticket: "string", scope: "string", plan: "string" } }],
  transferCommit: [{ required: { ticket: "string" } }],
  releaseTransfer: [{ required: { ticket: "string" } }],
} as const satisfies Record<TransferOp, readonly ArgumentForm[]>;

/** The malformed rows of every op. */
function malformedRows(): Row[] {
  // EVIDENCE: invariant: the keys of `ARGUMENTS`, declared literally above.
  return (Object.keys(ARGUMENTS) as TransferOp[]).flatMap((op) =>
    malformedArguments(ARGUMENTS[op]).map(({ id, args }) => ({
      op,
      outcome: "malformed",
      form: id,
      // Malformed on purpose: the host refuses them.
      run: (bridge: PlayerBridge) => answerOf(untypedClient(bridge.client).request(op, args)),
      expected: MALFORMED(op),
    })),
  );
}

test("the transfer table's argument forms, outcomes and refusals answer as written, in a Worker", async () => {
  const rows = await transferRows();
  const played = await onWorker(async (bridge) => {
    const answers: Answer[] = [];
    for (const row of rows) answers.push(await row.run(bridge));
    return answers;
  });
  const named = (answers: readonly Answer[]) =>
    answers.map((answer, index) => ({
      row: `${rows[index]!.op} ${rows[index]!.outcome} ${rows[index]!.form ?? rows[index]!.label ?? `#${index + 1}`}`,
      ...answer,
    }));
  assert.deepEqual(named(played), named(rows.map(({ expected }) => expected)));
});

/** The words of each `StorageTransferError` the reader's source raises, as a pattern its template's parts make. */
function readerRefusals(file: string): RegExp[] {
  const path = resolve(process.cwd(), "player/persistence", file);
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found: RegExp[] = [];
  // A refusal may name a sentence the file declares once (`const UNREADABLE = "…"`): its words are that literal's.
  const declared = new Map<string, ts.Expression>();
  for (const statement of source.statements)
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations)
        if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined)
          declared.set(declaration.name.text, declaration.initializer);
  const visit = (node: ts.Node) => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "StorageTransferError"
    ) {
      const given = node.arguments?.[0];
      const words =
        given !== undefined && ts.isIdentifier(given) ? declared.get(given.text) : given;
      assert.ok(
        words !== undefined &&
          (ts.isStringLiteral(words) ||
            ts.isTemplateExpression(words) ||
            ts.isNoSubstitutionTemplateLiteral(words)),
        `a refusal with words the check reads, line ${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`,
      );
      const pattern = ts.isTemplateExpression(words)
        ? [
            escape(words.head.text),
            ...words.templateSpans.map((span) => escape(span.literal.text)),
          ].join(".+")
        : escape(words.text);
      found.push(new RegExp(`^${pattern}$`, "s"));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("the transfer coverage check accounts for declared op outcomes, malformed forms, and the reader's explicit StorageTransferError message patterns", async () => {
  const rows = await transferRows();
  assert.deepEqual(
    Object.keys(transferOps(playerOpsContext())).sort(),
    Object.keys(OUTCOMES).sort(),
  );
  for (const [op, outcomes] of Object.entries(OUTCOMES))
    for (const outcome of outcomes)
      assert.ok(
        rows.some((row) => row.op === op && row.outcome === outcome),
        `${op} ${outcome} has a row`,
      );
  for (const row of rows)
    assert.ok(
      OUTCOMES[row.op].some((outcome) => outcome === row.outcome),
      `${row.op} declares ${row.outcome}`,
    );
  // Every malformed argument the forms' domains oblige runs, under its own id.
  // EVIDENCE: invariant: the keys of `ARGUMENTS`, declared literally above.
  for (const op of Object.keys(ARGUMENTS) as TransferOp[])
    assert.deepEqual(
      rows.filter((row) => row.op === op && row.outcome === "malformed").map(({ form }) => form),
      formObligations(ARGUMENTS[op]),
      `${op}'s malformed forms`,
    );
  const messages = rows.flatMap(({ expected }) =>
    "message" in expected ? [expected.message] : [],
  );
  // The reader and the page share the other-version refusal.
  const refusals = ["session-transfer-read.ts", "session-transfer.ts"].flatMap(readerRefusals);
  for (const message of Object.keys(UNREACHED))
    assert.ok(
      refusals.some((refusal) => refusal.test(message)),
      `${message} is no refusal of the reader`,
    );
  for (const refusal of refusals) {
    const reached = messages.some((message) => refusal.test(message));
    const unreached = Object.keys(UNREACHED).some((message) => refusal.test(message));
    assert.ok(
      reached !== unreached,
      `${refusal.source}: ${reached ? "reached and named unreached" : "no row reaches it"}`,
    );
  }
});

/** The host's ops on one connection, with no session. */
function connection() {
  const context = playerOpsContext();
  const ops = playerBridgeOps(context);
  const sessions: HostSessions = {
    get: () => undefined,
    add: () => {
      throw new Error("No session here");
    },
    delete: () => {},
    clear: () => {},
  };
  const run = deliveredRun(context, ops, sessions);
  return { context, run };
}

test("a ticket stays in the host until it is let go of or the connection is torn down", async () => {
  const { context, run } = connection();
  const text = await sessionTransferText(await generatedTransfer(), false);
  const ticketOf = async () => ticketIn((await run("readTransfer", { text })).result);
  const first = await ticketOf();
  assert.equal(context.transfers.size, 1);
  await run("releaseTransfer", { ticket: first });
  assert.equal(context.transfers.size, 0);
  await assert.rejects(run("transferCommit", { ticket: first }), /No session read for an import/);
  await ticketOf();
  await ticketOf();
  assert.equal(context.transfers.size, 2);
  await run("teardown", null);
  assert.equal(context.transfers.size, 0);
});

test("a refusal outside the session reader's closed list reaches the page as the session's export-again sentence, and a save of another revision as another version", async () => {
  await onWorker(async (bridge) => {
    const document = await exportedDocument(await generatedTransfer());
    // The export as written reads and is reviewed.
    const plan = await prepared(bridge, SOURCE_PACKAGE);
    const plain = ticketIn(
      (await bridge.client.request("readTransfer", { text: JSON.stringify(document) })).result,
    );
    assert.equal(
      (await bridge.client.request("reviewTransfer", { ticket: plain, scope: SCOPE, plan })).result,
      null,
    );
    // At reading, an `Error` of today's event check; at review, the build's `CheckpointError` of another revision.
    const read = await bridge.client
      .request("readTransfer", { text: JSON.stringify({ ...document, events: [{ kind: "say" }] }) })
      .then(
        () => assert.fail("read"),
        (error: unknown) => error,
      );
    assert.ok(read instanceof BridgeRequestError);
    assert.deepEqual(
      [read.name, read.message, read.info],
      ["StorageTransferError", UNREADABLE, undefined],
    );
    const text = JSON.stringify({
      ...document,
      checkpoint: { ...objectOf(document.checkpoint), version: 1 },
    });
    const ticket = ticketIn((await bridge.client.request("readTransfer", { text })).result);
    const review = await bridge.client
      .request("reviewTransfer", { ticket, scope: SCOPE, plan })
      .then(
        () => assert.fail("review"),
        (error: unknown) => error,
      );
    assert.ok(review instanceof BridgeRequestError);
    assert.deepEqual(
      { name: review.name, message: review.message, info: review.info },
      { ...OTHER_VERSION, info: undefined },
    );
  });
});
