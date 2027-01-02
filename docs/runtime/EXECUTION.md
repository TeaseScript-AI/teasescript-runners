# Runtime execution

The accepted execution model and runtime ownership, the current runtime, files and activations, the compiler and
execution entry points with runtime sessions, defaults and limits, and the API boundary. The [overview](README.md)
says which runtime document decides each question.

## Accepted model

AST and validated plan are compile-time inputs; execution uses their generated module, with explicit versioned state at [ADR 0028](../decisions/0028-generated-javascript-execution.md)'s stops. At every stop, event sequence numbers, RNG state, scopes, speakers, each waiting function's place and live values, prepared references, and structured failure information are serializable without a suspended JavaScript call stack.

One runtime executes a Tease. A faster form replaces it and never runs beside it as a second one, with a fallback or on
a shared core: a slip in one of the two would give different results (owner, 2026-11-03, #827; no hybrid: 2026-12-08,
#5653).

ADR 0016 accepts the resumable pending-action contract for waits, timers, choices, input, buttons, media completion, and future typed Playroom capabilities.

## Implemented runtime ownership

Shared serializable action and settlement contracts are owned by
`src/runtime/actions/model.ts`. Interaction answer normalization and matching live in
`src/interaction-completion.ts`, whose value imports the Playroom's page may already load;
`actions/interaction.ts` keeps the plain-record guard and the password-hash check. Delay helpers and replay classification remain
action-specific. Canonical completion and time-observation transitions are
implemented in `src/runtime/operations/complete-action.ts` and
`src/runtime/operations/observe-time.ts`, with a small shared operation support
module for validated input capture, result construction, and event-sequence
allocation. Generated code runs on the runtime library (`src/runtime/entries/`) in a session of generated code
(`src/runtime/chain/`). The implemented
`chatPacingGate` reuses this pending-action machinery rather than adding a
second pacing state machine.

## Accepted primitive boundary

ADR 0017 keeps canonical runtime behavior in the engine while moving author-friendly composition into the platform Standard Library when possible.

The engine remains responsible for:

- typed sequenced output and action events;
- foreground and background pending-action identity;
- deterministic time observation and settlement;
- typed completion validation;
- opaque engine-managed references;
- checkpoint, restore, cleanup, and resume equivalence;
- stable speaker/output provenance needed by runtime history;
- validated host/Playroom data and concrete security/resource boundaries.

Candidate Standard Library responsibilities include `say` policy, standard output targets, visible timer presentation,
common input wrappers, validation/retry helpers, and friendly lifecycle APIs. ADR 0018 accepts the first concrete
text/output slice described [below](INTERACTIONS.md#accepted-first-standard-library-runtime-contract); the current compiler/runtime implements that slice through versioned engine state.

## Current runtime

The implementation includes:

- semantic validation and compiled instruction plans;
- explicit runtime state and saves that name their generated module;
- deterministic `xorshift32-v1` state;
- typed sequenced events;
- running to the next stop, and in Debug statement and event stepping (ADR 0028 points 7 and 8);
- explicit loop frames for ranges and loops: a `for` frame holds its source as the loop started and its position; for
  `for key, value` (`valueVariable`), the dict itself, whose entry at the position gives the key and a copy of the
  value in a fresh iteration scope;
- explicit function definitions, parameter prologues, calls, serializable call frames, returns, and recursion;
- labels, `goto`, `call`, and `end` within and across files, under [Files and activations](#files-and-activations): a
  `goto` leaves every function, block, loop, and interrupt frame of its activation, abandons an interrupted action, and
  continues at a label of its file or at another file's entry; a top-level `let` that runs again sets its existing
  variable. Plan validation accepts a label only where the code that follows needs no open
  block, active loop, or temporary from before it;
- explicit endings: the compiler closes each file's root region with an `end`, so a session halts only through `exit`;
  `end` without a calling file fails with `TSR066`, and a play that runs to a closing `end` with `TSR072`, unless a
  `call` waits for a file that runs nothing;
- checkpoint restore inside loops, calls, defaults, and across RNG/event boundaries;
- source-order-preserving temporaries and checkpoint-safe prepared references;
- a constrained development server.

The current internal instruction-plan, runtime-snapshot, and checkpoint format revisions are listed under [Format evolution](FORMATS.md#format-evolution). They are POC formats rather than permanent public wire-format guarantees.

The current runtime implements blocking `wait`/`timer`, asynchronous timers, permanent buttons, compact foreground
interactions, ADR 0018 `say` pacing, and the Stage image and audio/video playback state. Timer lifecycle, interrupts,
and Playroom clock recovery are defined under [Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time); permanent buttons under
[Permanent buttons](TIME-AND-MEDIA.md#permanent-buttons); media under [Stage image and media playback](TIME-AND-MEDIA.md#stage-image-and-media-playback);
script storage under [Script storage](VALUES-AND-STORAGE.md#script-storage).

Runtime state retains persisted scene time, at most one active foreground action, background timers, media, and
permanent buttons, the Stage image, monotonic identities, bounded settlement replay, and explicit
time/completion operations. The Playroom reconstructs presentation from canonical state. Production cross-origin host wiring,
server time integrity, and server persistence remain deferred.

`items += more` appends copies of the elements of `more` in place, as `.addAll(more)` does, on a variable, a property
of an object or a speaker, an element, or a dict value, also when `more` calls a script function or asks; so does
`items = items + more` when both sides are the same stable path
([V30 §13](../specifications/accepted-syntaxes-v30.md#type-tests-and-narrowing)). Since the value read before the call is
stored as it was ([V30 §14](../specifications/accepted-syntaxes-v30.md#variables-in-timer-media-and-button-blocks)), it
copies the whole list when the list may have changed meanwhile: when the call, a block that runs during it, or `more`
itself assigns to the list, into it, or to what holds it, through any name, or changes in place a list, set, or dict
that the same variable holds, or, for a list in a speaker's properties, any list, set, or dict.

## Files and activations

ADR 0022 and V30 §29 define transfers between files. Each entry into a file is an activation with its own top-level
variables in a root scope; the root names its file (`file`) and where the activation started (`entry`: the file's
entry, which a `goto` to a label keeps), and every other scope has `file: null` and `entry: null`. The base
activation's root is `frames[0]`.

- `call` pushes a file call frame (`kind: "file"`) onto the one ordered call stack, with the caller's temporaries, its
  scope and loop depths, and the position after the `call`; the called activation's root is the scope at its
  `scopeBaseDepth`. `end` ends the innermost activation, also from one of its functions or blocks, and returns there.
  Without a file call, `end` fails with `TSR066`. The `end` that closes a root goes back only where a file call waits
  and the file runs nothing (`runsNothing`); else it fails with `TSR072` (V30 §30). Its span goes from the place where
  the file's own ending belongs, below its last code or label, to the end of the file; the failure stands at its start.
- A `goto` or `call` naming a file replaces or adds an activation with a fresh root at the file's entry; a `goto` to a
  label keeps the activation it runs in. A `call` whose destination is the innermost activation's file fails with
  `TSR069`. A glob destination (`{ pick: [...] }`) draws one of its files from the session random generator each time
  it runs. A goto leaves the functions, blocks, loops, and temporaries above its activation's root; when that activation
  is lower on the stack, the file calls above it go too.
- A destination that is not there yet (`{ missing: { what, name } }`) stops the play at the `goto` or `call` with
  `TSR073`, before anything is left or entered (V30 §29).
- A computed destination (`{ value }`) evaluates to a script reference (`{ kind: "script", path, lastingId? }`) each time
  it runs, and is resolved against the plan's files by its lasting ID, or by its path where it has none
  ([script storage](VALUES-AND-STORAGE.md#script-storage)). A value that is not a reference fails with `TSR058`; a missing
  file, or a `goto` to a file whose root region holds nothing after its entry but its closing `end`, fails with
  `TSR073`.
- Reading or assigning a top-level variable of the file whose `let` has not run in the activation fails with `TSR070`.
- A function runs in its caller's activation; an expiry, cue, finish or button block runs in the activation of the code
  that started its timer, played its media or showed its button, which the session keeps beside its state with the
  block's creator, not in the timer's, media's or button's record ([the frame chain](../../src/runtime/chain/README.md),
  "Timers"). An activation the chain left stays while such a block may still run there, and is dropped once none can
  (ADR 0027, decision 6). A `goto` to a label from such a block continues its activation: where the chain left that
  activation, it comes back in place of the innermost root; a `goto` to a file installs a fresh activation of the
  destination. The root stays whole: while a
  block of a persistent timer or button, or of media, that a file started can still run, a `goto` to another file keeps
  all of that file's top-level variables, also those no block uses. Trimming them would need a reachability analysis,
  deferred in #512.
- A transfer that leaves an activation removes its non-persistent timers, as [Timers and scene
  time](TIME-AND-MEDIA.md#timers-and-scene-time) describes; `exit` also clears activations and retained roots.

### Shared block variables

Timer, media, and button blocks share the variables of the code that creates them
([§14](../specifications/accepted-syntaxes-v30.md#variables-in-timer-media-and-button-blocks),
[ADR 0024](../decisions/0024-shared-block-variables.md)). The compiler lists, on `startTimer`, `showPermanentButton`, and
`playMedia`, the names of the function, loop, and block variables that the resource's blocks, or blocks they create,
use from the creating code (`captures`, in order of first use; for media the union over its blocks). Creating the
resource takes, for each name, the record of the scope that binds it, after its operands and before anything is
published: a variable a block shares is a field of its scope's record, one record per opening of that scope, shared
by identity. The resource's creator keeps one record per name of `captures`, and each block of it runs with them; the
timer, media, or button record holds none. A block looks a name up in its own scopes, then in its `captures`, then in
its activation root and the globals. Each block is a handler region of its own: plan validation refuses a function
that more than one timer, media, or button block uses, also within one statement.

A record no frame holds open keeps only the fields a creator still names, from the end of each operation on, and goes
once nothing names it ([the frame chain](../../src/runtime/chain/README.md), "Shared variables"). `exit` clears
everything.

A prepared reference is used where its path leads ([V30 §5](../specifications/accepted-syntaxes-v30.md#a-path-is-resolved-once-and-used-where-it-leads)):
it holds the variable its path starts at, or the last speaker the path reached while it was resolved, and the evaluated
steps, and a detached one the copy of its root; nothing that runs before its use changes it, so a checkpoint between
the two holds just that. A `+=` current value is kept as it was read: generated code copies it where a change may
reach it before the join (`src/compiler/javascript/README.md`).

## Compiler and execution entry points

### Normal source route

`compileProject(files, options)` is the normal source compilation route for a package of `.tease` files, and
`compileSource(source, options)` compiles one source as the `main.tease` of a one-file project. The file list must name
`main.tease` once and give every file a unique package-root path that separates folders with `/` and names a `.tease`
file; other paths are `TSC009` diagnostics. For each file, the compiler:

1. parses source text into a `Program`, which also refuses number and duration literals that are not finite;
2. runs semantic validation when parsing produced no errors, with the globals, global functions, and speakers of every
   parsed file;
3. includes the core runtime built-ins plus configured global and builtin names in validation;
4. checks types once no file has an error, for all files together;
5. lowers the program only when no error diagnostics remain in any file;
6. completely validates and deeply freezes an instruction plan before returning it.

Each file has its own top-level names and functions; globals, global functions, and speakers belong to the whole
project (see [Globals, global functions, and speakers](VALUES-AND-STORAGE.md#globals-global-functions-and-speakers)). The plan holds all files: `main.tease` first, then the others by
path, each a block of its root region followed by its functions and handlers, and a session starts at the top of
`main.tease`. The result separates parser and semantic diagnostics per file, gives every project diagnostic the path of
its file, and returns `plan: null` when compilation fails. Plan data from elsewhere is subject to the complete
`validateInstructionPlan(...)` boundary, which accepts only the fields that the current plan version defines for each
plan object and rejects any other field as malformed `TSC002` data. The plan schema evolves through a new plan version
rather than through silently accepted fields.

Recognized native JavaScript stack exhaustion during parsing or compilation returns error diagnostic `TSC007` across
the complete source rather than escaping from `compileSource(...)`. This contains a host failure without defining a
TeaseScript source-depth limit; unrelated native exceptions propagate unchanged. Current evidence and remaining
host-dependent recursive paths are recorded in [`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md).

`compileSource(...)` rejects numeric literals such as `1e999` and `-1e999` with error diagnostic `TSC001`. It does not return an instruction plan for those inputs. Large finite values such as `1e308` remain valid. The normal compilation route therefore cannot return a plan containing literal `Infinity`, `-Infinity`, or `NaN`, and instruction-plan validation independently rejects any non-finite number in plan data.

The parser reports `TSC001` where it reads the literal, so the lower-level `parse(...)` gives it too. Its program still
holds the raw JavaScript number, so callers must not treat parsing alone as successful compilation.

### String interpolation

Both single-line and block strings use normal TeaseScript expression parsing for interpolation and support recursively
nested strings and interpolation expressions. The lexer preserves exact source spans and keeps escaped quotes and
escaped `${` as literal string text. Block physical LF and CRLF endings normalize to `\n`; the accepted syntax
specification defines dedent.

Unterminated nested content remains structured: `TSL003` reports an unterminated single-line string, `TSL004` reports
an unterminated block string, and `TSL005` reports an unterminated interpolation. A quote at a valid expression-start
position begins a nested string. In a single-line string, so does a quote inside a bracket, parenthesis, or brace that
the interpolation opened when two more quotes follow on its line, such as the label of a command in a list or the text
of a `say` in a block. Any other quote remains the outer string's recovery boundary. A script that does not compile, and
whose errors may come from a quote, is read once more with each single-line string without its closing quote
[ended at its line](../DIAGNOSTICS.md#lexer-tsl).

### Canonical source-to-runtime route

Ordinary TeaseScript source is compiled through `compileSource(...)` into a validated instruction plan, then executed with fresh or restored explicit serializable runtime state. AST data and lowering remain compiler and authoring-tool internals, not product execution APIs.

`src/playback.ts` is the playback entry: what a play reads of its script, its snapshots, checkpoints and
source view, without loading a compiler, parser, lexer or language-tooling module, or reading a plan;
`src/generated-route.ts` loads a generated build and runs it ([Runtime sessions](#runtime-sessions)). `src/index.ts`, the
authoring entry, adds compilation and language tooling. For a tool that keeps a plan, `loadInstructionPlan(text)`
(`src/plan/load.ts`) loads it from JSON text that the engine parses itself: it returns the plan,
the complete `validateInstructionPlan(JSON.parse(text))` result of data that is not one, or `unreadable` for input that is
not JSON text. Only the plan object that a compilation returned can be passed to `generateJavaScript`.

### Low-level runtime route

The compiler internally lowers semantically valid parser-owned AST data after `compileSource(...)` validation. This
internal lowering does not replace semantic validation or expose a supported caller-constructed AST compilation route.

Callers may validate a plan with `validateInstructionPlan(...)`, which gives invalid data as its result. Executing
exactly one
instruction is no operation; running goes to the next stop, without an instruction budget, and stepping to the next
event exists in Debug only (ADR 0028 points 7 and 8).

Normal main-path execution stops at `waiting`; validated operations submit time observations and typed completions.
An eligible queued timer handler may preempt a pending foreground action other than a storage write at runtime entry
under [Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time).

### Runtime sessions

A plan runs as the module generated from it ([ADR 0028](../decisions/0028-generated-javascript-execution.md)) in a
session of generated code (`src/runtime/chain/session.ts`), which keeps the module and canonical state private
([ADR 0025](../decisions/0025-engine-owned-runtime-sessions.md)), so that an ordinary step does work in proportion to
its input and output rather than to the unchanged state. `generateJavaScript(plan)` (`src/compiler/javascript/`) gives
the module and its table, which holds every fact of the plan a play reads, and `loadBuild(table, program)` loads
them as a build before the module's program runs. It takes no plan: it checks the table's form by the list its
description names, and that it is this runtime's, and trusts the program it is given (#5524).
`createFreshGeneratedSession` starts a session of the build and `restoreGeneratedSession` restores one from a save of
generated code, whose envelope, code identity and checksum its reader checks ([Formats](FORMATS.md#save-of-generated-code)).
Its operations, results, failures, forks and saves are in
[the frame chain's README](../../src/runtime/chain/README.md).

### Playing on without playback

`playOn(session, host, { capturedMedia }?)` (`src/runtime/chain/session.ts`) plays a session on through its waits in one
operation (#7751). It is for a host that shows nothing and plays no sound, an autoplayer: it gives no events, and
since nothing can stall there, it works out itself how far each sound has come. A host with playback uses `run` and the
single operations and [reports measured progress](TIME-AND-MEDIA.md#stage-image-and-media-playback). The
Playroom does not import it.

- **The loop.** The session runs to its next stop and `host(point)` gives a move, which is done, and so on until the host
  gives `null`. The session then stands as after `run` and the single operation for each move, its save the same.
  The host is asked at every stop, also at one it cannot answer, and also once the script ended. A host that keeps
  letting time pass where nothing comes due keeps the call going for ever.
- **The moves.** `observe` lets time pass until `nowMs`: `observeTime`, with every loaded media that runs reported as
  playing on at its normal speed from its last sample, at most to its end. `load` is `reportMediaLoad`. `complete` is
  `completeAction`, with `capturedMedia` as its admission.
- **The point** is detached like all a session gives ([ADR 0025](../decisions/0025-engine-owned-runtime-sessions.md))
  and holds what a move is chosen by: the session view's `status`, `failure`, `currentSessionTimeMs`,
  `foregroundAction` and `forcedRandomChoices`; `timedWork`, the view's `runtimeTimedWork`; `buttons`, the session's
  `permanentButtonProjection`; and `sounds`, the media that play or are paused. No work is ever left to run at a stop:
  the session waits or has ended.
- **A sound's end**, `endsAtMs`, is an offer for the next move from this stop, worked out anew at each: the first whole
  millisecond, from the observed time on, at which an observation covers all that is left to play if the playback goes
  on unchanged. The sound settles once scene time reaches it: a storage write with a block queued behind it holds scene
  time until the host answers it, and repeating the same observation does not settle the sound. The offer is `null` for
  media that is paused, not loaded or repeats for ever, in a failed session, and where the session's largest time comes
  first.
- **A storage write** in a session with persistent storage is a stop like any other: `playOn` stores and acknowledges
  nothing by itself, time that passes does not end it, and the script goes on once the host completes it as `stored` or
  `failed`, in this call or, where the host ends the call there, by `completeAction` or a later one. A file store and a
  lock are the same.
- **A refused move** changes nothing and ends the call: `refusal` is the outcome the single operation gives, and the
  session plays on in a next call. `refusal` is `null` where the host ended the call.
- **A host that throws** ends the session, as anything thrown in an operation does. An operation of the session called
  inside the host throws, and so does the host unless it catches it.
- **What it takes.** A `TypeError` that changes nothing refuses a session of a debug build, which could stop at a
  statement, an event hold or an author's draw, and one whose random control has `mayPause`. Any other control answers
  its draws at once, and the result lists the choices of the whole call in `randomChoices`. A session already paused at
  a draw asks no host and gives `randomDrawPending` as its `refusal`.
- **Memory.** Records nothing can reach any more are dropped when the call ends, not at each stop, so a call that plays
  very long keeps them until then: about 0.1 MiB after 400 waits, 2.6 MiB after 3,200, with ten records a wait.

## Runtime defaults and limits

Current runtime policy still includes separately governed call-depth, interaction, and instruction-work behavior.
Exact numeric implementation values, evidence status, and change routes live in
[`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md). This document keeps the behavior and safety semantics without promoting
provisional values or product defaults into supported runtime-capacity claims. Generic capture/traversal depth or work
and detailed-validation work are not TeaseScript acceptance limits merely because runtime validation or stable capture
observes those dimensions.

The RNG algorithm remains `xorshift32-v1` with default seed `0x6d2b79f5`; those deterministic identity
choices are unrelated to resource capacity.

A script that does not stop is ended from outside: there is no instruction budget and no `TSR037`, and every host
that executes a module must be able to end a run without the Tease's cooperation (ADR 0028 point 8). Fresh snapshot creation validates the
serializable globals, script storage, call-depth limit, and RNG seed before returning state.

Live externally supplied instruction plans, globals, script storage, and serializable runtime values
are captured into stable plain-data graphs before detailed validation, freezing, state construction, execution, event
emission, or RNG consumption. Capture rejects accessors, failed traps, cycles, unsupported prototypes, non-finite
values, and non-canonical arrays without imposing a generic graph-work or nesting ceiling. Compiler-owned plans are
validated directly. An exact immutable plan graph is validated once: compiler output and plans returned from capture keep
process-local evidence of it across calls. A caller-owned plan without that evidence is captured and validated at every
entry that takes one; a play takes none. A session of generated code
checks a save's envelope, code identity and checksum at restore; its operations run on private canonical state without
whole-state validation, while host requests, observations, values, and capability results keep their complete
capture and validation ([Runtime sessions](#runtime-sessions)). Plan
JSON text that the engine parses itself (`loadInstructionPlan`) is not copied: its arrays get capture's prototype and it
is
frozen before complete structural validation, so it is decided as capture of the parsed data would be, and data holding a
number that is not finite goes to capture for its error. A generic capture depth/work or detailed-validation counter
alone does not
make otherwise structurally valid data malformed. Malformed or inconsistent plan data gives an invalid result (`TSC002`),
and snapshot data `TSR101` or `TSK002`. The compact user-function call representation and its
format consequences are described under [Format evolution](FORMATS.md#format-evolution).

Serializable-set validation and rebuilding use linear native membership tracking while retaining the insertion-ordered `items` array as the canonical serialized representation. Scalar equality and duplicate handling are unchanged.

A session halts only through `exit`: a halted snapshot is accepted only immediately after an `exit` instruction. Halted snapshots must also retain no active call frames, loop frames, temporaries, nested scopes, contextual speaker, or failure state. These checks establish that the serialized state is a possible current runtime state; they do not authenticate its execution history.

Persisted runtime counters, identities, instruction positions, collection-iteration positions, depths, temporary IDs, warning-deduplication IDs, speaker references, and source-span positions must be JavaScript safe integers in their existing non-negative or positive ranges. Ordinary finite script numbers retain their existing semantics. The allocator counters `nextEventSequence`, `nextScopeId`, `nextSpeakerId`, and `nextCallFrameId` may hold `Number.MAX_SAFE_INTEGER` as stored state, but an operation that would increment such a value is rejected with `RuntimeDataError` `TSR101` before an event sequence or runtime identity is reused.

The accepted `nextActionId` follows the same no-reuse and pre-increment failure rule. `lastSettlement` is bounded to
one record. `currentSessionTimeMs` is finite, non-negative, persisted, and subject to its accepted representation and
deadline-arithmetic domains.

## API stability boundary

The exported TypeScript source frontend, source compiler, low-level runtime, snapshot, checkpoint, and RNG functions are current POC surfaces used by the repository and tests. Their presence in `src/index.ts` does not by itself establish a permanent third-party API or wire-format compatibility promise. Long-term package API stability and migration policy remain open.

## Remaining runtime work

- preserve the implemented timer, interaction, and pacing contracts while extending later runtime capabilities
  through explicit versioned schema changes;
- define advanced timeout and detailed-result contracts without unnecessary independent state machines;
- define broader text-output targets and involved-speaker/conversation provenance before multi-context LLM work;
- stable package/plan identity and migration policy;
- Standard Library imports, generated declarations/editor metadata transport, versioning, and capability access;
- iframe host commands and response correlation;
- persistent media collections, their cleanup and persistence (camera and microphone ownership is in
  [`SECURITY.md`](../SECURITY.md));
- time-integrity diagnostics and future server-authoritative scheduling;
- server checkpoint persistence and conflict resolution;
- performance profiling and safe optimization of snapshot cloning/liveness metadata.
