# Regressions and coverage

The regression-test and runtime-check evidence rules, systematic coverage of bounded behavior spaces, runtime
resume equivalence, the source-to-runtime conformance corpus, and parser recursion safety. The
[testing overview](../TESTING.md) says when to read each testing document.

## Regression-test rule

Every confirmed defect fix on a supported product path or real boundary requires
a focused regression test. The test should normally fail on the unmodified
baseline for the reported root cause and pass after the repair. When
failing-before evidence cannot reasonably be supplied, document why and provide
the strongest focused reproduction available.

A regression test may be declared as a regression case: `regressionCase(name, { pr, atBase }, fn)`
(`tests/helpers/regression-case.ts`) in place of `test(name, fn)`. `pr` is the pull request whose fix it witnesses.
`atBase` matches the first line of the message of the error the case throws without the fix, on the Node that `.nvmrc`
pins (Node's own messages change between versions), cut at its first line break (CR LF, LF, CR, U+2028 or U+2029). The
tool anchors it at both ends, so write the line without `^` and `$`; its flags may be `i`, `u` and `v` only:
- `assert.rejects`: `/Missing expected rejection \(ForeignSessionError\)\./`;
- a table of rows: `assert.deepStrictEqual`'s own first line, `Expected values to be strictly deep-equal:`, is the same
  for every wrong value, so give each row's assertion a message whose first line names the witness, as
  ``assert.deepStrictEqual(actual, row.expected, `#1828 ${row.name}`)`` with `atBase` `/#1828 nested set/`.

On a pull request, CI's `check-1` runs the cases it declares against its base after its build
(`tools/repository-checks/regression-cases.mjs`), and reports how each ends there; the report is evidence for the
review, not a gate, and the step never fails the job. A case is its `regressionCase` call, by its place in the compiled
file, so declare it at a file's top level or in a `describe`, never inside a test or a skipped suite. The report names a
call that did not register, a file whose declarations cannot be listed, and each selected case that passes at the base,
fails for another reason, does not finish, or does not run. A case of another pull request does not run when that one is
merged into the base (a commit subject ending `(#N)` in the base's `git log`), and is reported otherwise. Name what the
fix adds by string (`{ name: "ForeignSessionError" }`), not by import, or the file does not load at the base. The base
is compiled with `tsc` and its Playroom test bundles are built, so a case may load a Playroom module
(`tests/helpers/player-modules.ts`). What the report does not establish, which is why it is not enforced: that an id
names the same declaration at the base (the base's compilation can move a call site, and a loop can register its rows in
another order), that every way of calling `regressionCase` is found, and that the selected cases run alone (another
`only` test in the file runs too). A case that loads a module the head adds to the bundles' list
(`player/vue/vite.test-modules.config.ts`) fails at the base with `Cannot find module`, another reason than its
`atBase`; and the base is compiled and bundled with the head's `node_modules`. Interrupted, the tool stops by the
signal; the next run removes what an interrupted run left. Declaring is opt-in; no rule requires it.

A focused regression set is sufficient when the defect and its neighboring
supported behavior are understood. When repeated sibling findings or an
enumerable behavior space leave material completeness uncertainty, use the
systematic-coverage guidance below instead of indefinitely accumulating
incident-specific tests.

Do not weaken tests to hide failures. Do not fold unrelated speculative cases into a focused repair pull request. A newly suspected defect should first be reproduced against the relevant public boundary before it is documented or filed as established behavior.

A failing test is evidence, not by itself a new product contract or review
blocker. Classify whether it demonstrates accepted behavior failing through a
supported public or trusted path, invalid canonical or persisted state, or a
real determinism or security boundary failure. A fixture, generator, replay
record, private helper, or manually fabricated unreachable state that fails
without such a consequence is normally a test-harness issue, optional
hardening, or future work. Test-owned IDs, signatures, layouts, and helper
identity may support reliable replay without becoming public compatibility
promises.

This distinction does not reduce coverage at real boundaries. Reproducible
failures in source-to-runtime behavior, checkpoint/restore equivalence,
structured external-data rejection, atomic mutation, deterministic ordering,
or other accepted invariants remain correctness defects and require the
appropriate focused regression.

When an accepted default intentionally changes behavior used incidentally by a
broad test corpus, classify the shared changed assumption before treating every
failure as an independent product defect. Tests whose purpose is unrelated to
the changed default should, where the real supported setup permits it, configure
a neutral environment rather than rewrite source into a different language form
solely to recover the previous incidental behavior. Retain representative
integration coverage with the real defaults so the neutral fixture cannot hide
errors in the default path.

For smart `say` pacing, for example, control-flow, function, RNG, and equivalence
tests that are not testing pacing may use captured pacing settings that produce
a zero duration while continuing to exercise ordinary `say` source. The pacing
coverage must still include the actual platform defaults, positive-duration
lifecycle, and a representative ordinary multi-`say` integration path. This
pattern is a test-isolation technique, not a source compatibility promise or
permission to hide behavior that the test actually owns.

## Runtime-check evidence rule

A test that claims a type constraint is actually enforced must not only check
that the type derivation is right. It must prove that every necessary runtime
check actually lands in the executable plan and runs before any side effect.
This applies to every compiler step that owes a runtime check, not only to the
new type checker.

Such a test asserts three layers:

1. **The decision.** The compiler's answer for the place: its diagnostics and
   the checks it reports owing, each at its site.
2. **The plan.** The executable plan contains each owed check at the intended
   site, with the intended target and type. A check the compiler reports but
   does not lower is a failing test.
3. **The execution.** The plan runs through the public route with a conforming
   value and with a violating value. The conforming run reaches the next
   observable effect; the violating run stops at the check before that effect,
   with the intended TSR code at the intended site.

Not every test case walks all three layers itself: a focused test of the
solver's internals or of its performance needs no runtime execution, and a
lowering test may stop at the plan. The three layers are required where the
test's claim is that a constraint is enforced; a test that stops at the first
layer does not count as coverage of that claim. A regression test for a defect
in enforcement asserts all three layers. Asserting the presence of one owed
check is a focused lowering assertion about the subject under test, not the
broad instruction-plan snapshot that the conformance-corpus section
discourages.

Derive the obligation inventory from admission's code, recording each obligation-creating site's actual published and
reasoned-decline exits. Apply the accepted record's entry
[r4-182](../specifications/type-inference-accepted-record/oracles.md#r4-182) to the inventory guard.
Retained boundary kinds survive discharge without re-derivation from the destination.

Key oracle sites by file and offsets through the shared site-key helper, including plan checks, paste joins and
containment, resolving enclosing functions in the site's own file. The reviewed single-source exception is the derived
oracle's site set; offsets alone do not identify a project site.

A pasted fix counts as executed only when bounded scripted completions drive its session terminal and the instruction
consuming its evaluated operands runs: the last lowering instruction for the smallest containing statement, or for the
lazy position containing it. Executed setup, even at the same span, is insufficient; an unreached site is a named
incomplete outcome, never success.

Derive typed-default snapshots independently from syntax at each call, copying finite value trees and capturing only
names the statement reads. Join only stores from live falling-through conditional arms, excluding syntax-proven dead
arms and those ending in exit or end; host data opens a join, and stored parts take their binding's written type per
block. Name refusals for loops (stores and outer body reads), dead calls, stored computations, methods, open property
stores, unwalked statements, goto, file calls and unmodelled variable-reading expressions; distinguish indexing from a
property named element. Report disagreements with the plan without changing the independent answer to match it.

## Systematic coverage for bounded behavior spaces

When supported behavior can be described through a finite or otherwise
systematically enumerable set of dimensions, prefer an explicit coverage model
over an accumulating collection of isolated regressions when that model is the
smallest credible way to establish completeness. Derive the model from accepted
behavior and real public or trusted boundaries, not only from defects already
discovered.

Relevant dimensions may include:

- operation or instruction kind;
- accepted, rejected, and unsupported forms;
- state or lifecycle phase;
- ownership or execution context;
- persistence or checkpoint boundary;
- replay classification;
- failure and atomicity behavior;
- combinations whose evaluation rules differ.

The model may be a test matrix, state-transition table, invariant inventory,
bounded property strategy, or bounded model-based strategy. Choose the smallest
form that makes the concrete obligations and omissions visible; do not create a
generic framework or enumerate a Cartesian product whose combinations have no
distinct behavior.

A matrix or equivalent model should:

- name the relevant dimensions and give each included accepted or rejected row,
  transition, or generated class a distinct evidence obligation;
- distinguish accepted, rejected, unsupported, and out-of-scope behavior so
  omissions are intentional;
- make uncovered obligations visible rather than relying on the set of bugs
  found so far;
- describe fixture provenance truthfully, distinguishing directly
  runtime-produced fixtures, compiler-produced canonical fixtures, and
  validator-confirmed or otherwise assembled fixtures;
- avoid claiming stronger runtime provenance than fixture construction proves;
- preserve evidence across checkpoint, replay, failure, and atomicity
  boundaries when those boundaries are relevant;
- permit later consolidation without losing any unique evidence obligation.

Unsupported or out-of-scope combinations do not automatically require executable cases. For obligations included in the
bounded coverage model, accepted behavior and required rejection through a real supported or trusted boundary require
executable evidence. When accepted behavior or a real validation boundary requires durable rejection of an otherwise
unsupported composition, classify that cell as a rejected obligation and test it as such. Behavior that is merely not
yet implemented is not a rejected obligation; any test for it follows
[test admission](../TESTING.md#test-admission-and-consolidation). Other unsupported or out-of-scope cells may remain
classified but unexecuted.

An additive evidence phase may temporarily retain overlapping regressions while
the behavior space is being mapped. Once an independent check confirms that the
coverage model accounts for the accepted dimensions and real boundaries,
remove duplicate regressions and temporary scaffolding while preserving every
unique obligation. A final independent review should verify both the resulting
coverage model and the consolidated evidence.

For this process, the completeness check is independent when it is performed by
a reviewer or agent that did not construct the coverage model being audited.
The final review must be performed by a reviewer or agent that did not perform
the consolidation it assesses. This does not require a new role framework or a
separate branch.

Do not require this multi-stage process for ordinary small changes, isolated
defects, or a known finite repair list whose coverage is already clear.
Pragmatic YAGNI permits systematic evidence when it is needed to resolve a
demonstrated completeness problem; it does not justify speculative test
infrastructure, unrelated hardening, or a permanent framework without a
concrete need.

## Runtime resume-equivalence invariant

For deterministic runtime scenarios, the required invariant is:

```text
uninterrupted execution
==
execution resumed after a save's JSON round trip
```

Two shared test-only helpers check it on generated code. `playContinued` (`tests/helpers/runtime/emitted-play.ts`)
plays a script whose waits time, media and permanent-button presses end, serving each stop as a host would, and again
restored from its save and forked after each operation that leaves a stop; the plays must agree operation by operation
(events, outcomes, view and state), and a continued session must save as the one it continues. `everyStopResumed`
(`tests/helpers/type-core/emitted-build.ts`) plays a script that never waits on its debug build, and again saved at
each statement stop in turn, restored through the public restore and run on; each play must give the whole play's
events, status, failure and final save.

The comparison makes no save layout, test-helper identity or private harness trace a public compatibility promise. It
includes:

- accumulated and resumed events;
- event sequence numbers;
- final runtime snapshot and status;
- serialized RNG state;
- speakers and default/contextual speaker state;
- developer-warning events, ordering, replay behavior, and explicitly serialized warning-deduplication state;
- scopes and bindings;
- loop frames;
- call frames;
- temporaries;
- prepared references;
- halt or structured failure state.

Specialized tests may also inspect selected events or state, but they do not replace complete equivalence.

The canonical self-contained checkpoint guarantee uses the serialized runtime RNG: every draw advances the session's
serialized `xorshift32-v1` state, and a host changes an outcome only through controlled randomness.

JSON-safe runtime state at every stop does not mean production execution must persist at every stop.

## Source-to-runtime conformance corpus

The current behavior-oriented corpus lives in focused test files under `tests/`
next to the behavior they cover, with `tests/runtime/language/source-to-runtime-conformance.test.ts`
exercising representative public-package scenarios. New representative cases
start with real `.tease` source, call the root `compileSource(...)` API, and
assert only the relevant observable diagnostic/span, event/order/provenance,
status, selected binding, structured failure, or checkpoint/replay result.

The resume-equivalence helpers above run plans the root API compiles. Use
`everyStopResumed` whenever a representative scenario that never waits stops at
statements, and `playContinued` whenever time, media or a permanent-button press
ends its waits. Pending-action suites retain their focused fake-time and
checkpoint cases because completion is a separate public operation.

Prefer behavior-oriented local tests over a generic case schema, fixture
registry, or broad instruction-plan snapshots. Inspect lowering only in focused
compiler tests where lowering itself is the subject. The bounded coverage model
for a consolidation/review lives in the active pull request rather than as a
second language specification or permanent test catalog.

## Parser recursion safety

Regression coverage verifies valid nesting beyond the removed parser guard and malformed-input diagnostics without
pinning an incidental host-stack failure point. Historical measurements in [`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md)
are diagnostic evidence, not CI thresholds or capacity.
