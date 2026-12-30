# Runtime debugging

Controlled randomness, Debug mode, the deterministic RNG invariant, and the debug trace. The
[overview](README.md) says which runtime document decides each question.

## Controlled randomness

Owner decision, 2026-10-07 (#512): a host may decide the outcome of a random draw: leave it natural, choose another
outcome the draw can produce, or pause the session at it (`src/runtime/random/random-control.ts`). It is opt-in host control,
not language; without it every draw is natural and costs one more check.

- **Draws.** A draw is one random operation as the script sees it: `random()`, `chance`, `randomInteger`, list and set
  `.random`, the element `${...}` selects from a list, a tagged image or script pick, `randomWeighted`, `randomNormal`,
  `randomBeta`, `randomPert`, a `shuffle()` of two or more items, a timer's ranged duration and each next round of a
  repeating ranged timer, and a glob destination of `goto` or `call`. Its `kind` is the debug
  trace's operation name; its `site` is `path:line:column` in its file, counted from 1 (a timer round uses its timer's
  duration, a glob its statement), and `listRandomSites(plan)`, for a plan from a compile or a validating load, which it
  trusts, lists every site with its kinds and `endLine` and
  `endColumn`, where the draw's source ends, exclusive, so a host can mark it; a site with several kinds ends where its
  first one does. Its `drawId` is the generator state before it, which an answer to the pending draw must match. It
  is no identity of a draw: a restored or forked session meets the same draw with the same ID, sessions from the same
  seed meet the same IDs, and one path long enough to cycle the generator meets an ID again. A host telling draws apart
  adds the session and the site.
- **Natural first.** The engine samples the natural result first, with exactly the generator steps it always takes; a
  chosen outcome replaces only the result. The generator advances as for the natural draw, so later draws stay the
  same until the chosen outcome changes what runs.
- **Control.** `{ randomControl }` is the last argument of `createFreshGeneratedSession`, `restoreGeneratedSession`,
  `fork`, `forkInto`, `run`, `runOn`, `step`, `stepToEvent`, `observeTime`, `reportMediaLoad` and `resumeRandomDraw`,
  read once. A command's absent control keeps the session's, `null` leaves its draws natural, and a given one replaces
  the session's for that command; a fork keeps the session's unless it is given one, and a restore has only the one it
  is given. A control is `{ filter?, decide?, mayPause? }`. `filter.sites` and `filter.kinds` select the draws the host
  decides, both when both are given; an absent list matches every draw and an empty one none. Other draws are natural.
  Before anything runs, an unknown site or kind throws, a `mayPause` that is not a boolean is a `TypeError`, and a
  control without `decide`, an empty filter's too, is refused as `RandomDecideRequired` unless it has `mayPause: true`.
  `decide(draw)` answers a selected draw at once with `{ kind: "natural" }`, `{ kind: "choose", outcome }`, or
  `{ kind: "suspend" }`; without it every selected draw pauses. It gets a deeply frozen draw view and must not call the
  session. An exception from it, or from reading the decision it returns, ends the operation as a `RandomDecisionError`
  with that cause, also at a built-in draw such as `random()`, where other host exceptions become script failures. The
  engine reads a chosen outcome's `kind` and the field that kind holds once, into a copy, checks and uses only that
  copy, and counts the outcome's own keys only after the copy passes. At a draw that may pause (**Pause**), `suspend`
  pauses it, and so does an outcome it cannot produce, the result's `randomRefusal` saying why; every other draw is
  answered at once (**Answered at once**).
- **Outcomes.** A draw view holds `drawId`, `site`, `kind`, its `support`, and its `natural` result, as outcomes, not
  generator numbers. The support is one of: `unit`, `[0, 1)`; `chance` with its percent, where 0 gives only `false` and
  100 only `true`; `integer`, `min` through `max`, also a timer's seconds; `candidates`, chosen by index, where equal
  values stay distinct; `weighted`, where weight 0 cannot be chosen; `normal`, any finite number, only the mean at
  spread 0; `beta`, `[0, 1]`; `pert`, `[min, max]`; or `order`, a new order as old indexes. An outcome is
  `{ kind: "number", value }`, `{ kind: "boolean", value }`, `{ kind: "index", index }`, or `{ kind: "order", order }`.
  A natural `randomNormal` that overflows keeps its `TSR036`, which a chosen finite value replaces.
