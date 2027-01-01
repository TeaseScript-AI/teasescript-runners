# Runtime entries

The library that code generated from an instruction plan calls (#2826), and the convention it is called by; each entry's
contract and signature are in the module this file names for it. Design notes kept outside the repository are not needed
to use or implement these entries. The Playroom runs generated code on a package's address (#1695,
`player/runtime/generated-runner.ts`). An entry's presence is no
statement that the generator (`src/compiler/javascript/`) emits it: what it admits and refuses is its README's
(`src/compiler/javascript/README.md`). What a media, camera view or message handle's method or store does in each state
is [Handle methods and writes by state](../expression-rules/README.md#handle-methods-and-writes-by-state).

- `library.ts`: `SessionState`, what a session gives the library, `EXIT`, `exit`, `end`, `debugMode` (the session's
  flag, without a constant and a place), the library made of the
  families below (`RuntimeLibrary`, its `exit` too), and `GeneratedLibrary`, the type of the library a session that
  waits gives its program (`../chain/`). `checkSayStaging`
  (`tests/helpers/generated-play/session-state-contract.ts`) checks rollback and commit for the states a factory
  gives.
- `abi.ts`: `RUNTIME_ABI`, the entries' interface level, `OLDEST_RUNTIME_ABI`, the oldest whose code the engine runs, and
  which of the two a change moves.
- `values.ts`: literals, collections, operators, text and access (`ValueEntries`).
- `say.ts`: messages (`SayEntries`, `SayConstant`).
- `messages.ts`: a message handle: what a `say` used as a value gives, its `text`, and its `remove()` (the comments of
  its functions).
- `speakers.ts`: declaring speakers, the default speaker, and a prepared say's speaker (`SpeakerEntries`,
  `DeclareSpeakerConstant`).
- `player-profile.ts`: reading the player's profile and copying it into `player` (`PlayerProfileEntries`).
- `globals.ts`: the session's globals: reading, declaring and assigning them (`GlobalEntries`).
- `checks.ts`: a declaration, a value's type or its parts, a fallback, and a condition (`CheckEntries`).
- `fixed-values.ts`: the plan's fixed values, an enum's data: the library their code calls, and a use of one
  (`FixedValueEntries`, `FixedLibrary`).
- `loops.ts`: what a `repeat` counts and what a `for` loop goes through (`LoopEntries`, `LoopSource`).
- `wait.ts`: `wait` and the blocking `timer`, over a duration or a range, and the checks of a timer's display and label
  (`WaitEntries`, `WaitConstant`).
- `timers.ts`: an asynchronous timer's start, and its handle's reads, method calls and stores (`TimerEntries`,
  `StartTimerConstant` and the timer handle's functions). The start checks the shared records it is given: each binds
  its variable, one per scope, and a region record or a block's capture is the frame's own; a scope block's or round's
  it cannot tell from another binding the field.
- `buttons.ts`: a permanent button's show, `rt.showPermanentButton(K, P, text, [c0, …])`: `K = {persist, block}`, `P`
  its instruction's place, `text` its operand's value, the records its block shares as `startTimer`'s last operand; the
  handle it gives goes to the plan's destination slot where the plan has one, and its block is a timer's block region.
  A button handle's `remove()` is `rt.method`'s, its receiver read or prepared (`K.receiver: "reference"`); its text in
  a say `rt.say`'s; a read of its property `rt.property`'s (`TSR017`); a store into one through a
  prepared reference faults at its step (`TSR017`, `TSR003`) (`ButtonEntries`, `ShowButtonConstant` and the
  button handle's functions).
- `await.ts`: a region's await and its frame's save and load, for a session of generated code that waits (`../chain/`;
  `AwaitEntries`, `Call`, `Void`). A callee's entry is the driver's `push` (`../chain/driver.ts`).
- `yield.ts`: `YIELD`, what a region returns when it saved itself, apart so that an entry yields without importing the
  waiting-kinds table (`Yield`).
- `interaction.ts`: an ask with a static or prepared UI, the read of its answer by the instruction after it, and the
  answer's release, for a session of generated code that waits (`../chain/`; `InteractionEntries` and its constants, its
  row `ASK` of `WAITING_KINDS`).
- `storage.ts`: script storage's `load`, its default's check and repair, and `save` and `delete`, for a session of
  generated code that waits (`../chain/`), and the storage write's row of `WAITING_KINDS` (`StorageEntries` and its
  constants, `STORAGE_WRITE`).
- `captures.ts`: `showCamera`, `hideCamera` and a capture, for a session of generated code that waits (`../chain/`),
  and the capture's row of `WAITING_KINDS` (`CaptureEntries` and its constants, `isCameraViewValue`, `CAPTURE`).
