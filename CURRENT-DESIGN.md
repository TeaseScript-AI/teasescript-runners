# Current design

## System map

TeaseScript AI is a browser-first community platform with accounts, forum, catalog, authoring tools, and an interactive
Playroom. Laravel, in Rust or in Go and never in PHP, is the only public backend and PostgreSQL is the database. Laravel
owns accounts, forum, catalog, publishing, moderation, persistent state, media metadata, and public platform APIs. A
local Node/TypeScript CLI may support development or Laravel-invoked tooling, but there is no second public Node server.
Playing or loading a compiled script needs neither a backend nor a publication flow ([accepted
boundary](docs/ARCHITECTURE.md#accepted-boundaries)).

The parser and deterministic runtime core are written in TypeScript and compiled to JavaScript. `main.tease` is the
fixed package entry point. Regular executable content uses `.tease`; advanced reusable programming logic uses real
TypeScript in `.ts`. Finite sessions and long-running personalities share one engine, one state model, and one
save/checkpoint format.

Production browser UI uses Vue 3 with Tailwind CSS 4 and repository-owned shadcn-vue/Reka primitives. The conversation
owns its window and scroll anchoring on the browser's native scroller, TanStack Vue Virtual the windowing of long
unwrapped code blocks, and browser-native CSS layout geometry and responsive composition. The engine and shared domain
contracts remain framework-independent TypeScript. The Playroom implementation is under `player/vue/src/`; its
presentation contract lives
in [`docs/ui/PLAYROOM-UI.md`](docs/ui/PLAYROOM-UI.md). The Vue boundary and deliberately minimal frontend toolchain are
accepted in [`ADR 0020`](docs/decisions/0020-vue-3-production-browser-ui.md).

The current implemented capability state belongs in [`PHASE-STATUS.md`](PHASE-STATUS.md). Detailed component
contracts and current implementation surfaces belong in the topic documents linked below, not in this map.

## Trust, isolation, and platform ownership

The accepted production boundary places the complete Playroom, engine, Platform Standard Library, package libraries,
Standard UI, and custom UI inside a sandboxed cross-origin iframe with an origin of its own
([Security](docs/SECURITY.md#playroom-isolation-and-external-data)). Main-site cookies remain host-only and unavailable
to the Playroom. The parent, Playroom, server, and future integrations exchange
only selected validated typed plain data. Inside the Playroom boundary the engine runs in a dedicated module Worker that
owns every build and session; the page holds published views and host resources
([Runtime](docs/runtime/HOST-INTEGRATION.md#playroom-execution-adapter)).

Package code may use HTML, CSS, canvas, DOM APIs, and optional Shadow DOM only inside that Playroom boundary. It cannot
access the parent DOM, account cookies, forum state, or internal site data and has no unrestricted external network
access. Published media uses platform-managed storage/CDN. Future third-party services require platform-managed
integrations rather than direct package access. Sensitive devices, such as the camera and microphone, are managed by
the host site, which grants them to the Playroom's frame; a Tease's code may then use a granted device directly (ADR
0017). Nothing inside the Playroom limits a Tease's code further: the Playroom's iframe is
[one sandbox](docs/SECURITY.md#playroom-isolation-and-external-data), with no inner boundary.

Laravel remains authoritative for authentication, authorization, persistence, publishing, moderation, and public API
validation. The Playroom/controller may render Standard UI, invoke browser capabilities, transport checkpoints, and
submit typed observations or outcomes, but it may not directly mutate canonical runtime state or continuations.
Camera, file, media, and similar browser resources cross the engine boundary only through validated engine-managed
references, never as live browser objects in canonical state.

LLM and vision output is untrusted input. It may provide constrained dialogue or typed proposals, but the deterministic
engine validates the result and remains authoritative for rules, state transitions, available choices, permissions,
and device or platform capabilities.

Correctness validation of plans, snapshots, checkpoints, and other engine representations is separate from these
cross-principal security boundaries. A local work, size, or traversal counter does not become a TeaseScript
security/capacity rejection merely because validation observes it; a security rejection requires a concrete current
boundary where one principal can affect another user or protected platform asset.

See [`docs/SECURITY.md`](docs/SECURITY.md) and [`docs/DATA-AND-API.md`](docs/DATA-AND-API.md) for the maintained
security, privacy, transport, and persistence contracts.

## Deterministic execution boundary

TeaseScript source is parsed and validated before being compiled into an explicit versioned JSON-safe instruction
plan, and the plan is compiled into a JavaScript module (ADR 0028). The runtime executes that module. AST nodes and
the plan remain compile-time data; the parser does not execute runtime behavior.

Between two stops the module runs as ordinary JavaScript. At every stop of ADR 0028 (a pending action, a settlement
before its continuation, a host operation's return, a Debug statement or event stop, a paused random draw) execution
must not depend on suspended JavaScript functions, generators, closures, promises, callbacks, or a JavaScript call
stack, and it never depends on module-global mutable state. Behavior that survives a wait, input, timer, save, page
lifecycle boundary, or restore must be represented by the runtime as validated serializable state: globals, each
waiting function's place and live values, deterministic RNG, sequenced events, pending actions, time observations and
settlements. Runtime output is typed data/events rather than direct HTML.

JSON-safe at every stop does not mean serializing or persisting after every instruction. A production
runner may mutate validated in-memory state between checkpoint boundaries, provided observable source order,
deterministic behavior, copy semantics, event order, and restore behavior remain equivalent. A session of generated
code is such a runner: it keeps the module and canonical state private, checks a save's envelope, code identity and
checksum where it enters, and validates only new host input in between
([ADR 0025](docs/decisions/0025-engine-owned-runtime-sessions.md)).

Pending actions, handles, canonical identities, time, validation, continuation positions, cleanup, events,
checkpointing, and restore are engine-owned. Hosts supply validated observations and typed outcomes through atomic
runtime operations; they do not edit snapshot fields directly. Exact action models, formats, limits, and completion
semantics belong in [`docs/runtime/`](docs/runtime/README.md) and the accepted runtime ADRs.

The serializable runtime architecture is accepted in
[`ADR 0015`](docs/decisions/0015-serializable-runtime-architecture.md); resumable pending actions are accepted in
[`ADR 0016`](docs/decisions/0016-resumable-pending-action-runtime-contract.md).

## The V2 route and the cutover

Normal play, a package's address in the Playroom, runs JavaScript generated from the plan, which calls a runtime
library (ADR 0028; the switch of play, #1695). It keeps what survives a wait as data, saved slots and a place to resume
at, never a suspended JavaScript function, so the boundary above holds for it too, and writes a save of its own
(`teasescript-save`: the code's identity, the state with its frames and a checksum). The interpreter of the instruction plan,
which wrote `teasescript-checkpoint`, the plan with a snapshot, was removed (#1695), which leaves one engine, one state
model and one save format; the save reader refuses a checkpoint of the interpreter's.
[ADR 0027](docs/decisions/0027-generated-javascript-runtime-choices.md) governs normal play from the switch (what a
failed session keeps, how a long run is stopped, and sessions kept from before the switch) and Debug's steps from when
they run on generated code ([what Debug offers today](docs/DEBUGGER.md#playroom-debug)).

Where the generated route's runtime side lives:

- **The entries** (`src/runtime/entries/`): the library generated code calls (`rt.…`), a file per family. Its
  `README.md` is the contract between the generator and the runtime, and `RUNTIME_ABI` its level, which a generated
  table and a save name.
- **The frame chain** (`src/runtime/chain/`, its `README.md`): the frames generated regions run in, the driver that runs
  them to a stop and on, the session's host operations, and the save's writer and reader.
- **Native values** (`src/runtime/native/`, its `README.md`): the values generated code computes with (#1694). The
  entries reuse the runtime's modules for actions, host operations and value checks.
- **How it is checked:** tests play emitted modules (`tests/helpers/generated-play/`) and hand-written modules in
  the generator's form (`tests/helpers/generated-waiting/`, `tests/runtime/chain/`), live and saved and restored, and
  state or freeze what each play gives; some restored plays also continue on a fork. On the development package route,
  the Playroom plays it on a package's address, from the build the development server makes of the package's files
  (`?package=<id>`).

The compile side of V2 is two parts: the type core (`src/type-inference/core/`, mapped by its `README.md`) and the
JavaScript generator (`src/compiler/javascript/`, described by its `README.md`). The type core is a constraint-based
implementation of ADR 0021's type rules and the compiler's one checker (#5692) (`CORE_BACKEND`); a program outside
the slice it covers gets `TSC014` and no plan. A plan is no proof the other way: some compile errors V30 asks for are
not given yet ([`ARCHITECTURE.md`](docs/ARCHITECTURE.md), "The switch"). The generator, `generateJavaScript(plan)`,
turns the plan a compilation returned and marked, that object itself, into an ES module and its table; it reads that
plan alone, and its code calls the runtime library's
entries (`src/runtime/entries/`). It admits a closed set of instructions and refuses every other plan by a named reason
(`refusal.ts`; its README lists what it admits), and its tests state or freeze what each admitted play gives. The
compiler does not call it; the development server builds each development package with it
(`playground/published-script.ts`), and normal play runs its output. The lowering, the plan and its validation are shared
by both routes, so there is one plan.

## Language, engine, and library boundary

[`docs/specifications/accepted-syntaxes-v30.md`](docs/specifications/accepted-syntaxes-v30.md) is the accepted
TeaseScript syntax and semantics baseline. Only a later accepted ADR or accepted specification update supersedes an
exact V30 point within its stated scope.

The engine exposes the smallest deterministic primitives. The public Platform Standard Library provides reusable
author-facing composition over those primitives. Optional package libraries may use only public capability-safe
surfaces; privileged platform adapters remain internal and cannot become transitively importable.

Libraries cannot add TeaseScript grammar, keywords, command forms, or parser hooks. Ordinary synchronous TypeScript
library code may run normally, but resumable behavior cannot suspend invisibly across a pending-action or checkpoint
boundary. It must be lowered into explicit plan data or represented by an engine-managed serializable continuation. A
plan/checkpoint must contain the lowered behavior or bind it to an exact compatible identity; restore never selects an
implicit latest library implementation.

See [`docs/TEASESCRIPT.md`](docs/TEASESCRIPT.md), [`docs/LIBRARIES.md`](docs/LIBRARIES.md),
[`ADR 0017`](docs/decisions/0017-engine-primitives-and-standard-library-boundary.md), and
[`ADR 0018`](docs/decisions/0018-first-standard-library-poc-contract.md) for the detailed language, Standard Library,
interaction, and pacing contracts.

## Product persistence and long-running execution

Persistent platform records live behind Laravel and PostgreSQL. Active browser execution and future server-side
scheduled execution use the same validated deterministic engine and checkpoint model; they must coordinate ownership
rather than create a second personality runtime or incompatible save format. Exact account, global-data, scheduling,
conflict, reconnect, missed-event, and migration contracts remain with their topic documents and unresolved-decision
sources until accepted.

See [`docs/CONTINUOUS-PERSONALITIES.md`](docs/CONTINUOUS-PERSONALITIES.md),
[`docs/DATA-AND-API.md`](docs/DATA-AND-API.md), and [`docs/OPEN-DECISIONS.md`](docs/OPEN-DECISIONS.md).

## Architecture discipline

Keep the design proportional to demonstrated needs. Do not introduce a second public backend, microservices,
Kubernetes, Redis, WebRTC, Electron, native apps, or equivalent infrastructure without a concrete requirement and an
accepted decision. Mobile begins as a responsive PWA; add a small headless helper only for a demonstrated browser
limitation.

Use these current sources for detail:

- [`docs/PRODUCT.md`](docs/PRODUCT.md): product direction and current implementation focus;
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): component boundaries, dependency direction, static type analysis,
  and current source placement;
- [`docs/runtime/`](docs/runtime/README.md): execution, pending actions, checkpoints, formats, and runtime limits;
- [`docs/LIBRARIES.md`](docs/LIBRARIES.md): engine, Standard Library, package-library, and privileged-adapter boundary;
- [`docs/SECURITY.md`](docs/SECURITY.md): isolation, capture, validation, privacy, and capability restrictions;
- [`docs/DATA-AND-API.md`](docs/DATA-AND-API.md): Laravel ownership, current APIs, persistence, and host/Playroom data
  boundaries;
- [`docs/CODE-EDITOR.md`](docs/CODE-EDITOR.md): browser code-editor direction and tooling integration;
- [`docs/DEBUGGER.md`](docs/DEBUGGER.md): runtime inspection, simulation, and debug-execution direction;
- [`docs/LLM-INTEGRATION.md`](docs/LLM-INTEGRATION.md): constrained LLM/vision integration;
- [`PHASE-STATUS.md`](PHASE-STATUS.md): current phase, gates, capability state, and major exclusions.