- **Inputs.** An accepted chosen outcome, also one equal to the natural result, is a host input: the result lists it in
  `randomChoices` as `{ drawId, site, kind, outcome }`, the snapshot counts it in `randomControl.forcedChoices`, and
  its debug-trace record says `forced`. A natural resolution leaves nothing behind: a run that pauses at every draw and
  resolves each naturally reaches the same events and state as a run without control. The same operations with
  `replayRandomChoices(receipts, pauseAt)` as their control, which chooses each receipt's outcome at its `drawId`,
  pauses at `pauseAt`, and leaves every other draw natural, reach the same state as the original run.
- **Pause.** Only under `mayPause` does a draw pause, and only where a unit can undo it:
  - A ranged timer's next round reached in catch-up, by `observeTime`, `reportMediaLoad`, or Run, `runOn`, Step and
    Step to event in their catch-up: the round is the unit and the state is the one before it, before scene time moves;
    work the same command settled earlier, published events included, stays. A round a command reaches after a block
    returned pauses after the return.
  - **An author's draw** (the Debug form): a draw pauses with its instruction as its unit, where a position stands
    right before that instruction: a statement's stop, or, where no mark does, the instruction's unit row (a parameter
    default, a later lowered instruction of a statement, one after a call returns or an ask is answered within it). The
    session stands there with the state from before the instruction; at a stop under Step to event only before the
    command's first event, at a row, which is no stop, also after one. Before its first instruction, in Run or Step to
    event, the session has not started: it is `ready` with no frame, and its save holds it so (#4637); its resume
    refuses with `TSR101`, before the draw is resolved, a journal the unit does not use whole and in its order. A row
    is not where Step stops, and `statementStop()` is `null` while a draw is paused there. A loop's round stop starts
    no unit. A timer's round pauses in such a unit only where its effects say its instruction may draw (a property
    write that may end a round, or an operand that may draw, such as a timer's `pause()`) and nothing else the region
    runs before the next position may. A start value's draw, which no position stands before, faults with `TSR067`
    before the control is asked; each draw in the release form is answered at once. Without a control nothing is paid.
    Under `mayPause`, a position whose instruction may make a draw the control selects leaves the region and enters it
    again, about 1 µs (0.7 to 1.4 µs at a stop, 0.7 µs at a row, 2026-11-28); for a control that selects timers'
    rounds, that is also a position whose instruction draws no round, as its effects cannot tell. Where that
    instruction may change state before its draw (`mayChangeBeforeDraw`, the first rule of "Undoing a unit"), the
    position also copies the session's state as a fork does, which grows with the state: 7.8 µs on a small one,
    137.5 µs with a list of 10,000 items.

  The paused session keeps the draw, the operation it interrupted, the outcomes chosen for earlier draws of the unit,
  and what the host builtins the unit already called returned; `view().randomDraw` gives the draw. Meanwhile `run`
  and `stepToEvent` execute nothing, `runnable` is false, and every other host operation refuses with
  `{ kind: "randomDrawPending", drawId }` and changes nothing; resuming, reads, exports, `fork` and `forkInto` stay
  available. `forkInto` refuses a session paused in Step or Step to event onto a release build, whose reader refuses
  such a save, and one paused at an author's draw onto any build, as a session at a statement stop or a unit row.
- **Resume.** `resumeRandomDraw({ drawId, outcome })`, with `"natural"` or a chosen outcome, refuses a request that does
  not fit the paused draw with `noPendingDraw`, `staleDraw`, or `invalidOutcome`, which change nothing. Otherwise it
  executes the unit again from its start: its earlier draws take their recorded outcomes without asking the host, its
  builtins return their recorded results without being called, so a restored session need not register them, and the
  paused draw takes the resolution. The interrupted operation then finishes: `run` runs on,
  `stepToEvent` stops at its event, and catch-up
  continues to the observed time. The outcome is `{ kind: "resolved", forced }`. `checkedOutcome(draw.support, outcome)`
  is the check it applies to a chosen outcome, without a session: it gives the outcome when the draw takes it,
  otherwise why not.
- **Answered at once.** Every draw that may not pause is answered at once. Where the control's answer cannot be taken
  at once, the operation ends the session by its named fault, as a thrown host error does, and the draw leaves no
  receipt: `RandomSuspendUnsupported` for `suspend` or no `decide`, `RandomInvalidOutcome` with `checkedOutcome`'s
  reason for an outcome the draw cannot produce, and `RandomInvalidDecision` for a decision of no known shape. So does
  `RandomChoiceLimit` for a chosen outcome, also a resume's, once the count is the largest safe integer. Each fault
  carries the draw.
- **Exploring.** A host branches by forking a session at a paused draw and resolving the draw differently on each
  fork. `randomDrawAlternatives(draw, limit = 16)` gives the outcomes to try besides the natural result, which
  `"natural"` tries without recording an input: a finite support in order up to `limit`, otherwise representative
  values, such as both ends and the middle of a large range or the mean and one and three spreads either side for
  `randomNormal`. Its `complete` says whether the natural result and the alternatives are every outcome the draw can
  produce.
- **Undoing a unit.** The engine restores the generator, the event sequence, scene time, and the loop frames, and drops
  the unit's events and trace records. A unit that can change other state before one of its draws keeps a copy of the
  state while control can pause: an instruction with a list, set, dict, timer, media, message, or permanent-button
  method, or a `timer.remaining` assignment followed by a draw; and the return from a timer, media, or button block,
  whose catch-up may draw.
- **Restore.** A resume that does not reach the draw as recorded, at its site and with its natural result, also by a
  script fault, ends as `TSR101` before anything after it runs.
- A result lists its accepted outcomes in `randomChoices`, also one a later script fault in the same operation
  discards with its `say`; a save holds the count and a paused draw ([FORMATS](FORMATS.md)). Under control, a draw
  whose site and kind its plan instruction does not list is an internal error, before the generator advances.

## Debug mode

The protected `debugMode` ([V30 §38](../specifications/accepted-syntaxes-v30.md#debug-mode)) lowers to the plan leaf
`{ kind: "debugMode" }`, which reads the snapshot's `debugMode` boolean at evaluation, never a compile-time constant.
`FreshRuntimeOptions.debugMode` gives it at Start (default `false`); a session's `setDebugMode(enabled)`, a host
input like a storage edit, changes it between operations. It executes no instruction, emits no event,
and changes nothing else; setting the value it has changes nothing. A value that is not a boolean is refused
(`invalidRequest`), and an ended or failed session refuses it (`invalidState`). The field is checkpoint state, so restore
reproduces it, and replaying the recorded input from an earlier anchor reaches the same state. In the
[value trace](#debug-trace) a read has no recorded origin.

While it is on, in the release form of the generated code as in the debug form, the session also keeps the names that a
test or a read with a default asked for and that were not there ([ADR 0021](../decisions/0021-static-types.md) rule 4.6):
`missingNames()` (`src/runtime/debug/missing-names.ts`) gives each with its file, line and look-alike, one for each read
in the source. Each step of a tested path reports its first missing name once per play. There is one exception. In the
first statement that runs on entering a file, a parenthesized path can start from a copy, such as a set member. If the
path changes while a key is being evaluated, Debug can point to the start of the path. A direct read of the same step
can report it again. Every such miss reaches it through one hook,
`SessionState.missing`: a tested path that ends at a missing step (`missingIn`), a dict's `contains` and `get`, and a
`load`. A path that is walked again after a key gives only its own place; `src/runtime/debug/step-places.ts` finds the
missing step's from the table. A fork takes the list over; a save does not hold it, and it is no event, so the
session's events, random state and save are the same without it.

## Deterministic RNG invariant

The `xorshift32-v1` seed and serialized state must be non-zero unsigned 32-bit integers:

- `createXorShift32State(0)` and fresh runtime creation with seed `0` reject the seed;
- `nextXorShift32(...)` rejects direct malformed state `0`;
- a valid non-zero seed produces the deterministic sequence of the versioned `xorshift32-v1` algorithm; a deliberate
  algorithm change uses a new algorithm version (ADR 0015) instead of changing the sequence under that identifier.

The zero-state rule prevents the absorbing xorshift32 state in which every future state and output remains zero. It does not change the plan, runtime-snapshot, or checkpoint format version. A session started with a small seed draws a first value near 0, so a test whose claim rests on draws that differ between seeds takes its seeds from the whole range, 1 through 2^32 − 1, and not from 1 to 8 (#4334).

## Debug trace

`RuntimeDebugContext` (`src/runtime/debug/debug-trace.ts`) is an opt-in, host-owned record of why values have the values
they have. A host passes the same context as `debugTrace` to each operation on a session's successive results. A
session of generated code takes `debugTrace` only on a debug build, whose module calls the trace's hooks
(`src/runtime/chain/README.md`, "The value trace"), and only in
`run`, `step`, `stepToEvent`, `runOn`, `resumeRandomDraw`, `observeTime`, `reportMediaLoad`, `completeAction`,
`pressPermanentButton`, `applyExternalStorageEdit`, `updateInteraction` and `recordContinueCapture`; a release build
refuses it by name. Where `src/runtime/chain/trace-owners.ts` names an owner, that owner
records the records below, except in the plays #3027 names as still differing. A trace
beginning inside a `for` loop, after a restore there, or whose record of the loop's source the record cap dropped,
previews the loop's source as the items the session still holds (ADR 0027, decision 7). A trace that begins
after an attach or a restore previews an unrecorded read of the variable a prepared reference starts from as that
variable's own value (#4738). Where a join (`+=` of a
list) inside a speaker's property kept its left value across a pause, the change names that kept value's record first
(#4738). The Playroom's engine host
holds one trace per connection, whose epoch one held session owns at a time (`player/engine-bridge/trace-ownership.ts`):
it gives the trace to a session's generated commands through its runner (`TraceDelivery`), never in a publication; a
command of another session tries a fresh recorder, which takes the epoch once the runtime anchored it, and every
session but the owner is viewed untraced. The trace is not
part of plans, snapshots, events, checkpoints, restore points, or recorded calls and changes no format: an operation
returns the same snapshot, events, random state, and checkpoint with or without it, and without it records nothing.

- **Observation only.** Records take values that execution computed anyway. The trace never evaluates an expression
  again, draws a random number, or reads storage. A recording failure stops the trace, which `status()` reports; it
  never reaches the script's execution.
- **Records.** Each has an ID, kind, target, source location from the plan's spans, scene time, value preview,
  dependencies, and detail. They cover declarations; assignments, including to a property, index, or dict key and
  compound ones, as a new version of the whole variable, or of the speaker property they change inside, and of
  neither inside a value derived at each read, such as a dict's `keys`; collection methods that change their receiver,
  the same way; arguments,
  supplied and defaulted parameters, and returns; loop sources and loop variables; intermediate values the compiled
  code keeps; accepted answers and button timeouts, only on settlement, so refused and repeated reports record
  nothing; loads, with whether the key was stored and whether a default ran; storage writes, a persistent one once the
  host reports it stored, and a debugging tool's storage edits, which have no causes; random draws, with operation, choices, range, draw numbers, generator state before and
  after, and whether the host chose the outcome (one record for all draws of a shuffle); the text of each `${...}`;
  each `say` message, by its event sequence; each change of a message's text, as the output record of its update event;
  and Stage image changes.
- **Identity.** A dependency names the record of the version actually read. Variables are keyed by scope ID and name,
  globals apart, so recursion, same-named variables, prepared references, and variables that blocks share keep their
  real target; temporaries by call frame and temporary ID; arguments by call frame and parameter; storage by key. The
  properties of a speaker, timer, media, message, permanent button, or the camera view, and the tagged photos, are state keyed by
  its identity, so every name for it reads the same versions. A property read takes the newest change that sets that
  property: its assignment or a change inside its value, a timer or media method for the timed properties, or a
  declaration or `showCamera` for all of it. A change does not depend on the version it replaces, except that a change
  inside a speaker property keeps the rest of it and each tagged photo joins the earlier ones. A compiled copy of one
  value shares that value's record. A record lists its causes in the order generated code read them: where the argument
  of a method that changes its receiver holds a call that waits, the receiver is read after the wait, so its cause comes
  after the argument's (#4846).
- **Staging.** Records made while a `say` or a speaker declaration is staged commit or vanish with it, and they and the
  stage's rollback bookkeeping count toward the bounds meanwhile.
- **Bounds.** At most 8,192 records or 8 MiB of accounted data (`RUNTIME_DEBUG_TRACE_LIMITS`), which drops the oldest
  records with their index entries, a record larger than the budget at once; a dependency on a dropped record reads as
  not retained. Previews and labels stop at 1,024 characters while they are written, a longer storage key is not
  indexed, and a record keeps at most 32 dependencies and counts the others as omitted.
  These are debugger tuning values, not language limits. A host sets them with `new RuntimeDebugContext({ maxRecords,
maxAccountedBytes, maxDependencies })`, where `maxDependencies: Infinity` keeps every dependency; `previews: false`
  keeps no value previews, so every record's `preview` is `null`.
- **Release.** `release(upTo)` drops the retained records up to that ID, which a host has read: `record`, `outputs`,
  `recentMessages`, `outputRecord`, and `stageImageRecord` no longer give them, and a dependency on one reads as not
  retained. The version index keeps naming them, so `variableRecord` and `storageRecord` still give their IDs and
  later records still name them as dependencies: record IDs and dependencies stay those of a trace that releases
  nothing. A release also drops the index entries of scopes and calls that have ended, which execution never reads
  again, so after one, `variableRecord` may give `null` for a scope that the snapshot no longer has. It drops them once
  the index has doubled since a release last did, so the work stays proportional to the entries added meanwhile. A
  released record keeps its place in the bounds: it counts toward `maxRecords`, and with a small charge toward the
  accounted bytes while the index names it, until the bounds drop it with its index entries. `release` works
  between operations, also after one threw; while an operation otherwise
  runs, as in a builtin, `randomControl.decide`, or `capturedMedia.holds`, it does nothing. `status()` counts and names
  retained records only; its `nextRecord`, the ID the next record gets, stays meaningful after a release: the records an
  instruction or an operation made have the IDs from `nextRecord` before it up to `nextRecord` after it.
- **Epochs.** `reset("start")` and `reset("restore")` begin a new epoch and drop every record. So does an operation
  whose plan or input snapshot is not the context's last result: its origin is `start` for a fresh snapshot, otherwise
  `attach`. A value read without a recorded origin gets an `unrecorded` record: `external` after Start (a host value),
  `beforeDebug` after attaching, `restored` after a restore, and `unavailable` once older records were dropped.
  `status()` reports the epoch, its origin, its draws, the generator state it began with (the seed after Start), and
  the sequence of its first event and whether it set the Stage image, so that a host can tell a message shown or an
  image set before the epoch from one whose record was dropped.
- **Queries.** `record(id)` gives a detached JSON-safe view; `outputRecord(eventSequence)`, `outputs(limit)`,
  `variableRecord(scopeId | "global", name)`, `storageRecord(key)`, and `stageImageRecord()` give record IDs. A
  session's `scopeOf(name)` gives the scope that a name refers to.
- **Branch decisions.** A variable write, `return` value, storage write, message, or Stage image names in `control`
  the innermost branch decision of the same call on whose taken side it happened: an `if`, `else if`, or `else`, a
  `switch` case or `default`, a `while` round, the right side of an `and`, `or`, or `otherwise` that a pausing operand
  compiles to instructions, or a `load` default. A `decision` record holds the condition's value and causes and names
  the decision it was made inside of; it is recorded when a write first names it, so a decision that governs no write
  leaves no record. Code of another call, such as a called function or a timer or button block, names its own decisions
  only. A decision is kept while execution is on its taken side, at most 256 at once, the newest; one dropped beyond
  that, such as an early case of a long chain of unmatched cases, leaves its later writes, and the decisions it
  enclosed, without a link to it, never with another's.
