# Runtime harnesses

Generated-code plays, the deterministic property harness, bounded source fuzzing, and interactive runtime
state-machine testing. The [testing overview](../TESTING.md) says when to read each testing document.

## Generated-code plays

Generated code has neither instruction steps nor interpreter state.
Tests play it alone (`playGenerated`, `tests/helpers/generated-play/`) and state what each deterministic play must
give; the comparison with the interpreter was retired (#1695). [The folder's README](../../tools/generated-comparison/README.md)
gives how a play presses buttons and samples due work, and the known holes.
An expected file may key a frozen row by its test's title (`tests/runtime/entries/expected/paced-say.json`), so a
renamed title renames that key too.
A record run keeps the rows of a held test. `tests/runtime/chain/held-rows.test.ts` plays each of them on its own, from
its source, so that one a change leaves behind fails the suite: renew that row by hand. It does not see a row that the
compiler refuses, nor the tests it names, whose plays take more than the source.

## Implemented Phase 1 deterministic property harness

The repository keeps one small deterministic campaign around the plan, a session
of generated code's operations, completion, save, restore, and external-data
boundaries.
It is test-owned, uses Node's built-in runner, and adds no dependency or
production hook. It complements focused regressions and source-to-runtime
tests; it is not a second runtime model or a compatibility contract for its
private runner implementation.

### Layout and discovery

```text
tests/runtime/engine/property.test.ts
tests/property/
  replay.ts
  source-fuzz.ts
```

`tests/runtime/engine/property.test.ts` is a test entrypoint, so normal compiled-test
discovery executes the required 128-case campaign through `pnpm run check`.
The fixed operation, rejected-completion, save, and malformed-input fixtures
consume no randomness, so they run once each in that entrypoint and before the
campaign in a full CLI run; the generated cases cover same-seed determinism and
source fuzzing. The fixed session fixtures, the same-seed cases and the valid
source cases play generated code (`src/runtime/chain/session.ts`); the
near-valid source cases only compile, and the malformed-plan fixture only
validates a plan.

### Commands and budgets

The required campaign defaults to seed `1364229357` and 128 cases. For a
larger local campaign, use the same implementation with an explicit seed and
run count:

```shell
pnpm run test:property --seed 1591436852 --runs 2000
```

After one successful build, the compiled entrypoint may be run directly. The
global run cap is 100,000 cases; there are no real waits, network calls, or
unbounded generated inputs.

### CLI and replay contract

The command accepts `--seed`, `--runs`, and optional zero-based `--case`.
`--case` replays one generated case from the stated campaign on the same
repository revision and campaign implementation. The small internal property
ordering is not a compatibility contract. A fixed-fixture failure reports its
property ID, boundary, variant, and cause; `--case` skips the fixed fixtures.
Every generated-case failure reports seed, run count, case number, property ID,
boundary, property-specific context, the generated source when applicable,
cause, and a working replay command such as:

```shell
pnpm run test:property --seed 12345 --runs 250 --case 17
```

### Executable properties

The bounded campaign keeps only these durable properties:

```text
accepted plan + each successful host operation of a button's life on a session
=> the expected result, and a save that restores to the same text

invalid or duplicate completion
=> the session's save and emitted events remain unchanged

wait -> save -> restore
=> the same save text

restore then continue
=> the same results and saves as the uninterrupted session

malformed plan or save
=> structured rejection by the plan validator or the save reader

same source + same inputs/time observations + same seed
=> identical result
```

That published results are deeply frozen and detached from the session is
`tests/runtime/chain/session-api.test.ts`'s check.

The campaign deliberately does not pin an ordered catalog/count, PRNG vectors,
successful signatures, complete traces, work/mutation accounting, fixture
identity, profiles, or CLI compatibility. Exact technical limits, external-data
edge cases, interaction variants, and confirmed defects remain in their focused
runtime/checkpoint/validation/regression suites. Canonical limit classification,
evidence status, and coupling/repair routing live in
[`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md). A test around a production constant proves only current implementation
behavior unless independent evidence justifies that boundary. Tests for values whose retention is unsupported move or
disappear with the repair; they do not turn the historical number into an acceptance target.
Convert a confirmed product defect to a focused permanent regression; do not
preserve private harness bookkeeping as evidence.

## Implemented bounded source fuzzing

The same required deterministic campaign includes two classifications through
`compileSource(...)` from the compiler module (`src/compiler.ts`): six valid families and six
targeted near-valid families. Each family uses a few bounded seed/case-derived
choices, so larger explicit-seed campaigns explore additional meaningful source
strings. This is not a grammar framework or an arbitrary-token fuzzer.

- Valid source templates cover literals, unary/binary expressions, ranges and
  templates; variables, lexical scope, lists, objects, sets of text and of
  lists, and `for`; conditions, `repeat`, `while`, `break` and `continue`;
  defaults, named calls and bounded recursion; speaker output and `say as`; and
  deterministic random built-ins.
- Near-valid templates apply one targeted current diagnostic mutation: a missing
  declaration identifier or template expression, out-of-loop `break`, unknown
  name, duplicate function parameter, or duplicate dict key.

Every valid case is at most 512 source characters, uses nesting at most three,
and collections and loop/recursion counts at most four. It is compiled twice,
each time without diagnostics and to a plan the plan validator accepts; each
plan plays as generated code with the case's seed until it halts, and the two
run results and save texts must be equal.
Near-valid cases compile the same prepared source twice and must return the
same ordered diagnostic codes and spans with no executable plan. There are no
generated waits, real sleeping, network input, filesystem corpus,
process-global generator state, or external service.

The default 128-case campaign reaches every template family and at least two
source strings per family. Larger explicit-seed campaigns use the same bounded
choices to explore more source shapes. Exact replay remains revision-scoped:
the same repository revision, campaign implementation, seed, run count, and
case reproduce the source and outcome; internal ordering and the generated
corpus are not compatibility contracts. A source failure prints its
valid/near-valid classification, family, selected variant or mutation, and
exact bounded source before the replay command.

This is deliberately not a complete grammar, abstract runtime model, reducer,
dependency, browser/Laravel/device fuzzing route, or self-hosted untrusted-PR
runner. Focused parser, compiler, checkpoint, validation, and source-to-runtime
tests remain the evidence for their detailed boundaries.

## Interactive runtime state-machine testing

ADR 0016 defines the shared pending-action runtime contract. Every implemented choice, input, wait, timer, button, media completion, or future typed Playroom action requires deterministic state-machine testing against that contract.

Representative transitions include:

```text
running
-> waiting
-> checkpoint
-> restore
-> time observation or typed response
-> running
-> event
-> halted
```

Shared required cases include:

- normal completion;
- checkpoint and restore while pending;
- JSON round-trip and deterministic resume equivalence;
- persisted `currentSessionTimeMs` surviving restore;
- a lower time observation not decreasing the persisted coordinate;
- atomic session-time update and due-action settlement;
- invalid session-time values;
- cancellation and timeout according to the action kind;
- invalid, duplicate, or late response;
- duplicate delivery returning the same bounded `lastSettlement` for replayable completions;
- timer lifecycle transitions and suspended media-wait settlements preserving the previous replay settlement;
- interrupted foreground completions returning `suspendedAction` without mutation;
- active foreground/background lookup before settled, stale, or unknown classification;
- an older active background action remaining valid after a newer action settles;
- stale and unknown IDs;
- wrong action kind or response type;
- event and action IDs not being reused after restore;
- malformed action, settlement, status, time, or deadline state.

Timed actions must use an injected fake clock or equivalent deterministic time source. Tests must never wait for real seconds.

ADR 0016 defines the shared contract; action-specific tests remain required for each later API and UI behavior.

The implemented ADR 0018 interaction slice covers button, text, number, and choice with options without a written value,
with identifier and numeric values, and list options through both direct validated plans and real compact source. Tests cover exact parser spans
and recovery, V30 comma-newline continuation and enclosing-delimiter composition for `askChoice`, protected prelude
names, choice domains and repeated values, requesting-speaker capture, prepared UI provenance while preparation state exists,
intrinsic post-cleanup settlement checks, source-order evaluation, sequential blocking expressions, function arguments,
root/function checkpoint resume, typed completion, transcript behavior, located diagnostics for compiled interaction
data that plan validation rejects, and atomic rejection. The single-use handoff tests cover one row per accepted handoff
category and prove that the handoff must agree with its settlement on owning and continuation positions, owner,
destination, and result, that a newer retained settlement cannot remove destination/result mismatch rejection before
consumption, that the handoff disappears immediately after the first successful consume or discard instruction, and that
later ordinary state no longer carries interaction provenance. Handoff shapes that would let a validated plan reach a
rejected snapshot (a second blocking action, a missing or different cleanup, a second producer, an independent entry)
are rejected locally rather than supported through global interaction-result liveness. Current interaction-guard cases
remain implementation-boundary regressions for the provisional POC policies and structural separation; they are not
source-capacity evidence and must move with later evidence-based reassessment. Every rejected completion compares
the complete canonical snapshot so RNG state, event/action counters, destinations, ownership, and continuation cannot
change unnoticed.

The implemented ADR 0018 `say` pacing slice adds source-to-runtime coverage for contextual skip/pacing syntax, captured
smart-autoplay settings, Unicode code-point and word counting, exact/zero/`instant` pacing, speaker skip defaults,
reading times that hold every later statement, including instant output, interactions, media, timers, and `wait`,
typed/time settlement, timer, cue, and button blocks that interrupt a reading time, deterministic event ordering,
checkpoint/JSON restore equivalence, and negative snapshot/checkpoint validation. Boundary regressions also cover action/event-sequence
exhaustion and terminal transition atomicity. The dependency-free browser smoke script covers primary pointer/touch and
eligible Space input, interactive-input priority, rejection feedback, canonical transcript rendering, checkpoint
control reconstruction, and desktop/button versus narrow/dropdown presentation.

Timer coverage starts with real `.tease` source and exercises elapsed units and cross-unit values, compound assignment,
short/named forms, blocking and asynchronous presentation, handles, pause/resume/stop, current-round adjustment,
repetition, and settled-operation warnings. Deterministic cases cover queued non-nested expiry interrupts, normal resume
versus handler `exit`, suspended input rejection, an interrupted action standing still and resuming with its remaining
time, pacing and result-handoff boundaries, and JSON checkpoint/restore equivalence. Late observation must give the same
output, events, and snapshot as observing every deadline on time, for main-path waits and pacing as well as expiry
blocks.

Permanent button coverage starts with real `.tease` source and exercises clicks during waits and questions, queued,
busy, removed, and early clicks, removal, and file-entry ownership across `call`, `end`, `goto`, and `exit`. The shared
resume-equivalence helper `playContinued` takes the permanent button a host presses at each stop, so restore is checked
at every stop with buttons shown and blocks running.

Playroom adapter coverage derives presented timers and observation deadlines from real `.tease` fixtures, catches up
late observations, and restores the same timer state from a checkpoint. Malformed timer, handler, suspended-action, and handle-reference state is rejected
through public validation/restore paths.

Media coverage starts with real `.tease` source and exercises accepted and rejected forms, load/failure transitions,
blocking and asynchronous waits including terminal ones, bounded and indefinite repetition, seeks and endpoint cues,
`elapsed` excluding pauses and stalls, one-late versus many-small progress observations, same-time ordering across
media and timers, cue blocks with self-handles, Stage replacement, playback projections, JSON
checkpoint/restore equivalence with a simulated Playroom, and rejection of malformed media state.
`tests/player/player-media-device.test.ts` drives the Playroom's media device against real sessions with deterministic element
stand-ins: single load reports, stalls, range repetition and terminal stop, overlapping instances of one file that each
play out once, also after a late `seeked` notification or a rounding error at the range end, pause/resume/seek
repositioning, refused playback and retry also within the end tolerance, failed video and unavailable sources, restore
reconnection without repeated cues, and element reuse without stale listeners or late `play()` results reaching the
next media. The preview browser checks cover Start activation, the runtime Stage image, refused-audio retry, and
actually played audio.
