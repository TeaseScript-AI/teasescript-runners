# The frame chain

A session of code generated from a plan that runs to a stop and on: its frame chain, the driver that runs it, and the
session's host operations. The Playroom runs it on a package's address (#1695). This part runs `main.tease`'s root
region, the author functions it calls, each
call a frame, and the files a `goto` or a `call` of a file goes to and the labels a `goto` of a label goes to, from a
root, a function or a block frame, each called file returning at its `end`, waiting on delays (`wait` and the blocking
`timer`, over a duration or a range), reading times, asks, persistent storage writes, captures, file conversions, locks
and plays of media, running asynchronous timers, permanent buttons and plays and their blocks, which share their
creators' variables, to its end by `exit` or a fault, and saves and restores it at its stops and once it ended. It
refuses by name each foreground wait `waiting-kinds.ts` marks unadmitted. A fresh
session starts `main.tease` at its start place, before the startup declarations of globals and speakers, at
instruction 0; its activation is entered at the file's entry, where a `goto` or a file call enters it,
after the startup, which runs once and has no resume place.

- `chain.ts`: the state a session of generated code keeps (the session's fields, `SessionFields`, without the speakers,
  which their native owner holds; its delays, reading times, interactions, storage writes, captures, file stores, locks
  and media waits, their settlements and an answer's handoff owned by their await's or re-entry's place),
  a frame and its slots, and a frame's copy, roots and view.
- `driver.ts`: the driver and the delay family's answers for catch-up (`generatedExecution`), which settles a due
  interaction's time limit by its row's file (`waiting-kinds.ts`), a timer's due round by the session's
  `settleDueTimer` and a due media event by `settleDueMedia` (both `../operations/observe-time.ts`).
- `creators.ts`: who started each timer, showed each button and played each media with blocks, kept beside the state:
  a transfer's stop of a left activation's timers and removal of its buttons, a fork's copy, and the creator in a save.
- `waiting-kinds.ts`: `WAITING_KINDS`, one row per kind of foreground action, each admitted (delays, reading times,
  asks, storage writes, captures, file conversions, locks, media waits) or not yet. A row says which entries its family
  adds to the library, how an answer to it settles, which session fields its records make a save hold, and whether a
  save may hold a handoff of its result. `await`, `completeAction` and the save's writer each select a row at their own
  fixed point; the library composes the families' entries, and a refusal names them, in the table's order. A new
  family's row lives in its own file, typed `WaitingFamily`, and takes its kind's place in the table.
- `session.ts`: `GeneratedRuntimeSession`: `run`, `observeTime` (with media progress reports), `completeAction`,
  `reportMediaLoad`, `applyExternalStorageEdit`, `setDebugMode`, `fork`, `inspectState`, `exportSave`, `variables`, and
  the host's operations of `host-operations.ts`, and in a debug build its statement stops
  and event holds, `stepToEvent` among them (**Statement stops**, **Event holds**); an `exit` stops every media without
  settling it; `createFreshGeneratedSession` and `restoreGeneratedSession`, each taking the host's functions
  (`capabilities.builtins`), admitted by `admittedCapabilityBuiltins` (
  `../host-data/capabilities.ts`);
  `rt.host` calls them. A save holds none: a restored session has the ones it is given.
- `play-on.ts`: what `playOn` (`session.ts`) does to play a session on through its waits in one operation, for a host
  without playback ([contract](../../../docs/runtime/EXECUTION.md#playing-on-without-playback)).
- `variable-previews.ts`: Debug's Variables view of a session (`variables`): previews of the globals, each
  frame's scopes and the scopes only creators keep, with each call's frame identity, a key per owner that a fork's copy
  shares. A restore makes new owners with new keys. A key is local to its realm: a session restored on a fresh Worker
  can give an earlier key again.
- `host-operations.ts`: what a host reads of a session (`view`, `callStack`, `temporalPresentation`,
  `answerPresentation`, the Stage, media and button projections) and `recordContinueCapture`, over the
  state fields (`ContinueCaptureState`, `StageState`, `PermanentButtonState`).
- `build.ts`: a loaded build: the module's program, the table's places and code identity, and what is derived from the
  plan at load (the resume rows, each file's root region, the regions' slots, the author functions' entries and
  parameter slots, each call's callee and destination slot); `debug-marks.ts`, a debug build's table of marks.
- `stepping.ts`: a debug build's session's statement stops and event holds, `d` in `program(rt, d)` (**Statement
  stops**, **Event holds**).
- `debug-events.ts`: the debug table's event rows, each checked against the plan's resume rows at the load.
- `save.ts`: a session's save at its stops and once it ended, its writer and its reader; `save-chain.ts`, the reader's
  decoding of the chain: the frames, then their records and slots.
- `places.ts`: a `PlaceId`'s lookup in the generated table (`tablePlace`).

**Places.** A saved place is a resume place: `2i` before instruction `i`, `2i + 1` once it started and the frame waits
on it (`src/plan/resume-rows.ts`), or, for a frame, in a debug build a statement stop's mark place, an event hold's
row place or a unit row's place, below 0 (**Statement stops**, **Event holds**, **Unit rows**). A foreground action's
owner, its settlement and an answer's handoff name a resume place: an
await's, or a re-entry's for a file conversion or a lock. A `PlaceId` names a span for an entry's fault and
is never saved. `src/plan/instruction-places.ts` holds the conversions between an instruction and its resume places
(`beforePlace`, `startedPlace`, `instructionOfPlace`) and the types a frame's place has, `ResumePlace` and `DebugPlace`:
an entry makes a place from generated code's number at its membership check (`placeIn`), the save's reader from the
checksum (`savedFramePlace`), a Debug table's check its rows' negative places (`checkedDebugPlace`), and a frame reads a
table, resume-keyed or Debug's, by its place through `byFrame`. Where else a place is a plain number:
`src/plan/README.md`, "Places".

**A region in the waiting form** is `f(fr)`, every region a session runs, one that cannot wait included. What binds
the generator:

- it reloads its slots (`rt.load(fr)`), switches over its resume places from `fr.place`, and at an await runs
  `if (rt.await(P)) { SAVE(P); return rt.YIELD; }`, `SAVE(P)` standing for `rt.save(fr, P, values)`
  (`../entries/await.ts`), and at re-entry at the await it repeats neither the request nor any operand evaluation; a
  region is entered only at places its resume rows have, except `main.tease`'s root region,
  which a fresh session enters at its start place and which runs from there into its entry; a waiting or halted
  session's save names places of its regions' rows, the start place only where `main.tease` has no startup
  declarations, its start then its entry, and a failed session's names its fault's `2i`, the start place for a fault in
  the start instruction (`readTerminalFrame`);
- `values`, `save`'s third argument and `rt.fault`'s, is one index map: one element per index of the region's
  `regionSlots`, the slot's current value or `undefined` where it is unset, at a promoted slot's index what
  `AwaitEntries.save` admits (`../entries/await.ts`), `[]` for a region without slots; `rt.load(fr)` gives that map
  back;
- one `try`/`catch` around the dispatch on the resume place and the instructions it runs, no `finally`, whose catch is
  exactly `rt.fault(e, fr, values); throw e;`.

How it spells them, and which forms it admits, is the generator's (`../../compiler/javascript/README.md`): the
fixtures' `const SAVE = (p) => rt.save(fr, p, [r0, …])` and
`let [r0, r1, r2] = rt.load(fr)` are one notation, not the contract. A slot is unset (`undefined`) until set and again
when its lifetime ends (`slotLifetimes`,
`src/plan/variable-initialization.ts`): a local's at its scope's end on every way out of the scope (falling off its end,
a `break` or a `continue` that leaves it), a loop variable's at its round's end and at the loop's exit, a loop's own
state at the loop's exit, a temporary's where the plan clears it (`clearTemporary`, `clearTemporaries`), since a message
handle left in one keeps its message's record (`../entries/messages.ts`); what a slot holds at a stop is the save
reader's (`save-chain.ts`). Before a `goto` of a label generated code need clear nothing: the
driver unsets every slot of the root frame it keeps ("The driver"). A return, an `exit` and a transfer drop the frame, a
`goto` of a label the frames above its root. A prepared reference's slot holds its handle from the root call that gives
it to the plan's clear, where generated code calls `rt.release(h)` and unsets the slot, or to its frame's return or a
transfer that leaves it, where the driver releases it; at a stop and at a call `SAVE` writes the handle as any slot's
value, and `rt.load(fr)` gives back the session's handle for that slot, the one a restore or a fork made, which
generated code uses and releases as the one it prepared. An author call of instruction `i` is `SAVE(2i); return
rt.call(P, args);`, its result in its destination slot when the region is entered again at `2(i + 1)`; the callee's
entry is the driver's `push` (`driver.ts`). An `exit` of instruction `i` is `return rt.exit(null, P);`; a
save before it is `AwaitEntries.save`'s to admit, and the place a halted session keeps is "The driver"'s. After
`rt.exit(…)` generated code only returns its result.

**An ask** of instruction `i` is `rt.interaction(K, P)`, or with a prepared UI `rt.interaction(K, P, s, o0, o1, …)`
(its speaker's slot, then its operands' slots as they stand, `../entries/interaction.ts`), and its await at
`R = 2i + 1`. Its answer's temporary, the
`interaction`'s destination, is no slot (`regionSlots`): the session holds the answer in its handoff from the
settlement on. A value ask's consumer, instruction `i + 1`, takes the answer by `rt.take(R)`
(`InteractionEntries.take`); then the boundary after it,
`Q = 2(i + 2)`, is `if (rt.releaseHandoff(Q)) { SAVE(Q); return rt.YIELD; }` followed by `case Q:` (**A block**). An
ask as a statement has no consumer and leaves no handoff.

**A file conversion** of instruction `i` stands at its re-entry `R = 2i + 1` (the `reentry` row) while its step waits
and once it settled. Generated code reaches `case R:` by falling through and calls `rt.fileStore(K, P, …)` with the
instruction's operands, from their slots or the plan's literals, never the source expressions that made them; on
`rt.YIELD`, `SAVE(R); return rt.YIELD;`. No `rt.await` is called there: the driver enters a frame at `R` only once its
step settled. A completion runs no code: it settles the step, its answer in the handoff `{actionKind, actionId, place:
R, result}`, the frame at `R`, the destination unset, and the next run calls the entry again, which applies it. What
the completed entry gives is `FileStoreEntries.fileStore`'s and `LockEntries.lock`'s; then
`if (rt.releaseHandoff(Q)) { SAVE(Q); return rt.YIELD; }` at `Q = 2(i + 1)` and `case Q:`, after which the default's
instructions run. A save stands at `R`, waiting or at the step's settlement with its handoff; a failed session's top
frame at `2i` holds the handoff of the answer its fault was applying. A block that becomes due while the step waits
stays queued (`interruptibleAction`), and no block starts while the answer is held: it starts at `Q`.

**A lock** stands at its re-entry as a file conversion does, `rt.lock(K, P, …)` with its six operands, and may take
several steps there: a step answered with the next one to take (the dialog, the password field, or work with what the
player gave there) requests it at once, a new action, the answered step's handoff cleared, and the frame waits at `R`
again, its save holding the step's settlement and no handoff. A block due then starts over that step where it is an
ask (the dialog or the password field), at the driver's next turn, and parks it (**A block**); over a `work` step it
stays queued. At the block's return the ask asks again, its `resumes` one higher (`resumedAction`).

**A play** of instruction `i` is `rt.playMedia(K, P, …)` and its await at `R = 2i + 1`. A play of a `null` file requests
no wait and goes on through the await. The row at `R` lists the handle's slot set, and `R` is entered again once a load
report or catch-up settles the wait, without playing again. A media's load and progress are the host's `reportMediaLoad`
and `observeTime` reports; generated code does nothing for them. A block may start over the wait, which it parks
(**A block**).

**A fault** of instruction `i` reaches the region's catch, whose `rt.fault` writes the region's slots as they are when
the entry throws, a prepared reference's slot unset where its path has not ended, nothing of what generated code holds
in expression locals inside the instruction, and the frame's place `2i`; the catch rethrows it. The session then drops
every handle from its registry: a failed session runs nothing, and the handles in its frames' slots stay as data, saved
and restored with them. A state generated
code holds impossible, such as a place its `switch` does not have, or a `PlaceId` its table does not have (reported at
its first use), is a plain `Error`: `rt.fault` writes nothing for it and the catch rethrows it, an internal error that
ends the session. Generated code never makes a `RuntimeFault`.

**What a region returns** is one of a closed list, told apart by identity; anything else is a defect that ends the
session, and `undefined` is never one:

- a root region: `rt.YIELD` (it saved itself where `../entries/yield.ts` says), `rt.CALL` (it saved itself at a call),
  `rt.GOTO` (a transfer's entry recorded it, `../entries/transfers.ts`, `TransferEntries`) or `rt.EXIT` (`exit` halted
  the session);
- a function's region: its return, a value or `rt.VOID`; `rt.YIELD`; `rt.CALL`; `rt.GOTO`; `rt.EXIT`, as a root's;
- a block's: `rt.VOID` at its end (a value is a defect),
  `rt.YIELD`, `rt.CALL`, `rt.GOTO` or `rt.EXIT`, as a root's.

In a debug build, any region also returns its session's statement stop (**Statement stops**) or event hold (**Event
holds**).

**A kind of call.** Where a function's calls bring values of different kinds, the plan numbers the kinds (`callKinds`),
and the region of the function and of each block in it starts its slots with the kind of the call it runs for
(`callKindOf`). Only the driver sets that slot: at a call, to the kind the plan gives the call, one or the one for the
caller's own kind; at a block's start, to its creator's. `rt.checkByCall` and `rt.readByCall` choose a value's check
and a `fromJson`'s type by it. A kind no group of theirs names, or a slot that holds none, stops there with `TSR102`,
and a call or a block started from such a slot has none either.

**A block** runs in a frame of its own (`kind: "block"`), entered at its region's entry place with every slot unset
but its region's record ("Shared variables"), its creator's kind of call (**A kind of call**) and a media block's own
handle, `fr.activation` the activation of the code that started its timer, showed its button or played its media. At a
`boundary` row `Q = 2(i + 1)` after an instruction that may start a block (`mayStartBlockWithoutWaitingAt(i)`), or
after the store of the handle of a timer that may start one or of a play with blocks, generated code runs
`if (rt.due(Q)) { SAVE(Q); return rt.YIELD; }` and then `case Q:`. After an `if`'s or a `while`'s test, and after a
`repeat`'s or a `for`'s head, the boundary is the chosen way's place (`wayPlaces`: `2(i + 1)`, the round taken, or the
false way's `2 · target`, past a loop it leaves), whose due code and `case` stand
where `../../compiler/javascript/README.md` says, not at once. At a boundary that is also a consumer's release,
`rt.releaseHandoff(Q)` answers `rt.due`'s question once it cleared the handoff (`InteractionEntries.releaseHandoff`),
as in `if (rt.releaseHandoff(Q)) { SAVE(Q); return rt.YIELD;
}` and then `case Q:`, in every plan, with or without a block, so a re-entry at `Q` does not release it again. A region
returns `rt.YIELD` where `../entries/yield.ts` says. The driver enters a block's region at `2e`, `e` its handler's entry
instruction, as a function's, and runs it at once: no save of a running or waiting session holds a block frame at `2e`
(a failed one holds a fault in its first instruction there, at `2i` as any fault). A media wait it parked still ends
with its media: its media's end, failure or stop, or its load for an `async` play, releases it, from a host
report or the block's own code alike (`releaseParkedMedia`, `blocks.ts`); its completion is published then and the
wait leaves the block's interruption, so the frame below, still at its await, goes on past it at the block's return.
Any other parked action, and another media's wait, stays parked.

**The driver** takes, on each turn, the first that applies: a halted or failed session stays as it is; a fresh one gets
`main.tease`'s root frame at its start place; a waiting one catches up toward the observed time through catch-up
(`catchUpThrough`) with `generatedExecution`; then, at an instruction boundary, the queued block that may start
(`nextBlock`, `blocks.ts`) starts: it parks the foreground action if present, one of `PARKED_KINDS` (any
other is a defect), and pushes its frame; while the foreground action is pending the operation stops; otherwise the top frame
re-enters at its place. A block of a play whose handle the top frame has still to store (`blockStartsAt`) starts at the
boundary after that store instead. On `rt.CALL` with the call
`rt.call` recorded the driver pushes the callee at its entry place, sharing its caller's activation record, its supplied
arguments in their parameters' slots or, for one a block shares, its region record's fields; on a function's return it
pops the frame, writes a copy of the value (`null` for `rt.VOID`) into the caller's destination slot and moves the caller to `2(i + 1)`; on a block's return it releases the
handles the frame still holds, as at a function's, and pops it; the parked action, if any, waits again once its
request's rule has checked that deadline where it is later than the return (`checkResumed`), whose fault fails the
session with the frame below at its await's instruction, `2i`; otherwise an overrun warns (`TSW018`). On `rt.CALL`
with the file call `rt.callFile` recorded it puts a fresh root frame of the destination, at its file's entry with an
activation record of its own and every slot unset, above the caller, which stands at the call's `fileCall` place `2i`.
On `rt.GOTO` with the transfer `rt.gotoFile` recorded it removes the innermost activation's root frame, the highest, and
every frame above it, their slots, loops and calls with them, and puts in its position a root frame of the destination
at its file's entry place, with an activation record of its own and every slot unset, so a file call below it would
still return; nothing of a startup runs again: only `main.tease` has one, before its entry. On `rt.GOTO` with the end
`rt.end` recorded it removes the innermost root frame, never the bottom, and every frame above it, and the caller below
re-enters at `2(i + 1)`. On `rt.GOTO` with the label `rt.gotoLabel` recorded it removes every frame above the root frame
of the activation the top frame runs in, unsets every slot of that root frame, which keeps its activation record, and
moves it to the label's place `2i`, a `label` row of its region; for a block whose creator's activation the chain left,
it replaces the innermost root frame and every frame above it with a root frame of that activation so placed. It takes that list from no slot lifetime (`endedOnWay`): by `TSV051` a label stands at its
file's outer level, outside every block and loop, so the code from it needs no slot of the root frame
(`src/plan/instruction-stream-analyses/label-positions.ts`), while a `goto` in a function called inside a loop would
leave the root's loop and temporary slots set, the flow having no way from the root's call place to the label. `rt.CALL`
and `rt.GOTO` come only with one of these recorded, and nothing else, or it is a defect. After every handover the
session's handles are exactly those its frames' reference slots hold, each once, its path ended: on `rt.YIELD` and
`rt.CALL` the frame holds its own in the slots it saved; at a function's or a block's return and at a transfer that
leaves the frame (`rt.GOTO`) the driver releases the handles the departing frame still holds, the registry's last, held
in a slot or not, and with them those of the other frames a transfer removes and of the root frame a `goto` of a label
unsets, the frames below keeping their own; `rt.EXIT` drops them all.

The driver's checks of the registry, after a region gives its result and before any frame changes for it, are these; a
failed check is a defect of generated code, thrown. `below` is how many handles the frames below the top hold, the
registry's first; `own`, how many of the top frame's set reference slots pass S.

| Result                                                          | Registry checks, in order                                          | Then                                                                                                                                                                      |
| --------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rt.YIELD`                                                      | S, then E against `below + own`                                    | the request is validated; the session waits or a block may start                                                                                                          |
| `rt.CALL`                                                       | S, then E against `below + own`                                    | the request is validated; the callee is pushed and `below` grows by `own`                                                                                                 |
| `rt.GOTO`                                                       | L; the top frame's slots are not read                              | the transfer is validated and applied; the registry keeps `below` less what the lower frames it removes or resets hold                                                    |
| a function's `rt.VOID` or value                                 | L; the returning frame's slots are not read                        | the request is validated; the registry is cut to `below`; the call completes                                                                                              |
| a block's `rt.VOID`                                             | L; the block's slots are not read                                  | the request is validated; the registry is cut to `below`; the block returns                                                                                               |
| `rt.EXIT`                                                       | none                                                               | the request is validated; in a halted session the bottom root stays, its slots unset, and every other frame and every handle go; otherwise the result is refused as below |
| a statement stop                                                | S, then E against `below + own`                                    | the session must be running with no block that may start; the operation ends, both clocks as they are                                                                     |
| an event hold                                                   | S, then E against `below + own`                                    | the session must be running, a block may start; the operation ends, both clocks as they are                                                                               |
| any other result (a root's `rt.VOID` or value, a block's value) | E against `below` (`own` is 0); the top frame's slots are not read | the request is validated, then the result is refused                                                                                                                      |

- **S:** each set reference slot of the top frame, in slot order, must hold one of the registry's handles after the
  first `below`, not one an earlier of those slots holds, its path ended; else "A region saved at place P slot I holding
  no handle of the registry's after the first as many as the frames below hold whose path has ended, or one an earlier
  reference slot holds."
- **E:** the registry must hold exactly that many handles; else "A region handed over to the driver at place P with the
  registry holding N handles, expected M."
- **L:** the registry must hold at least `below` handles; else "A region left the driver at place P with the registry
  holding fewer handles than the frames below hold."

None checks which of the registry's first `below` handles the frames below hold, nor a slot of the top frame other than
its set reference slots; that each frame releases only its own is an invariant of correctly generated regions. A
placed `RuntimeFault` fails the session instead, which drops the registry. Generated code need release nothing at a
return or at such a transfer. A block above the innermost root goes with it at a goto or an end, its parked action,
if any, unsettled. No region runs inside another, so between frames only the driver is on the JavaScript
stack, at any depth. The depth, the frames above the bottom root, called files' root frames included,
is checked by `rt.call` and `rt.callFile` against `maxCallDepth` (`TSR047`). An occupied destination is a
defect that ends the operation. `rt.EXIT` is admitted only with
the session halted: the driver keeps the bottom root frame with its activation record and the place it last saved, every
slot unset, drops every other frame, and catches up to the observed time; a failed session does not. After a callee's
`exit` that place is the root's call place; a halted session runs nothing, so the place is diagnostic only. A placed
`RuntimeFault` fails the session
(`../operations/session-end.ts`), its path the build's `paths[e.place]`, the contextual speaker cleared, the chain kept
as the catch left it; a fault without a place is an internal error, thrown.

**An answer** (`completeAction`) finds its action by `completionTarget` (
`../operations/complete-action.ts`) and settles it by its kind's row (`waiting-kinds.ts`): an interaction
(`completeAnswer`, owned as `generatedInteractions` says, an image answer kept as a stored file), a reading time's skip
(`completeReadingTime`), a storage write's acknowledgement (`settleStorageWrite`), a capture's photo (`settleCapture`),
a file store's answer (`settleFileStore`) or a lock step's (`settleLock`), the host's `capturedMedia` checked first
(a trace option is refused by name), through the cores of `../operations/`, its owner the await's or the re-entry's place: the
settlement names that place and its event the owning instruction's span; the session runs on, its top frame still at
that place (the settlement stop), and the next run re-enters the frame there, where its action no longer waits. An
answer or a photo the instruction after the ask or capture reads stays in the handoff `{actionKind, actionId, place,
result}` until that instruction's `rt.releaseHandoff`. A button's or a form's time limit, which only a prepared UI has,
is settled by catch-up at its deadline (`timeOutWaiting`, owned by place), the session then standing at
the ask's settlement stop as after an answer. Media's due events are settled by `settleDueMedia`, a
blocking play's end settling its wait as the await's place owns it. `updateInteraction` edits a waiting form, or an
import's draft, by `updatePendingInteraction`, with no event and no code run.

**Timers.** A timer `rt.startTimer` starts (`../entries/timers.ts`) belongs to the activation of the frame that runs,
kept beside the state by timer ID (`creators.ts`), and its due rounds are settled by the catch-up (`settleDueTimer`,
`../operations/observe-time.ts`), silent ones skipped (`skipSilentRounds`, `../background/timers.ts`). A round's end queues its block (`creatorHooks`); a timer's creator stays while the timer is
active, a block of it is queued or runs, and names its activation while that is one of the chain's or a block may run
there; a block runs in its creator's activation, which stays reachable for it. A `goto`, a `goto` of a label or an `end`
that leaves the activation, from any frame, stops its non-persistent timers, whose queued blocks go, and a persistent
one runs on. Once no block may run in an activation off the chain (`pruneCreators`, after each block return and transfer
that leaves one, and at each operation's end), an active timer without a block started there keeps running but no
longer names it, and the activation is dropped at once (ADR 0027, decision 6). `exit` stops every
timer, then every media, and empties the queue. A timer's record, its queued blocks and its
`actionRequested` event have no `rootScopeId` and `captures`: a session of generated code gives its records no IDs and
keeps who started a timer, and what it shares, beside the state.

**Permanent buttons.** A button `rt.showPermanentButton` shows (`../entries/buttons.ts`) belongs to the activation of
the frame that runs, kept beside the state by button ID (`creators.ts`), with one record per name of its show's
`captures`, as a timer's creator is. `pressPermanentButton` is `pressButton`
(`../operations/press-permanent-button.ts`): a press queues its block's click, which runs as a timer's block (**A
block**), or behind a storage write admits it at the observed time, queued after catch-up settles the work due by that
time (`admittedPresses`);
its button is busy while the click is admitted or queued or the block runs, and a press is refused (`executionPending`),
to be retried, while work may run first (`nextBlock`); an accepted click's block runs when it can start. `remove()`
is `callPermanentButton`'s: the button and its queued or admitted click go. A transfer that leaves the activation
removes its non-persistent buttons, with their clicks, as it stops its timers, and `exit` removes every button. A
button's creator stays while the button is shown or its click is queued or runs. A button's record and its click have no
`rootScopeId` and `captures`, as a timer's.

**Media blocks** (V30 §22, §27). A play `rt.playMedia` makes with a cue or a finish block (`../entries/media.ts`)
belongs to the activation of the frame that runs, kept beside the state by media ID (`creators.ts`) from its placement,
with one record per name of its play's `captures`, as a timer's creator is. Its cues and finish are due by the rules of
`../operations/media-lifecycle.ts`, queued as a timer's block (`queueMediaCue`), and
each block runs as a timer's (**A block**), its own handle written at its start into its self slot or its region
record's field (`BlockRegion.self`), anew for each invocation. A play's creator stays while the play is active or a
block of it is queued or runs; the session roots each queued or running block's media handle, so its settled record
stays readable. A transfer leaves playback and its queued blocks; `exit` stops every media and empties the
queue. A media record and its queued blocks have no `handlerRootScopeId`, `rootScopeId` and `captures`, as a timer's.

**Shared variables** (V30 §14). A variable a block shares is a field of its scope's record (`ScopeRecord`, one
`record` slot of `regionSlots`), shared by identity: one record per opening of its scope, a function's or a block's per
frame, a scope block's per entry, a loop's per round. A timer's, a button's or a play's creator keeps, beside its
activation, one record per name of its `startTimer`'s, `showPermanentButton`'s or `playMedia`'s `captures`, in that
order, and each block of it runs
with them as `fr.captures`. A record no frame holds open keeps only the fields a creator still names (`records.ts`,
`pruneRecords`, at each operation's end, before the collection): only an operation's end is observable, since a field once unnamed is never named again.

Generated code (`../entries/README.md`, "The calling convention") reads and writes a shared variable as its record's
field, `bindings.get(name)` and `set`, on its frame's slot or `fr.captures[i]`. The driver opens a function's or block's
record at its push or start and writes each supplied argument of a shared parameter as a field; a shared default tests
the field's presence. A scope's record is opened by `rt.scope()` where fresh flow enters the scope, a round's after the
round is admitted, before its variables bind; a resume uses the one in the frame, and each edge that ends its lifetime
unsets the slot. `rt.startTimer`'s and `rt.playMedia`'s last operand is the array of `captures`' records, `[]` for
none, each its frame's
for that name and binding it, one per scope (`../entries/README.md` says what the entry checks). A store
sets the field and notifies no reference. A join into a shared variable offers `appendField` only where no stop, call or
change of its own list lies between the left's read and the join; otherwise it keeps a copy of the left from its read
and joins and stores the ordinary way.

**The build load** refuses, as `GeneratedBuildRefused`, a module whose table has the field `unadmitted` (`unadmitted
form`), unless the field is `"stop"` and the caller asks for it by the option `unadmitted: "stop"`, as only a test
does (`loadPlay`, for a table that says so). The load reads the field with the table, before the runtime calls the module's program; it reads
nothing of the module's text and no property of its program. The field is not part of a session's identity (the plan,
the generator, the runtime's ABI), so no save carries it. Only a build so loaded gives its sessions `rt.unadmitted`
(`../entries/unadmitted.ts`); a run that reaches it returns its events with `unadmitted: { form, instruction }` and ends
the session, every later call naming the form. A stopping module handed over with a table without the field fails at
the call: the library has no `unadmitted` there.
A table's `debug`, the debug form's, is checked as outside data against the plan (`debug-marks.ts`), each refusal a
`TypeError` by name; a table without it is a release build's, whose sessions have no statement stops.

**Statement stops** (ADR 0027 decision 3; #3027). A debug build's session gives its program its `StatementStops`
(`../debug/statement-stops.ts`, `stepping.ts`). `ask` answers by the session's intent, which `step` sets to stop at
every mark and `runOn` at none (`runOn` at creation, after a restore, and as a fork's original had it), and changes no
state a result, view or save reads. `stop` writes the slots as `rt.save` does and puts the frame at the mark's place,
only for the mark `ask` just said yes to, in the running frame's region; `ask` takes a mark's index and says yes once per region entry. The driver takes the stop as the table above
says, after it checked that a region returns the session's stop exactly when `stop` took one and that no `ask` it said
yes to is left: each break is a defect, thrown. A stop gates execution only: `observeTime` there records the
observation and catches up nothing, `run` runs nothing, and `step`, `stepToEvent` and `runOn` release the stop, whose next statement
runs at the scene time it was reached before catch-up spends what was observed. A media report there whose acceptance
would let a block start is `executionPending`, decided on a copy, so it changes nothing (#4396). `step` elsewhere runs
nothing, so the next `run` stops at the first mark. `statementStop` gives the stop's mark, phase, span
and file. `forkInto` forks onto a build of the same code in either form, never from a statement stop. A save there holds the
mark's place on its top frame, the only frame that stands at one; only a debug build reads it, a release build's
reader refuses it ("A save").

**Event holds** (ADR 0027 decision 4; #3027, #4388, #4476). The same `d` answers `event(k)` at a `boundary` or `await` row of
the table's `debug.events` (`../debug/event-holds.ts`), yes only while `stepToEvent` runs, once the operation has
committed an event, and where the hold is one a save reads back (at an `await` row the session's last settlement is that
await's; at another role no answer's handoff is held); `hold` then writes the slots and puts the frame at the row's
place, as `stop` does. The driver itself, at each turn after a waiting session's catch-up and before a block may start,
ends the command once an event is committed: holding a running top frame at the one row without `trigger` whose `resume`
is its place, where holdable; at a wait; or at an await its last settlement settled.
Before that, in the turn that installs a transfer's destination (the `GOTO` branch, after the registry's repair), it
holds the top frame at the row of the transfer's role (a file `goto`'s `entry`, a label `goto`'s `label`, an `end`'s
`completedCall`) at its place, with `trigger` or without, only where the transfer's own cleanup committed an event, as
its request says (`cleanupCommitted`); no row there is no hold. A row with `trigger`, under a table with
`transferCleanup: true`, is that hold's only; a region's `event` at one is a defect. A block's tail
event with no row or mark after it is published with its return's and that catch-up's events (`docs/DEBUGGER.md`).
`step`, `stepToEvent` and `runOn` release a hold: its frame goes on at the row's `resume`, where the driver's next turn
starts what is due before the region runs; `run` runs nothing at one, and `observeTime` there records the observation and
catches up nothing. After `stepToEvent` Step is armed. `eventStop` gives the row, its role, the instruction that runs
next and its span (at a `completedCall` row after a file call, the call's), and whether a block may start first.
`fork` keeps the hold; `forkInto` refuses it. A save there holds the row's place on its top frame; only a debug build
reads it ("A save").

**Unit rows** (#3027). A table's `debug` may end in `units` after `transferCleanup: true`: one `{ instruction, place }`
per instruction that can draw and that no mark stands before, `place` the mark's address at `4i + 1`. The load checks
each row by its place (`debug-marks.ts`): an instruction outside `main.tease`'s startup that no other row names, a
negative place that no mark, no other row and no event row has; it does not decide which instructions should have one.
A row is no stop: `d.unit(U)` answers `true` only where the row's instruction starts an author's unit (below, "Each
operation"), whatever Step is armed for, and `d.keep` then stands the frame there as `stop` does at a passing mark. A
save stands at a unit place only paused at a draw of that row's instruction; `forkInto` refuses a session there.

**The value trace** (#3027 step 7; `docs/runtime/DEBUGGING.md`, "Debug trace"). A table's `debug` may end in
`trace: true` after `units`; only such a build's session takes `debugTrace` in `run`, `step`, `stepToEvent`, `runOn`,
`resumeRandomDraw`, `observeTime` and `reportMediaLoad`, and a release build's, or one without it, refuses it by name
before anything runs; the operation reads it once and runs on what it read. The operation opens the trace's epoch at
the state the last operation left (an untraced one between two traced ones begins a new epoch) and gives its program
`d.trace` and its entries `state.trace`, one
`GeneratedTrace` (`trace-hooks.ts`) over the operation's `TraceStore`, each method behind one guard: generated code
calls its hooks, the entries and the driver (a call's arguments at `push`, its return at `complete`) its adapters; a
region records a supplied parameter at its bind (`t.suppliedParameter`). An operand generated code hands an entry raw, a
`say`'s prepared text and presentation or an index target's index, the entry reads itself
(`EntryTrace.handed`), and `rt.textPart` closes the frames a taken shared exit left above its placeholder before it
converts. No entry reaches the store: a shared draw
takes it as `DrawRecorder` and records through its own sampler (`sampleDraw`), whose record alone takes the draw's
forced mark and preview; a timer round's draw goes through the deciding branch's `RoundRecorder`. A `say`'s text
collector and a staged entry's stage are opaque handles. The session hands the store itself to the shared
settlement of a due timer round and to the random control's units.
`trace-owners.ts` names who records each effect: every entry and its variants, each driver and session operation,
typed over their closed sets, or why none does. A call's ID is its frame's
number in the Variables view (`traceCallNumber`, kept with the frame); a variable's scope is decided from its frame's
own data, as the Variables view decides it (`variable-previews.ts`): a slot's, its frame's latest opening of its
opener (`d.scope`, or, for a scope whose record a slot holds, the binding at a region's entry, a restore and a fork,
`bindOpenings`); a record's, the opening of the frame that holds it, kept once no frame does; and the trace keeps
the records of the scopes a slot, a record or a creator still holds. A `say` and a speaker's declaration stage their
records with their state; a unit stages its records with its random control. A handoff that does not match, or a hook
that faults, fails the trace (`status().failure`), never the play. `completeAction` and `pressPermanentButton` refuse
`debugTrace` by name; `applyExternalStorageEdit`, `setDebugMode` and `updateInteraction` take no trace.

**A save** (`save.ts`, on the data layer of `../snapshot/save-*.ts`) is written only when the host asks
(`exportSave`) and only at a stop; this part writes and reads a session's that waits, or runs on after a settlement,
its top frame still at its await, or in a debug build stands at a statement stop, an event hold or, paused at an
author's draw, a unit row, one not started, `ready` with no frame, with no draw yet (a Start's save, #3040) or paused
at an author's draw before its first instruction (#4637), and one that ended,
failed or halted,
as terminal state that runs nothing. Its
envelope names the build's code: the plan's hash and the table's `generator` and `runtimeAbi`, which the build load
requires before it calls the module's program. `generator` is the compiler side's, bumped when the same plan can give
other code, so a save does not survive its bump, intended until a migration is decided. `RUNTIME_ABI`
(`../entries/library.ts`) is the runtime's, bumped when an entry's contract changes so that code generated before
cannot meet it, or code generated after relies on what an earlier runtime refuses (`../entries/abi.ts`); adding an entry
alone does not. The tests show the program is not called before the table is checked,
not that a module's own top-level code did not run: a host must check the table before it imports the module's text.

The state's keys are the save format's, in its order: a `GeneratedState`'s fields without
`format`, `version` (the envelope's) and the contextual speaker (`null` at a stop, since every instruction clears it
when it ends; the writer refuses a session holding one as `TSR101`), with `chain`, `activations` and `scopes`; the
`speakers` are their owner's, canonical, as a snapshot holds them; a handle whose path reached a speaker names it
(`speaker` below), which the restored speakers resolve when the path goes on; no path steps through a message's text,
which a reference detaches. A
frame is `{kind, functionId?, activation, place, slots}`, a block's with `captures` after its activation, its records
by number in its `startTimer`'s, `showPermanentButton`'s or `playMedia`'s `captures` order, and its `interruption` in a snapshot's shape after its slots, its activation record
by number, records numbered by first mention (a frame's shared records before its slots name any: a block's captures,
then its record slots); a slot is a value, `{unset: true}`, a shared record `{scope}`, a `for` loop's source
`{loopSource: {items, start, length}}` with the items from its position on, or a handle
`{reference: {root, path, capturedRoot?, detached, speaker?}}` (`../snapshot/save-values.ts`), its root a global
`{global}`, its frame's record's binding `{activation, name}`, a binding of one of its frame's shared records (its record
slots', a block's captures) `{scope, name}`, a variable's slot of its frame `{slot}`, or `null` for a
handle without a root (`prepareValue`'s, detached); a detached handle, and only it, keeps its `capturedRoot`, and
`speaker` `{name, depth}` names the last speaker its path reached and how many steps led there, which it goes on from
(V30 §5, "A path is resolved once and used where it leads"). A
timer's record holds, in the place of a snapshot's `rootScopeId` and `captures`, `activation`, its creator's record by number
(`null` for a timer without a block whose creator was retired), and `captures`, its shared records by number; a queued
block's entry likewise `{timerId, handlerFunctionId, activation, captures, dueAtMs, count}`. A button's record holds
them in its `button` after `handlerFunctionId`, never `null`, and a click `{buttonId, handlerFunctionId, activation,
captures, dueAtMs, count}`; the writer numbers them frame by frame, then in the background actions' order, then the
queue's, as the reader reads them. A media record with blocks holds them right after its `mediaId`, a queued block
`{mediaId, handlerFunctionId, activation, captures, dueAtMs, count}`; a media record without blocks and a settled one
hold neither. Where a creator has a kind of call, each of these holds it as `callKind` after its `captures`. While a
block of it is queued or runs, a settled play's record holds `owningInstruction`, its play's
instruction, right after its `mediaId`; while a cue of it is queued, a play's record, active or settled, holds
`cuesOwed` after those, per cue of its play the crossings it still owes, its queued cues' counts.

The save's fields are in `docs/runtime/FORMATS.md`, "Save of generated code". The reader checks the envelope, the code
identity and the checksum (`../snapshot/save-envelope.ts`), then decodes the state as the writer wrote it, refusing
nothing in it but its form; a state the writer did not write may fail to decode. The checksum shows the state is the
text written with it, not who wrote it (ADR 0028 point 5). Only its form is read first: a save at a statement stop, an
event hold or a unit row, or paused at a draw in Step, Step to event or an author's unit, is read by a debug build
alone (`stateAtDebugStop`).

The writer refuses content of a family this part does not save yet (`unadmittedContent`), or a status it does not, as
`SaveNotAdmitted` before anything is converted; the session is unchanged and goes on, and the Playroom answers it as
unkeepable. A state it cannot write, such as a contextual speaker at a stop, is a defect of this runtime, `TSR101`. A
hosted Playroom's parent reads each keep's envelope, identity and checksum (`readSaveOnce`). A fork copies the session
in memory and writes no save.

**A loop's source** (`../entries/loops.ts`, `LoopSource`): a round binds its variables between statements, with no
notice to pending references, then moves its logical position on before it enters its body; a resumed body uses its
saved variables and does not read its round from the source again. A save holds the original `length`, the logical
position in its separate slot, and only the items from that position onward. For a collection, the reader derives the
in-memory base from that position without allocating consumed items; a range's base stays 0.

**The host's operations** read the state and, for a position, the chain: `generatedView` takes the top frame's place
and a running block's interruption from it, and `generatedCallStack` reads its frames. A running button's block makes its
button busy; `runnable` holds for a ready or running session, and for a waiting one when a queued block may start
(`nextBlock`), and never while a draw is pending. The
view (`GeneratedSessionView`, `host-operations.ts`) holds `place` for its instruction; `interruptions` gives, per
running block and outermost first, the action it parked and its start. `flowBreaks` counts how often the flow broke: at a
`goto` of a label or a file, at an `end` that abandoned
a block, at the return of a block that asked a question, and at each question of another statement than the last one's: the
places of the chain's frames tell, so a function's statement is another one for each place that calls it. A host can so
tell a statement that asks again, as in a loop, from another question, which the events alone do not always show. A fork
takes the count along; no save holds it, so a restored session counts from 0 again, a block that runs at the restore counts
as having asked, and a Debug recording's witness leaves the count out (`normalizedPublication`).
`callStack` gives the active calls outermost first, the bottom root none: each function frame from its caller's `callFunction` at the caller's place `2i` and the plan's definition; a called file's root frame,
or the one a `goto` in it put in its place, `kind: "file"` with no function, from the
file `call` at the caller's place `2i`, its span the call's and its return instruction `i + 1`; a block frame as a timer's, a button's or a media block, from its handler's definition, with interruption `"timer"`, `"button"`
or `"media"` and the
instruction the frame below
goes on at: `i` at `2i`, and at `2i + 1` `i` where the block parked its action, or where it parked none, the await
having settled before the block started, the await's continuation `i + 1`; none with an `id` or a `scopeBaseDepth`,
which a chain does not hold. A failed session gives the calls it failed in, a halted one none; nothing is saved for it.
`recordContinueCapture` takes no trace option and, as an operation, ends the session if it throws.

**Each operation** gets a new event list, drops the shared fields nothing may read (**Shared variables**) and the records
nothing reaches (the roots are each activation record and shared record once, the timers', buttons' and plays'
creators', each queued or running media block's handle,
each frame's slots read with its own region's facts, the globals and the speakers' properties; of a `for` loop's source,
the items from its position on; of a handle, its copy of its root and a slot root's value) and returns a detached,
frozen copy. An operation that throws ends the session. A host's random control
([controlled randomness](../../../docs/runtime/DEBUGGING.md#controlled-randomness)) is the library state's `randomControl` only while an
operation runs, made from the session's policy or the command's once its arguments are checked. The result carries the
receipts in `randomChoices`, and the state adds their number to `randomControl.forcedChoices`. Under `mayPause` a ranged
timer's round in catch-up is a unit the control undoes at a pause (`dueRoundUnit`): the state keeps the pending draw
with the command it interrupted, the drive's by what Step is armed for (`SessionStops.pausedCommand`), and
`resumeRandomDraw` catches up again, checks that the unit reached the draw as recorded, and then, for a drive's command
with no draw pending again, drives as that command, Step to event with whether it had committed an event
(`SessionStops.resume`). In the Debug form an author's draw is a unit too, the instruction a statement stop or a
unit row stands right before (`statementUnits`): while the control may pause one of that instruction's draws, `ask`
or `unit` answers `true` there (`SessionStops.passing`), and the driver enters the region again at once with the unit
begun (`DriverUnits`). The unit keeps the counters, the top frame's place and slots and the registry's length, and,
where the instruction may change state before its draw, a copy of the state as a fork takes it; a pause puts them back,
so the session stands at that stop or row, and a resume drives at once, the unit's end checking its replay. A unit
the drive met first after it pushed the bottom root frame, at the plan's first instruction (`firstPosition`), puts the
chain back empty and the session `ready` instead, since nothing has run there (#4637); for such a session
the replay is checked at the draw, before it is resolved (`UnitReplay.whole`). A fork
copies the state's plain data, the frames' slots (of a `for` loop's source, the items from its position on, as a
restore holds them), the globals
and the speakers' properties by `copyNativeValue`, and each activation record and shared record once through one map
over the chain, the blocks' captures and the timers', buttons' and plays' creators, so a callee and its caller share the copy,
and a creator and its blocks too, and each handle a new one on the copied owners (the fork's globals, its record's copy,
its slot's copy); it shares no mutable state with the original, only the build, the
host's functions, its random policy unless it is given one, and the immutable values `copyNativeValue` keeps.
