# Runtime formats

The checkpoint boundary, the save of generated code, a published Tease's files, and the current plan, snapshot, and
checkpoint revisions. The [overview](README.md) says which runtime document decides each question.

## Checkpoint boundary

Runtime state is serializable at every stop of ADR 0028; ordinary execution need not serialize or persist at every stop. An explicit save request, configured checkpoint interval or page lifecycle event requests a save at the next supported stop; it does not create a stop inside ongoing computation. If execution ends before reaching that stop, no newer save is available.

A checkpoint holds state and names its required module, runtime and library versions: a save of generated code,
`{ format, version, code, state, checksum }`, names its plan's digest, generator and engine interface, and its reader
checks them and the checksum before a session resumes ([Save of generated code](#save-of-generated-code)).

The removed interpreter's checkpoint, `teasescript-checkpoint`, `{ format, version, plan, snapshot }`
(`src/runtime/snapshot/checkpoint.ts`), is not of a save's format: a save's reader refuses it, and an import calls it
another version. A save is refused with `CheckpointError`: `TSK001` for an unsupported format or revision, `TSK002` for
a malformed one, or `TSK003` for text that is not JSON. A state whose checkpoint text would be longer than a text can be
fails with `TSK004` when it is saved or exported ([`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md)).
A save of generated code has refusals of its own, `TSK005`, `TSK006` and `TSK007`
([Save of generated code](#save-of-generated-code)). No restore checks a held value against its place's written or
inferred type: such a value fails where a typed use, or a store that checks its type, meets it.

Under ADR 0016, restore of a valid waiting checkpoint remains waiting and preserves the same action, `currentSessionTimeMs`, settlement, and event identities. Restore does not read time or silently complete a deadline. After the restored-session activation gate, the Playroom application submits an explicit observation; the atomic observation operation persists the nondecreasing effective coordinate before settling due actions.

Without host builtins, as the Playroom runs it, execution reads no clock or host state outside the snapshot and the
arguments of each operation, except a media store's answer whether it holds a captured-media or stored-file reference.
Each draw samples the snapshot's serialized generator; [controlled randomness](DEBUGGING.md#controlled-randomness)
from an operation's arguments can replace the result without changing how the generator advances. Running the same operations with the same arguments
and store answers from a restored snapshot therefore reaches the same state and events; the replay of a recording relies
on this ([`DEBUGGER.md`](../DEBUGGER.md#debug-export)). The Playroom records the operations of the sessions named there
beside the session, outside runtime state, and recording never changes them.

## Save of generated code

A session of generated code saves as a `teasescript-save`, the text the Playroom's kept sessions and session transfers
hold on a package's address: `exportSave` writes it (`writeGeneratedSave`, `src/runtime/chain/save.ts`) and
`restoreGeneratedSession` reads it (`readGeneratedSave`), whole, before any of its code runs. A session file carries
the save's text unchanged. How a frame, a slot, a handle, a record and a creator are encoded is the chain's design:
[`src/runtime/chain/README.md`](../../src/runtime/chain/README.md), "A save". Its revision is in
[Format evolution](#format-evolution).

A refusal is a `CheckpointError` whose `info` holds its `code`, `message` and `path` (`$`, `$.code.…`, `$.checksum`);
the reader stops at the first. Below, `…` stands for a part of a message the code fills in;
`tests/runtime/save/save-envelope.test.ts`, "each refusal has its code, in the order of the steps", states each.

### The envelope

`{format, version, code: {plan, generator, runtimeAbi}, state, checksum}`, these keys in this order and no others
(`ENVELOPE_KEYS` and `CODE_KEYS`, `src/runtime/snapshot/save-envelope.ts`). `format` is `"teasescript-save"` and
`version` is `SAVE_VERSION` (`snapshot-format.ts`). `code` names the code the save continues on, as the build's table
gives it: `plan`, `"sha256:"` and the plan's digest in 64 lowercase hexadecimal digits (`validatedPlanSha256`);
`generator`, the generator's version (`GENERATOR_VERSION`, `src/compiler/javascript/model.ts`); `runtimeAbi`, the
engine interface level the code calls (`RUNTIME_ABI`; `src/runtime/entries/abi.ts` says when it changes). When the
generator's version changes is the chain README's. `checksum` is `"sha256:"` and the SHA-256, in 64 lowercase
hexadecimal digits, of the save's text in
UTF-8 before `,"checksum"` (ADR 0028 point 5). A checksum shows that the text is the one written with it, not who wrote
it: the reader reads a save whose checksum matches as the runtime wrote it, and checks nothing its state holds but the
form that reads it (below); a state the runtime did not write may still fail to decode.

The reader takes these steps in order (`readSaveTextWithin`):

| Step | Refuses | Code | Message |
| --- | --- | --- | --- |
| Size | a text longer than a text can be (`MAX_TEXT_LENGTH`) | `TSK004` | `The save is too large to read: …` |
| JSON | a text that is not JSON | `TSK003` | `The save is not valid JSON: …` |
| Format | another `format`, then another `version`, read before the envelope's shape | `TSK001` | `The save is not of the format teasescript-save.`, `The save's version is not …, the one this runtime reads.` |
| Shape | an envelope or `code` other than a plain object of exactly its keys in order, each an enumerable data property | `TSK002` | `… must be an object of exactly …, in this order, each a plain value.` |
| Interface | a `runtimeAbi` that is no positive safe integer, or one this runtime does not run | `TSK005` | `The save names no engine interface: …`, `The save needs engine interface …; this runtime runs ….` |
| Code | a `plan`, `generator` or `runtimeAbi` other than the loaded build's | `TSK006` | `The save belongs to other code.` |
| Checksum | a text that is not well formed (a lone surrogate), or does not end with its `checksum`, the SHA-256 of the text before it | `TSK007` | `The save is not the text the runtime wrote: its checksum does not match.` |

The writer's `TSK004` is stated by the same test (`writeSaveWithin`).

### The state

`state` holds the keys of `SAVE_STATE_KEYS` (`save.ts`), in that order: the session's fields (`GeneratedState`,
`src/runtime/chain/chain.ts`) without `format`, `version` and the contextual speaker, and its chain with the chain's
records. The writer copies each field as the session holds it, today's snapshot field of that name
(`src/runtime/snapshot/state.ts`), except where the table names a writer.

| Fields | Written by |
| --- | --- |
| `status`: `waiting`, `running` (on after a settlement, or at a debug stop), `failed`, `halted`, or `ready`, not started | as held |
| `randomControl`, `foregroundAction`, `lastSettlement`, `interactionResultHandoff` | as held |
| `backgroundActions`: timers, buttons and media, each creator where today's holds scope numbers | `savedTimerAction`, `savedButtonAction`, `savedMediaAction` (`creators.ts`) |
| `failure`, `rng`, `chatPacingSettings`, `cameraView`, `liveMessages`, `settledTimers` | as held |
| `maxCallDepth`, `currentSessionTimeMs`, `observedSessionTimeMs`, `nextEventSequence`, `nextActionId`, `nextTimerId`, `nextMediaId`, `nextPermanentButtonId`, `temporalCaptures` | as held |
| `debugMode`, `stageImage`, `capturedImages`, `storedFiles`, `scriptStorage`, `scriptStoragePersistent`, `playerProfile` | as held |
| `speakers`, `nextSpeakerId`, `defaultSpeaker`, `warnedSpeakerIds` | `canonicalSpeaker` for each speaker; the rest as held |
| `globals`, `[{name, value}]` in the order they were bound | each value by `writeSaveValue` (`save-values.ts`) |
| `chain`, the frames bottom first | `writeFrame` (`save.ts`) |
| `activations`, `scopes`: the activation records and the records blocks share, numbered by first mention | `SaveRecordNumbering` (`save-records.ts`) |
| `pendingTimerHandlers`: queued blocks and clicks, each creator likewise | `savedQueue` |
| `admittedPresses`: clicks taken behind a held catch-up, each waiting for catch-up to queue its block at its observed time, `{ buttonId, observedAtMs }` in the order taken | as held |
| `settledMedia`: with its play's instruction and what it owes while a block of it is outstanding, no creator | `savedSettledMedia` (`media-saves.ts`) |

The reader decodes the state (`readSavedState`, `save.ts`) and reads one thing of it first, its form: a save whose top
frame stands at a place below 0, a debug build's statement stop, event hold or unit row, or that is paused at a draw in
Step, in Step to event or in an author's unit, is read only by the plan's debug build (`readSaveOnce`'s `atDebugStop`,
which `player/engine-bridge/ops/debug-form.ts` asks after the envelope, identity and checksum); a release build refuses
it, `TSK002` at `$.state`, `A save at a statement stop, an event hold or a unit row, or paused at a draw in Step, Step
to event or an author's unit, is read by a debug build.`

The writer (`writeGeneratedSave`) refuses a session at another status, or holding content of a family this runtime does
not save yet (`unadmittedContent`: background actions but timers, media and buttons; a non-empty `capturedImages`,
`storedFiles` or `scriptStorage` that no admitted family names, `familyField`; a foreground action or settlement of no
admitted family, `WAITING_KINDS`; a handoff of a result no admitted family hands on), with `SaveNotAdmitted`, the field
and its family (`A save of a session that is … is not written by this runtime yet.`, `A save's … must be …: … are not
admitted by this runtime yet.`), not a `CheckpointError`. It gives `TSR101` (`RuntimeDataError`), a defect of this
runtime, for a contextual speaker (`chain/saves.test.ts`, "a session holding a contextual speaker at a save is a
defect…") and for a prepared reference whose path has not ended or whose root is not its frame's (`savedHandle`). A text
longer than a text can be is `TSK004`. A hosted Playroom's parent reads each keep's envelope, identity and checksum
(`openSave`, `player/persistence/player-data/build-authority.ts`), and an Import's review there also that the save
decodes, by the build's table (`parent-transfers.ts`). A save edited by hand and given a new checksum can pass that
review and not restore in the room that opens it, where the direct Playroom refuses it at review (ruling 92307 on #6136).

## A published Tease

What a page loads to play a Tease ([ADR 0028](../decisions/0028-generated-javascript-execution.md) point 1), as the
playground's server publishes a package (`playground/published-script.ts`); how a page loads it is in
[host integration](HOST-INTEGRATION.md#playroom-execution-adapter). `<tease>` is the package's name, cut where a file
system could not hold the whole, and `<12 hex>` the start of the file's own SHA-256, which helps to find it; the
manifest's whole hash decides what the bytes must be. `player/publication/file-names.ts` writes and
recognises the names, and a page takes them from the manifest.

| File | What it holds |
| --- | --- |
| `manifest.json` | What a page needs before the start, and the names of its table, module and source file |
| `<tease>-<12 hex>.table.json`, `<tease>-<12 hex>.mjs` | The generated table and module |
| `<tease>-<12 hex>.source.json` | The script's text with its colours, for a stop's line of code and for Debug |
| `debug-manifest.json`, `<tease>-<12 hex>.debug.table.json`, `<tease>-<12 hex>.debug.mjs` | Debug's form beside the same source file; for a package's own address made only when somebody first asks for it, for a release when it is published |

`player/publication/manifest.ts` declares the manifest and is its one reader:

| Field | What it holds |
| --- | --- |
| `format`, `version` | `teasescript-manifest`, 3: the numbers go on from `published.json`, which held versions 1 and 2 |
| `identity` | The title and author of `main.tease`'s header |
| `build` | `code`, the identity a save names ([the envelope](#the-envelope)) with the plan's revision, which the table must be of; `needs`, what the Playroom arranges before a play; and `table`, `module` and `source`, each a file's `name`, `size` in bytes and whole `sha256` |
| `scripts`, `images`, `media` | The Tease's files, each an object with its `path`; the scripts in the plan's order, as the source file has them |
| `errors`, `reason` | In place of `build` and the files: the errors, at least one, of a script that does not compile, or why the server has no build of it |

`debug-manifest.json` has `format`, `version` and its own `build` or `reason`. The two are separate so that a start does
not wait for Debug's form to be generated.

The manifest is made to grow: a reader ignores a field it does not know, in every object of it, and `version` moves only
where an older reader would be wrong about what it reads. This is today's choice, not a promise of compatibility.

## Format evolution

The code constants `INSTRUCTION_PLAN_VERSION`, `GENERATED_TABLE_VERSION`, `RUNTIME_SNAPSHOT_VERSION`, and `CHECKPOINT_VERSION` are authoritative for the numeric revisions accepted by the runtime. Accepted ADRs and canonical specifications remain authoritative for format semantics, architecture, and compatibility policy. This table is the single general human-readable summary of the current revisions:

| Format           | Current revision | Reason for current revision                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ---------------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instruction plan |              121 | A type check may be marked `proved`: the compiler proved that no other value comes there, so one that does not fit is a defect (`TSR103`). A function may have several bodies, one after the other in `functions`, of which `body` numbers those from the second on. Only the new type checker writes either (ADR 0033, #7927). |
| Generated table  |                9 | `fixed` holds the places that the code of the plan's fixed values names (#9514); a table of version 7 is refused. A table that gives a name a lasting ID has version 10, which the engine refuses until it reads them (#9513, #9512). |
| Runtime snapshot |              100 | No foreground action, parked action or last settlement is of interaction kind `url` (ADR 0034). The generated save's version is 10, so a session kept while it waited at an `openUrl` is refused: its envelope ends with the checksum of its text (#6034); a debug build's save may also hold a statement stop's or an event hold's place, an address resolved through the loaded Debug table (#3027, #4388). |
| Checkpoint       |              152 | A checkpoint carries a revision 121 plan and a revision 100 snapshot (#7927). |

Keep current numeric revisions only in this table. Other general documentation must link to this section instead of repeating the moving numbers; retain numeric revisions elsewhere only when they describe a clearly historical contract change or a separate independently versioned identifier.

These numbers are internal POC format revisions, not TeaseScript product releases, public wire-format promises, or backward-compatibility commitments. A changed number in code does not by itself create a new accepted architecture or compatibility policy. Pending-action entries do not receive redundant nested version fields.

Increase a revision when the accepted serialized contract changes incompatibly, including when a required field is added
or removed, a field type or meaning changes, new invariants reject previously accepted data, restore behavior changes
for the same stored data, or older data must be rejected for correctness or safety. Do not increase a revision for
internal refactoring, code movement, renaming, performance work, reorganized tests, clearer diagnostics,
documentation-only corrections, or a bug fix that restores already documented behavior while preserving the accepted
meaning and validity of stored data. A bug fix does require a bump when previously accepted data changes meaning,
becomes unsafe, must be rejected, or would resume differently. A builder who raises a revision writes only the new
number and what it now means, in its row of the table above, replacing the row's previous reason; no history line is
kept, as Git holds the history.

The checkpoint revision represents the complete accepted checkpoint bundle:

| Incompatible change            | Revisions to increase           |
| ------------------------------ | ------------------------------- |
| Instruction-plan contract only | instruction plan and checkpoint |
| Runtime-snapshot contract only | runtime snapshot and checkpoint |
| Checkpoint envelope only       | checkpoint                      |
| Internal implementation only   | none                            |

A plan that adds or removes a stored field, or bumps a revision, names each place of
[Places that list the fields and revisions](#places-that-list-the-fields-and-revisions) it touches, and searches
`tests/fixtures` for the current numbers, naming every pinned fixture that holds one, with the repair it proposes.

Instruction-plan and runtime-snapshot revisions remain independent and do not need matching numbers. No nested duplicate version fields, hidden sub-format registry, migration chain, or generated documentation synchronization is introduced.

Current POC status: only the current revision of each format is supported and no migration exists. A non-current
revision is rejected explicitly as unsupported rather than read as current, so obsolete development saves and fixtures
may become invalid after an incompatible change. Adding migration requires a separate owner-approved decision. Git
history is sufficient for reconstructing exact older schemas. The current revisions include foreground `chatPacingGate`
reading times and captured smart-autoplay settings.

### Places that list the fields and revisions

A stored field added or removed, or a revision moved, is written in each place below that lists its kind; a search for
the name in the first column finds the place.

Every field of the session's state:

| Name | File | Lists |
| --- | --- | --- |
| `SessionFields` | `src/runtime/snapshot/state.ts` | each field's type; `GeneratedState` (`src/runtime/chain/chain.ts`) adds its actions and queued blocks |
| `createFreshGeneratedState` | `src/runtime/snapshot/snapshot-construction.ts` | a fresh session's value of each field |
| `SAVE_STATE_KEYS`, `SESSION_KEYS` | `src/runtime/chain/save.ts` | a save's `state` keys, in order; the session's fields in `freshGeneratedState`'s order |
| [The state](#the-state) | this document | each saved field and its writer |
| `FRESH_STATE` | `tests/runtime/chain/stop-state.ts` | a fresh session's state, its snapshot revision included |
| `STATE` | `tests/compiler-javascript/played.ts` | how the play reader places each field |
| `recorded` | `tests/runtime/{chain,entries,time}/expected/*.json` | whole recorded states, their snapshot revision included; the rows are frozen, so a field is added by a one-off stated rule (`tests/helpers/expected-play/expected-play.ts`) |
| `PREFIXES` (`tests/runtime/chain/unadmitted.test.ts`) | `tests/runtime/chain/expected/unadmitted-prefixes.json` | whole projected states under `state`, their snapshot revision included |
| `plays` | `tests/type-core/expected/per-call-{direct,region}.json` | digests of the plays' records, whose states hold their snapshot revision |
| `stateDigest` | `benchmarks/runtime/baseline.json` | each cut's digest of the generated session's whole state (`inspectState`), its state without `format` and `version`, renewed by `node tools/benchmark-runtime.mjs --count-only --update` |

The stored plays (`recorded`, `PREFIXES`, `plays`) are what the engine did at the commit each file names, kept to notice
a change that nobody meant. They are no longer an answer to what is right.

Fields of one kind:

| Name | File | Lists |
| --- | --- | --- |
| `unadmittedContent` | `src/runtime/chain/save.ts` | a save's fields of families not admitted yet |
| `CollectedRecords`; `#roots` | `src/runtime/snapshot/record-collection.ts`; `src/runtime/chain/session.ts` | the records dropped when nothing reaches them; the state that keeps them reachable in generated code's session |
| `CatchUpState` | `src/runtime/operations/catch-up-state.ts` | the fields catch-up reads and writes |
| `haltSession`; `halt`; `stopAllTimersForSessionEnd`; `stopAllMediaForSessionEnd` | `src/runtime/operations/session-end.ts`; `src/runtime/chain/session.ts`; `src/runtime/operations/timer-lifecycle.ts`; `src/runtime/operations/media-lifecycle.ts` | what `exit` clears: the generated session's `halt` stops the timers, with the queue, and the media, then calls `haltSession`, which clears the session's fields |
| `QUEUE_USES` | `tests/plan/handle-operations.test.ts` | each file's uses of the queue, `pendingTimerHandlers` |

The revisions. A change that raises one writes its pull request behind it, `= 119; // #9630`, so that two changes that
take one number conflict in Git instead of sharing it. If your change alters the format too, settle that conflict with
the next number and your own pull request, else two formats have one number; if it does not, as where it is stacked on
the change that raised it, keep the line of `main`:

| Name | File | Holds |
| --- | --- | --- |
| `INSTRUCTION_PLAN_VERSION` | `src/plan/model.ts` | the plan's revision |
| `GENERATED_TABLE_VERSION` | `src/plan/generated-table.ts` | the generated table's revision |
| `RUNTIME_SNAPSHOT_VERSION`, `SAVE_VERSION` | `src/runtime/snapshot/snapshot-format.ts` | the snapshot's revision; the generated save's version, which moves with the snapshot it holds and with its envelope |
| `CHECKPOINT_VERSION` | `src/runtime/snapshot/checkpoint-json.ts` | the checkpoint's revision |
| `RUNTIME_ABI`, `OLDEST_RUNTIME_ABI` | `src/runtime/entries/abi.ts` | the engine interface level and the oldest whose code the engine runs; the file says which of them a change moves |
| `GENERATOR_VERSION` | `src/compiler/javascript/model.ts` | the generator's version; `tools/generated-comparison/version.mjs` says when it moves |
| [Format evolution](#format-evolution)'s table | this document | the plan's, generated table's, snapshot's and checkpoint's revisions and their reasons |
| `FRESH_STATE`, `recorded`, `PREFIXES`, `plays` | as above | the snapshot revision |
| `CANONICAL`, `save` | `tests/runtime/save/save-envelope.test.ts` | the save version; the file's refusals name the version before it |
| `outputs.txt` | `tests/fixtures/generator-version/` | the generator's record of each plan's outputs, renewed by a queue job when the plan's revision, the generated table's or `RUNTIME_ABI` moves: `node tools/generated-comparison/version.mjs write`, run on the agents' host, prints its command |

The stored forms around the session (kept sessions, a session transfer, the bridge) have revisions of
their own, which `rg -n '^\s*(export )?const [A-Z_]*(VERSION|ABI|REVISION|FORMAT)[A-Z_]*\s*=' src player playground` lists.
