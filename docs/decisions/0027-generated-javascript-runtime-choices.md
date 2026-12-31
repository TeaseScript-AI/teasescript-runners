# ADR 0027: Generated JavaScript (failures, long runs, Debug steps, and kept sessions)

**Status:** Accepted
**Decision source:** Owner decisions, 2026-11-15; decision 6, 2026-11-19; decision 7, 2026-11-20; the scope, owner,
2026-11-21 (#1695); the Scope's amendment, owner, 2026-11-22, and the runtime coordinator's choice (#3027); decision 8,
2026-11-22 and 2026-11-23 (#3514), its readers by the runtime coordinator's ruling, 2026-12-06 (#5792); decision 1's
recovery of a lost engine's session, owner, 2026-12-08 (#5955)

## Context

The engine is to move from an interpreter of an instruction plan to generated JavaScript that calls a runtime library.
Five choices of that route were the Owner's: what a failed session keeps, how a script that runs long is stopped, what
a Debug step is, where stepping to the next event exists, and what happens to sessions kept from before the switch. The
Owner decided earlier that a save keeps the state as data at waits; this record does not reopen that.

## Scope

This record governs ordinary play from the switch of play (#1695, owner, 2026-11-21): decisions 1, 2, 5, 6 and 7 from
that change, decision 8 from its own (#3514), decisions 3 and 4 from the change that runs Debug on generated code (#3027,
#3040); until then a session of generated code has no Debug. Where the interpreter still ran
([ADR 0028](0028-generated-javascript-execution.md) point 10), the accepted texts that describe it stood; the removal of
that engine amends the texts each decision names under **Today's text** to match the decision.

**Amendment (#3027; owner, 2026-11-22, who left the room's opening in steps and its entry to the runtime coordinator,
and that coordinator's choice, both in comment 32830 on #3027).** Before decisions 3 and 4 apply, Debug on generated
code is an inspection room, which the Playroom's default build offers; each tool comes as its step of #3027 lands,
statement and event stops with decisions 3 and 4 (step 3). What it offers today is
[DEBUGGER.md](../DEBUGGER.md#playroom-debug)'s.

## Decision

### 1. A failed session

In ordinary play as well as in Debug, a failed session keeps the accurate values at the moment of the fault: the
failing frame is caught and saved, its callers are already saved, and the session stays terminal.

Where nothing can be caught, as when the Worker itself dies, for example out of memory, or is ended, what can be known
cheaply is recorded, such as the cause if it is detectable, the memory figures the browser gives if any, and the last
known place in the script. This takes no large new machinery: what is known now is recorded, and it is extended later
only if real cases show that it is not enough to debug.

A session whose engine is lost is recovered one way only, from its ordinary save, the one Continue restores. The
Playroom renews that save after each answer, when a long wait or a sound begins, and at intervals while time runs or
once the session changed, each new save replacing the last; the interval is the owner's figure, set with a measurement on a phone. The page's
recording is no second way to recover. Only if practice shows that something is still lost may it extend a restored
save: the save is restored, what the recording holds after it is replayed, and a failed replay falls back to the save
(owner, 2026-12-08, #5955: two ways to recover are two things to maintain, with bugs between them).

**Today's text:**

- [ADR 0025](0025-engine-owned-runtime-sessions.md#decision) decision 5 and
  [RUNTIME.md](../runtime/EXECUTION.md#runtime-sessions) (Failures): a returned runtime failure commits the failed state as in
  the snapshot API; an operation that throws ends the session, every later call throws, and the caller continues from
  its last export or checkpoint.
- [PLAYROOM-UI.md](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-end-and-failure): a script error stops the session; its error dialog shows
  the error with its file and line and, where they apply, the failing line and the call path, and while Debug runs,
  **Open in Debug** opens Debug's Now tab, which names the error and its statement
  ([DEBUGGER.md](../DEBUGGER.md#playroom-debug)). A lost connection to the engine stops the session without
  **Details** or an error notice, and offers to continue from the last kept point when this browser keeps an unended
  session of the script.

None of these says which values of the failing frame are kept.

### 2. A long-running script

Generated code has no counter. When code runs long, the Playroom offers to stop or wait, and ends the Worker on stop.
Its message is honest that it is not known whether the script will end: it may be an endless loop or a long
computation. After stop, the session is discarded, not kept: resuming a stuck script only gets stuck again.

This decision is about how long a script may run. It decides nothing about the call-depth limit, which is a separate
limit ([RESOURCE-LIMITS.md](../RESOURCE-LIMITS.md#retained-poc-policies-and-defaults), `runtime.call-depth-default`).

**Today's text:**

- [ADR 0015](0015-serializable-runtime-architecture.md#execution-levels): full execution has a configurable instruction
  budget, whose exhaustion produces a structured runtime error instead of hanging.
  [ADR 0019](0019-resource-limit-governance.md#relationship-to-accepted-adrs) keeps ADR 0015 authoritative for that
  failure, and [ADR 0025](0025-engine-owned-runtime-sessions.md#decision) decision 5 names an exhausted instruction
  budget as a returned runtime failure.
- [RUNTIME.md](../runtime/EXECUTION.md#runtime-defaults-and-limits): a configured budget is a positive safe integer; exhaustion
  fails with `TSR037` and leaves the snapshot failed; the budget counts per scene time. `run(...)` runs until halt,
  failure, or instruction-budget exhaustion ([Low-level runtime route](../runtime/EXECUTION.md#low-level-runtime-route)), a
  session refuses an invalid `instructionBudget` ([Runtime sessions](../runtime/EXECUTION.md#runtime-sessions)), and
  [Timers and scene time](../runtime/TIME-AND-MEDIA.md#timers-and-scene-time) and
  [Controlled randomness](../runtime/DEBUGGING.md#controlled-randomness) refer to the budget.
- [RESOURCE-LIMITS.md](../RESOURCE-LIMITS.md): `runtime.instruction-quantum` and `runtime.instruction-budget-default`;
  the latter defaults to 1,000,000 instructions per invocation and scene time.
- [PLAYROOM-UI.md](../ui/PLAYROOM-UI.md) describes no offer to stop or wait.

### 3. A Debug step

A Debug step is one statement. It stops before each condition, of an `if` or a loop, and not at intermediate steps
inside a calculation. A stop is identified by its statement and span, not by its line. This decision, the table below
included, is not fixed and can be adjusted later.

| Construct | A statement step |
| --- | --- |
| Call in an assignment | Stops before the caller statement; the next step enters the callee's executable statements. After the callee returns, the caller statement finishes without another stop at a temporary store. |
| Condition or loop | Stops before each actual evaluation of the condition, including a loop's final false test, then at the executable statements of the selected body; not separately at braces or `else`. |
| Wait | Stops before the authored wait; executing it enters the waiting state, and a step while waiting runs nothing. After the wait settles, stops at the next executable statement without repeating the completed wait or call. |
| Multiline statement | One statement, however its lines wrap. |
| Inline block | In `if ready { say "Go" }`, the condition and the nested `say` are two stops with distinct spans on one line. |
| Random draw within a statement | Keeps the separate draw pause, with its deterministic undo and replay ([Controlled randomness](../runtime/DEBUGGING.md#controlled-randomness)); a step does not jump over a requested controlled draw. |

**Today's text:**

- [ADR 0015](0015-serializable-runtime-architecture.md#execution-levels)'s first stepping level executes exactly one
  instruction, which RUNTIME.md's `executeInstruction(...)` offers
  ([Low-level runtime route](../runtime/EXECUTION.md#low-level-runtime-route)).
- [ARCHITECTURE.md](../ARCHITECTURE.md#performance-boundary): the POC exposes one-instruction stepping for testing and
  debugging.
- [DEBUGGER.md](../DEBUGGER.md#execution-modes): active debug may Run, Step, and Pause, without naming what a step is.

### 4. Stepping to the next event

Stepping to the next event exists in Debug only.

**Today's text:**

- [ADR 0015](0015-serializable-runtime-architecture.md#execution-levels) exposes, without restriction, the stepping
  level "continue until the next externally visible runtime event, halt, or structured error", and the browser
  playground uses it for a normal `Step` click.
- RUNTIME.md offers it as `stepToEvent(...)` ([Low-level runtime route](../runtime/EXECUTION.md#low-level-runtime-route)) and as a
  session operation ([Runtime sessions](../runtime/EXECUTION.md#runtime-sessions)).
- [ARCHITECTURE.md](../ARCHITECTURE.md#performance-boundary): the POC exposes event-boundary stepping for normal use.
- [DEBUGGER.md](../DEBUGGER.md#execution-modes): Step is a control of active debug.

### 5. Sessions kept from before the switch

A session kept from before the switch is refused, with the existing "This session cannot continue" notice. A keep of
the interpreter under the ordinary key is detected by its plan text, an instruction plan's where a generated build's
identity is held, with a snapshot of the interpreter as its state. The general migration and compatibility policy
stays open ([OPEN-DECISIONS.md](../OPEN-DECISIONS.md#runtime-hardening-and-evolution)).

**Today's text:**

- [PLAYROOM-UI.md](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation): a kept session whose plan or state is of another
  revision than the Playroom's is not continued; the start page shows "This session cannot continue" and "The Playroom
  has been updated and can no longer resume this session. Choose Start to begin this Tease again."
- [RUNTIME.md](../runtime/FORMATS.md#format-evolution): format revisions are no backward-compatibility commitments.
- [README-FIRST.md](../../README-FIRST.md#project-phase): no format is a compatibility promise; when a better design
  needs it, saves and checkpoints change without migration or transition.

### 6. A left activation no block needs any more

Generated code drops an activation the chain has left as soon as no block may run in it any more: at the release at
which the last timer, queued block or running block that needed it ended. The interpreter kept that root until the
next transfer. From that release until the next transfer, its state held the settled timer and media records and
the live messages only that activation reached, and generated code's state and save do not. Once the last block that
needs a left activation has ended, no script can read it; Debug's Variables view of generated code lists it only while
a block still needs it. The comparison of generated code with
the interpreter accepted exactly this difference until #1695 retired it: it compared the records both held with the
interpreter's taken as if its transfer sweep had just run. `tests/runtime/chain/blocks.test.ts` ("once the last block
that ran in a left activation returned, generated code holds nothing only it reached") checks generated code's side.

**Today's text:**

- [EXECUTION.md](../runtime/EXECUTION.md#files-and-activations): a root that leaves the stack "stays in `retainedScopes`
  while such a block can still run, and is dropped at the next transfer after that".

### 7. An item a `for` loop has passed

At a stop, generated code takes of a `for` loop's source only the items the loop has not bound yet as roots of its
record collection, and writes only those into its save. The interpreter kept the whole source until the loop ended.
While the loop ran, its state held the settled timer and media records and the live messages that only items it
had passed reached, and generated code's state and save do not. No script and no player can see this: the loop binds no
passed item again, so nothing reads them. Debug's value trace is the one reader that can: a trace that begins inside
such a loop, or after a restore there, previews the loop's source as the items the session still holds, from the round
it binds on. The comparison of generated code with the interpreter accepted exactly this difference until #1695 retired
it: it compared the records both held with its loops taken as holding only the items from their positions on.
`tests/runtime/chain/loop-sources.test.ts` ("a message only an item a `for` loop has passed holds, which generated code
drops and today's engine kept, plays as ADR 0027's decision 7 accepts") checks generated code's side.

**Today's text:**

- [INTERACTIONS.md](../runtime/INTERACTIONS.md#message-handles): a message's record stays while a handle reaches it
  through the roots of runtime identities, among them "`for` sources".

### 8. A saved value its written type does not admit

Replaced by [ADR 0028](0028-generated-javascript-execution.md#decision) point 5 (#6034): a restore of generated code
checks a save's envelope, its code identity and a checksum, and checks no value it holds against a written type. A
value outside its place's written type, which a store without a check can leave (#3514, comment 34643), is saved as
held and fails where a typed use, or a store that checks its type, meets it. The type checker's guarantee (#5692)
stands: a value a run stores in a place with a written type fits that type, proved when the script compiles or checked
at the store.

## Alternatives considered

The Owner chose among options set out on 2026-11-14:

1. A failed session: in ordinary play, reduced diagnostics, with the failing frame's values only when Debug already ran.
2. A long-running script: exact instruction accounting as in the interpreter, or a loop and call counter in generated
   code; after stop, keeping the last wait so that Continue retries from it.
3. A Debug step: one instruction, as the interpreter's was, or both units as modes the user chooses.
4. Stepping to the next event: in ordinary play as well as in Debug, or not at all.
5. Sessions kept from before the switch: converting them once.
6. A left activation no block needs any more (2026-11-19, #3448): generated code keeping it until the next transfer as
   the interpreter did, which needs a list of such activations in its save; or the interpreter dropping it at the
   release as well.
7. An item a `for` loop has passed (2026-11-20, #3497): the interpreter dropping the records only such items reach,
   which its snapshot validation refused while the source still held their handles, so its saved sources or its reader
   would change too; or generated code keeping the whole source as the interpreter did.
8. A saved value its type does not admit (2026-11-22, #3514): written types only; written and then inferred types where
   every store is checked (chosen, in two steps); also the fields inside objects and speakers, which needs language
   changes first.
