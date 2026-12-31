# ADR 0028: A Tease runs as JavaScript generated from its plan

**Status:** Accepted
**Decision source:** Owner, 2026-11-14, for the route ("That JavaScript route, I think that is good"), and 2026-11-20
for this text; point 10 and what follows from it, owner, 2026-11-21 and 2026-11-22 (#1695); point 10's amendment, owner,
2026-11-22, and the runtime coordinator's choice (#3027); point 1's amendments, owner, 2026-11-24 (#4082) and
2026-12-29 (#6047); point 5's check of a save, owner, 2026-12-08 (#5653); the Owner's choices on the route are
[ADR 0027](0027-generated-javascript-runtime-choices.md)

## Context

The runtime executes the compiled instruction plan one instruction at a time. ADR 0015 chose that so that a session is
explicit data at every instruction and never depends on suspended JavaScript. It is correct and slow. On the Pixel 4a
the measured computer move after three hits in a converted Battleship Tease took 64.9 s in the interpreter and 7.19 s in
the application these Teases come from. A study compiled the plan further, to JavaScript: the same move took 483 ms, or
494 ms in the form this ADR proposes, in a fresh page, not counting fetching and loading. All 183 converted Teases that
today's compiler accepts matched the interpreter in events, status, faults, foreground action and random state, in one
prescribed play per Tease of at most 200 answers or time advances; some plays stopped at a media or photo request.
Equality of the complete state, whole sessions and the entire accepted language were not shown.

## Decision

1. **A compiled package is supplied as a generated module.** The compiler produces the validated instruction plan as
   today. A further compiler stage, the generator, turns that plan into one JavaScript module with its table of places.
   The generator's only input besides the form asked for (point 7) is the plan a compilation produced, with the
   statement positions that same compilation recorded for it; only the debug form reads those positions (amended,
   #4082; owner, 2026-11-24). The same plan, with those positions, form and generator version give the same module, byte
   for byte.
   A plan not compiled in the same process has no positions, and so no debug form. The plan's format, every plan hash
   and the release form are unchanged by the positions, and they move no generator version. AST nodes and the plan are
   compile-time data.

   **The table holds every fact a play needs, so that play reads no plan** (amended, #6047; owner, 2026-12-29). Built
   but for the two files, the manifest and the names: #6047.
   - The table's form is checked when it loads, by the list of checks its description names (the coordinator's wording
     under #6047, 2026-12-30). A damaged table that the list misses is a defect with its own issue.
   - Before publication the generator reads each table with the play reader and checks its facts against the plan and the
     numbers assigned during generation. If the reader refuses the table or a comparison fails, the compiler reports its
     own error and stops (the coordinators' decision under #6047, 2026-12-30).
   - It is a JSON table of its own beside the module: two separate files.
   - What is needed before the start stands in one small manifest, which can be extended later. `published.json` goes.
   - Each file has a name a person can read, with a short hash.
   - Debug runs on a table and a module of its own, of the same kind as a release's, with the source in a separate
     file, so that the plan leaves the browser and the runtime entirely (owner, 2026-12-29). The files are not built
     yet: #6047.
   - The Worker loads the module as it did: its text is fetched and imported from a `blob:` address, and the frame's
     content policy stays (the coordinator's decision under #6047, 2026-12-30). Before the import its SHA-256 is checked
     against the one the publication pins (owner, 2026-12-29); that check comes with the manifest.

2. **The runtime executes the generated module, not the plan.** The module calls the runtime's library for values,
   operations, draws, time and actions. A module holds constants only: it has no mutable state of its own, so two
   sessions of one module share nothing but the module.
3. **Between two stops the module is ordinary JavaScript:** functions, calls, locals and the JavaScript call stack,
   within the call-depth policy of point 6. This is the change from ADR 0015, which required explicit state at every
   instruction.
4. **At every stop the whole session is explicit data, and nothing else survives it.** The stops are: a pending action,
   a settlement before its continuation, the return of every host operation, a statement stop or an event stop in Debug,
   and an individually paused random draw. At each of them the session is explicit, versioned, JSON-safe state: the
   globals, the random source, time, the event sequence, pending actions, blocks and the variables they share (with
   their scope identities and lifetimes, ADR 0024), and for each function that is waiting its identity in the module,
   its place to continue and the values live there. Each stop supports export, restore and fork. No suspended function,
   generator, promise, closure or callback holds session state across a stop. An explicit save request, a configured
   checkpoint interval or a page lifecycle event asks for a save at the next stop; it does not make a stop inside a
   computation. If execution ends before that stop is reached, no newer save exists.
5. **One save format, naming its code.** A save holds the state of point 4 and the identities of the module it belongs
   to and of the runtime and library versions that module needs. The module's identity is one its release and debug
   forms share (point 7); how it is formed is a decision about compiled builds. Wherever a save enters, the save in a
   session file handed in through Import included, it is checked by its envelope, its code identity and a SHA-256
   checksum, and anything else is refused whole: a save edited by hand is not supported. It is a checksum, not a
   signature, so no key is kept. Live host validation stays intact. Restore refuses with a structured error when a save
   fails these checks or the code is unavailable, incompatible or not the one named (owner, 2026-12-08, #5653). A save
   contains neither the plan nor the module. Both forms of a published module are immutable under its identity.

6. **Observable behaviour stays as specified, except what this ADR changes:** where a session can stop, what a save
   depends on, stepping, and what happens to a script that does not stop. Source evaluation order, copy semantics, event
   order, the random sequence, time semantics (ADR 0026) and structured faults with their source spans stay; what a
   failed session keeps is [ADR 0027](0027-generated-javascript-runtime-choices.md#1-a-failed-session) decision 1.
   Numeric functions stay the runtime's own deterministic implementations, never the JavaScript engine's. The limits on
   regular expressions and collections stay. The call-depth policy stays as recorded in `docs/RESOURCE-LIMITS.md` and
   `docs/RUNTIME.md`: its default, its configured domain, the limit saved with the session, the failure `TSR047` and the
   one extra frame an interrupt may take. Generated calls must keep that policy; a count alone does not prevent a
   JavaScript engine's own stack from running out earlier, so the generator's design must show how the policy is met in
   every supported engine. The registry's provisional values do not become a promise of capacity across engines, and
   incidental host exhaustion keeps ADR 0019's treatment. A comparison command checked generated modules against the
   interpreter, per package and per play, until that comparison's callers stated or froze what each play gives (#1695,
   December 2026); since then ordinary regression tests do.
7. **Statement stepping replaces instruction stepping, and nothing else of Debug.** The same generator emits a debug
   form of a module, whose steps are those of [ADR 0027](0027-generated-javascript-runtime-choices.md#3-a-debug-step)
   decision 3, and in which an individual random draw inside an expression can be paused. Control of random outcomes,
   the record of where a value came from, inspection, rewind, export and replay remain. A session running the release
   form can enter the debug form at a stop both have, with unchanged state and the same code and version identities.
   The two forms must agree at every stop they share, and that is tested. "Execute exactly one instruction" is no longer
   an operation. Stepping to the next event exists in Debug only
   ([ADR 0027](0027-generated-javascript-runtime-choices.md#4-stepping-to-the-next-event) decision 4).
8. **A script that does not stop is ended from outside.** The instruction budget and its failure `TSR037` are removed;
   a long but finite computation that the budget would have failed now finishes. Every host that executes a module must
   be able to end a run without the Tease's cooperation; the sandbox design supplies the mechanism. In the browser the
   Playroom offers to stop or wait, and after stop the session is discarded, not kept
   ([ADR 0027](0027-generated-javascript-runtime-choices.md#2-a-long-running-script) decision 2). This ADR does not
   defer ADR 0008: a host that runs events on a server needs its own way to end a run.
9. **Offline replay keeps its trust boundary.** Rewind points, exports and replay anchors keep the exact module, runtime
   and library identities. An offline tool replays with code it trusts and holds itself, pinned to those identities; an
   identity in an export never authorises executing code the export carries, or importing or fetching what it names. A
   missing or incompatible artefact is an explicit refusal. Recorded host inputs, random choices, storage views and the
   comparison of the final state remain.
10. **Play runs the generated module; the interpreter leaves after it.** From the switch of play (#1695) a package's
    ordinary address plays its generated module; a package the generator does not build is not played, and the
    Playroom's existing "This package cannot be opened" refuses it before Start. A session of generated code has no
    Debug until Debug runs on generated code; the Playroom offers no way into it. (Amended, #3027; owner, 2026-11-22,
    who left the room's opening in steps and its entry to the runtime coordinator, and that coordinator's choice, both
    in comment 32830 on #3027: the default build's Playroom offers Debug on generated code as an inspection room, and
    each later step of #3027 adds its tool as it lands; what it offers today is
    [DEBUGGER.md](../DEBUGGER.md#playroom-debug)'s.) The interpreter may
    be removed before Debug and the rest are rebuilt on generated code, and kept as a reference outside the working
    code, such as a git
    tag. Until it was removed it played no page (owner, 2026-11-21 and 2026-11-22); it was removed in December 2026
    (#1695), and the tag `v1-engine-reference-at-switch` keeps it.
    Sessions kept from before the switch are refused
    ([ADR 0027](0027-generated-javascript-runtime-choices.md#5-sessions-kept-from-before-the-switch) decision 5).

## What this does not decide

Where a Tease's code may run and what it may reach (the sandbox decision); how a module is published, stored, fetched,
kept and retired, how long a published module is kept, and what happens when a save names code that is gone (the
publication design; see "Published compiled delivery" in
[OPEN-DECISIONS.md](../OPEN-DECISIONS.md#runtime-hardening-and-evolution)); what the editor's Run and offline use do
(their own designs); the save format's fields (its own design, with a worked example); how an action is called with
values (its own design); the mechanism by which a save asked for on an interval or at a page lifecycle event is taken at
the next stop (the session core's design).

## Consequences

- **Gained:** the measured speed, and a runtime without the interpreter's instruction execution and its bookkeeping.
- **Paid:** the generator is a second compiler stage that must be kept exactly right, with a comparison against the
  interpreter as its gate until its tests stated or froze what each play gives (#1695), and those tests since. In the
  one case measured, a function that can wait ran about twice as slow
  in its busiest loop as one that cannot. Two forms of each module must agree. A save alone no longer restores a
  session: the exact module and compatible runtime and library versions must exist.

## Amendments

The removal of the interpreter (point 10) makes these amendments; until then the accepted texts that describe the
interpreter described the routes it still ran, and ordinary play followed this ADR.
[ADR 0027](0027-generated-javascript-runtime-choices.md) names the places its own decisions amend.

**Point 7, 2026-12-21 (#7745).** The same generator also emits a counted form for a test host, added for the
autoplayer: the release program telling a host object which instruction and which way of a condition ran. It holds no
state of its own (point 2), and the host ends a run that does not stop (point 8). The release and the debug form are
unchanged.

**`CURRENT-DESIGN.md`, "Deterministic execution boundary", first two paragraphs.** Today:

> TeaseScript source is parsed and validated before being compiled into an explicit versioned JSON-safe instruction
> plan. Runtime execution uses validated explicit state: scopes, loop and call frames, temporaries, deterministic RNG,
> sequenced events, pending actions, time observations, settlements, and resumable continuations. AST nodes remain
> compile-time data; the parser does not execute runtime behavior.
>
> Execution must not depend on suspended JavaScript functions, generators, closures, promises, callbacks, an implicit
> JavaScript call stack, or module-global mutable state. Runtime output is typed data/events rather than direct HTML.
> Behavior that survives a wait, input, timer, save, page lifecycle boundary, or restore must be represented by the
> runtime as serializable state or a serializable plan.

Proposed:

> TeaseScript source is parsed and validated before being compiled into an explicit versioned JSON-safe instruction
> plan, and the plan is compiled into a JavaScript module (ADR 0028). The runtime executes that module. AST nodes and
> the plan remain compile-time data; the parser does not execute runtime behavior.
>
> Between two stops the module runs as ordinary JavaScript. At every stop of ADR 0028 (a pending action, a settlement
> before its continuation, a host operation's return, a Debug statement or event stop, a paused random draw) execution
> must not depend on suspended JavaScript functions, generators, closures, promises, callbacks, or a JavaScript call
> stack, and it never depends on module-global mutable state. Behavior that survives a wait, input, timer, save, page
> lifecycle boundary, or restore must be represented by the runtime as validated serializable state: globals, each
> waiting function's place and live values, deterministic RNG, sequenced events, pending actions, time observations and
> settlements. Runtime output is typed data/events rather than direct HTML.

The third paragraph ("JSON-safe at every instruction boundary does not mean …") becomes "JSON-safe at every stop …";
its sentence on engine-owned sessions reads "keeps the module and canonical state private". The fourth paragraph
stands.

**ADR 0015.** "The deterministic runtime executes a compiled instruction plan and never executes AST nodes directly"
becomes "executes a JavaScript module generated from the compiled instruction plan". The plan's own rules stand: they
describe the generator's input. In "Runtime state", "the next instruction position" and "lexical environment and scope
frames" become "for each waiting function, its identity, its place to continue and its live values", and "Execution
may not depend on a suspended JavaScript call stack, an unserializable generator, closures, or implicit module-global
mutable state" gains "at a stop of ADR 0028" for the first three and keeps the last without exception. "Checkpoints":
the self-contained bundle of plan and snapshot becomes state naming its module and versions. "Execution levels": level
1 goes; level 2 stands, in Debug only
([ADR 0027](0027-generated-javascript-runtime-choices.md#4-stepping-to-the-next-event) decision 4); "Full execution has
a configurable instruction budget; exhausting it produces a structured runtime error instead of hanging" is replaced by
point 8.

**ADR 0025.** Point 1: "keeps the validated immutable plan and the canonical snapshot" becomes "keeps the checked module
and the canonical state". Decision 3's binding of tags to the plan, decision 6's fork sharing the plan ("`fork()` copies
the state through a trusted internal copy and shares the immutable plan"), and decisions 7 ("The snapshot-taking API is
unchanged") and 8 ("plans, snapshots, events, and checkpoints are unchanged"), become: "The snapshot-taking API adopts
the module, state and checkpoint contract of ADR 0028 and loses instruction stepping; supplied snapshots remain external
data. Forks share the immutable module and copy state. Trusted and tagged copies bind to the same module and compatible
runtime and library versions. Both APIs remain equivalent from the same module, state and inputs." Ownership, decision
4's detached results, failure rules and the approved validation exceptions stand.

Ended by the interpreter's removal (#5518): the tagged export left with the interpreter, and a session of generated code
checks every save it restores.

**ADR 0012.** "ADR 0015 checkpoints remain self-contained for engine state" becomes "Engine checkpoints contain
canonical state and name required code; Standard UI remains reconstructible when that code is available." The custom-UI
recovery frontier stands.

**ADR 0016.** "A blocking instruction performs these steps atomically at one instruction boundary:" becomes "An
action-creation transition performs these steps atomically:"; "A subsequent `executeInstruction(...)`,
`stepToEvent(...)`, or `run(...)` call executes the continuation or queued handler" becomes "A subsequent runtime entry
executes the continuation or queued handler; completion remains separately inspectable"; instruction addresses become
validated places in the module. The ordered steps, ownership, destinations and the separation of settlement from
continuation stand, as does ADR 0018's rule that paced output is atomic with its gate.

**ADR 0017, "Resumability boundary".** "Ordinary TypeScript library code may run synchronously between engine
instruction boundaries" ends "between the stops of ADR 0028". Its restriction on a waiting workflow's resume state
stands.

**ADR 0018, "Deterministic lowering and binding".** "an existing session continues with its original immutable
compiled plan", "the current self-contained POC checkpoint retains its exact plan and snapshot" and "restore rejects a
missing, malformed, incompatible, or non-matching plan through the existing structured plan/checkpoint boundary"
become: "An existing session continues with its original immutable module and required runtime and library versions. A
checkpoint holds state and those identities; restore gives a structured refusal for unavailable, incompatible or
mismatched code or malformed state." Captured settings and summary decision 7 ("Restore never resolves against an
implicit latest library.") stand.

**ADR 0019, "Relationship to accepted ADRs".** "ADR 0015 remains authoritative for versioned JSON-safe plans, explicit
runtime state, checkpoints, deterministic stepping, and configurable instruction-budget failure" keeps its first three
items, with explicit state "at the stops of ADR 0028", and replaces the last two with "the stepping and
external-cancellation policy of ADR 0028". Its governance rules stand.

**`docs/RUNTIME.md`.** In "Accepted model", "the runtime to execute a validated, versioned, JSON-safe instruction plan
using explicit versioned state" becomes "AST and validated plan are compile-time inputs; execution uses their generated
module, with explicit versioned state at ADR 0028's stops." In "Low-level runtime route", the list of its three entry
points is replaced: executing exactly one instruction goes, with Debug's statement step in its place (point 7);
stepping to the next event remains, in Debug only
([ADR 0027](0027-generated-javascript-runtime-choices.md#4-stepping-to-the-next-event) decision 4); running until the
next stop remains, without an instruction budget (point 8). In "Runtime defaults and limits", the
`TSR037` sentence is replaced by point 8. The first paragraph of "Checkpoint boundary" is replaced whole, including its
sentence "A production runner may execute many instructions in memory until an event, wait, input, timer, explicit save
point, page lifecycle boundary, or configured checkpoint interval": "Runtime state is serializable at every stop of ADR
0028; ordinary execution need not serialize or persist at every stop. An explicit save request, configured checkpoint
interval or page lifecycle event requests a save at the next supported stop; it does not create a stop inside ongoing
computation. If execution ends before reaching that stop, no newer save is available." And "A checkpoint is currently
a self-contained plan-and-snapshot bundle" becomes "A checkpoint holds state and names its required module, runtime and
library versions." The paused-draw contract of "Controlled randomness" ("reads, exports, and `fork` stay available"),
the value record of "Debug trace" and the replay paragraph of "Checkpoint boundary" ("Without host builtins or a random
source, …") are preserved by points 4, 7 and 9 and are reworded only where they name instruction units or the plan.

**`docs/DEBUGGER.md`,** "Random draws" (individual draw stops inside expressions), "Rewind" and "Debug export" (rewind,
export, exact replay with the recorded build): preserved by points 7 and 9; reworded only where they name instructions
or the plan.

**`docs/SECURITY.md`, "Playroom isolation and external data":** the offline tool "never evaluates, imports, or fetches
anything the file names" stands unchanged; point 9 restates it for module identities.

**`docs/RESOURCE-LIMITS.md`,** entries `runtime.instruction-quantum` and `runtime.instruction-budget-default`:
superseded by the cancellation policy of point 8.

**Rewritten at the removal as implementation description, not as decisions:** `docs/ARCHITECTURE.md` "Implemented
deterministic vertical slice", "Performance boundary" and "Implemented source-layout seams" (pipeline and dispatcher);
`docs/RUNTIME.md` "Playroom and playground execution adapters", "Current runtime", "Canonical source-to-runtime route",
"Low-level runtime route" and "Runtime sessions" (API and representation); `docs/SECURITY.md` "Playroom isolation and
external data" (tags and indexes); `docs/DEBUGGER.md` the source debug
sidecar in "Random draws", the checkpoint points of "Rewind" and the file layout of "Debug export" (sidecar and export
layout); `docs/RESOURCE-LIMITS.md` the runtime frames of "Compiler stack-exhaustion containment", the entries
`runtime.call-depth-ceiling`, `runtime.collection-length` and `runtime.range-list-length`, and "Local playground
tooling bounds" (frames and the old budget's rationales). In these places only descriptions of representation and
rationales that depend on the budget are rewritten; the call-depth and collection policies that point 6 keeps are
preserved. Historical entries stay as they are.

**`AGENTS.md` is not changed.** Point 10 is the way to one engine, one state model and one save/checkpoint format:
from the switch a package's ordinary address plays generated code, and the interpreter stayed in the tree until its
removal and played no page. "Preserve deterministic source evaluation order and explicit JSON-safe pause/resume state" holds at every stop
of point 4.
