# Runtime values and storage

Operands and chosen defaults, script storage, the player and the player profile, globals and speakers, visible text,
JSON and Base64 text, stored files, locks, and regexes. The [overview](README.md) says which runtime document decides
each question.

## Operands and chosen defaults

An operand is read when it is evaluated ([V30 §5](../specifications/accepted-syntaxes-v30.md#operands-are-read-when-they-are-evaluated)),
and a chosen default or fallback is an independent copy
([§18](../specifications/accepted-syntaxes-v30.md#defaults-follow-the-same-rule)). The engine takes a copy for this
where it holds an operand while a later one of the same expression runs (a binary operator's left, a join's current
value, a tag query's bound or list): a list, set, dict or object that something else holds is copied when the later
operand may change a value in place (`mayChangeValue`, `src/plan/effect-facts.ts`). An index read whose key may change
a value copies its receiver's root where it is written, when the expression calculated that root; the steps after it
are read as on any receiver. The value of `otherwise` is copied by what holds it, not where it is chosen; a default a
call accepts, `get`'s included, is a copy already, and a literal's elements and a call's arguments are copied when
evaluated. A receiver read from a variable, or gone on from a speaker, is a path, read after its key
([§5](../specifications/accepted-syntaxes-v30.md#a-path-is-resolved-once-and-used-where-it-leads)). The generator's
README says where generated code takes each copy.

## Script storage

The engine implements `save`, `load`, and `delete` under specification
[§25](../specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys).
`RuntimeSnapshot.scriptStorage` is the session's view of host-loaded script storage, represented by
`RuntimeScriptStorageEntrySnapshot[]` entries with `{ key: string, value: SerializableRuntimeValue }` sorted by key in
UTF-16 code-unit order. The host supplies the initial view, in any order, through optional
`FreshRuntimeOptions.scriptStorage`. The view is part of every checkpoint, rather than the durable backing store
itself. Fresh-session creation validates the entry array, string keys, key uniqueness, and recursively storable values
under §25; top-level values cannot be `null`. Invalid fresh-session storage input throws `TypeError`. Storage values, loaded values, and
action payloads are independent copies.

An entry's `key` is the row its value is stored in (`src/storage-slots.ts`). For a key with a lasting ID
(`InstructionPlan.keys`, V30 §14) that is what follows the key's or family's name, then `~` and the ID: `~k3x9m` for
`points`, `Jo~m4q8t` for `dish.Jo`. For any other key it is the key's text, with one more `~` where that ends on a `~`
or as a row of an ID does: `a~` in `a~~`, `x~k3x9m` in `x~k3x9m~`. So every release tells a row of an ID from a key's
text, also of an ID it does not know; such a row it carries along as it is.

A key can have a value in several rows, written by releases that gave it other IDs or none. `StorageSlots.rowsOf` is the
one list of them, for a release: first the row it writes, then those of the other families the key is of, the longest
name first, and last that of its text. The last one that has a value is the newest, as long as no release that writes
one of them leaves one after it. So it is where each release keeps the IDs of the one before and gives no key the name
of another. A fresh session's view
has each value in the first row of its key (`StorageSlots.moves`), and the session's keep stores that view, so one row
stays. A `storageWrite` action and a debugging edit name a row; messages and a trace show the key's text.

Each `storageLoad` carries `type`, the type its `load` reads the stored value as, or `null` for a load the compiler
cannot type ([ADR 0021 §6](../decisions/0021-static-types.md)). A stored value that does not fit it and that its default
cannot repair (below) is ignored for that load: developer warning `TSW016` at the load, then the default; the entry
stays in the view.
A `storageLoad` with `repair: true`, which every typed load has, reads the stored value
by its type as `fromJson` reads JSON ([JSON and Base64 text](#json-and-base64-text)), its default's parts supplying the
parts that need them: each missing required field of an object, or one of another type, nested objects field by field,
and each object inside a stored list, set, or dict, its template the default's first element or value
([ADR 0021](../decisions/0021-static-types.md) rule 6.5). The load's copy keeps the stored object's other fields. A
missing property's `presence` decides: `"maybeAbsent"` (a record of the default lacks it, rule 1.4), it fits and
nothing is supplied for it; `"unproved"` (the core did not prove which records reach the default, #6033, and always
under a dict place of the default), it fits in a stored collection's element and is supplied in a root record or an
object nested in it. A field of the wrong type is supplied whatever its presence. A field the default's object
or template omits is not supplied: a missing one stays missing, and a stored one is kept. Its
default runs only when a part needs it; once it ran, one `TSW016` at the load names each part it supplied. Where it has
nothing for a wrong part inside a field, such as where the field's own default is `null` or an empty list, the field
takes that default whole (#8371). A value rescued so is given only where it fits the load's type, the type of its key
(`storageTypes`), and the checks of the instruction that stores the load's result as it is; a wrong field that the
default's object or template omits does not fit the load's type (#8392). Later uses are not checked: a rescued value,
like any stored value that fits, can meet one that the whole default would not have failed. A field that took its
default can also stand beside a kept field that speaks of it, such as a flag or an index: with `started: true` kept and
`tasks: []` from the default, a script that reads `p.tasks[0]` once `started` is true stops there, where the whole
default would have played on. Where that line comes before the script's `save`, every start stops at it until the
player clears the saved data. Otherwise, and for any other part it has nothing for, the load gives the whole default
with one `TSW016` alone.

When the default runs as instructions, the load leaves the stored value in the result's temporary, and the
`storeTemporary` that selects the default carries `repair`, the type it repairs that value against.
`InstructionPlan.storageTypes` lists, unique and in key order, the type that every typed load of a storage key written
as a string literal accepts; every non-null saved value under such a key, also through a computed key, must fit it, or
the `save` fails with `TSR058`, after `TSV043` for a value that cannot be stored. Host storage and debugging edits may
hold any storable value; each load decides whether it fits.

`save` and `delete` change the view at once; no action or warning is produced. The host reads the view with
`savedValues()` where it reads the save it keeps, so that both are of one moment, and stores them in one write
([browser storage](../DATA-AND-API.md#script-storage-in-the-browser)).

`FreshRuntimeOptions.persistentScriptStorage` (default `false`, retained as `scriptStoragePersistent`) selects another
path, which the Playroom asks for no session it starts, and serves only for one kept before it stopped asking:

- Each `save` and `delete` creates a foreground `storageWrite` action
  (`{ key, value }`, `value: null` removing the key) and emits `actionRequested`; the view does not change yet. The
  host answers the write and completes the action through `completeAction` with `actionKind: "storageWrite"` and
  payload `{ kind: "stored" }` or `{ kind: "failed" }`. Only `stored` changes the view; `failed` keeps the previous
  value or absence and emits developer warning `TSW014` at the `save` or `delete` statement, among the completion's
  events before its `actionCompleted`. The settlement records `outcome` and `key`, is retained for replay like other
  foreground settlements, and the script continues at the next instruction. The Playroom answers `stored` at once,
  and its next keep stores the value with the session.

A pending write is not interruptible. A timer expiry or media cue block that becomes due waits for it: scene-time
catch-up holds at the block's due time, the completion is accepted at that scene time, and the block then runs at its
due time before catch-up continues. A pending write survives checkpoint and restore like other foreground actions.

Restoring an older checkpoint carries its older storage view. A later read-modify-write can overwrite newer durable
data; reconciliation belongs to #6365 and is not implemented here. Later durable-store changes do not update a session's
view by themselves. Replacing the durable store, as a saved-data import does
([transfer](../DATA-AND-API.md#saved-data-transfer)), never changes it: the Playroom ends a session in progress first, and
the next fresh session loads the replaced values.

A debugging tool changes the view only through `applyExternalStorageEdit(plan, snapshot, { key, value })`
([DEBUGGER.md](../DEBUGGER.md#playroom-debug)): a host input, not author syntax. The request is captured as external data
and must be exactly `{ key, value }` with a string key, any string, and a value that `admitScriptStorageEntries`
admits, each duration in it made whole (#4130), or `null` to remove the key; otherwise the outcome is `invalidEdit`.
An ended or failed session refuses it (`invalidState`), and so does a pending `storageWrite` (`storageWritePending`): the host acknowledges that write with
`completeAction` first, runs nothing, and then edits, so the edit follows the write and precedes any further script
code. An accepted edit applies at the current instruction boundary, also while scene time is behind the observed time
or a block is due; this is a deliberate debugging exception to observed-time input ordering, so a due block that has
not run yet reads the edited value. It writes a copy of the value into the view, emits one `scriptStorageEdited`
event (`key`, `operation` `set` or `delete`, and the current and observed scene times; the value stays in the recorded
input), executes no instruction, and changes nothing else: values already loaded into variables, temporaries, or
prepared results keep what they loaded. The edited view is ordinary checkpoint state, so restore reproduces it without
applying the edit again; replaying the recorded input from an earlier anchor reaches the same state. It adds no plan,
snapshot, or checkpoint revision.

## The player and the player profile

The built-in speaker `player` ([V30 §37](../specifications/accepted-syntaxes-v30.md#37-dynamic-speaker-terms)) comes first:
when a file of the project names `player`, the startup prefix begins with a `declareSpeaker` of `player` without
properties, which no script declares, so the speakers and the script's globals begin with it. Only code that names it
can reach it, so another plan leaves it out. A message of `player` emits a speaker with identifier `player`, an
empty `displayName`, no avatar, and no `TSW001`; the Playroom adapter shows it as the player's own message, as an answer.
A `playerTranscript` event carries `presentation`, that of `player` when the answer completed, resolved as for its
message without options. Where options would fail that message with `TSR050`, the answer takes the Playroom's defaults,
dropping even valid options, and developer warning `TSW022` says so before the transcript line with that `TSR050`'s
sentence (#5356). A `say as player` with those options still fails with `TSR050`.

`FreshRuntimeOptions.playerProfile` gives the person fields of the player profile: `title`, `shortTitle`, `firstName`,
`lastName`, `displayName`, `alias`, `gender`, the terms, and the name lists, each text or, for a name list, a list of at
least one text. Another field or value is refused with a `TypeError`; without the option the profile has no fields. The
snapshot keeps them as `playerProfile`, in that order. `playerProfile.<field>` lowers to
the leaf `{ kind: "playerProfileField", name }`, which reads the field as a speaker reads its own, so a term follows the
profile's `gender`, and fails with `TSR017` when the profile lacks it, or for `alias` gives `""`; in the
[value trace](DEBUGGING.md#debug-trace) a read has no recorded origin. `player.copyFrom(playerProfile)` lowers to the
`copyPlayerProfile` instruction. It gives `player` a copy of each person field the profile has and removes each one it
lacks, in place, after freezing the `+=` current values read from the player's person fields.

## Globals, global functions, and speakers

The compiler implements globals, global functions, and always-global speakers under ADR 0022 §3 and §6 and
specification [§11](../specifications/accepted-syntaxes-v30.md#global-functions) and
[§12](../specifications/accepted-syntaxes-v30.md#global-variables). Their names are checked across all files, and the
types of all files share one environment, which the type checker fills file by file in project order, `main.tease`
first and then the others by path.

The start values of all globals and speakers form a startup prefix at the beginning of the root region of `main.tease`:
one `declareGlobal` (with an optional runtime `typeCheck`, and a written type as `placeType`) or
`declareSpeaker` instruction each, in session-start order,
each with the index of the `file` whose source its locations refer to. The declarations themselves emit nothing, except
a `global` with `default:`, which assigns its value where it stands. Plan validation accepts these instructions only as
that prefix, each name once, with start values of the accepted kinds (no calls other than `script(...)`, no temporaries,
and no globals set up later), and no label, `goto`, jump, or call return leads back into it. Function definitions record whether they are `global`, which a timer or media block is
exactly when the code that registers it is. An instruction may call a function of another file only when it is global,
and a global function or block calls only global functions.

`RuntimeSnapshot.globals` holds the session's globals as `{ name, value }` bindings: first the host's
`FreshRuntimeOptions.globals` in their order, with the existing capture, value-copy, and runtime-identity rules, then
the script's globals and speakers as the startup prefix sets them up; a speaker's global holds its speaker reference.
Fresh-session creation rejects a host global with the name of a script global or speaker. A name is looked up in the
scopes of the running function or root, then for a timer, media, or button block among the variables it shares
([Shared block variables](EXECUTION.md#shared-block-variables)), then, unless the running function or block is global, in the root
of the activation it runs for, and otherwise among the globals. A name a file's `let` declares is that variable alone:
used before its `let` has run in the activation, it is `TSR070` (V30 §29), never a global of that name. Start values are evaluated without random selection: a list of
unknown type reaching `random()` or `${...}` there fails with `TSR067`. A file's entry, also `main.tease`'s, follows the
startup prefix, so no transfer runs the start values again.

Restore never runs a start value again. A runtime failure, in the
snapshot's `failure` and the `runtimeFailure` event, carries
the `path` of the file whose source its span is in.

When a message's speaker, other than `player`, has no `displayName` and the name derived from its name fields
([V30 §37](../specifications/accepted-syntaxes-v30.md#names-titles-and-presentation)) is empty, the message shows the
speaker's identifier and reports developer warning `TSW001`, once per speaker in a session: the snapshot's
`warnedSpeakerIds` keeps the speakers that reported it, so a restored session does not report it again.

## Visible text boundary

Ordinary scalar visible-text conversion accepts strings, finite numbers, booleans, `null`, durations, angles, and date
and time values, and shows a script reference and a regex in their notation, such as `/\d+/i`. Duration formatting and
date and time presentation are defined in specification
[§35](../specifications/accepted-syntaxes-v30.md#35-date-time-and-durations): dates and times use the session's captured
presentation, and an `absoluteDateTime` shows its local date and time in the captured zone (see [Date and time
context](HOST-INTEGRATION.md#date-and-time-context)). Angle text is defined in
[§13](../specifications/accepted-syntaxes-v30.md#exponentials-logarithms-and-angles). Prepared `say` text is never
formatted again after restore. List text follows
[§16](../specifications/accepted-syntaxes-v30.md#lists-in-text):

- `${...}` interpolation checks that every element is a scalar visible-text value, then selects exactly one element
  with the session RNG. An empty list and any other element fail with `TSV042`, both before any RNG
  draw. Any other value that is not a scalar, such as a dict, an object, a set, a range, a speaker, or a handle, fails
  with `TSV042`; for a dict ([§40](../specifications/accepted-syntaxes-v30.md#40-dictionaries)), an object, and a set
  the message names the fix.
- `say` shows any other value in code-like notation, written iteratively so that deep nesting does not recurse
  natively. A timer or media handle shows the state the snapshot holds when `say` evaluates its value, so the text is
  deterministic and the same after checkpoint resume. The engine escapes the notation with `escapeMarkup`, so the
  ordinary markup parse leaves it literal. A scalar that is no text is literal too, in a `say`, an ask's question and a
  form field's description: its text is escaped where the parse would read markup in it, such as a date shown as
  `14. 10. 2026` (#7859) or a regex with two `*` (#7950).
- Button labels, ask questions, input hints, the `text` of a choice object and timer labels reject a list with
  `TSR021`, and speaker names and titles with `TSR058` where they are set; a list the compiler can see there is compile
  error `TSV040`, and another value they cannot show `TSV042`. Materializing an interaction draws no RNG.
- `list.join(...)` and `toString(...)` apply the scalar conversion to each element or to the value, without selecting
  from lists; another element fails `join` with `TSV042`, and another value fails `toString` with `TSR058`.

The earlier proposal for automatic chat pacing at 17 visible characters per second is superseded. ADR 0018 defines the
accepted deterministic first-POC smart-autoplay and pacing-action contract. The current engine/compiler and the Playroom
implement that contract; production host lifecycle and cross-origin wiring remain separate.

## JSON and Base64 text

`toJson`, `fromJson`, `toBase64`, and `fromBase64` ([V30 §13](../specifications/accepted-syntaxes-v30.md#json-and-base64))
are core built-ins. `toBase64` and `fromBase64`, and `toJson` and `fromJson` with a written `files: false`, are pure;
otherwise `toJson` and `fromJson` run as [file store](#stored-files) instructions, which give their result at once when
no stored file or data URL of a file is involved. Native JSON writes each string and reads each string with escapes, `Number` reads and `String`
writes each number, native `btoa` and `atob` do the Base64, and `TextEncoder` and a fatal `TextDecoder` the UTF-8. The
engine walks the structure itself, without native recursion, so that object keys keep their source order, which native
JSON reading does not for keys that look like whole numbers, and so that any depth gives the same result in every host:

- `toJson` writes a dict, object, or speaker's properties in their order, and fails with `TSV043` for a calendar
  duration, range, script reference, regex, timer, media, or message handle, camera view, or permanent button, and with
  `TSR059` for a speaker met again inside its own properties. JSON longer than a text can be fails with `TSR084`.
- `fromJson` reads RFC 8259 JSON, exactly the texts native JSON reads; a number too large to represent, such as `1e400`,
  gives the default. `-0` reads as `0`, and a whole number beyond the safe integer range as the nearest number, which
  stays whole. An array or object of more elements or keys than a list or dict can hold fails with `TSR088`; it is
  counted to its end, so text that is not JSON still gives the default.
- `toBase64` writes a lone surrogate as U+FFFD, as UTF-8 encoding does; a text whose Base64 would be longer than a text
  can be fails with `TSR084`. `fromBase64` keeps a leading byte order mark.
- A value that is not text, such as `null` from a `string?` or a value of unknown type, gives the default of `fromJson`
  and `fromBase64`. `toBase64` fails with `TSV043` for one that the compiler could not see.
- With files, `toJson` writes each text of the value that is a stored file of the session, also inside a speaker's
  properties, as `data:<type>;base64,…` with the type its bytes give; a dict key stays as it is. `fromJson` turns each
  text it reads, the whole value or an element or dict value at any depth, that is a `data:` URL with Base64 data of a
  recognized type into a stored file and gives its reference; a dict key and any other data URL stay text. A file that
  occurs twice is read or stored once. `files:` that is not true or false is `TSV043`, also at runtime.
- A `fromJson` call or file store instruction with `expected`, its destination's written type where it has one, else
  its default's (V30 §13), on either route
  ([ADR 0021 rule 2.6](../decisions/0021-static-types.md)), reads the JSON as that type. JSON of another kind gives the
  default with developer warning `TSW020`, before any file is stored. An object type reads a JSON object as an object of
  its properties, nested objects the same way: each missing required property, or one of another type, takes the
  default's, with one `TSW020` naming each, and the JSON's other keys are left out. A missing property whose
  `presence` is `"maybeAbsent"` fits; one `"unproved"` is supplied in a root object or an object nested in it, and in
  a collection's element gives the whole default with one `TSW020`. A property the default's object or template omits
  stays missing, and one of another type is left out with its `TSW020`. A list or dict whose elements or values can be
  objects is read element by element (a JSON array decodes to a list, so a set is read so only when stored, [Script
  storage](#script-storage)): each one read as an object is read the same way, its template the default's first
  element or value in the default's own order at each collection level, and one that is no object and is not a
  permitted `null` takes the template whole ([ADR 0021](../decisions/0021-static-types.md) rule 2.6). The `TSW020`s
  come after the default ran, at the call; where the default has nothing for a part that needs it, the call gives its
  whole default with one `TSW020` alone. An object type with `keepExtra: true`, which the
  analysis gives every level of a written `object`, keeps them instead, in the JSON's order, with a property the default
  supplies for a missing key after them; a union's object member reads a JSON object the same way. Stored objects and
  JSON objects with `keepExtra` replace an existing field in place and append a missing fallback field after existing
  keys. JSON without `keepExtra` emits the type's listed properties in type order. Whole expected-type reading first
  preserves a value that already fits; stored values use runtime type matching ([Script storage](#script-storage)).
  Otherwise JSON containers read element by element. A record
  selects the union's object member, else its dict member; a list or set selects its matching member. A fitting dict
  member takes precedence over object conversion. Core-produced expected unions have at most one member of each kind at
  each level. The file store stores only the files of the parts the call keeps: a key the type leaves out, or a property
  or an element the default supplies, is never stored. File discovery
  traverses the values of all retained properties, including extra properties kept by `keepExtra`, but never rewrites
  key names. A reading rejected before the store stores no files from that JSON; one abandoned after its files were
  stored, because its default cannot supply a part or fails, leaves those files stored (#5087 comment 71574). The
  default runs only when a part needs it; one that runs as instructions finds the JSON's value in the result's
  temporary, and the `storeTemporary` that selects it carries `repair`, the type it reads that value as. Text that is
  not JSON still gives the default without a warning.

`hashText` ([V30 §13](../specifications/accepted-syntaxes-v30.md#hashes)) is a pure core built-in as well, and gives its
result at once: native `crypto.subtle.digest` always waits, so the engine has its own SHA-256 (FIPS 180-4,
`src/runtime/values/sha256.ts`). `TextEncoder` writes the text's UTF-8 in parts of 65,536 code units, a surrogate pair kept in
one part and a lone surrogate written as U+FFFD, as for `toBase64`, so the time grows only with the bytes and no part
needs the whole text's UTF-8 at once. The result is 64 lowercase hexadecimal digits. A value that is not text is
`TSV043`, also at runtime.

## Stored files

`fileFromBase64(text, default:)`, `fileToBase64(file)`, and `hashFile(file)` implement
[V30 §33](../specifications/accepted-syntaxes-v30.md#stored-files) and [§13](../specifications/accepted-syntaxes-v30.md#hashes).
Like `toJson` and `fromJson` without a written `files: false`, they are protected core built-ins that lower to a
`fileStore` instruction, whose operands are temporaries or literals evaluated once in written order, and whose
`default:` runs after it, only when it is used; plan validation rejects them as ordinary calls. `fileFromBase64` requires `default:` (`TSV020`), and the others take no named arguments
(`TSV022`). A value the compiler knows is not text is `TSV043`, and the result of `fileFromBase64` is text or the
default's type. In a plan of the new type analysis, the `storeTemporary` that selects the default of `fileFromBase64`,
and of `decryptText` and `decryptFile` ([Locks](#locks)), may carry `fallbackCheck`: a default other than `null` that
does not fit it fails with `TSR058`. The instruction first finds the files it needs:

- `fileFromBase64` reads text as `fromBase64` does, ignoring spaces and line breaks, with the URL alphabet and without
  padding, or the Base64 data of a `data:<type>;base64,…` URL, whose declared type it ignores. Anything else, also a
  value that is not text, gives the default at once. A file whose standard Base64 would be longer than a text can be
  fails with `TSR084`.
- `fileToBase64` and `hashFile` need a text that is a stored file of the session; other text, also a package path such
  as `"images/a.jpg"`, fails with `TSR059`, and a value that is not text with `TSV043`.
- `toJson` and `fromJson` find the files their [data URLs](#json-and-base64-text) need.

Without files the instruction gives its result at once. Otherwise it creates a foreground `fileStore` action, either
`operation: "store"` with `files`, each `{ type, base64 }` in standard Base64, or `operation: "read"` or, for
`hashFile`, `operation: "hash"` with the stored file `references`, each file once, and waits with the instruction itself
as its continuation. The host answers through `completeAction`:

```text
{ actionId, actionKind: "fileStore", payload: { kind: "stored", references } }
{ actionId, actionKind: "fileStore", payload: { kind: "read", files } }
{ actionId, actionKind: "fileStore", payload: { kind: "hashed", hashes } }
{ actionId, actionKind: "fileStore", payload: { kind: "failed" } }
```

`references` holds one new reference per file to store, each accepted only when
`ActionCompletionOptions.capturedMedia.holds(reference, kind)` vouches for it with the kind of the file's type, `image`,
`audio`, `video`, or `file` for `application/octet-stream`; `files` holds the standard Base64 of each file read, and
`hashes` the SHA-256 of each file hashed as 64 lowercase hexadecimal digits. The completion retains the settlement, with
its `outcome` and the stored references, as `lastSettlement`, so a repeated completion replays as `alreadySettled`, and
hands the answer off. The instruction then runs again with it, before any block, and gives the stored reference, the
Base64, the hash, the JSON with its data URLs, or the value read with its references. When the host could not store
the files, `fileFromBase64` and `fromJson` give their default with developer warning `TSW019`; when it could not read
them, `fileToBase64`, `hashFile`, and `toJson` fail with `TSR085`. A file store is not interrupted: a due block runs
once it settles and [its result is taken](../specifications/accepted-syntaxes-v30.md#expiry-blocks). It survives
checkpoint and restore, waiting or with its answer handed off, and a replay of recorded
completions needs no store: a read's answer holds the Base64, a hash's answer the hash, and a store's admission answers
are recorded.

The snapshot's `storedFiles` lists in ascending order the references the session knows as stored files: those
`FreshRuntimeOptions.storedFiles` names at Start, which the host vouches for, captured photos, image answers, and the
files a file store kept. Only these become data URLs, and `fileToBase64` reads only these; a text is never taken for a
stored file by its spelling.

A file's type comes from its first bytes, read within the 1,445-byte resource header of the
[WHATWG MIME Sniffing](https://mimesniff.spec.whatwg.org/) standard, with its patterns for these types; its MP3 and
WebM signatures are read as they intend, Ogg is audio, and an M4A major brand is MP4 audio:

| Type                       | First bytes                                                                       |
| -------------------------- | --------------------------------------------------------------------------------- |
| `image/jpeg`               | `FF D8 FF`                                                                        |
| `image/png`                | `89 50 4E 47 0D 0A 1A 0A`                                                         |
| `image/gif`                | `GIF87a` or `GIF89a`                                                              |
| `image/webp`               | `RIFF`, four bytes, `WEBPVP`                                                      |
| `audio/mpeg`               | `ID3`, or an MPEG Layer III frame header followed by another where its frame ends |
| `audio/ogg`                | `OggS` and a zero byte                                                            |
| `audio/wave`               | `RIFF`, four bytes, `WAVE`                                                        |
| `audio/mp4`                | an ISO file type box (`ftyp`) whose major brand is `M4A `                         |
| `video/mp4`                | an ISO file type box whose major brand or a compatible brand starts with `mp4`    |
| `video/webm`               | an EBML header whose document type is `webm`                                      |
| `application/octet-stream` | anything else, such as SVG, HTML, BMP, AVIF, or text                              |

The Playroom (`player/media/stored-files.ts`) answers each file store once, as it answers a photo: it keeps each file to store
as session media of its kind, with the lifecycle of a photo, durable while a saved value or a kept session uses it, and
reads stored files' bytes, from durable storage when needed, and hashes them with `crypto.subtle.digest`. When it cannot
decode, keep, read, or hash them, as outside a secure context, where the browser has no `crypto.subtle`, it answers
`failed`.
At Start it names the references in the saved values that its store holds, or had stored when it read them, so saved
text that only has the shape of a reference stays text. Its media store resolves a reference only for
its own kind and the Playroom asks only for images, so only an image is ever shown, and stored audio and video are not
played. Where the files of a saved value cannot be stored durably, as when the browser's storage is full, the session is
not kept and the values stored before stay; the script reads the new value, and its files stay usable for the session.

## Locks

`encryptText`, `encryptFile`, `decryptText`, and `decryptFile` implement [V30
§13](../specifications/accepted-syntaxes-v30.md#encryption); the scheme, format, and drand relays are in
[`ENCRYPTION.md`](../ENCRYPTION.md). They are protected core built-ins that lower to a `lock` instruction, whose operands,
the value, `password:`, `publicKey:` and `timeLock:` (encrypt only), and `key:` (decrypt only), are temporaries or
literals evaluated once in written order, and whose required `default:` (decrypt only, `TSV020`) runs after it, only
when it is used; another named argument is `TSV022`, a value the compiler knows is of the wrong type and written text
that is no public key are `TSV043`, an encrypt call that gives one of its openers but not each `TSV020`, one that writes
each as `false` `TSV043`, and plan validation rejects them as ordinary calls, and an encrypt instruction with some
openers only. They are not allowed in a parameter default, as they may ask the player. A decrypt call gives text or the
default's type. `password: askPassword(...)` written directly, also in parentheses, is the instruction's
`passwordField`, `{ hint }` with its `hint:` as a temporary or literal or `null`, instead of a `password` operand: the
arguments before it are evaluated first, then its question is said as the ask's would be, and then the arguments after
it.

The instruction's first run checks its operands, with the compiler's code `TSV043` for what it also checks
([Codes with more than one owner](../DIAGNOSTICS.md#codes-with-more-than-one-owner)): `encryptText`
needs text, the file calls a stored file of the session (`TSR059` for other text, as for `fileToBase64`), `password:`
and `key:` text, an encrypt call's `password:` also `true` or `false`, `publicKey:` a public key, a list of them,
`true`, or `false`, and `timeLock:` an `absoluteDateTime`, `true`, or `false`; an encrypt call whose openers are all
`false` fails too. One whose `publicKey:` list is empty while `password:` and `timeLock:` are `false`, and more than
594 public keys, fail with `TSR059`. Its openers written `true`, or each when it writes none,
are its `choices`, which the lock dialog asks for; a chosen time lock is suggested 7 days after the session clock's
current moment (`TSR064` without a clock). `decryptText` needs text (`TSV043`), and gives the default at once for text
that is not Base64, read as `fromBase64` reads it. Otherwise it
creates a foreground `lock` action with the `call`, the `value` (the text, the Base64 lock in standard Base64, or the
stored file), the written `password` text or `null`, the written `publicKeys`, each trimmed (encrypt only, else empty),
the written `key` or `null` (decrypt only), the written time lock's `timeLockMs` (encrypt only), the `choices`, and a
`phase`, and waits with the instruction itself as its continuation:

- `work`: the Playroom locks or opens with what it has. Nothing interrupts it: a due block runs once it settles and
  its result is taken, as for a file store.
- `ask`: the Playroom's dialog asks the player first. An encrypt call with `choices` starts here, with `timeLockMs` the
  moment the dialog suggests for a chosen time lock; a decrypt call without `password:` and `key:` comes here when its
  `work` step answers `ask`, with an optional `notice`. A call with a password field starts here too, its field asking
  before an encrypt call's lock dialog: every step of it has `passwordField`, `{ hint }` with the hint as field text or
  `null` (`null` for other calls). Like an interaction, a due expiry block interrupts it, also through a late time
  observation, and once the block returns the dialog asks again: the step's `resumes` counts these returns, so the
  Playroom shows the dialog anew, without what was typed, also after a block that returned at once.

The host answers through `completeAction`:

```text
{ actionId, actionKind: "lock", payload: { kind: "locked", text } }          // encryptText: the lock, standard Base64
{ actionId, actionKind: "lock", payload: { kind: "locked", file } }          // encryptFile: the locked stored file
{ actionId, actionKind: "lock", payload: { kind: "opened", text } }          // decryptText
{ actionId, actionKind: "lock", payload: { kind: "opened", file, type } }    // decryptFile, with the type its bytes give
{ actionId, actionKind: "lock", payload: { kind: "notOpened" } }             // decrypt: the default
{ actionId, actionKind: "lock", payload: { kind: "failed", reason } }        // "unreadable" or "unavailable"
{ actionId, actionKind: "lock", payload: { kind: "ask", notice? } }          // decrypt without password: ask the player
{ actionId, actionKind: "lock", payload: { kind: "submitted" } }             // ask: the player answered the dialog
{ actionId, actionKind: "lock", payload: { kind: "cancelled" } }             // ask, decrypt: the default
```

A locked file is accepted only when `ActionCompletionOptions.capturedMedia.holds(file, "file")` vouches for it, and an
opened file when it holds it with the kind of its type; both join `storedFiles`. `ask` comes only from a decrypt step
without a written password or key, its `notice` `"unreachable"` (a passed time lock whose relays the Playroom cannot
reach) or, after a dialog, `"wrongPassword"` or `"wrongKey"`; from an encrypt step, and from a step after a password
field, it comes only after a dialog or field whose typed answer the Playroom no longer has, as after a reload, and without
a notice. A password field's `ask` step takes no `cancelled`. The completion retains the settlement, with its `outcome`
and the stored file, as `lastSettlement`, and hands the answer off, a list of the outcome and its text, file, or notice.
The instruction then runs again with it, before any block: it gives the lock or the opened text or file (`TSR084` for a
text too long), the default for `notOpened` or `cancelled`, fails with `TSR085` for `unreadable` and `TSR086` for
`failed`, or waits again in an `ask` step, or, after `submitted`, in a `work` step whose `dialogActionId` names the
dialog or field, which locks with the call's own openers and, for its password field and `choices`, what the player
gave; a password field's decrypt call opens with the typed password and its written key only, a wrong one giving the
default. The player's typed password stays in the Playroom and never reaches the engine; the engine records only each
step's outcome and result, so a restore or a replay of recorded completions needs neither the network, the store, nor a
secret.

The Playroom (`player/encryption/lock-service.ts`) answers each `work` step once and offers the answer until it settles, as for a
file store, and shows each `ask` step's dialog, or the composer's password field for a call with a password field
([Playroom UI](../ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md#foreground-interaction-presentation)); what the player typed it keeps in memory for the
step after the dialog or field. A step it cannot do, as outside a secure context,
where the browser has no `crypto.subtle`, it answers `failed`; a stored file it cannot read, `unreadable`.

## Regexes

The text operations with a regex and `toRegex` ([V30 §8](../specifications/accepted-syntaxes-v30.md#regexes)) are pure
core built-ins that run in one instruction with RE2 through `re2js`, never native `RegExp`. A regex value is plain
data, `{ kind: "regex", source, flags }` with valid flags in the order `i`, `m`, `s`; plan, snapshot, checkpoint,
storage, and host-data validation compile it within the
[regex limits](../RESOURCE-LIMITS.md#retained-poc-policies-and-defaults), so a pattern RE2 rejects is malformed data
there. Compiled programs are a cache outside any state. RE2 reports UTF-16
offsets, and a position counts the code points before its match once. RE2's case folding, when a regex ignores case and
when it simplifies a class of two characters, reads the pinned Unicode 17.0 case pairs of `src/regex-case-pairs.ts`
instead of the host's `toLowerCase` and `toUpperCase`, so every host folds alike. A pattern cannot hold a surrogate as a
character of its own, since RE2's search for a pattern's leading text can start inside a pair; text with lone surrogates
is searched by code point.

Every search runs re2js's NFA and counts its work in integer units that depend only on the program, the text, and the
operation, and each operation may use at most the [regex work limit](../RESOURCE-LIMITS.md#retained-poc-policies-and-defaults).
A charge that would pass it throws before that work runs, and so does a search whose NFA would nest deeper than the [NFA
nesting limit](../RESOURCE-LIMITS.md#retained-poc-policies-and-defaults) instead of reaching the host's stack limit; re2js
keeps no machine it interrupted, and the operation fails with `TSR087` without a result, so a restored or replayed
session fails at the same instruction. `findAll`, `count`,
`lastIndexOf`, `split`, and `replace` search again from the end of each match, one code point further after an empty
one, and charge each match and each piece of text before they add it, so a result stays within the limit. `replace`
reads its replacement once, before the first search.
