# Data and API boundaries

Laravel owns accounts, forum, catalog, publishing, moderation, persistent state, media metadata, and public platform APIs. PostgreSQL is the primary database.

Not built: **scripts are public**, so that everybody can read each other's; only a draft can be private (owner,
2026-12-23). For the forum, Discourse is the owner's choice so far, not a final one, and a bug report made in the
Playroom is to land with the issues of that Tease (owner, 2026-12-24).

The Playroom receives only selected validated data across the parent/Playroom and server boundaries. Main-site cookies are host-only and unavailable to the Playroom iframe. Package code may not access forum state, internal site data, or unrestricted external network endpoints.

## Current TypeScript POC surfaces

The repository currently exports several TypeScript layers through `src/index.ts`. These support the POC, repository tests, and the playground; they do not create a second public backend.

### Source frontend

The source-oriented layer includes:

- `lex(...)`;
- `parse(...)`;
- `validateSemantics(...)`;
- `compileProject(...)` and `compileSource(...)`.

`compileProject(...)` is the normal combined route from the `.tease` files of a package to diagnostics and one compiled
instruction plan; `compileSource(...)` does the same for a single source as `main.tease`. It
returns no plan when parser, finite-literal, semantic, lowering, or compiled-plan validation errors remain. In
particular, non-finite numeric literals are reported as exact-span `TSC001`, while recognized native host-stack
exhaustion is reported across the complete source as `TSC007`. The latter contains an environment-specific failure; it
does not establish a TeaseScript nesting limit. A returned plan is already fully validated and deeply immutable;
`validateInstructionPlan(...)` remains the explicit boundary for other plan data.

The lower-level `lex(...)` and `parse(...)` functions expose frontend results without promising that the source is compilable. Callers must not substitute parsing alone for the `compileSource(...)` validation boundary.

### Low-level plan and runtime

The lower-level layer includes:

- `validateInstructionPlan(...)`;
- `checkpointEnvelopeRefusal(...)`, which checks the shape of the removed interpreter's checkpoint envelope;
- versioned RNG state advancement helpers.