- `file-store.ts`: the file conversions, `fileFromBase64`, `fileToBase64`, `hashFile`, and `toJson` and `fromJson` with
  files, for a session of generated code that waits (`../chain/`), and their row of `WAITING_KINDS` (`FileStoreEntries`,
  `FileStoreConstant`, `FILE_STORE`).
- `locks.ts`: the locks, `encryptText`, `decryptText`, `encryptFile` and `decryptFile`, for a session of generated code
  that waits (`../chain/`), and their row of `WAITING_KINDS` (`LockEntries`, `LockConstant`, `LOCK`).
- `media.ts`: playing audio and video, `stopAudio`, a media handle's reads, controls, stores and text in a say, for a
  session of generated code that waits (`../chain/`), and the media wait's row of `WAITING_KINDS` (`MediaEntries`,
  `MediaConstant`, the media handle's functions, `MEDIA_PLAYBACK`, the session's media hooks `entryMediaHooks`). A play
  with a cue or a finish block checks its blocks against its instruction and the shared records it is given, its last
  operand, as `startTimer` does.
- `transfers.ts`: a `goto` and a `call` of a file, `end`, a `goto` of a label, and `GOTO`, for a session of generated
  code (`../chain/`; `TransferEntries`, `Goto`); a transfer's request says whether its cleanup committed an event
  (`cleanupCommitted`, #4476).
- `calls.ts`: calls of built-in and host functions, a call's default, and a top-level variable used before its `let`
  (`CallEntries`, `DefaultPair`).
- `methods.ts`: method calls, and the check of a prepared receiver before its arguments run (`MethodEntries` and its
  constants). A list `add`'s or `addAll`'s `K.typeCheck` may be an `AddCheckPlan`, which compares each item with the
  kinds the list's items settle (`../native/operations/settled-items.ts`).
- `stores.ts`: prepared references, stores into a property or an element through one, the notice before a record
  field's store, and joins in place (`StoreEntries` and its constants). An index step's receiver is checked after its
  key; `prepareReceiver`, like `values.ts`' `receiver`, is a place kept in the emitted order that checks nothing.
- `stage-images.ts`: showing and hiding the Stage image, and the queries of tagged images and scripts
  (`StageImageEntries`).
- `support.ts`: what the families share: a draw from the session's generator under the operation's random control
  (`draw`, and `sessionDraws` for the shared draws of `../expression-rules/draws.ts`), running an entry's work at its
  place, and a join in place (`append`).
- `unadmitted.ts`: `unadmitted(K, P)`, the tests' instrument where generated code reaches a form the generator does
  not admit yet (`UnadmittedEntries`).

## The calling convention

- **One object per session:** `runtimeLibrary(state)` gives `rt`, a new object with its own `say` markup cache; two
  sessions share none. Its keys are `RuntimeLibrary`'s (`library.ts`), one interface per family.
- **The form:** except `rt.copy(value)`, `rt.release(handle)`, `rt.scope()` (a new empty record of a scope whose
  variables a block shares), the constant `rt.EXIT` and the count `rt.pending` (a getter, compared with `!==`),
  generated code calls `rt.<entry>(K, P, operands…)`. The operands are native values (`../native/values/`), except
  `say`'s pacing, its text unless prepared and `declareSpeaker`'s values, which are callbacks, the stores' records (a
  file's or a shared scope's, whose fields generated code also reads and sets itself), `startTimer`'s and `playMedia`'s
  arrays of shared records, and prepared references (handles a `prepare…` root call gives); `say`'s presentation and speaker are values.
  An entry gives a native value or nothing, except `exit`, which gives `EXIT`, `gotoFile`, `gotoLabel` and the
  transfers' `end`, which give `GOTO`, `callFile`, which gives `CALL`, a `prepare…` root call, which gives a handle, the
  appends, which give whether they joined, `forSource`, which gives a `LoopSource`, `scope`, which gives a
  `ScopeRecord`, and `builtin`, `method` and `storageLoad` with `K.defaulted` and a completed `fileStore` or `lock` with
  a `defaultTemporary`, which give a `DefaultPair`. Generated code evaluates an entry's operands before it calls the
  entry, so a fault in an operand comes first. A read or a reference's step with `K.tested`, a step on a tested path
  (V30 §13), tells where nothing is there instead of failing: it gives `undefined`, or `false` where the entry
  gives whether its step was there; any other failure stands. In a play in Debug it also hands the name it missed to
  `state.missing`, as a dict's `contains` and `get` and a `load` do. A caller's obligation for every entry stands here, one for a family or an
  entry in that entry's comment, and one at a region's re-entry in `../chain/README.md`, "A region in the waiting form".
