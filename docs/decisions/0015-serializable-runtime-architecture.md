# ADR 0015: Serializable runtime architecture

**Status:** Accepted

## Compile-time and runtime representations

The AST is a compile-time representation. The deterministic runtime executes a
JavaScript module generated from the compiled instruction plan and never executes AST nodes directly.

An instruction plan is explicitly versioned plain JSON-safe data. Instructions
and structured expression plans retain their relevant source spans. A plan may
not contain JavaScript closures, functions, class instances, `Map`, `Set`,
`Date`, `undefined`, symbols, or Node-specific objects. Expressions may remain
structured expression plans; this decision does not require a stack-bytecode
expression VM.

Plans are validated before execution. Control-flow targets must be explicit and
valid instruction positions. Malformed or unsupported plan versions are
rejected with structured errors.

## Runtime state

Runtime state is explicit, versioned, deterministic, and JSON-safe. For the
currently implemented language subset it contains:

- for each waiting function, its identity, its place to continue and its live values;
- runtime bindings and values;
- mutable declared-speaker state;
- the current default speaker;
- temporary contextual-speaker state when applicable;
- deterministic RNG algorithm and state;
- developer-warning deduplication state;
- the next runtime-event sequence number;
- runtime status;
- structured failure information after execution fails.

At a stop of ADR 0028, execution may not depend on a suspended JavaScript call
stack, an unserializable generator, or closures; it never depends on implicit
module-global mutable state.
Host and built-in capabilities are injected explicitly and are not serialized
as part of runtime state.

## Checkpoints

A checkpoint is versioned JSON-safe state that names its module and the runtime
and library versions that module needs. Restore gives a structured refusal for
unavailable, incompatible or mismatched code or malformed state.

Future production storage may store a package plan separately and save its
identity with mutable runtime state. That backend design is outside this
decision and outside the current POC.

## Execution levels

The runtime exposes one stepping level, in Debug only
([ADR 0027](0027-generated-javascript-runtime-choices.md#4-stepping-to-the-next-event)
decision 4): continue until the next externally visible runtime event, halt, or
structured error. Executing exactly one instruction is no longer an operation
(ADR 0028 point 7).

The browser playground uses the event-boundary operation so a normal `Step`
click produces visible progress. A script that does not stop is ended from
outside: every host that executes a module must be able to end a run without
the Tease's cooperation (ADR 0028 point 8).

## Events

Runtime output consists of typed events and never direct HTML. Every event has
a monotonically increasing sequence number. A restored checkpoint continues
with the snapshot's next sequence number so event identities do not repeat.

The browser transcript is UI state and is deliberately not part of the core
runtime snapshot.

## Deterministic random source

The standalone playground uses a versioned `xorshift32` implementation with an
explicit algorithm identifier, one unsigned 32-bit state value, a configurable
seed, and a documented fixed example seed. The algorithm is deterministic and
serializable, but is not cryptographically secure and is not permanent
TeaseScript syntax. Its version permits deliberate migration later.
