# Testing strategy

This testing strategy serves every part of the TeaseScript platform. Its goal is tests that earn their place: it draws
the line between tests worth having and tests that are not. Its rules on which tests to keep came after an earlier
stretch where tests grew to roughly two thirds of the codebase and pinned the code itself: every code change also meant
updating tests that guarded nothing, and CI slowed down.

## Authority and purpose

Accepted language and runtime behavior remains defined by accepted specifications and ADRs. This document defines the repository's verification strategy, required test categories, and quality expectations for changes.

Owner-selected release-stage testing outcomes are tracked in [`planning/RELEASE-ROADMAP.md`](planning/RELEASE-ROADMAP.md). Roadmap placement does not schedule implementation or accept unresolved syntax, APIs, host protocols, or architecture.

## Current testing model

The current repository uses:

- TypeScript type checking through `tsc --noEmit`;
- a TypeScript build that removes the previous compiled test tree before emitting, so removed or renamed source tests
  cannot remain discoverable;
- Node's built-in test runner;
- focused tests during development plus the complete configured suite before merge;
- real source-to-runtime tests where public behavior crosses parser, compiler, instruction-plan, and runtime boundaries;
- deterministic RNG seeds, JSON checkpoint round trips, and runtime resume-equivalence coverage;
- playground HTTP and static-path security tests;
- a dependency-free Chromium DevTools smoke script for the playground's loading, editing and compiling and for Playroom
  browser behavior; and
- a small repository-owned deterministic property campaign for runtime and source-pipeline boundaries.

The repository currently has no browser-automation dependency and no external property-testing dependency. New dependencies require a demonstrated need and the normal maintenance and security review.

## Reading map