- **Ownership:** `list`, `object`, `dict` and `set` adopt the member values they are given without copying them, and
  `list` its items array itself. The caller gives a fresh items array, and copies with `rt.copy` a composite another
  holder keeps before adopting it (the ownership rule in `../native/values/native-value.ts`). A value is the caller's
  own when nothing else holds it, such as a literal written inline, a list, object, set or dict built there, or a value
  an entry gives as new (a load's, a tag query's, a built-in or host call's).
- **`K`** is the entry's constant from the module's pool: plain data the generator takes from the plan, such as
  operators, names, labels as the runtime's messages spell an operand, operands' places, flags, type plans and a
  template's literal text. Its type is the entry's parameter type. It never holds a value of the session or anything
  computed while the program runs. One constant serves every session of the module, so an entry never writes to `K` or
  to anything reachable from it, and copies what it keeps of it.
- **`P`** is a `PlaceId`: an index into the generated table's places, one instruction and one span in it
  (`state.span(P)`, `state.instructionSpan(P)`). An entry holds what it is given to three conditions and refuses
  anything else as a defect before it keeps or writes anything:
  1. _Region:_ a place or resume place is of the running region, the one whose frame the driver runs, and none is
     while no region runs (`state.here`: the place's region number, from a list the build makes once, against the one
     the driver sets as it calls a region).
  2. _Row:_ a resume place has the row the entry needs: an await for `await`, a boundary for `due`, a resume row for
     `save` (or `2i` of an `exit`, which no row holds outside a root region), and for a `K.resume` the entry's own
     await `2i + 1` of `P`'s instruction `i` (`state.ownAwait`), or for `fileStore` and `lock` its own re-entry there.
  3. _Frame:_ a region call runs, and an entry that uses the frame it takes holds it to the running one: `save`,
     `load`, and `fault`, which returns before it reads the frame for a fault it does not record.

  `atPlace`, or an entry itself where it answers without it, checks condition 1 for `P`; an entry that takes a resume
  place, names its await or takes a frame checks the others itself, and `declareSpeaker` each property's place. The
  conditions are assertions that end a session as a
  defect of the generated code, not a security boundary: the boundary for a Tease's code is the Playroom's sandbox,
  with no inner one (`docs/SECURITY.md`, "Playroom isolation and external data"), and `loadBuild` (`../chain/build.ts`)
  checks the form of a module's table and that the engine runs its interface, not who made the module; where a module
  of the published site comes from is open (#3266). Not asserted: an argument's type, which the interface gives (a value
  that indexes as a number is taken as that number), and a place nested in `K` that only names a fault's span (a
  duration's, an operand's), which is only checked to be in the table where its span is read; `unadmitted`, which only
  a build of the stage's
  `unadmitted: "stop"` exposes, checks none. Their cost, measured on 2026-11-19 as CPU per play in five batches per variant on one loaded
  worker: on the waiting fixture `fib`, about 10% above the same code without these checks; on `speakers`, no clear
  difference.

- **A fault** is a `RuntimeFault`. `atPlace` and `faultsAt` (`support.ts`), which run an entry's work, give a
  fault that has no place yet `P`, so the innermost entry's place stands, and its span stays the one its rule gave,
  which may be an operand's (the members' comments say whose); `call` and `end` place the faults they make themselves. A
  JavaScript string too long for V8 becomes `TSR084` and a collection too large for the host `TSR088`, both at `P` and
  at `P`'s instruction's span. Running out of event numbers, or of
  the room for completions an event must leave, outside a reading time's preflight (an instant `say`'s event, `exit`'s)
  is a `RuntimeDataError` `TSR101`, with no place or span. Anything else that escapes is a defect, not a failure
  of the script.
- **Built per call:** an entry that runs its work through `atPlace` or `faultsAt` builds a closure for it. `receiver`,
  `binary` of two numbers with a result and `index` of an element that is there check their region directly and build
  none. An entry that reads an operand as it is converts it, if at all, for a failure's message only. The families'
  costs are stated at their
  interfaces: `StageImageEntries`, `CheckEntries`, `GlobalEntries`, `LoopEntries`, `ValueEntries`, `CallEntries`,
  `SpeakerEntries`, `SayEntries` and `StoreEntries`.
- **`EXIT`:** `rt.exit` returns `rt.EXIT`, one frozen object compared by identity, and every generated function returns
  it once `exit` has run; nothing is thrown for it.
- **Waiting:** `runtimeLibrary` has no `rt.await` and no `rt.YIELD`: a session of generated code that waits
  (`../chain/session.ts`) composes them (`await.ts`) and each admitted waiting family's entries, in the order of
  `WAITING_KINDS` (`../chain/waiting-kinds.ts`: `wait` and `timer` of `wait.ts`, the asks' of `interaction.ts`,
  `playMedia` and `stopAudio` of `media.ts`, the storage entries of `storage.ts`, the file conversion's of
  `file-store.ts`, the lock's of `locks.ts`), with it. Which of them the generator writes is
  `../../compiler/javascript/README.md`'s; the handwritten modules use them all
  (`tests/runtime/entries/paced-say.test.ts`, `tests/helpers/generated-waiting/modules/`).