The plan runs as the module generated from it, in a session of generated code that keeps its state private; the
Playroom plays it ([ADR 0028](decisions/0028-generated-javascript-execution.md))
([Runtime sessions](runtime/EXECUTION.md#runtime-sessions)):

```text
source
    -> compileSource
    -> compiled instruction plan
    -> generateJavaScript: the generated module and its table
    -> loadBuild(table, program): the build
    -> createFreshGeneratedSession or restoreGeneratedSession
    -> the session's run, observeTime, completeAction, and the other host operations
```

Ordinary TeaseScript source is compiled through `compileSource(...)`; the module generated from the resulting validated
instruction plan runs with explicit serializable state at its stops. Parser AST data remains available to compiler and
authoring tooling, but
there is no supported caller-constructed AST compilation route. `validateInstructionPlan(...)` independently rejects
non-JSON-safe plan data.

A session is resumable at waits, including pending actions, saves, completion, and resumption.

Runtime builtins are explicit capabilities. Only own registered properties are callable, core builtins retain precedence, and low-level named arguments use a prototype-free record. These rules prevent inherited JavaScript properties or prototype-mutating names from becoming implicit capabilities.

See [`docs/runtime/`](runtime/README.md) for current execution behavior, structured errors, capabilities, compiler/template behavior, RNG invariants, defaults, and limits.

## Accepted pending-action boundary

ADR 0016 defines one canonical runtime-owned contract for waits, timers, choices, input, buttons, media completion, and future typed Playroom capabilities.

The runtime owns:

- the persisted observation horizon (`observedSessionTimeMs`), scene time (`currentSessionTimeMs`), and nondecreasing
  time updates;
- foreground and background action state;
- action and event identities;
- expected response types;
- deadlines and continuation positions;
- bounded `lastSettlement` state;
- active-first action lookup and stale/unknown classification;
- state transitions and idempotency;
- snapshot, checkpoint, time-observation, and completion validation.

The Playroom/controller owns:

- Standard UI rendering and reconstruction;
- browser capability invocation;
- observing browser/server clocks and mapping them onto the runtime session coordinate;
- browser wake-up scheduling;
- translating browser results and exceptions into typed plain-data outcomes;
- checkpoint transport and save acknowledgement;
- browser-resource cleanup requested by canonical runtime transitions.

The future host/Playroom protocol must expose typed operations equivalent to observing time and completing, cancelling, or reporting a capability outcome for one action ID. The host supplies observations but may not directly mutate `currentSessionTimeMs`, arbitrary snapshot fields, or continuation state.

Time observation is one atomic runtime transition: validate the supplied coordinate, persist `max(observedSessionTimeMs, suppliedNow)` as the observed time, then, unless the session has failed, settle due work in order while `currentSessionTimeMs` advances toward it; see [`runtime/TIME-AND-MEDIA.md`](runtime/TIME-AND-MEDIA.md#timers-and-scene-time).

Completion correlation uses the accepted order:

```text
active foreground/background action
-> suspended foreground action of any running block: suspendedAction
-> matching lastSettlement
-> issued inactive stale action
-> unknown unissued action
```

The exact cross-origin envelope, field names, capability-negotiation schema, reconnect protocol, and save acknowledgement remain open. They are not defined by ADR 0016.

Camera and file APIs continue to return engine-managed references rather than browser objects. Captured media already
outlive a reload: a photo a saved value references is stored durably, and one only a kept session uses is kept with that
session and comes back with its Continue ([Image input](runtime/INTERACTIONS.md#image-input)). Package-defined camera
roles, player device aliases, and persistent media collections remain separate follow-up designs; the camera and
microphone permission and ownership model is in [`SECURITY.md`](SECURITY.md).
Follow-ups are recorded in
[`planning/CAMERA-MEDIA-AND-TIME-INTEGRITY-FOLLOW-UPS.md`](planning/CAMERA-MEDIA-AND-TIME-INTEGRITY-FOLLOW-UPS.md).

## Playroom session persistence modes

Browser-local persistence is a permanent product capability, not a disposable POC convenience. An accountless player
may keep supported session/runtime state locally. A signed-in player may also choose local-only storage for privacy;
signing in does not by itself require sensitive Playroom/session state to be uploaded. Server-backed persistence remains
the complementary mode for capabilities such as cross-device continuation.

Both modes use the same canonical engine/checkpoint model. Storage location does not create a second runtime or save
format. Production preferences will select local-only versus server-backed behavior through typed platform contracts;
the exact records, encryption, retention, synchronization, conflict, and migration policy remain open, except that in an
online session without a connection ordinary `save` and `load` go on on the device and sync when it is back
([ADR 0031](decisions/0031-data-across-teases-and-players.md#7-connection-local-mode-and-access-boundaries) decision 7;
not built, #6068).

For the pre-alpha, ordinary use must work reliably: save and load, photos, Clear, Export, Import and
[one tab per Tease](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#one-tab-per-tease). Extreme browser cases beyond
that get no further hardening, only a repair where ordinary play breaks (owner, 2026-12-08, 87535 on #5653).

### Script storage in the browser

The Playroom persists TeaseScript `save`/`load`/`delete` values
([§25](specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys)) through a host-owned, asynchronous
`ScriptStorageProvider` for one storage scope (`player/persistence/script-storage.ts`); the runtime boundary is
[Runtime script storage](runtime/VALUES-AND-STORAGE.md#script-storage). The host chooses a stable, opaque scope per
script and player. Before each Start the Playroom loads the scope; during the session it persists every pending write
through the provider and then reports it to the runtime, which keeps the previous value when the write failed. When
loading fails, for example because the browser denies storage, the session plays session-local and nothing is kept for a
later run. In the [debug room](DEBUGGER.md#debug-room) the session uses the debug room's own saved values instead, which
an export never takes. Script storage is separate from the session the Playroom keeps for a reload
([Session start and user activation](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)) and from durable
checkpoint persistence (#469).

The browser-local provider keeps one local-storage item per key, holding `{ v: 1, value }`; it validates items as
external input and skips unreadable ones. Items are named `player-storage:` plus the JSON array `[scope, key]` until
the scope is first replaced or cleared. A provider can replace all values of its scope at once, and clearing is an
empty replacement: the browser-local provider stages the new values as a generation, named
`player-storage-generation:` plus `[scope, generation, key]`, then publishes it by writing the head item
`player-storage-head:` plus the JSON scope, holding `{ v: 1, generation }`. From then on only that generation holds
the scope's values, so a replacement that fails, for example on quota, keeps every previous value; an unreadable head
makes the scope unreadable rather than revealing older values, until a replacement repairs it. Each operation runs
synchronously within one browser task; after publishing, a replacement attempts to remove only the generation it
displaced. Tabs are not coordinated: a save from another open tab of the same script can still change replaced values,
or land in a displaced generation and be lost.
A key with a lasting ID can have an older value in another row, under its name or under the ID of a family it is of
([Runtime script storage](runtime/VALUES-AND-STORAGE.md#script-storage)). When a session shows, one call of the provider's
`move` brings such values to their slots; nothing waits for it, and what a refused one leaves moves at the next Start.
Every write of such a key names its other rows, and is kept only once they are gone. So the next Start loads the last
value that a player was told is kept. Hosted, a write or a move is one transaction. Browser storage keeps each item in a
call of its own, and a page can stop between two: there a write or a move sets the new item before it removes an old one,
the row under the name last, which wins as long as it stands.
A [session import](#session-transfer) publishes a fresh generation, also for values equal to the stored ones or none,
and that head's write commits it. Before the head, a durable import writes a marker: its name is
`player-storage-import:` plus the JSON array `[scope, generation]`, and its value the literal `"1"`. It holds no value
and neither admits nor finishes an import by itself, but tells a later page that an import of that generation may have
committed. It goes once its import is finished, dropped or discarded, or, where that removal was refused, once a read
of the kept sessions that read its name before the record finds no stage of its generation.
The import stages its session in the scope's
`teasescript-kept-sessions` record as `staged`: `{ generation, planJson, snapshotJson, marks, eventCount, photos,
added }`, with `release` when the target plan belongs to a release (#6334), which its finish writes with the plan; its
events go as text under `[scope, "staged", n]` and the photos it `added` beside the scope's. The record
may hold a staged import and no session. A [saved-data import](#saved-data-transfer) stages `{ generation, kind:
"discard" }` instead: selected, the scope keeps no session, and its finish deletes the record. A staged member of
neither form is damaged data: no reader takes it, and no finish deletes or installs anything. A page of an earlier
build reads a selected discard as no session to continue (Start with the imported values); its keeps and whole-values
replacements are refused until a write of a page of this build finishes it. A head that names the staged generation
selects it, whatever the values hold
since; one that names another leaves it unselected, and a read that can decide the scope drops it, checking its
generation and selection again in the drop's transaction, and reads again where the stage became selected or another
stood in its place meanwhile. Every whole-values replacement of a scope a Playroom of this build makes, Clear,
a saved-data import and rewind's adoption included, is refused by its own transaction where a stage stands; it then
settles that import and replaces once more, or is refused. A keep or discard of the record is refused while one is
staged, but for the explicit discards, the Stop's and a state's that cannot be kept, which take it too; a first save so
refused settles the import and saves once more. With no stage, none of these writes needs a separate read
of the kept sessions first, as before session imports. Where the kept-session database's connection closed for another
page's upgrade, a whole-values replacement replaces only where its scan of the import markers succeeds and finds none of
its scope. Named exceptions to an import's
whole-or-nothing outcome: the player's Start over an import whose
result is unknown where a stage stands ([session transfer](#session-transfer)), which gives it up as the Stop does; two
tabs, where one can supersede an import the other committed after reading an earlier head, and, if a Start over an
unknown import could identify no generation, its discard or first-keep retry can remove an import another tab staged in
the meantime, and the import's dialog reports its own commit over the Continue of whatever session the scope keeps,
while an owed finish and its successor take another tab's finished import of an equal snapshot for their own (#4518);
a page of a build before staged session imports between the commit and the finish, which
reads the earlier session with the imported values and whose keep or discard can make that pair permanent (no version
change, coordinator ruling on #4261); a kept store in page memory, which a reload empties.
Providers treat values as ordinary TeaseScript values and never interpret them, for example as media references; a
layer such as durable captured media wraps a provider instead and stores the media that written or replacing values
reference before persisting them. For one Playroom, the wrapper runs provider operations in issue order, so a clear
cannot be refilled by an earlier write. If promotion rejects with `CapturedMediaNotStoredError`, no values are written
or replaced and the host reports `storageWrite` failed. The wrapper deletes no media; `sweepCapturedMedia` reclaims
unreferenced media separately. Clearing or replacing a scope affects only that script's stored values, never a
running session's own view. Debug's storage editor writes one key through the same provider and captured-media layer,
as a script `save` does; only once that write succeeded does it change a running session's view
([DEBUGGER.md](DEBUGGER.md#playroom-debug)). Adopting a state Debug's rewind restored replaces the scope's values with
that state's view through the same provider and layer; the rewind history itself is temporary diagnostic data in an
IndexedDB database of its own, deleted with the history ([DEBUGGER.md](DEBUGGER.md#rewind)). The Playroom has no storage
quota of its own: free storage is a [minimum requirement](ui/DESIGN-AND-REVIEW-UI.md#supported-sizes-and-capability),
and [ADR 0032](decisions/0032-speakers-as-objects.md#9-saving-does-not-block) decision 9 says what happens when it is
full (not built: #7203).

### Saved-data transfer

A player moves the saved data of every script this browser has played, or of the scripts they tick, with its saved
photos, by hand and offline to another browser or device through Playroom Settings
([Playroom UI](ui/playroom-ui/OPEN-TOOLS-AND-CHANGE-SETTINGS.md#playroom-settings)); `player/persistence/storage-transfer.ts` owns the format and `player/persistence/saved-data.ts`
lists and opens the scopes. It is not a session checkpoint and carries no session position, timers, transcript, or RNG
state; a session moves with the [session transfer](#session-transfer). A hosted Playroom's parent reads, exports and
imports the same format itself ([the parent's port](#the-parents-port)); the procedures below are the direct
Playroom's. The document is UTF-8 JSON with exactly these fields:

```json
{
  "format": "teasescript-script-storage",
  "version": 2,
  "scripts": [
    {
      "scope": "<host storage scope>",
      "name": "<title or null>",
      "photos": ["captured-media:<uuid>:1"],
      "entries": [{ "key": "player.photo", "value": "captured-media:<uuid>:1" }]
    }
  ],
  "images": [
    { "reference": "captured-media:<uuid>:1", "byteLength": 68, "data": "<unpadded base64url>" }
  ]
}
```

[ADR 0031](decisions/0031-data-across-teases-and-players.md) decision 4 adds each key's permission to these fields when
#6351 builds it.

Each script's `entries` are its stored values in their `SerializableRuntimeValue` representation, one per line; its
`name` is the title of its `main.tease` header when a Playroom showed it, remembered in browser storage, or `null`; its
`photos` are the references in its values that resolved to its own stored photos. `images` holds the original bytes of
each such photo, once per reference, also when scripts share it. Any other reference, including one naming another
script's photo, stays ordinary text and is only counted. An export reads each scope
freshly, the shown script's after the saves its session issued, so saves stored during a running session count and its
unsaved photos do not. A file (`<script>-saved-data.teasestorage.json.gz` for one script, otherwise
`teasescript-saved-data.teasestorage.json.gz`) is the document compressed with gzip; text is `TSST1.gzip.` plus the gzip
bytes in unpadded base64url. Where the browser cannot compress (native `CompressionStream`), both are the plain JSON
(`.teasestorage.json`). A version 1 document, of one script's `scope`, `entries`, and `images`, reads as a bundle of one whose photos are
the images its values reference.

Reading treats the data as external input: the contents, not a file's name or type, select gzip or plain JSON; text
may also be the plain JSON and may be wrapped across lines. Gzip's checksum, strict base64url, UTF-8 and JSON decoding,
the exact field sets, a scope listed once, the storage-entry validation used for runtime storage for every script, the
reference shape, a photo's `byteLength`, and the rules that each script's photos are used by its values and present in
`images` and that each image is a photo of a script detect damage; any of them
refuses the whole document. There is no signature: a value or photo edited by hand is accepted when it is valid, a
replaced photo with its `byteLength` updated.

An import writes each ticked script into its own scope and no other. Each photo is first checked like an image chosen
for `askImage(...)`: its type is read from its bytes and the browser must decode it. Outside the debug room, after the
player confirms and unless a refusal stops the import first, a session of the shown script ends when that script is
ticked. For each script, each of its `photos` becomes new media of its
scope with a fresh reference, and every value that held that exported reference, as text, list or set item, object
property name or value, or dict key or value, gets the new one. The values then replace the scope's saved data all at
once, with key order kept, and the session the Playroom kept for the script
([Session start and user activation](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)) ends with them, so its
next session starts with the imported values. The photos are stored first, under the scope's live lock as a Playroom of
it holds; the import then stages a discard of the kept session (an earlier import settled first) and the values' head
that selects it commits both, a reload in between included ([script storage](#script-storage-in-the-browser)). The
finish deletes the kept session and the photos only it used; a refused one is owed to a later write, and every
reader offers Start meanwhile. When the photos, the stage or the values cannot be stored, the script keeps its previous
data and session. A scope whose kept sessions take no session imports refuses. With the kept sessions in this page's
memory (IndexedDB did not open), the import takes the same steps there: a session kept durably before can come back
with the imported values once a later page opens IndexedDB (#4944). Scripts replace one after
another, and a failure of one leaves the others to continue, so the import reports which scripts kept their previous
data. Earlier media records are never overwritten, and photos left unreferenced are reclaimed
later.

### Session transfer

A player moves the session they play by hand and offline to another browser or device, where Continue goes on with it
as after a reload, through Playroom Settings ([Playroom UI](ui/playroom-ui/OPEN-TOOLS-AND-CHANGE-SETTINGS.md#playroom-settings)); `player/persistence/session-transfer.ts`
owns the format, and the engine host reads it (`player/persistence/session-transfer-read.ts`). The host captures the session as a save in the format
kept sessions hold (`captureCheckpoint`, `createPlayerRuntimeRestorePoint`), not in a second format. A hosted
Playroom's parent reads, exports and imports the same format itself ([the parent's port](#the-parents-port)); the
procedures below are the direct Playroom's. The document is UTF-8 JSON with exactly these
fields:

```json
{
  "format": "teasescript-session",
  "version": 2,
  "release": "20261212-120000-deadbeef",
  "scope": "<host storage scope>",
  "name": "<title or null>",
  "checkpoint": { "format": "teasescript-save", "version": 9, "code": {}, "state": {}, "checksum": "sha256:<hex>" },
  "events": [{ "sequence": 1, "kind": "say" }],
  "entries": [{ "key": "player.photo", "value": "captured-media:<uuid>:1" }],
  "media": [
    {
      "reference": "captured-media:<uuid>:1",
      "kind": "image",
      "type": "image/png",
      "width": 24,
      "height": 16,
      "durationMs": null,
      "byteLength": 68,
      "data": "<unpadded base64url>"
    }
  ]
}
```

`release` names the publication the session runs on (`YYYYMMDD-HHMMSS-hhhhhhhh`, lower-case hexadecimal suffix),
or is `null` without one. Version 1 has exactly the same fields except `release`, which it omits. Both version 1 and
version 2 with `null` use the build the page holds. In a stored session, by contrast, an absent release means the
package itself, even if it has since published releases. The hosted parent writes `null` and judges both versions
on the root build, including its media, until it binds releases (#6334).

For this script's scope, a different name makes the direct Playroom refresh the publication from the server once per
review, even when cached. The build can come from the browser's cache.
The Worker that read the file keeps the checkpoint under its ticket and prepares the named build beside the running
plan. Review checks the save on that build. The page and both stores stay as they were. Confirmation requires the
original page plan, release and live Worker. Once the saved values commit, the page adopts the target plan, sources
and media together, even if the import's finish is still owed. A reload then takes the release from the selected
stage, as it takes the session.

`checkpoint` is the session's save, its text as its build wrote it, unchanged; `events` are the events that led to it, from which the transcript is rebuilt; `entries` are the script's saved values,
read after the saves the session issued; `media` holds, once each, every photo, recording, or file that the checkpoint,
the events, or the values reference and this browser holds, under that reference, with its kind, type, width and height
or duration where it has them, and bytes. Any other reference stays ordinary text and is only counted. The session
exported is the one that runs or waits, or the one Continue goes on with; a debug room's session stays in its browser,
and a state the runtime cannot export, such as one holding a list too long to enumerate or to write, is refused. The
file (`<script>-session.teasesession.json.gz`) and the text are encoded as saved data's are, with the same
`TSST1.gzip.` prefix and plain-JSON fallback, and one import reads both formats.

Reading treats the data as external input: the decoding of saved data, the exact field sets, each event checked as a
kept session's are (`interpreterEventProblem`, increasing sequence), the storage-entry validation, each medium's
reference shape and `byteLength`, a medium's kind agreeing with its type and valid dimensions or duration, as for a
stored record, and each medium being used detect damage; the save's own text, taken from the document unchanged, is
then restored as a kept session's is, by the chosen build, which checks that the save's `code` names exactly
that build and that its checksum matches (`TSK007`, damage otherwise), before it asks whether the save needs Debug; a
checkpoint naming another format, such as one exported before the switch to generated code, is refused as another
version. Only the Playroom of the script of `scope` that keeps sessions takes it, outside the debug room, and only when
the save's code is its build, as a kept session's must be. What each refusal tells the player is in
[refusals](#refusals-of-an-import-or-a-kept-session).

After the player confirms, unless a refusal stops the import first, a session of the script in progress ends. Each
medium is held under its own reference, so
nothing in the checkpoint changes. The import takes effect whole or not at all, a reload in between included: with the
engine's state and the plan's text read, nothing of the new import written before (an earlier import is settled first),
it stages the session, with every medium only it uses,
beside the one the Playroom keeps for the script; then the values replace the script's saved data at once, their
media stored first, as a save stores them, and that replacement's head commits the import
([script storage](#script-storage-in-the-browser)). From then on the staged session is the one Continue goes on with,
on the start page and after a reload ([Session start and user
activation](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)), also while its finish, which makes it the kept
session and discards the earlier one with the media only that used, is refused and owed to a later read or keep. When
the session or a medium cannot be staged, or the values cannot be saved, nothing is imported, and the earlier session
and values stay. An earlier import not settled yet is settled first, or nothing is imported.
Where a read the page needs fails, or the engine leaves an import's restore unanswered (a selected stage's, or that of a
checkpoint the page's own commit or a marker the head names shows imported), the page cannot tell whether an import
committed and writes nothing for it: a warning notice says "Session imported, but this browser can't
open it right now. Reload the page to continue. Start begins a new session with its saved data instead." (the owner's
words), which the import's dialog shows as well when its own import committed, and Start stays offered. Its click reads
again first and offers what it then finds instead; over a result still unknown, Start discards before it begins only
where a stage stands: the stage of the generation a read showed, else the one its own transaction finds, with the kept
session and the marker. Where that discard is refused, its first keep makes it before anything else, and stops on
another stage. Once it discarded, the run's keeps publish over the empty record it left until one is accepted, and keep
nothing where another tab kept a session there meanwhile. A click the host's loss interrupts makes no write through
its check after the loss, but one already under way completes (#4524), and a second loss during the recovery's
checked Start can leave the start page offering nothing until a reload (#4525). Where no stage stands, as over a finished import, Start is
the ordinary Start,
whose first keep replaces the kept session in its publish's own transaction, the new session's photos stored before
it: a publish refused, or a page closed before it, leaves the earlier checkpoint, and so does a photo the storage cannot
hold beside the earlier session's (#4564). With the kept sessions in page memory, a marker
of the script, or a refused read of the markers, makes its result unknown: Start plays in page memory, the stage and
the marker stay, and Clear, a saved-data or session import and the photo sweep of the script are refused until a page
that opens the store settles it.

#### Refusals of an import or a kept session

The texts the player reads when the Playroom refuses an import, at reading the file or text or at its review, or a kept
session on the start page, each with the function that selects it. The conditions and their order are that function's;
this table lists the texts and their homes. A reader of saved data or of a session raises a `StorageTransferError` only
for the closed list of refusals in a player's terms that this table names; every other refusal of either reader,
whatever function raises it, reads its kind's sentence, "This saved data could not be read. Export it again, then try
importing the new file or text." or "This session could not be read. Export it again, then try importing the new file
or text.", decided by `storage-transfer.ts` `playerRefusal`, which keeps that refusal, the reader's own words, as its
cause (84661). It decides where a reading answers (`session-transfer-read.ts` `playerTransfer`) and where a session's
review does (`transfer.ts` `reviewTransfer`, and on the parent's page `parent-transfers.ts` `reviewedSession`). What a
player reads is a constant chosen by the refusal's class, never text that holds a reader's message: a build's refusal of
a session's save is classified on both mounts by `restoreRefusal`, the parent's from the reader's error its save check
keeps (`Refused`'s cause), and damage reads its sentence without details (84933). The import dialog
(`SavedDataImport.vue`) shows a `StorageTransferError`'s words, and for another error, of the page and not of a reader,
its general text, "This file or text could not be read."

| Where                           | The player reads                                                                                                                                                                                                                                  | Selected by                                                                                                                    | When, in short                                                                                                                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kept session                    | "This session can't continue" and "The Playroom has been updated and can no longer resume this session. …", its Technical details the saved and supported revisions ([session start](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)) | `useKeptSession.ts` `restoreKept`, with `session-revision.ts` `otherRevision`                                                  | The kept plan or state names another revision. Of generated code, only a kept identity that is its save's code and, at the held plan, names its revision (`keptBuildPair`): its plan's revision, or the save reader's refusal of its generator or engine interface against the held build. |
| Kept session                    | The same card without Technical details                                                                                                                                                                                                           | `useKeptSession.ts` `restoreKept`                                                                                              | A package's generated build meets a session kept by the removed interpreter (ADR 0027 decision 5).                                                                                                                                                                                         |
| Import, reading                 | The reading's own texts, such as "This text is not saved data or a session exported from a Playroom."                                                                                                                                             | `storage-transfer.ts` `transferFileJson`, `transferTextJson`, `parseTransferJson`; `session-transfer-read.ts` `playerTransfer` | The file or text is not saved data or a session the Playroom reads.                                                                                                                                                                                                                        |
| Import, reading                 | "This Playroom can't read this version of the exported session."                                                                                                                                                                                   | `session-transfer-read.ts` `sessionTransfer`                                                                                   | The document names another transfer version.                                                                                                                                                                                                                                               |
| Import, reading                 | "This session is damaged, so it can't continue. Export it again in the browser where it was played."                                                                                                                                                                  | `sessionTransfer`                                                                                                              | The transfer version or the version 2 release name is malformed.                                                                                                                                                                                                                                                         |
| Import, reading                 | "This saved data contains no Teases.", "This Playroom can't read this version of the exported saved data.", or a photo's own text, such as "A photo of First Tease is missing from this saved data." or "Saved photo 1 is listed twice."            | `storage-transfer.ts` `storageBundle`                                                                                          | The saved data has no Tease or another version, or a photo is missing, listed twice, not used, or damaged or incomplete.                                                                                                                                                                  |
| Import, reading                 | A photo or file's own text, such as "Photo or file 1 is listed twice."                                                                                                                                                                            | `session-transfer-read.ts` `parseMedium`                                                                                       | A photo or file of the session is listed twice, or damaged or incomplete.                                                                                                                                                                                                                  |
| Import, reading                 | "This session is damaged, so it can't continue. …"                                                                                                                                                                                               | `unestablished`                                                                                                                | A check of the events, saved values or media use refuses, and so does the checkpoint's envelope check.                                                                                                                                                                                     |
| Import, reading                 | "This saved data could not be read. …" or "This session could not be read. …"                                                                                                                                                                     | `playerRefusal`                                                                                                                | Any other refusal of the reader: a field, list or value an export writes is missing or invalid; or a check of a session's events, saved values or media use refuses, and its envelope check does not (`unestablished`). |
| Import, review                  | "This session belongs to another Tease, …"                                                                                                                                                                                                        | `restoreSessionTransfer`                                                                                                       | The session is another script's.                                                                                                                                                                                                                                                           |
| Import, review                  | "This session needs Debug, which isn't available right now. Try again later."                                                                                                                                                                     | `restoreRefusal`, on both mounts, from `debug-form.ts` `restoringBuild` or `build-authority.ts`                                | The session was saved at a Debug statement stop or an author's draw, and the held plan has no debug form now, one of other code, or its load fails, which is asked again (#3027, #4669).                                                                                                   |
| Import, review                  | "This session comes from another version of this Tease or of the Playroom, so it can't continue here. Continue it where it was exported."                                                                                                        | `restoreRefusal` with `revisionRefused` on both mounts, `reviewedImport` on the direct page                                    | The build's reader refuses a checkpoint naming another format as text, a save of another revision or engine interface, or it raises `TSK006` for a save with well-formed identity fields (84813). The direct page also refuses a missing publication (404), a malformed or uncompiled publication and an invalid or incompatible build. The recovery advice goes beyond those checks (#3205).                    |
| Import, review                  | "This session could not be read. …"                                                                                                                                                                                                               | `reviewTransfer`, `reviewedSession`, with `playerRefusal`                                                                      | Any other refusal of the review, such as a photo or file that cannot be staged.                                                                                                                                                                                                            |
| Import, review                  | "This session is damaged, so it can't continue. …"                                                                                                                                                                                               | `restoreRefusal`, on both mounts                                                                                               | The restore's fallback, a reader failure no class names included.                                                                                                                                                                                                                          |
| Import, review                  | "This session has ended, so there is nothing to continue."                                                                                                                                                                                        | `restoreSessionTransfer`                                                                                                       | The restored session has ended.                                                                                                                                                                                                                                                            |
| Import, review and confirmation | Each refusal's own text, such as "A session can't be imported into the debug room. …"                                                                                                                                                            | `useSessionTransfer.ts` `reviewedImport`, `importSession`                                                                      | A check of the page refuses. A failed request, an HTTP error other than a missing publication or an unreadable build gives "A session can't be imported right now. Try again in a moment."                                                                                                                                                                                                                                                               |

Ordinary Playroom use does not expose arbitrary manual checkpoint/restore points as a rewind mechanism. The runtime/Playroom
creates and restores supported checkpoints according to the session lifecycle. Developer/debug tooling may expose
manual checkpoint and restore operations because those runs are explicitly diagnostic rather than ordinary canonical
play.

For custom UI, [ADR 0012](decisions/0012-custom-view-capability.md) defines the recovery frontier: the latest point from
which the complete experience is reconstructible. Persisted server effects beyond that frontier use durable effect IDs
and server authority; repeating the same effect ID is idempotent. Where practical, effect receipt and advancing recovery
state commit atomically. An effect that must exist only temporarily while non-restorable UI is active uses a
reservation/lease followed by commit or rollback; TTL/keepalive cleanup is not the correctness mechanism. Exact records
and APIs remain open.

### The parent's port

A hosted Playroom (#5456) runs in a frame on its own origin and keeps a package's kept session, saved values and
photos in one IndexedDB database of its host's parent page, `teasescript-player-data`, or in the parent page's memory
where that database does not open, for the Playroom and for the [Debug room](DEBUGGER.md#debug-room) (#6097); the frame
keeps only its debug recordings. A Debug room kept in the frame's own store before #6097 is not read: saves change
without migration in this phase (`README-FIRST.md`, "Project phase"). The address only asks for a package; the
parent takes the player, the Tease (its storage scope), the frame's origin, the build it reads keeps against and
whether it offers Debug (`debug` in the launch, absent: no) from the host, never from the address or a message, and the
room from the hallway's choice: `normal`, the Playroom, or `debug`, whose frame's address adds `room=debug`. On the
playground (`PARENT_PORT`; for `PLAYGROUND_PACKAGES`, the port after `PORT` unless it is named) the parent page is
`/?package=<id>` on that port, and a tab that opens `/player/?package=<id>` is sent there, so that every link opens the
same Playroom (#8243). `direct`, `dev` or `room` in that address keeps the direct Playroom, as does plain HTTP from
another machine, where the parent page has no secure context and does not open; the direct one's sessions, saved values
and photos are its own and not the parent's. The launch is the parent's `/launch.json`, and the build is the package's generated build as the
parent page reads it on load and again at a failed opening's Try again; the parent's origin serves the app's assets and those builds as data, and no package file. The Playroom's server names the parent's origin at
`/player/hosting.json`, and a framed Playroom whose server names one keeps its data only there, opening no Tease when
the parent does not answer. The parent page is the Tease's hallway (`ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md`
"The hallway"), which frames a room only once the player chose Start, Continue or Restart session there, or Debug on in
the Playroom; the title
and author it shows, and the errors that keep the Tease from starting, come from the host (on the playground, the
package's [manifest](runtime/FORMATS.md#a-published-tease)). A hosted Playroom's Settings offer the
saved data's Export and Import; the hosted normal room's Clear is the hallway's, under its Saved data (92775 on #5853).
The parent shows Export and Import on its own page, above the frame, and asks the Debug room's Clear as well; in the
Debug room Export and Import take the Playroom's saved data, and an import there leaves the Debug session playing.

Not built (#1995): the parent page asks the browser by default, with `navigator.storage.persist()`, to hold on to the
player's kept sessions, saved values and photos, also where the browser then asks the player, as Firefox can: every
player keeps their progress on the device (owner, 2026-11-07 and 2026-12-04).

The frame posts `{ kind: "teasescript-playroom-ready" }` to the parent's exact origin; the parent answers the
frame's current document once, from its exact window and origin, with
`{ kind: "teasescript-parent-welcome", scope, build, entry, debug }` and one `MessagePort` bound to that scope and a
lifetime of its own; `build` is the bound build's kept identity (its plan, plan revision, generator and engine
interface), and a frame whose engine's host loads another build opens no Tease, before Start, so that it plays only the
build its parent binds. `entry` is the player's choice in the hallway, `start`, `continue` or `restart`; a session
import's replacement of the room continues. `debug` is the launch's: the room offers Debug only where it is `true`
(95678 on #6151). `entry` replaced the welcome's `continues` (#5853), and `debug` was added with the Debug room (#6097),
so a page and a Playroom of builds on either side of either change do not meet: neither reads the other's welcome.
Either mixture ends, with nothing written, on the page's card "This Tease couldn't open here" with Try again; the
Playroom never shows.
The parent reads a debug table only where its build has that identity. A message of another window or origin gets no
port. The welcomed document is the lifetime's: a ready after the welcome, which only another document sends, and a
document the frame loads after its first retire the lifetime (80552 on #5772). Not seen: a reload of the frame alone,
before its first document's own `load`, whose request fails, so that the browser's error page sends no ready (#5866).
A retired port refuses what has not opened its transaction (`aborted`) and ends with
`{ kind: "teasescript-parent-closed" }`.

The hallway offers a choice only from a read of the kept selection that succeeded, an absent session included, and
binds the choice to the kept revision it read (91351 on #5853). A read refused, or a session whose admission it could
not decide (its debug form did not load, or no answer within the offer's deadline), offers none: its card says "Browser
storage didn't respond", and Try again reads again (91624 on #6099). Under the
tab's tenure, before a frame mounts, the parent reads the kept revision again: moved, the hallway shows what is kept
now; that read refused, the card offers Try again with the same choice. A session import's replacement of the room
continues at its receipt's kept revision; a saved-data import's opens none, and the hallway reads afresh.
The hallway's Saved data opens the same export and import dialogs and Clear's question with no room: an import or a
Clear of the Tease then commits as an import of another Tease does, under its epoch now and only while no tab plays it,
and a durable Clear marks the recordings the next room deletes.

A frame cannot see that a pinch magnifies the page around it, so the parent says so:
`{ kind: "teasescript-parent-magnified", magnified }`, at the welcome and at each change. The room lets a finger past the
end of a scroll area move the parent's page only while `magnified` is `true`. Without the message, as from a page of an
older build, it counts as not magnified; a room of an older build ignores it.

The room prepares the player's choice before it begins. Its `session.read` answers only at the kept revision the
choice is bound to, or one the lifetime's own write left (`stale` otherwise); a hosted room never reads a
refusal as no session. Once it knows what it can offer, it sends
`{ kind: "teasescript-frame-prepared", outcome }` on the port: `ready` where it read the bound selection and can do
what `entry` asks there (Restart over the session Continue would go on with), `changed` where its read found the
selection moved, `failed` where its read was refused, what it found is not what the hallway offered at that revision,
or the Tease cannot start there. Only the first counts, and only while the lifetime lasts. On `ready` the parent shows
the room and sends `{ kind: "teasescript-parent-begin" }`, which starts, continues or restarts the session. `changed`
shows the hallway with what is kept now, `failed` the card with Try again, which enters with the same choice while the
kept revision is the one the hallway offered it at and the host serves the build the page bound, and otherwise shows
the hallway, on a newer build the page then binds, or, where the build is not served and the Tease's facts say it
cannot start or is gone, with what the page shows on load. A welcomed room that says nothing
within 30 s (`PREPARE_MS`) ends as a frame that does not come up does. Until `ready`, a leave is a cancellation:
nothing of the session changed, and the frame goes.

The room's selection writes and its Clear and transfer requests count from the begin (`declined` before it). Each write of the
kept selection (a keep, a discard) passes one decision of the lifetime's phase, its authority and the write, once the
writes before it settled (`selection-gate.ts`): a Start or Restart protects the selection it was offered at until its
first full keep commits over that revision, refusing a discard or an append meanwhile (`stale`), so that a capture's
failure or a Stop never deletes it; a Continue owns the revision it restored from the start. A committed keep or
discard gives the lifetime the revision its receipt names, which every later keep, append or discard must find in its
transaction (`stale` otherwise). Clear and an import act under their own review and tenure. The Debug room's Clear from
the hallway commits under the Tease's epoch at both revisions the hallway read (`stale` otherwise) and deletes the
room's session, events, saved values and files.

The Exit of the room's sidebar and of its end and stop dialogs sends `{ kind: "teasescript-frame-exit" }`; a retired
lifetime's is ignored. That Exit and the browser's Back leave the room at once, as closing the browser would (owner,
92775 on #5853): the parent asks the room nothing, removes the frame and retires its port, and shows the hallway, which
offers what was last kept. A write not yet in its transaction is then refused; one inside it commits or aborts whole,
and the Tease's lock goes only once those ended. The hallway's read sees them, as the database starts it only after
every write transaction begun before it ended (93306 on #6099). Back while a parent dialog shows, nothing confirmed,
closes it and leaves; Back during a confirmed import waits for its commit or refusal, which a leave must not leave
unseen, then leaves the room that plays then. A second Exit meanwhile joins it; a second Back is the browser's own, as
the first already took the page to the hallway's entry, and leaves the page, as closing the tab would: the import then
ends as in a closed tab, and the hallway reads what is kept when the page opens again (93264 on #6099).

Debug on in the Playroom while its session runs or waits sends `{ kind: "teasescript-frame-debug" }` (ignored from the
Debug room). The parent, holding the room as a request does, reads the Debug room's cut (its kept and saved revisions)
and, where a session is kept there, asks "Overwrite the debug session?" on its page as it asks Clear; a read refused or
Cancel leaves the Playroom playing. The press then grants that one cut to be replaced, for this lifetime only (95473 on
#6097): the room leaves as Back does, the Playroom's cut is read as its port retires, behind the writes already in their
transaction, and the Playroom's selected save must continue by the hallway's rule. Once the Tease's lock went, the same
tab takes it once; its claim must be the epoch right after the Playroom's, and one commit (`PlayerData.copyInto`,
receipt kind `room.copy`) copies the Playroom's session, values and selected files into the Debug room only while the
attempt is current, both cuts are unmoved and a session is kept at the source. The Debug room then opens with Continue,
the hallway not shown between; the moments since the Playroom's last keep are not carried, as with Back. Otherwise
nothing is copied: a take not granted shows what it found with no choice, anything else the hallway, a storage failure
the card, whose Try again reads the hallway. Nothing takes again for the press.

The database is version 2 with eight object stores. Seven are keyed by an array that begins with player, Tease and
room: `heads` (the scope's kept and saved revisions), `sessions` (the selected kept session), `events` (by index),
`values` (by key), `files` (by reference, without the bytes), `bytes` (each file's, as an `ArrayBuffer`, by reference)
and `receipts` (by operation id, and a Clear's owed deletion by `0` and its id, below); `owners` holds the Tease's
epoch under `[player, Tease]`, for both rooms. Version 1 is upgraded in place by adding `owners`. A database with
another store set is not opened: the parent then keeps the data in page memory.

On the port the frame sends `{ requestId, op, payload }` and the parent answers `{ requestId, ok: true, result }` or
`{ requestId, ok: false, refusal }`, each request once it ended. Each side decodes what it
receives exactly, by the operation's row in `player/persistence/player-data/contract.ts`: an extra or missing field,
a list with a hole, an unknown operation, a file reference outside the captured-media grammar or a value of the wrong
type is `malformed`. Refusals: `malformed`, `stale`, `wrongBuild`, `missingFile`, `identityConflict`, `unavailable`
(the storage failed, or the operation is not allowed now), `aborted` (not begun, or the transaction aborted),
`superseded` (another tab claimed the Tease after this port's lifetime) and `declined` (the player declined on the
parent's page); a refusal writes nothing.

| Operation | Payload | Result |
| --- | --- | --- |
| `session.read` | `{}` | `{ selection, keptRevision }`: `null`, or the kept session's build `identity`, its `save`, its `events` as JSON texts, its history `marks` and its `recording` cut (DEBUGGER.md "Recording") or `null`; with the kept revision it is of |
| `keep` | `operationId`; `kind` `start` (from event 0, replacing the selection) or `append`; `from`; `base` (an append's kept revision, the highest its lifetime read or a receipt of its own showed; `null` on a start); `identity` (`null` on an append keeps the stored one); `save`; the new `events`; `marks`; `recording`; `files`, the files this lifetime staged that the save or events name | receipt |
| `session.discard` | `operationId` | receipt |
| `values.read` | `{}` | `{ entries, savedRevision, files }`: each key with its stored text `{"v":1,"value":…}` in key order, and the references of the files this lifetime may read |
| `values.write` | `operationId`, `key`, the stored text or `null` to delete, `files`, the files this lifetime staged that the value names, `others`, the other rows of the key, without `key`, which go in the same transaction; a parent that does not know them refuses the write as `malformed` | receipt |
| `values.move` | `operationId`, `moves`, each `{ from, to }`, no `to` a `from`: in order, the value under `from` goes under `to`, over what stands there; one that is gone moves nothing | receipt |
| `media.read` | `reference` | `{ record }`, a captured-media record with its bytes this lifetime may read, or `null` |
| `media.stage` | `operationId`, `record` | receipt |
| `media.release` | `operationId`, `reference` | receipt |
| `operation.status` | `operationId` | `{ status: "committed", receipt }` or `{ status: "notCommitted" }` |
| `saved.revision` | `clearId`, the Clear's id | `{ savedRevision }`, after every write the frame issued before it; a Clear's first request, which reserves the page for it as it arrives (refused `declined` where the lifetime may not take the page, `malformed` where it began a Clear of that id already) |
| `saved.clearDropped` | `clearId` | `{}`: the frame could not prepare that Clear (its recordings not marked), and the page's reservation for it alone ends |
| `saved.clear` | `operationId` (the Clear's id its `saved.revision` named), `savedRevision` (the one the frame read), `recordings` (how many it marked), `listDigest` (of their names) | receipt; `declined` where that Clear holds no reservation |
| `deletion.owed` | `{}` | `{ owed }`: each Clear whose deletion is owed, as `{ clearId, revision }`, the saved revision its commit left |
| `deletion.done` | `operationId`, `clearId`, `revision` | receipt |
| `transfer.open` | `kind` (`export` or `import`); `view`: the Tease's `title`, `sessionInProgress`, `sessionExport` (why the session cannot be exported now: `noSessions`, `debugRoom`, `changing` or `notRunning`, else `null`) and `debugRoom` (which the parent sets from the lifetime's room); the dialog takes the Playroom's scope in either room | `{ opened }` |
| `page.theme` | `dark` | `{}`: the parent's dialogs take the frame's theme mode from then on |

A receipt is `{ operationId, kind, keptRevision, savedRevision }`. Every mutation is one transaction: its receipt,
keyed by player, Tease, room and operation id, is looked up first, and an exact repeat answers it without writing,
while the same id with other contents is `identityConflict`; then the port's epoch is compared with the Tease's
(`superseded`), what it depends on is compared, the files it names selected, its rows written, and its receipt
recorded. The parent claims a new epoch for the player's Tease, one for both rooms, before it frames the Playroom, so a
write of an earlier tab's port, however late it arrives, changes nothing. Before the transaction the parent reads a
keep's save with the Playroom's own save reader against its build's table alone: its envelope, code
identity and checksum (`wrongBuild`, or `malformed`, as is a save text with a lone surrogate, which the Playroom's
writer escapes), and
checks that the new events are interpreter events in increasing sequence below the save's next one; a saved value
must be valid script storage in its canonical text. In the transaction an append must name the selected kept revision
as its `base` (`stale`), as must a lifetime's first start, whose base is the kept revision the hallway offered its
choice at where the parent bound one (`FrameLifetime.kept`); an append of the stored build (`wrongBuild`) replaces the
retained events from its `from`, at most
their count, as a direct Playroom's store does; its new events must lie above the retained event before `from`, and
its save's next sequence above both and, where it continues the retained events, not below the selected save's
(`stale`).

A file is staged by `media.stage` for the port's lifetime, insert-only: other bytes under its reference are
`identityConflict`, and the same bytes, unless selected, become this lifetime's. A file belongs to a lifetime that
staged it, or to every lifetime once selected; only such a file is read, listed or named. Each file a keep's save knows
as stored (its state's `storedFiles`) or a keep or saved value carries in `files` must be stored and becomes selected
in its transaction (`missingFile`), so a release between its stage and its write refuses the write; so does each
stored file its decoded save and events (an escaped spelling included) or a saved value name besides; a named file
another lifetime staged is
`missingFile`, and an undeclared reference with no file stored is the script's text. `media.release` deletes only a
file this lifetime staged and nothing selected. Files a discard, a start or a write leaves unnamed stay stored until a
later cleanup (#5671).

`saved.clear` asks the player on the parent's page, in a dialog above the frame, with the sentence and buttons of the
Playroom's own Clear; a decline is `declined`. It compares the saved revision the frame sent it at (`stale`), and
refuses where the Playroom would offer Continue (`unavailable`): one of the bound build whose save the build admits as
a restore, not ended by its save or its last event (`exit` or `runtimeFailure`). That decision is read before the
question and compared at the commit: where only the kept selection moved, it is made again within the same
confirmation, so a newer ended keep still clears and a newly offered Continue refuses. Its transaction removes the
Tease's saved values and advances the saved revision; the kept session, its events and every file stay, so a photo
another value or Tease names is not deleted. Clear also owes the deletion of what the frame keeps for the Tease, its
debug recordings, which follows the commit so that a held recording does not hold up Clear (#5423). Before it sends the
Clear, the frame lists the script's recordings under their recording order and writes a row with the Clear's id into
each one's own database, on disk first; a listing or row it cannot make sends no Clear, and a Clear declined or refused
takes its rows down. Where it marked any, the Clear's transaction writes its own mark under its id and the revision it
left, beside the receipts; a parent in page memory, which would lose that mark on close, refuses such a Clear
(`unavailable`). After Clear and at each open, the frame deletes each recording with a row of an owed Clear, rechecking
the row under the recording's lock, and sends `deletion.done` for each Clear whose one whole listing finds no such
recording left; one a page holds, another connection blocks, or that failed, and a listing or read that failed, leave
the mark for the next open. A recording made after the Clear has no row and stays (`debug-recording/owed-deletion.ts`).
`deletion.done` removes only its Clear's mark at that revision. A Clear whose answer was lost leaves rows no mark
names; a later lifetime, which opens only once the earlier one's writes settled, takes down at its deletion each row of
a Clear the parent does not mark and it did not send, and keeps the recording. `saved.clear` and `deletion.done` commit
under the lifetime's epoch as every frame write does (`superseded`).

The parent's page shows one request's question or dialog at a time. A Clear holds it from its first request's
(`saved.revision`) arrival, an export or import from `transfer.open`'s, before anything it waits for, until its answer
or its dialog's close: the frame is out of fullscreen
meanwhile, another request is declined or not opened, and the page takes focus from the frame at the arrival, until
the dialog takes it. The frame lifetime's end closes the dialog and releases the page, but not once an import of the
shown Tease committed: its result is the parent's, and stays over the replacement room, the hallway or the failed card,
however the replacement ends, until the player closes it (90881 on #6099); a
confirmed import's dialog cannot be dismissed until it answers, and keeps focus on itself while it commits; a request
released commits no further import target, and a Clear released before its `saved.clear` is declined unasked.

The parent's page alone decides whether the frame takes input, and the document enforces it where the input is. One
decision of `parent/main.ts` (`mayHold`) says whether a lifetime may take the page for a request or take input: only
the tenure's shown lifetime, not retired, whose epoch is still the Tease's, and not while a request holds the page. It
reads the
epoch, and acts, in one database transaction, so that an import's commit that ends the epoch orders before it and is
seen, or after it and ends the lifetime by its own answer; a lifetime whose epoch ended takes none of them again and
opens anew. The iframe is `inert`, for pointer and Tab, from its mount until a grant is sent, and again while the frame
may not take input; only a sent grant lifts it and gives the frame focus. A hosted Playroom's
document holds its own input (`parentInput.ts`): its body inert, its own focus calls doing nothing, keys reaching
nothing. It holds from its start, before its shell mounts, and from the press of a request to the parent's page, before
the request is sent. A held document takes input again only on the parent's grant; the direct
Playroom never holds. The grant and its acknowledgment are messages on the port:

- `{ kind: "teasescript-parent-grant", after, focus, handoff }`, from the parent. It goes only to the current lifetime once its
  room is ready, never during a leave or while a request holds the page, by one decision whatever asks for it: the
  begin, or a request's release or decline. Never to a lifetime whose
  epoch ended. `after` is the last request id the parent received on the port. `focus` is whether
  the parent gave the frame focus: it does unless the player chose another control of the page. `handoff` numbers the
  grant on its port. A grant for a hidden
  page waits until it is shown. A grant whose epoch read fails is decided again once at once, then when the page is
  shown again or its window takes focus. The frame ignores a grant whose `after` precedes the request that began its
  hold, and one when it does not hold. A grant that came before the shell listened is
  taken when it does. On a grant with `focus`, where its document has focus, the frame focuses the control its own code
  last focused while held (as a dialog it opened meanwhile does), else the control focused when the hold began, else
  Start or Continue, each only where no dialog hides it. Where none exists yet, the start page focuses its control as
  it shows. The held-key
  guard keeps a key held since before from pressing it.
- `{ kind: "teasescript-frame-granted", handoff, focused }`, from the frame, for the grant it took, named by its
  `handoff`: whether a control took focus. The parent counts it only for its last grant on that port, which a request
  for the page ends, and only while the frame takes input. It marks
  the iframe's `data-input` (`focused` or `granted`; `held` while held). Nothing else depends on it.

A grant never comes while a request holds the page (its dialog shows). A frame never welcomed ends at the launch's deadline (`CONNECT_MS`), and its card offers Try again. A
grant overtaken by a new request or the frame's retirement starts nothing: a new request's hold names a later request;
a closed port takes no messages.

`transfer.open` answers once every write the frame issued before it ended, and opens the Playroom's own export or import
dialog on the parent's page, whose module loads only then. The frame gives the view alone; what an export holds and what
an import brings, the parent reads itself (`player-data/parent-transfers.ts`). An export of saved data lists each Tease
of the player in the normal room with saved values, by its title for the shown Tease and its scope for the others, and
offers the shown Tease's kept session; the list, its counts, the offer and both formats come from one transaction
(`PlayerData.exportCatalogue`) that reads every Tease of the player in that room with both revisions, their values and
the photos those name, and the shown Tease's kept session, events and the files they name. The session is offered
unless the frame's lasting reason refuses it (no sessions kept, the debug room) or it is absent or ended, as Continue
judges it: the last point the Playroom kept, which can trail the step it shows; an end in the frame not yet kept is
not part of this. The dialog shows the list, the output's details and its text, and hands it out (a download, a copy,
the browser's own copy of its text included, its text selected), only inside one transaction that finds that
catalogue as read: the same Teases, both revisions of each, and the shown Tease's epoch; there is no standing download
link. Text shows only in the Text tab's own field, published there; leaving the tab withdraws it, and cancels a
hand-over still in its check, while one already started settles. Each leg of a copy writes only the text its gesture
captured, while no later gesture began and the export and tab are as they were, or nothing, and says nothing after;
cutting or dragging the text is cancelled. Text already shown stays readable
until the dialog sees the change. An import is read, its photos checked and a session's save admitted on the bound build as a restore admits
it, not as a live keep is checked, before the player confirms; the confirmation installs those reviewed bytes, and the
review reads each target's revisions with its values. Each
confirmed target is one transaction (receipt kind `saved.import`), under one operation id per target and review, that compares both revisions (`stale`), stores and
selects its files (other bytes under a reference are `identityConflict`), replaces its values, and selects the
imported session from event 0 or, for saved data, ends the kept one; both revisions advance. A refused target changes
nothing of its own, and the frame plays on unless another target replaced the shown Tease's data. A target commits
under its Tease's tenure: the shown Tease under the epoch of the frame that asked, which the same commit ends unless
the frame plays its debug room; another Tease under the epoch read before the browser's locks show no tab playing it,
so one another tab plays, or takes before the commit, is not replaced (`superseded`, "This Tease is playing in another
tab, so its saved data was not replaced." where it was the one target, else named with that reason); a target the saved
data moved past is reviewed again, and the player confirms once more, the targets already imported named and left as
they are. After an import replaced the shown Tease, an import of it waits to be confirmed until the request holds the
next frame's epoch, at that frame's mount, which a wait over 0.4 s says ("Opening…"), and its review no longer says it
ends a session. Saved
data's own photos get new references, as a
direct import gives them. An import that replaced the shown Tease's data opens the frame anew, as that commit lands, on what is kept now,
under the tenure's next claim, its session in progress ending only then; the old frame never takes input again. A frame in its debug
room plays its own copy on. While the frame shows its debug
room, a session import is refused with the Playroom's own sentence for it. An open export reads its saved data again
when they changed since it read them, in this page or another tab, checked at each commit a parent page tells the others
(a `BroadcastChannel`), every two seconds, and when the page is looked at again, each check after the read in progress;
where its first read failed, each such check reads again;
what it showed is withdrawn as soon as it sees the change, its File and Text tabs, the text field's place and their
actions kept in place, held, until read again, and focus in the field goes to Copy. A held action (`aria-disabled`,
still focusable) does nothing, and the text shows once a hand-over being checked has ended.

The frame posts each mutation as it is asked, with its operation id, and its `operation.status` right after it. The
parent takes requests in arrival order, before any preparation waits: a write's transaction opens once the earlier
writes it conflicts with ended, and passes the others. Writes conflict on the kept session (keeps, discards and Clear),
on a saved value's key (Clear on every key), on a file reference that a stage or release changes and another stage,
release, keep or saved value names, and on a repeated operation id; a keep and a saved value naming the same file do
not, and `deletion.done` conflicts with nothing but its id. A read follows the earlier
writes of what it reads. The parent answers a status with the outcome of the attempt this port received under its id,
once it ended and after its own answer; a status of an id for which this port decoded no mutation is refused (`stale`), as another
lifetime's attempt may still begin or commit. An operation id names one attempt: the frame makes a new one for each
submission and, after an unknown outcome, asks its status, never the write again; a frame that sends two attempts under
one id gets the status of the later one the parent decoded. The first terminal answer settles the mutation for its caller: its
receipt, its refusal, or `notCommitted`, which refuses it (`aborted`); if one reply is lost, the other terminal reply can
settle the write without waiting for the retry timer. A status read
that is refused or not answered within 30 seconds is asked again; a mutation that could not be posted wrote nothing
and holds nothing back, and one whose port closed before it settled stays pending for its caller.

A player's Tease plays in one tab (`player/vue/src/parent/ownership.ts`, #5456): the tab whose tenure holds its Web Lock,
`teasescript-tease:["<player>","<Tease>"]`, beside a companion lock that names the tenure's token and storage mode and
that the same browser client holds, one at a time. A tab never takes the Tease from a tab that holds it (owner, 87360
on #5456; #6043). Only a tab's current operation (a check of who plays, or its tenure from the lock's grant) changes
its card or acts; a newer one ends the older, whose late results only give back what they acquired; a refusal is such
a result. A Web Locks request or query, a message on the tabs' channel or a storage transaction the browser refuses
settles the current operation as an unanswered one would: an unknown holder or a tenure that could not open, each with
its card's action, unless the tab still waits for a holder that answers, whose card offers none.
After a refusal the tab shows the card for what it found; a request is asked again by the player's press, by an event
(a lock let go, a message on the tabs' channel, the tab shown again), or once when a wait already running ends, never by
the refusal itself (80767 on #5772). A tenure claims an epoch once for each opening (an import's replacement opens it
anew), frames the Playroom under it
and welcomes its port only while it is the current one, and removes the frame before its lock goes; a first document
that is not welcomed within the frame's own wait ends it. Another tab of the Tease frames nothing: it asks the holder by
its token on the parent origin's `BroadcastChannel` of the same name, `{ kind: "question", id, tenure }`, and counts
`{ kind: "answer", id, tenure, state, shared }` only for that id and token while the same holder holds the lock, each
message decoded exactly; a message of any other kind, as a move's from an older build, is dropped unanswered. Where the
holder answers, the card says that the Tease is open in another tab and offers nothing; the tab shows the hallway once
the holder's companion lock goes, or, where the browser refuses that wait, offers Try again, which only checks again.
Where the holder does not answer within 2 s, the card says so, with Try again. `state` is `opening`, `playing`, or
`saving` while the holder's frame's lifetime ends; `shared` is always `false`: only a tab of an older build reads it,
and `false` takes that tab's offer to move the Tease away, whatever either tab's storage mode.

## Stability and future contracts

Things are stored by a lasting ID, with the name as an alias that can change: a fundamental rule for the whole platform,
not built ([ADR 0040](decisions/0040-lasting-ids-under-names.md)). A player's save also knows which version of the Tease
it is up to date with, and before an update a snapshot is kept, neither of them built
([ADR 0043](decisions/0043-the-version-of-a-tease-and-old-saves.md)).

The current TypeScript exports and internal instruction-plan, runtime-snapshot, and checkpoint formats are POC implementation surfaces. The current numeric revisions are documented in [`runtime/FORMATS.md`](runtime/FORMATS.md#format-evolution). Their current use does not establish permanent third-party API stability, a production wire-format guarantee, or a final Laravel/Playroom protocol.

Implementation of ADR 0016 introduced revision-4 instruction plans and pending-action state. Revision-5 plans and revision-6 runtime snapshots/checkpoints added the generic interaction instruction/action/settlement family and canonical player-transcript event data. Revision-6 plans introduced the local canonical result consume/transfer boundary, and revision-8 runtime snapshots/checkpoints introduced one nullable single-use result handoff that remains authoritative until the first canonical consume, transfer, return, discard, or exit succeeds. That handoff preserves destination/result consistency independently of `lastSettlement`, which remains bounded replay data only. These are historical internal format revisions, not product release numbers.

Exact account, toy, history, global-data, checkpoint storage, host-message, media-persistence, time-integrity, and integration payloads remain open and must be defined as typed contracts before implementation. This document does not resolve their long-term versioning and migration policy.

The parent's port is such a surface: #5853 and #6097 changed its welcome with no path for a page and a Playroom of
builds on either side of a change ([the parent's port](#the-parents-port)).