This overview and the topic files below together define the repository testing strategy. Read every topic relevant to
the changed behavior and evidence; moving a section does not change its authority, trigger, conditions or exceptions.
Before adding, removing or materially changing tests, read [Test admission and consolidation](#test-admission-and-consolidation)
below, including its subsections.

| File | What it owns | Read it when |
| --- | --- | --- |
| [RUN-CHECKS-AND-RECORD-EVIDENCE.md](testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md) | The complete normal/diagnostic command reference, component checks/corpora, test layers and reproducibility. | Choosing or running checks and making a failure or result reproducible. |
| [PROVE-REGRESSIONS-AND-COVERAGE.md](testing/PROVE-REGRESSIONS-AND-COVERAGE.md) | Regression and runtime-check evidence rules, bounded completeness, resume equivalence and source-to-runtime coverage. | Fixing a regression, claiming enforcement, consolidating coverage or changing source-to-runtime or resume behavior. |
| [RUN-RUNTIME-HARNESSES.md](testing/RUN-RUNTIME-HARNESSES.md) | Differential, generated-code, property/fuzz, interactive-state and pinned-oracle mechanisms. | Changing or using generated-code, property, fuzz or interactive runtime harnesses, or implementing a pending action. |
| [VERIFY-PLAYROOM-AND-BRIDGE.md](testing/VERIFY-PLAYROOM-AND-BRIDGE.md) | Browser and visual verification, the layout-shift check, Worker diagnostics, Worker activation gate and device evidence. | Checking Playroom browser behavior, Worker/bridge delivery, visual evidence or browser fixtures. |
| [BENCHMARK-AND-CHECK-SCALING.md](testing/BENCHMARK-AND-CHECK-SCALING.md) | Coverage policy, benchmarks and complete scaling/growth rules. | Measuring runtime performance, assessing scalable changes or interpreting growth and coverage evidence. |

## Test admission and consolidation

Give each maintained test family a distinct evidence obligation: accepted behavior, a real public/trusted boundary,
confirmed regression, deterministic invariant, or material browser-only risk. CI time is costly, so every test must add evidence worth its run time: choose the cheapest
layer that proves it; keep representative source-to-runtime integration where isolated tests cannot prove the connection. Browser tests own
rendering, focus, input, scrolling and accessibility semantics, not repeated runtime normalization/checkpoint matrices.

Use the smallest representative fixture; retain large inputs when scale itself caused the defect. Separate expensive
setup from the boundary under test when a small integration case plus direct boundary evidence proves both obligations.
Measure changed suites and record revision, environment, command and timings in the issue/PR rather than imposing local
measurements as permanent limits.

Before removing or consolidating a family, record its obligation and remaining evidence in the issue/PR. Delete checks
that only freeze provisional geometry, development-fixture content, private implementation details, or temporary
incompleteness (for example an accepted or intended capability being absent, unsuggested, disabled, or represented by a
placeholder); preserve genuine regressions and browser risks exercised _through_ fixtures. Replace numeric tuning
assertions with observable behavior where possible. A POC check needs reassessment when its experiment changes or ends,
not automatic repair to preserve an obsolete expectation. Repeated input/viewport cases need distinct failure modes, not
merely different values.

Tests do not establish product policy. Each test must identify the desirable behavior that would regress if it failed;
"the code currently does this" is not enough. Derive expected values from specification or independent reasoning where
possible. A value captured from the current implementation is acceptable only as an explicitly scoped regression oracle
and does not by itself make that value a broader product requirement. For example, a numeric oracle tied to a current
algorithm, such as a plan-size baseline, may detect regression without making that number a project-wide accessibility,
performance, or compatibility requirement; identify that scope explicitly. The baseline may be reviewed and updated when
an intentional implementation change legitimately changes it.

Type-core tests compare analyses through the projections in `tests/helpers/type-core-oracles.ts`: what a program
publishes in the four modes (both orders, sharing on and off). A test that needs another projection adds it there instead of keeping a private copy. The
fixture's narrowing holds are one closed map of named records with reasons and issues: in every mode, independently
verify each name's existence, narrowing cell, own hold reason and continuing disagreement, comparing causes as a
multiset and reporting outcome, site, context and narrowing payload separately. A matching record returns to ordinary
assertions; a matching hold fails completeness.

What stays held after a teardown is checked through `tests/helpers/retention-witness.ts`. Its guarantee: after
teardown, no original object the connection reached survives, and no string holding a case's marker survives. Its child
(`retention-child.ts`) runs cases whose fixture carries the case's marker on every line, and keeps each connection and
its ops until the end. After the teardown:

- no string in the child's heap snapshot, read whole or, for a slice, as any part of its parent, may hold a marker;
- a torn-down connection reaches no more objects than a fresh one;
- nothing the connection reached before stays alive elsewhere.

`tests/bridge/retention-witness.test.ts` holds its positive controls: each holder kind found on a path through its own edge,
and each string representation with the marker cut at every position. Its limits, named in the helper: copies of
marker-free data; marker-free objects in private fields, closure environments, `WeakMap` entries or promise results;
bytes the connection never held; and unmarked returned scalars. A route that keeps bytes brings its own evidence of
their lifetime.

`tests/families/` holds the generators that reviewers and builders used as evidence, each module the sources of one
recorded evidence run, with their runner and module contract (`tests/families/README.md`). Their runs are outside CI:
before a type-core review round, the builder runs the affected areas against the base and head builds and reports the
counts. CI runs only `pnpm run test:families`, which checks that every module still reproduces its recorded run and runs
the property tool's own tests.

### Sampled sweeps

CI runs `pnpm run check` as two jobs side by side, `check-1` and `check-2`, one for each runner, each meant to end within
12 minutes at the slow end of runner variance (#1638, #1978); their limit, 15 minutes on GitHub and 25 on our own
runners, which a loaded host slows, is for a hang. Each builds and runs half of
the compiled tests (`pnpm test --shard=i/2`; `check-1` builds without the Playroom's type check, which `check-2` runs),
`check-2` also the checks before them (`pnpm run check:pretest`); a pull request of
documents only runs `check-2` alone, with the tests that read documents, and one of the Playroom's files with the
Playroom's tests ([CI's paths](testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md#cis-paths)); GitHub's free runners do a full run
in place of both where they can ([CI on GitHub](testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md#ci-on-github)). Every type-core test
file and every other of 10 s or more is listed, costliest first, with its median seconds over three CI runs or more in
`tools/test-runner/costly-test-files.mjs`, beside the seconds of `check:pretest`: each test job keeps its files' seconds as an
artifact for 7 days, and `node tools/test-runner/measure-test-files.mjs --write --from-ci RUN ...` regenerates the module from them
(on the temporary Forgejo, which keeps no artifact, each prints them in its log, and `--from-forgejo RUN ...` reads them there,
each test job on its own: only those at the runs' largest files-at-once value, the desktop runners', count, at least three per file, or a file keeps its previous weight; `--from-forgejo --base-branch BRANCH` takes the newest passed runs into BRANCH until each file has three, or as many files have three as in its latest hundred)
(`--from-ci --base-branch BRANCH` takes the first three matches among CI's latest hundred passed pull-request runs into BRANCH, which may be of one pull request or one head and may predate BRANCH's tip, while the current checkout supplies the file set; a refusal says how to find runs to give instead; its header names the runs; seconds measured on a worker do not predict CI's). A new type-core test file runs in full
before it has an entry, at the other files' seconds; `check-changed` and the shard test name it, and the coordinator
lands its entry from the merge's CI runs in a light pull request. The full suite starts the listed files
first, and `tools/test-runner/test-shards.mjs` shares the files out so that the jobs end together, `check-2`'s after its checks
before the tests. Their costliest sweeps
that claim something at every member of a list visit of each list the first, the last and two evenly between
(`sampled`, `tests/helpers/sweep.ts`), and `type-core-sharing-differential` runs its fixture and matrix programs in the source order
alone, `type-core-candidate-checked-operands` plays its wrapped operands, `type-core-candidate-records` its compiles on the one-file route and `WRITTEN_COPY_MATRIX` its host forms by turns, `type-core-candidate-own-fields` visits one cell of an object that holds itself and is invalidated, and `type-core-nesting-levels`'s growth gate measures every row at 64 in the forward mode and its growth clauses on three rows; a search for a member where something happens keeps its list. `TEASESCRIPT_SWEEP=full` makes every sampled list
whole and runs those programs in both orders: `TEASESCRIPT_SWEEP=full pnpm run test:compiled`, after `pnpm run build`,
is the sweeps' queue evidence, which the builder of a change that can move where a limit refuses, or how an operand, a
wrapper around it or a host value is read, runs on a worker before a type-core review round, beside the generator areas
above.

### Frozen retained state

In the type-core suites, a test-mode instrument (`tests/helpers/retained-instrument.ts`, installed by its preload
through `tools/test-output-filter.mjs`) checks the state the type core keeps between solver runs where it is stored and
at each run switch, and freezes what an ended run stored (#2417). It counts each refusal it throws, wherever it is
caught, and the preload fails the file at its exit when it threw any. It catches a write that the type core makes by
ordinary code, across runs, in test mode; it does not claim to resist code written to get around it.

Covered, each closed by construction:

- **What a maker returns:**
  - a record, an arena or an array: a copy of the given top level (`retainedCopy`) that the instrument wraps;
  - a map, set, weak map or weak set: its own writers.
- **The plain data a covered kind reaches.** It is frozen at the switch. V8's `TypeError` at a write to plain data
  frozen at the switch, to what a registration freezes or to a locked owner field is a refusal while it leaves the core
  as the pending error: the `catch` and `finally` rule keeps it from being handled in `src/type-inference/`
  (docs/LINTING.md, "Retained state in type inference"), and the compiler's own catches outside take only native stack
  exhaustion. It is not counted where it is raised, so a later error can replace it (listed below as not covered,
  #2630). The instrument's own refusals are counted where they are raised, and are not affected.
- **An owner's fields:** locked at its first switch and opened by marks. Its private fields are reached through
  `hidden`.
- **A registered program:** what it reaches is frozen, its maps and sets refuse writes, its typed arrays are compared
  at the process's exit, what its walk cannot see into (a weak collection, another built-in, an accessor) is refused,
  and its classes' private collections are reached through `hidden` (`Retained.programPart`).
- **A registered function's own properties:** frozen at registration.
- **A typed array under `TYPED_ENTRIES`:** compared at the process's exit with its bytes when its run ended; a
  difference fails the file.

Not covered, each with its reason:

- module scope (#2569);
- what a closure captures (its registration comment, read at review), and what a function the program reaches
  captures, a bound function's values among them (code the program's indexing made);
- code outside `src/type-inference/`: an owner given to it, its writes and its catches;
- V8's `TypeError` at such a write when a later error replaces it before it leaves the core (#2630):
  - a generator closed by a loop whose body throws, whose `finally` makes the write (the engine drops an error raised
    while it closes a generator);
  - a `finally` whose call throws after the write.

  No generator `finally` in the core writes retained state today: the six are in `consumerItems` and `#valueAt`
  (`core/values.ts`), `valueAt` and `contractOfValue` (`core/contract/value-kinds.ts`), `#contract`
  (`core/contract-descriptors.ts`) and `sharedSteps` (`core/budget.ts`);
- a prototype set by a `"__proto__"` key from data on an owner, a registered function or a function the program
  reaches (#2630): no core file writes a key from data to one. Of the 93 lines this lists in `src/type-inference/`
  at #2417's head, 88 of them writes, none has an owner (`this`, or `pass` in `answers.ts`) or a function as its
  object:

  ```sh
  rg --pcre2 -g '*.ts' -o '(?<![\w.$\]])[\w$.#]+(?:\[[^\]]*\])*\[[^\]]+\]\s*(=|\?\?=|\|\|=|\+=|-=)(?!=)' src/type-inference
  ```

- a typed array written and then restored between two comparisons;
- a private `readonly` field assigned again in its constructor after a run switch inside that constructor;
- a write within one run; production;
- admission and the receiving domain (#2417); `narrowing/`, whose place in the rule is a decision of its own;
- an `IDENTITY_CLASSES` class's own state, each listed with its reason;
- the retained API itself, a trusted implementation.

It runs in two regimes:

- **CI** freezes only the files of `tests/helpers/retained-subset.ts`: a greedy cover, by their frozen cost, of every
  retained kind by its site, owner kind and registered function that the type-core files exercise frozen, within no CI
  shard above 10 minutes. That file names what the subset does not exercise. Its work-pinning suites run again
  unfrozen in `tests/type-core-production/`.
- **The whole survey** freezes every type-core file, as one queue pool, outside CI and never scheduled. A pull request
  that changes `src/type-inference/core/**`, its retained makers included, carries in its READY the whole frozen survey
  at its head, unless `tools/same-code.mjs` shows each of its files there changed in spacing and plain comments only:
  the pool's job exits, and the files, refusals and frozen writes that `node tools/retained-survey.mjs` counts. From
  the pull request's checkout, `<SHA>` its head's full SHA:

  ```sh
  node tools/retained-survey.mjs --items > /tmp/agent-work/<task>/survey-items.txt
  sx-job submit --name 'survey-{i}' --owner <owner> --campaign <tag> --items /tmp/agent-work/<task>/survey-items.txt \
    --target 20m --checkout <SHA> --unmerged "the whole frozen survey of the head" --timeout 2h --mem 8G -- \
    bash -c 'cd "$SX_CHECKOUT" && mapfile -t items < "$SX_ITEMS" && RETAINED_SURVEY="$SX_OUT/survey" NODE_OPTIONS=--max-old-space-size=4096 node tools/test-output-filter.mjs "${items[@]}" < /dev/null > "$SX_OUT/filter.txt" 2>&1'
  sx-job priority now --for ready --owner <owner> --campaign <tag> # where a READY waits for it; a landing: --for landing
  sx-job wait --owner <owner> --campaign <tag> --max 50m
  sx-job gather --owner <owner> --campaign <tag> --into ~/work/evidence/<issue>/<SHA>/survey
  node tools/retained-survey.mjs ~/work/evidence/<issue>/<SHA>/survey
  ```

  The priority is a command of its own, since the queue refuses `--for ready` on a submit of more than 8 items; it lets
  8 of the survey's jobs at once go first.

  A job starts outside its checkout, hence the `cd "$SX_CHECKOUT"`. The heap is fixed because the queue sizes a job's
  heap from its memory cap, which is at least `--mem` where a worker's budget holds that, and at most 4,192 MiB:
  under a small cap the heap is smaller than the reserve of the oracle's questions (`questionRoomOf`,
  `tests/helpers/type-core-oracles-answers.ts`) and a file's
  questions stop as `memory` at once; with the heap fixed, a cap too small is a kill the queue retries, not a test's
  result. The last line, which runs in any checkout, since a survey holds the list of its commit's files, exits 0 when
  every type-core file was
  surveyed with no refusal and no frozen write; the tests' own outcome is the jobs' exits. `RETAINED_FREEZE=all` freezes
  every file without the survey's notes; `check-changed --quick` runs the type-core test files a change touches so,
  the quickest first up to 60 s by CI's measure, and names the rest.
  Each file the count names `not surveyed`, however its job ended (on a loaded worker, the test runner stops a file of
  a pooled job after 45 minutes without a test boundary), is run again alone at the same head, and the count reads both
  folders.

`RETAINED_MEASURE=<folder>`, with `NODE_OPTIONS=--enable-source-maps`, freezes every file too and writes what each
exercises by its source site: the measurement the subset is chosen from.
