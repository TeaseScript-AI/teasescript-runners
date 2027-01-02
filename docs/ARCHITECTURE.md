# Architecture

## Accepted boundaries

- Laravel itself, in its official version for [Rust](https://laravel.com/rust) or for [Go](https://laravel.com/go) and
  never in PHP, is the only public backend (owner, 2026-12-24); PostgreSQL is the database.
- The TeaseScript parser/runtime core is TypeScript compiled to JavaScript.
- Laravel may later invoke a local Node/TypeScript CLI; no second public Node server is accepted.
- `main.tease` is the package entry point.
- `.tease` modules are executable content; `.ts` libraries provide reusable programming logic.
- One engine, state model, and save/checkpoint format support sessions and persistent personalities.
- The final Playroom and package code run inside a sandboxed cross-origin iframe.
- Playing or loading a compiled script needs no backend and no publication flow: a compiled Tease is handed to the
  Playroom directly, as the source is today. Laravel's later part is public hosting and the platform's services; it is
  never a precondition for Playroom or engine work (owner, 2026-12-02).
- Package code has no unrestricted external network access.
- Production browser UI uses Vue 3; deterministic engine and shared domain code remain framework-independent.

## Accepted composition layers

ADR 0017 defines this dependency direction:

```text
TeaseScript scripts (.tease)
    ├── call public Platform Standard Library exports directly
    └── call optional Package libraries (.ts)
            ├── call public Platform Standard Library exports
            └── call exports of other package libraries

Public Platform Standard Library
    └── documented typed engine primitives

Privileged platform adapters
    └── internal engine/Playroom capabilities
        (not importable through the public Standard Library surface)

Typed engine primitives
    └── deterministic runtime state, pending actions, events,
        checkpoint/restore, and Playroom boundary
```

The engine owns canonical execution behavior: validation, identities, typed events, pending actions, deterministic time, opaque references, checkpointing, restore, cleanup, and security boundaries.

The Standard Library owns reusable author-facing composition when that behavior can be built safely from core primitives. Candidate examples include chat-oriented `say` policy, visible timer presentation, friendly input helpers, retries, validation helpers, and standard UI conventions.

Package libraries may import the public, capability-safe Standard Library surface. They should build on shared behavior rather than directly recreating every feature from low-level primitives. A package library may use another package library; how it names and resolves that one is still open (ADR 0017).

Ordinary TypeScript execution may remain synchronous, but it may not suspend invisibly as resume state across a pending-action or checkpoint boundary; Playroom-local awaits inside the sandbox are not resume state. Resumable library behavior must be lowered into an explicit serializable plan or represented by an engine-managed serializable continuation.

A plan/checkpoint must either contain the lowered library behavior or bind to an exact compatible Standard Library identity/version. Restore against an implicit latest implementation is not permitted.

This layering is accepted. ADR 0018 compact interactions and `say` pacing are implemented through compiler-owned
full lowering into versioned engine instructions/state. Exact import syntax, linked Standard Library modules, version
binding, generated declarations, and privileged adapter modules remain open.

## Syntax and implementation placement

Public source syntax and internal implementation placement are separate decisions.

An official TeaseScript construct may compile to:

- one engine primitive;
- one public Standard Library export;
- or a fixed compiler-owned composition.

Ordinary library exports use normal function-call syntax when linkage is
implemented. Libraries may not add grammar productions, keywords, command
forms, or parser hooks. New special syntax requires an explicit
language/compiler decision. Package identity, linkage, metadata transport, and
library-aware editor support remain future consumer-driven work; grammar-aware
support for official syntax is parser/compiler-owned.

Accepted V30 forms and current implementation behavior remain authoritative until a later accepted decision supersedes them. ADR 0017 does not by itself remove current `say` instructions or alter ADR 0016 pending-action semantics.

## Implemented deterministic vertical slice

```text
main.tease
    -> parse
    -> semantic validation
    -> static type analysis
    -> versioned JSON-safe instruction plan
        -> standalone browser playground
    -> generated JavaScript module
    -> explicit versioned runtime state at every stop and typed sequenced events
        -> framework-independent Playroom adapter
            -> Vue Playroom
```

ADR 0015 and [ADR 0028](decisions/0028-generated-javascript-execution.md) define the current runtime direction. The AST and the plan are compile-time data; the runtime executes the JavaScript module generated from the plan, which is ordinary JavaScript between two stops. At every stop the session is explicit data: globals, scopes, each waiting function's place and live values, RNG state, event sequence state, prepared references, and structured failures. It does not depend there on suspended JavaScript functions, generators, closures, or a JavaScript call stack.

Prepared references and suspended-continuation liveness are internal runtime mechanisms used to preserve source order and check a save at restore; they are not new TeaseScript syntax.

## Static type analysis

The compiler analyzes types once every name resolves (ADR 0021), through one boundary in `src/type-inference/`:
`analyzeTypes` (`index.ts`) hands a `TypeAnalysisRequest`, the project's parsed files in project order
with options that include what the name pass found, to a `TypeAnalysisBackend` (`backend.ts`). The backend returns the
`TypeCheckResult` that lowering and the checks on the compiled plan consume, and on request `SolvedTypeFacts`, a
snapshot for comparing two analyses of the same sources. Where each question is answered in the code:
[`src/type-inference/README.md`](../src/type-inference/README.md) and the core's map,
[`src/type-inference/core/README.md`](../src/type-inference/core/README.md).

- **The constraint backend (O4)**, the compiler's one backend since #5692: `CORE_BACKEND` (`core/backend.ts`) collects
  the whole project's constraints. It covers a stated slice of the language; a construct outside it is reported as
  `TSC014` without a plan, or as a warning where the analysis can go on past it in code that cannot run (ADR 0021 rule
  1.11; tests that name the backend, through `compileSourceWithBackend` and `compileProjectWithBackend`, test-only in
  `src/compiler.ts`, get the `CandidateOutsideSlice` it throws instead of the error).
  Its route:
  - `CoreProgram` (`core/program.ts`) indexes one analysis's input: the places and constraints of the collector
    (`collector.ts`, which makes the constraint graph of `graph.ts` in one walk), the flow graph of
    `core/flow-graph.ts`, where every expression and every simple statement is a node (a branch or loop is its
    branch, join and loop nodes) and what literals prove dead is marked, and its dominators.
  - `analyseCore` (`core/answers.ts`) runs the analysis in admission's passes with the solver (`core/solver.ts`). It
    publishes frozen answers: per occurrence its items, route, place and obligations; per place its admitted type and
    contract; and the program's diagnostics, checks and budget.
  - The consumer (`coreCheckResult`, `core/check-result/check-result.ts`) walks the source with those answers and makes the
    `TypeCheckResult` that lowering consumes.

- **The switch** (#5692, owner, 2026-12-05): the constraint backend replaced the legacy checker, which is removed. A
  script it does not cover yet gets `TSC014` until the issue that opens its construct lands. A plan does not prove that
  every form in the script is covered: some compile errors V30 asks for are not given yet, as open issues record
  (among them those labelled `type-checker:phase-2`).

## Performance boundary

JSON-safe at every stop does not mean serializing or persisting at every stop. Statement stepping and stepping to the next event exist in Debug only (ADR 0028 point 7). Production execution may mutate validated in-memory state between stops and serialize only when required, provided observable semantics and restore behavior remain identical.

## Deferred architecture

The cross-origin host protocol, Standard Library linkage and packaging, deterministic library identity/version binding,
generated editor metadata, privileged adapter boundaries, server checkpoint persistence, package
identity/migrations, and continuous-personality scheduling remain later work.

## Implemented source-layout seams

The behavior-neutral Option A refactor is implemented for the code present on
the starting `main`. `src/plan/model.ts` contains only the serializable plan
contract; `capture.ts` owns stable external-data capture, while `validation.ts` remains the plan-validation entry and
owns the envelope checks, with the startup-prefix, file-table, instruction, interaction, expression, and type shape
checks in `validation/`. The internal `instruction-stream-analyses.ts` module owns cross-instruction loop and
prepared-reference invariants and control-flow targets, with function ranges and prologues, execution-region indexing,
prepared-say dataflow, interaction-result handoffs, and label positions in `instruction-stream-analyses/`. The small
private capture and validation support files, `capture-support.ts` and `validation-support.ts`, hold only helpers
shared across those owners.
`src/compiler.ts` owns source-compilation orchestration: parsing, validation and backend sequencing.
`src/compiler/compile-program.ts` assembles the multi-file lowered instruction plan, and
`src/compiler/lowering/compiler.ts` owns the stateful lowering pass: its statement and expression dispatch,
temporaries, and function compilation. The families it hands constructs to, such as asks and other interactions, say,
background actions, calls, and branches and loops, are
modules beside it in `src/compiler/lowering/`.
`src/static-evaluation.ts` owns what the compiler knows of values: the constants the source writes, which lowering and
the checks of written values read, and `KnownValues`, the values every run gives an expression, which the type
checker's value checks read; it computes them with the runtime's own operations. The number arithmetic that the
parser's units and semantic validation fold is `src/static-number.ts`, which uses no runtime operation.

Serializable pending-action and settlement contracts live in
`src/runtime/actions/model.ts`; action modules remain pure. The atomic public
completion, time-observation, and media-load transitions live in
`src/runtime/operations/complete-action.ts`, `observe-time.ts`, and
`media-reports.ts`. Their small `model.ts` and `support.ts` companions hold
shared operation results and common capture/sequence helpers. `src/runtime/snapshot/state.ts` holds the snapshot model and its
limits, and `snapshot-format.ts` the snapshot's and a save's format and revision; `snapshot-construction.ts` builds a
session's fresh state; and `record-collection.ts` drops the records nothing reaches.
`src/runtime/chain/session.ts` owns the session of generated code, which runs those operations and the generated module
on state it keeps private ([`runtime/EXECUTION.md`](runtime/EXECUTION.md#runtime-sessions)), with its frame chain and
driver beside it in `src/runtime/chain/`. `src/runtime/entries/` holds the library generated code calls, a file per
family, which calls the rules of statements in `src/runtime/statement-rules/` and of expressions in
`src/runtime/expression-rules/`.
`src/values/` holds what a value is, which the compiler, the runtime and the Playroom read alike: the shapes a snapshot
holds values in (`value-shapes.ts`), the small shared value-narrowing seam (`value-predicates.ts`), the table of kinds
(`value-kinds.ts`), the spelling of a collection's type (`type-text.ts`) and the two record predicates plan validation
shares (`records.ts`). No chain of its imports reaches `src/runtime/` (Owner decision, 2026-11-19, #3220). The import
check enforces this as a closed set: the files of `src/values/` and the shared modules it lists import only each other,
in the forms and under the TypeScript, Node ESM and Playroom resolution its header states
(`tools/repository-checks/imports.mjs`, B4).
Shared value code in `src/runtime/values/`, which constant folding runs too, imports nothing from the debugger
(`src/runtime/debug/`) or the host's data (`src/runtime/host-data/`).
`src/values/value-kinds.ts` has one entry per kind of value: its type name and description, its runtime predicate and
stored form, and whether `==`, `<`, `${...}`, `toJson`, buttons, `case`, and dict keys take it; the compiler, the
runtime, and the editor read these facts there.

No `src/standard-library/` shell exists yet because the implemented ADR 0018 POC forms are fully lowered by the
parser/compiler/runtime; linked reusable Standard Library modules remain future work.

The technical playground workspace controller, which compiles only, lives at `playground/workspace/controller.ts`. The
framework-independent runtime-to-Playroom translation and action lookup/completion seam lives at `player/runtime/runtime-adapter.ts`. The Playroom
implementation is under `player/vue/src/`, using the accepted Vue/Tailwind/shadcn-vue/Reka foundation, with the
conversation's own window on the browser's native scroller. It presents supported interactions and pacing from
canonical runtime state and events; browser-native CSS owns geometry. The Vue/toolchain boundary is accepted in ADR 0020. See [`player/README.md`](../player/README.md) for implementation seams, local inspection and the
development-preview boundary. Presentation fixtures do not define an engine/Playroom protocol or the production
cross-origin host contract.

`src/index.ts` is the intentional public package/root API. Canonical internal
paths may change before a published compatibility policy exists; old repository
deep-import paths are not supported compatibility contracts. Any published
compatibility commitment must be decided explicitly rather than inferred from
repository source layout.
The Playroom (`player/`) and technical playground (`playground/`) use engine entry modules: two the Playroom's main
realm may not load, `src/playback.ts`, and `src/generated-route.ts` for loading a generated build and running its
session, which the engine host loads on prepare, not at the Worker's start; and three it may: `src/session-formats.ts`
for a session's formats and revisions, `src/canonical-json.ts` for the one JSON writer of runtime data, its error and
its limit, and `src/published-view.ts` for the engine's pure readers of a published session view.
Rule B5 refuses direct imports into `src/runtime/` in the import check's graph except for crossings recorded in
`tools/repository-checks/imports-waiting.json`, each with its reason. Some are kept (#3220), each a leaf the Playroom
uses for its own work, on the page or in the engine host: its checks of host file metadata, events, saved values and
its package's hash, Debug's previews and random-draw checks, and the saved-values editor's comparison.
The Owner requires this list to shrink as crossings are removed (2026-11-19, #3220): given its base (`--base`, which
`tools/check-changed.mjs` and CI's pull requests pass), the check refuses a row the base's list does not allow.
