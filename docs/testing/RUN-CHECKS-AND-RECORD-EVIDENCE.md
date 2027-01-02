# Verification

How to run verification checks for every part of the TeaseScript platform and record the results so someone else can
reproduce them: the normal and diagnostic verification commands, the checks and corpora by component, the test layers,
and the reproducibility requirements. The [testing overview](../TESTING.md) says when to read each testing document.

## Normal and diagnostic verification

`pnpm run check` runs formatting verification, lint, lint-rule/exception fixtures, Knip, the doc links, and the build
with compiled tests, preserving actionable failure information. `pnpm run format` applies the formatter policy; `pnpm run
format:check` verifies it without writing. `pnpm run lint` applies the [type-evidence policy](../LINTING.md); `pnpm run
test:lint` type-checks and tests the maintained rule implementation; `pnpm run knip` checks the selected unused-code and
dependency categories (`knip.ts`), which leave out unused exported types: `pnpm exec knip --include types` lists
those, as a removal needs. `pnpm run check:doc-links` runs remark-validate-links, with remark-gfm, in unified-engine within
its own process, on exactly Git's regular Markdown files: it reports every relative link and heading anchor in the
Markdown files that Git tracks or does not ignore that does not resolve. Absolute URLs, this repository's included, are
not checked. Outside that claim, as the plugin does not read them as GitHub does: raw-HTML links, and GitHub's view
forms (`?plain=1`, `?raw=1`, a folder's README anchors, a heading GitHub's sanitizer filters a tag from); the docs have
none of them. A reference definition naming a missing file is reported even when no link uses it. A broken link fails
`check:pretest` wherever it sits, so its fix belongs to whoever moved the file or renamed the heading, also in a file
they did not touch. `pnpm run check:imports` runs dependency-cruiser over each tsconfig and checks the import
boundaries the architecture documents declare, and value cycles; its header (`tools/repository-checks/imports.mjs`) is
the one place that states its claim, the boundaries with their sources, the packages each area may import with their
reasons, the waiting list and the generated-component exception, what it does not see, and what no document declares.
`pnpm run check:readme-paths` checks that every backticked path in the maps and routing documents
`tools/repository-checks/readme-paths.mjs` lists names a tracked file or folder; its header says which spans it reads
and which it skips. `pnpm run check:workflows` checks that each CI workflow pins every action it uses to a commit SHA
and that each job that checks out the repository can read its contents, within the limits its header names
(`tools/repository-checks/workflows.mjs`).
`pnpm run lint:design` and `pnpm run test:lint:design` check the [Playroom design
contracts](../LINTING.md#playroom-design-lint) and their positive/negative fixtures; both are included in
`pnpm run check`.
Independent pre-test gates and UI checks/builds run concurrently through `tools/check/run-parallel.mjs`, no more at once
than fit in the job's cores and memory (`tools/check/steps-at-once.mjs`, which `tools/check-changed.mjs`'s checks share);
the pre-test gates are the package scripts `tools/check/check-pretest-steps.txt` lists, one per line, longest first.
`pnpm run check` (`tools/check/run-check.mjs`) runs the build and the compiled tests also when a pre-test check failed, and
its last line names what ran, failed and did not run. TypeScript compilation precedes UI work; compiled tests run only
after all builds pass, as many files at once as
`node --test` runs (one per core but one, the cores capped by the smallest cgroup CPU quota above it, in a queue job by
its own scope's, and by `SX_CORES`, the queue's core hint for the job), fewer under the job's memory: as many as fit at 4 GiB plus 576 MiB a file in `SX_MEM_MIB` (the
job's cap in the queue, in MiB) or the smallest visible cgroup limit, whichever is smaller, so the variable can lower the
figure but never raise it above a cap the runner can see (`tools/test-runner/test-files-at-once.mjs`). A file that reports no test of
its own, as one whose process ends before its tests report, fails the full suite and is named. Each command's output is printed together, including warnings. A failed command stops no
other in its group, and its leftover process group is terminated. On SIGINT and SIGTERM, `run-parallel` stops its own
command groups, escalating after a grace period, and starts no other; `run-check` forwards the signal and waits for its
part, without a deadline. A command `run-parallel` stops this way is labelled `ABORTED`, not `FAIL`. `pnpm run test:verification` runs every
`tools/**/*.test.mjs` outside `tools/oxlint/`, whose tests `test:lint` runs, by glob: a new tool test needs no entry. It
and `test:families` run `node --test` through `tools/test-runner/node-test.mjs`, which in a queue job runs no more files
at once than `SX_CORES` allows.
It checks scheduling, diagnostics and process cleanup (POSIX cleanup assertions run on CI; Windows uses `taskkill /t /f`). A tool test that builds a git
repository takes its git environment from `tools/fixture-git.mjs`, so that no host git configuration, ignore or
attributes file, `GIT_*` variable or message language reaches the fixture; the helper's comment names what it keeps.

Use `VERIFY_SERIAL=1 pnpm run check` for serial diagnosis or constrained machines, or `VERIFY_AT_ONCE=N` for N steps at
once; either runs the same commands.
CI uses a job-local Node module compilation cache. Standard checks omit UI source maps because no configured check
consumes them; direct `pnpm run build` and `pnpm test` runs retain source maps. UI builds write separate `dist`
subdirectories, Vue typechecking emits nothing, and the clean-build regression uses an isolated temporary directory.

`pnpm run test:full-output` and `pnpm run check:full-output`
are diagnostic reruns only when compact output is insufficient for a failure or
specific investigation. `pnpm run check:full-output` runs `pnpm run check`'s stages with `TEST_FULL_OUTPUT=1`, which
gives every test run in them full output. Do not run a normal and full-output variant by default
for the same revision. Focused checks remain appropriate when they supply
distinct task-relevant evidence. To see what the checkout's compiler and
runtime do with one source or a project, run
`pnpm run probe [--run] [--json] <file.tease | - | folder | file.tease...>`
after `pnpm run build:typescript`: it prints the diagnostics and, with `--run`, the
messages, runtime failure, or first player interaction of the script played as generated code, as a page plays it
(see `tools/probe.mjs`).
A folder is one project of its `.tease` files, as are several files at their paths from the folder that holds them
all; the project runs from its `main.tease`, so a `call` or `goto` to another file can be tried.
A run reads the current time only when `--clock 2026-10-04T18:30:00Z` gives it a UTC
wall clock, and `--zone Europe/Amsterdam` replaces UTC with that IANA time zone.
Its `playerProfile` has person fields, which `playerProfile.petNames` reads and `player.copyFrom(playerProfile)`
copies, only when `--player-profile profile.json` gives a JSON object of them, such as
`{"firstName": "Alex", "petNames": ["puppy"]}`. The probe is a developer aid, not a test.
The suite is every `*.test.ts` under `tests/` at any depth, except under the top-level `fixtures/` and `helpers/`, which
hold no tests. Any other test file there (a `*.test.mjs`, one in those two folders, in `node_modules/`,
`bower_components/` or `jspm_packages/` (in any ASCII case), or under a name beginning with `.`, which `tsc` does not
compile) fails the suite's listing by its path unless another step runs it (closed lists, `suiteTestFiles` in
`tools/test-runner/test-shards.mjs`: `pnpm run test:families` runs `tests/families/property/test/*.test.mjs`). A file is
named by its path under `tests/`, one at the top by its name alone.
Lists keyed by file path (inventories, ratchets, census tools) break silently when a file moves, and only the full
suite catches them: a change that moves code first searches for the old path and names the hits in its plan.
`pnpm run test dist/tests/<file>.test.js` runs one compiled test through the same compact filter; `--naming <word>...` before the paths adds, each file once, every suite test file whose source names one of the words as a whole identifier (`pnpm run test:naming <word>...` alone, on a built checkout), so a change to what a statement does, says or counts also runs the tests that write its name (not those that reach it through a helper or fixture); it refuses a word no test file names, a folder among the paths, and one file named in two spellings. The filter fails before running anything when a passed path matches no file, and ends with each named file's test counts (`ℹ <file>: N passed`, and `; the file failed outside any test` when it threw while loading or its process ended non-zero); a named file that ran no test (a suite alone is none) fails the run, unless the tests were selected (a name or skip pattern, or `--test-only`, as an argument or in `NODE_OPTIONS`), where its line says the selection matched no test in it; a named file that `tests/helpers/core-refusals.ts` holds whole gets a line naming the hold and its issue (#6187); the per-file counts, and this check, need Node's default process isolation, and a watch run is not checked per cycle; use `pnpm run test:full-output dist/tests/<file>.test.js` only for diagnosis. On a passing run, a diagnostic line over 2,000 bytes keeps its first 200 and says how much was cut; a failing run prints such lines whole at its end, and full output never cuts. When a file of the run reaches the Playroom loader by its imports, the filter fails before running anything if `dist/player-test-modules` has no stamp or was built before a file of the checkout changed, a test or document included; `pnpm run build:focused` builds TypeScript and that bundle when stale. Outside a queue job, whose tree is built for its own commit, it also fails when a named compiled test file is older than its TypeScript source and no plain TypeScript build has started since that source changed (`tools/test-runner/stale-compiled-tests.mjs`); `pnpm run build:focused` brings it up to date. In the full suite and for named files, a test, or one of its hooks, that waits 5 minutes fails (`TEST_LIMIT_MS`, `tools/test-runner/test-in-flight.mjs`), so an asynchronous hang fails by name (its line can wait until earlier files have reported); synchronous work is not ended. A test or hook that needs longer sets its own `timeout`. A file that goes 30 minutes without a test beginning or ending while none of its tests runs (it hangs loading, between its tests or after its last) is stopped with the processes it started and fails, its line naming the file and the time, and the other files run on (`STOP_MS`, Linux only, #3589); if it still runs after that, the run is ended. Node reports a synchronous stretch, tests in a row included, only when it ends, so a passing file that worked synchronously for 30 minutes would be stopped too: the time is a margin, not a bound, chosen far above the costliest file (`costly-test-files.mjs`) on a loaded worker and the slowest test (99 s at 15 files at once) and short enough to end a hang within one 55-minute queue wait; a shorter job limit, as CI's 15-minute test shards, ends the run first.
`node tools/check-changed.mjs` runs before a push the checks CI fails on for what changed since the base (`git diff --check`, `merge commits`, format, oxlint, knip, the doc links, the imports, `test:lint` for every change that is not documentation only, and the type checks and tool tests selected by every touched path, deleted ones and both sides of a move included; its `check` function lists them and its header its exit codes), then, for a change that is not documentation only, `build:focused` (the TypeScript build and, where stale, the Playroom test bundle; not in a queue job's tree that is as the queue built it, whose `dist/` the tests use) and the compiled tests whose source names a `tools/` path (`tools/test-runner/tool-tests.mjs` gives the rule), with, for a change to a file under `src/type-inference/core/` other than documentation, the type core's inventory tests and the tests outside `tests/type-core/` that compile through `CORE_BACKEND` (the checked tree's `tools/test-runner/core-inventory-tests.mjs` lists them), and the tests that read the source it can change (`tools/test-runner/source-reader-tests.mjs` lists them, with what each reads; a row's `documents` select it for a documentation change too); `tools/test-runner/test-uses.test.mjs`, which both runs run for a change to a module under `tests/` or to the lists, beside the quick tool tests that call `suiteTestFiles`, fails a test missing from either list, unless it reads only through a module the list names with a reason, such as a fixture reader (#5250, #5336; what it does not see, its module's header); CI still runs the whole suite. Each verdict prints as its check ends, a failure's output with it; when a fast check (any but the type checks and project tests) fails, the build and the compiled tests do not start, and the last line names them as not run. `--merged` runs them on HEAD merged into the base's current commit, as CI tests after a squash. In a checkout the queue has already merged with its base (`--merged-with`), every run finds that merge by itself: it takes the merged base, and `merge commits` judges the head's merge commits and not the queue's own merge. `--quick [--base <ref>] [--fix] [--text <file>]... [<file>...]` runs, before the first queue job, each check CI runs that is fast on the changed files, uncommitted ones included, or on the named ones among them (the type checks included; knip, for any change but documents (documentation and any other file under `docs/` but code), reads the whole program), a line each and the failure's own output, then names, each with its command, what it leaves to the full run: the compiled tests the change selects (but `type-core-kept`, which it runs from its source, #8704), the pinning suites the mapper lists, `test:lint`, `test:verification`, `test:build:typescript` (which only CI runs) and, where a heading or a label leaves the accepted record's pages or a module that reads them changes, the citations of every other file (those of the changed files it checks itself, #8909); its last line names, after `STILL NEEDED`, those of them that the changed paths call for, apart from what every quick run leaves, compiled tests with the name that `--quick --tests NAME` takes; `--fix` runs Prettier's write first, and `--text` adds a file such as a pull request's body to the em-dash check. `--quick --commit <commit> --base <ref>` (no `--fix`) checks that commit instead of HEAD, in a temporary worktree with the checkout's `node_modules`; `integration.mjs check` runs each landing commit's quick checks as a queue job instead (its `--help`). `--print-base` prints the base a run without `--base` takes, and runs nothing; `--help` or `-h`, beside other arguments too, prints the usage. On the LXC every run but these, one that focused-run or CI started, and a `--quick` one whose change has no code file (it runs the document checks here; the tool's header says what a code file is) hands itself to `focused-run`, which runs it on the queue; one with `FOCUSED_RUN_INSIDE` outside focused-run's `focused.slice` refuses.
`tools/archive-replaced-heads.mjs` is a `pre-push` hook: before a push deletes or rewrites a ref on the remote, it pushes the old value to `refs/archive/<sha>` there and keeps the same ref in this clone, and refuses the push when it cannot or when the push would delete or rewrite an archive (its header lists the rules and the limit).
`node tools/reading-route-size.mjs [--rev REV] [--base REV]` prints the characters each workflow role reads before starting (each start-route document whole, or, of one whose sections `docs/agents/README.md` routes, the sections it routes to that role), each document's whole size, the conditional documents beside them, and each `.md` path that `AGENTS.md` or `docs/agents/README.md` names and its lists do not classify (its header names where the route is stated); CI's "Reading route size (reported)" step, after `check:pretest` in the job that runs it, prints it with a pull request's difference from the base and never fails. CI runs the head's copy of the tool: if that copy cannot read the base's route table, the role comparisons it reports can be wrong until the head includes a copy that reads it.
`node tools/test-runner/ci-test-counts.mjs <run id>` prints a GitHub Actions run's node:test totals (tests, pass, fail, skipped) per job and step, read from `gh run view <run id> --log`, and their sum; `--log <file>` reads a saved log.
`node tools/counters.mjs [ROOT] [--json]` counts a checkout's lint disables, `@ts-expect-error` and `@ts-ignore` directives, skipped and todo tests and shrink-only list entries, with the `@ts-` directives also counted in tests and outside, and the skipped tests without a condition, as a platform guard and on another condition (its header defines each), for comparing them over time; it also lists the files of more than 2,000 lines that the structure check asks its question of.

CI and tests verify executable code, scripts, configuration, generated artifacts,
and real machine-checkable boundaries. They must not freeze living documentation
prose, headings, routing wording, lifecycle wording, or equivalent Markdown
content as required string assertions. Documentation correctness and ownership
remain implementation, review, and explicitly assigned audit responsibilities.

### CI's paths

A pull request into `main` takes CI's `short` path when its changes are all documents, its `player` path when they
are the Playroom's files with or without documents, and the `full` one otherwise (owner, 2026-11-17, 2026-12-18). An
integration branch's pull request (`integration/*`) always takes `full`, so what lands is tested whole, but for test files
that passed before with the same inputs ([CI on GitHub](#ci-on-github)).
`tools/check/ci-path.mjs` decides, in CI's first job (`classify`), from git's diff of the base's and the head's whole
trees, each path made of ordinary names (letters, digits, `.`, `_`, `-`, none hidden):

- documents, added, changed or deleted: Markdown at the root or under `docs/`, `WISHES.xml`; and Markdown under `src/`,
  changed only, as an addition or a deletion adds or removes a folder the source walkers can read as a file;
- the Playroom's files, changed only: `player/**/*.ts`, `player/vue/src/**/*.{vue,css,svg}`,
  `player/vue/{index,parent}.html`, `player/text-slots.json`, `player/README.md`, `player/vue/src/README.md`,
  `tests/{player,bridge}/**/*.ts`, `tests/bridge/expected/**/*.json` and `tools/{player-smoke,player-pictures}/**`'s
  `.mjs` and `.json` files; not a declaration file, a `*.config.ts`, `player/vue/test-modules-sources.ts` or
  `player/vue/reka-scroll-thumb-patch.ts`.

Any other path or kind, a path `tests/families/baseline-inputs.txt` lists or a list that differs between base and
head, a change to the classifier, a pull request into another branch, another event, and any failure take `full`.
Outside the admitted files the head's tree is then byte-identical to `main`'s tip, which passed this check, and so,
through any narrower paths before it, to a tree that passed the full check. Both narrower paths skip check-1, and check-2
runs every step but its shard, and instead of it:

- `short`: the compiled tests that read documents (`tools/check/document-tests.txt`). `tools/check/document-tests.test.mjs`
  requires each test file that names a document to be listed there or exempt; a test that reads one without naming it
  is listed by hand.
- `player`: one build, then the compiled tests `tools/check/player-tests.mjs` selects: every test under `tests/player/`
  and `tests/bridge/`, the tests outside them that read the Playroom's files (`tools/check/player-readers.txt`), the
  source-reader tests and the frozen subset the change selects, and with a document changed, `short`'s; and check-1's
  regression report. `tools/check/player-readers.mjs` generates the list from the tests' imports and the paths their
  modules name, and `check:pretest` checks it on every path: a reader it lacks, or a read it cannot resolve that its
  `SITES` does not class, fails the check.

The required `check` passes only on the jobs of the path chosen, and `ci-wait.py`'s result line, which
`pull-request.mjs ready` prints, names a narrower path. Such a green run says less than a full one:

- a `short` or `player` run is no evidence about the compiler, the type core or the runtime's shards;
- no path replaces the browser smoke ([VERIFY-PLAYROOM-AND-BRIDGE.md](VERIFY-PLAYROOM-AND-BRIDGE.md));
- a `player` run never satisfies a direct merge into `main`; only an integration pull request's `full` run does.

The other tests are not rerun on such a pull request, so an outcome that depends on time, load or the runner is not
observed again there. When an integration run fails a test that one of its changes' own narrower path did not run,
its log names the test and that change (`player-tests.mjs --skipped`); where that change made it fail, the path's
boundary missed a reader, to report rather than retry.

### CI on GitHub

What goes to GitHub is public there. Test suites of work that has not landed may go too (owner, 2026-12-22 and
2026-12-23, #5829), under the owner's conditions: no converted Teases; no tokens or addresses; the owner's own name and
their other account nowhere; our own machines take the work back when GitHub stops; and at most 5,000 runner minutes a
day.

A pull request's `full` run is done on GitHub's free runners where that works, and by check-1 and check-2 where not
(owner, 2026-12-22). The job `github` asks for it and waits (`tools/check/ask-github.mjs`); GitHub gets the files of the
head and of its merge base with `main` as two commits without our history, messages or names, and runs there what check-1
and check-2 run (`tools/check/github-job.mjs`): the checks before the tests as one job, the compiled tests as four shards.

- It passed: check-1 and check-2 are skipped, and `ci-wait.py`'s line says that the full path ran on GitHub. That is a
  full run, whether or not it left test files out as below.
- A check or a test failed: the job `github` fails with the log, which `ci-failures.mjs` reads as any other. Nothing runs
  again, and nobody needs GitHub to repair the change.
- Anything else (no answer, a lost job, a limit, a text in the files that must not become public): the job says why, and
  check-1 and check-2 run by themselves. Nothing has to be repaired first.

What stays on our runners: the `short` and `player` paths; a run started by hand, from which the shards' weights are
measured (`measure-test-files.mjs`); and a pull request of its own that changes a test file declaring a regression case,
as the report on those cases reads `main`'s real history. After a red `integration/` run on GitHub,
`player-tests.mjs --skipped` does not run by itself: the log's last lines give its command.

**A landing there does not run a test file that an earlier landing or the daily run of `main` passed with the same
content in everything it read, listed or looked for**, on the disk, in the environment and of the machine; every other
one runs. Each shard records that of the files it runs (`tools/test-runner/inputs/record.mjs`). A file that starts a
program other than Node, or whose inputs cannot all be told, has no record and always runs. So a green landing means of
each test file that it ran, or passed before with the same inputs, and its line in the job `github` counts both and names
the run the record is of.

What a record cannot hold is seen again in the daily run of `main`, which leaves nothing out: what depends on time, load
or chance, on a file's times, or on the processor's model and the machine's name. When that run fails on a file that
landings had left out, or none has passed for two days, landings run every test file again. Our own runners always do. Our
queue's workers, asked for a commit's suite, leave out what a landing of that commit on GitHub would: they compare only
what the tree itself holds (`TEST_RECORD_THERE`).

## Checks and corpora by component

Each row defines that component's [evidence levels](../DEVELOPMENT-WORKFLOW.md#evidence); each level includes the ones
before it. An empty cell has no corpus yet.

| Component | Level 1: checks | Level 2: before/after comparison | Level 3: extended set |
| --- | --- | --- | --- |
| Compiler | the checks of [Verification](../DEVELOPMENT-WORKFLOW.md#verification), plus the `tests/families/` areas the change touches, base against head (for the type core, at least the fixture and messages areas) | level 1 plus the families' set (the `tests/families` corpus in its four modes), base against head, classified, run and read as one with the converted packages by `tools/compiler-replay.mjs evidence` and `evidence-report` (their headers), which compare each source's runs mode by mode through one table and exit 0 only on whole evidence whose results are equal (the first line says where work alone differs; it counts the packages' new, gone and reworded errors and warnings by code, with `--by-change` at each change of a list, and keeps their places in a file that stays local), 1 on whole evidence that moved, differs in a result, has a check that ran and failed, or completed nothing, and 3 where it is not whole (a part or a check step missing, a source missing or failed, or facts from before #2796 or malformed); the areas of a comparison are read with `compiler-replay collect` until the evidence command reads them (#2844); the growth bar always applies when the change touches `layersOf`, the walk, admission or the contract | level 2 plus all areas and the held set with stops, classified; `TEASESCRIPT_SWEEP=full` ([Sampled sweeps](../TESTING.md#sampled-sweeps)) |
| Runtime | the checks of [Verification](../DEVELOPMENT-WORKFLOW.md#verification) | the [conformance corpus](PROVE-REGRESSIONS-AND-COVERAGE.md#source-to-runtime-conformance-corpus) run at base and at head, outcomes compared | level 2 plus `tools/benchmark-runtime.mjs --compare --all` on the base's and the head's builds: each benchmark case that compiles equal at every cut, its save's text included, and restored and forked at every cut; a case both builds' compilers refuse with the same message is named left out ([`benchmarks/runtime/README.md`](../../benchmarks/runtime/README.md#cross-build-comparison)) |
| Backend | none yet: its checks, compatibility documents, and area label come when the backend exists | | |
| Website front end | none yet: its checks and area label come when the front end exists | | |
| Playroom | the checks of [Verification](../DEVELOPMENT-WORKFLOW.md#verification); the [scoped visual check](VERIFY-PLAYROOM-AND-BRIDGE.md#playroom-browser-and-visual-verification) after a visible UI change; [`pnpm run test:player:browser`](VERIFY-PLAYROOM-AND-BRIDGE.md#local-browser-smoke-and-future-host-e2e-gate) for a change to `player/` or its fixture packages | `pnpm run test:player:browser` plus [`pnpm run test:player:preview`](VERIFY-PLAYROOM-AND-BRIDGE.md#playroom-browser-and-visual-verification) | a real-device check |

The exact compiler comparison uses `tests/families/plans.mjs` for the whole plan, diagnostics, charge trace and
questions in four modes, counting resumed records in its verdict and refusing one build as both trees. Judge each
compile, each analysis and search work between analyses separately against the unit limit, using the source's
natural compile allowance even for a test-allowance run; a safety-net timeout means uncharged work, never a unit stall.

When either tree leaves nodes unanswered, compare the common answered prefix by hash: answers and records unless either
side stopped at a binding, every occurrence both answered, and route. A differing prefix is a difference; an agreeing
prefix remains explicitly incomplete. Count equal unanswered counts with equal recorded answered parts as agreement
apart; missing counts or parts cannot establish it. List alike sources separately without rerunning them, require
ordinary plus alike agreement to cover every source for closure, and refuse inconsistent totals, reading older absent
alike totals as zero.

Read rerun judgments in supplied order: the latest replaces an earlier attempt only if either stalled. Two completed
attempts are repeats and are refused by source if their results differ; replay records are never replaced, and counts,
verdicts and the index use only the selected attempt.

Keep a stall's tree, mode and check in its record and saved index, including stored-base-only stalls and crashes between
runs. Count fatal V8 errors and signals as crashes per tree, separately from unit stops; a head-only crash takes
precedence over a difference in the exit status. Give each source process its requested heap regardless of inherited
Node options; report the measured effective limits and any probe failure so an override is visible. Growth summaries
are advisory, excluding and counting runs stopped on either tree; stored-area summaries retain reasons, grants and
over-limit runs, including older records without a reason. Use the stall summary's total as the campaign evidence total.

Keep the base's sampled heap peak when the head aborts; count and name sources with a near-cap run per tree, treating
peaks as advisory, never as stalls, exit criteria or stored baseline identity. Report each built tree's actual
question-grant, work-ledger and publication-hash capabilities, with compiled coverage of the real exports so a rename
cannot silently remove them.

Submit exactly the checked, complete zero-based shard list, refusing missing, repeated, out-of-range or malformed items
and mixed shard counts. Forward only admitted queue options that cannot change or multiply that list, testing every
forwarded option against the received items. A batched area is complete only when its batches cover every source;
explicit source lists refuse empty, malformed, unknown or repeated places and cannot be combined with store, shard or
only selection.

A seed names the
compiler build and holds every area's plan and shard table, with no shard; validate imports as external data, including
plan version, area, positive manifest-matching shard count and complete ordered entries. The manifest's recorded shard
count controls filling and comparison, including older counts; refuse a first writer using another count and require
complete coverage when comparing across counts. Adopt a seed or check it equal; accept a shard only against the central
manifest and plan, its expected source membership and a source-bound certificate for every stall. Compare an existing
shard by its lines and refuse differences without replacement; baseline status succeeds only when the seed names its
build and every recorded area is complete.

**Replay sizes and stores (#5857).** A builder's `compiler-replay.mjs submit <base> <head>` reads the base's store by
itself where one holds the sizes asked, so that the base's areas are not run again, and names it in its first line; it
runs both trees where the base has none, or with `--two-trees`. `--baseline` is refused there, since the queue would
fill a full store of the base for it, unless `--fill` asks for that (#7764). The set of a builder's `submit` or
`evidence`, and the packages, likewise read the base's runs from an earlier replay's results while the queue keeps
them, and run the head alone (#7779); `--two-trees` turns that off too, and a landing replay never does it. A builder's
`evidence` and `landing-submit` take the converted Teases as `--packages current`, the set the catalog serves; they take
another folder too, and say, as `landing-read` does, that it is not the current set (#9671). A builder's
replay against the store
(`--baseline`, or a store it found) and a landing replay (`landing-submit`: `submit --baseline --store --capped --github`) run
capped: every area up to size 256 and
none of `copies`' heap shards (its shards 36 to 63 of 64), nor the runs `tests/families/daily-runs.json` names by
generator, size and check (#7282: 17 `copies` generators at 256, and `landing-chain-narrow-read-work`'s stops at 64
and 128; a generator no row names runs whole); the set, the packages and the checks run as before. Their jobs need the
base's store of either kind, the landing stores a capped one (`tests/families/README.md`), and `collect`'s first line
names the cap and how many runs the daily run owes the replay, a line for each row after it. The daily run on `main`
(from 03:00Z) covers what they leave out: every size and the heap shards. It has `main`'s full store filled, then
compares it with the previous day's, running no area again (`submit <a commit of that store> <main> --baseline
--computed`, then `collect --full-sizes`, whose exit 1, `apart`, is a difference). Its read-out says first that the
areas come from two stores, and which, then names, under `newly at a limit:`, each run the store answered whose head
now meets the cost limit (`TSC012`) or fails for memory, which is a difference. A replay that runs its head's areas
itself also names a run that comes near its memory cap, which is advisory; no store keeps a peak, so the daily run
names none. A replay against the store reads the areas' generators in the checkout
that submits it, which must be the head's (`tests/families/`, untracked and ignored files too): a landing whose batch
changes a file under `tests/families/` submits from a checkout of the batch. So a size above 256 runs nowhere
before a change lands: a change to the type checker's work ledger (`src/type-inference/core/budget.ts`), or one whose
page or READY names a limit or growth as a risk, runs `submit --baseline --full-sizes` once before READY, which needs
the full store, and READY reads the areas it names there.

**Pinned work.** Some suites pin the core's exact work or its published answers: totals, listed copy and construction
sites, work tables, and the published answers' digests. Each file holding such pins says so in its first
line, a mark that `tools/repository-checks/pin-suites.mjs` reads (`// pins: <what> | line /<regex>/`, or
`// pins for <suite>, ...: …` in a helper). A change under `src/type-inference/core/` runs all of them before
it asks for review and before READY: `node tools/repository-checks/pin-suites.mjs --run`. A pin that moves is re-pinned
only with its ground: a comment at the pin, or in its test's header, naming how many units more or fewer and the change
that moved them ("18 units more at demand 64 since #1828: …" above the closure suite's list-join row; "6 fewer since
#1901 …" in the contract-capture test's opening comment). Grounds are the reviewer's to check: for each changed pin line
of the diff, the reviewer finds its ground and checks that the units added are not a question the core already answered
once (a repeated question). A mechanical check of grounds was tried and dropped (#2051): reading a pin's text, it stayed
open to a pin written in a form it did not read. A change to a test helper lists only a suite whose pins it holds, not
every suite that imports it.

## Test layers

The testing strategy uses complementary layers:

```text
lexer/parser/semantic unit tests
source-to-runtime contract tests
runtime invariant and checkpoint tests
external-data and runtime-state validation tests
deterministic property and bounded source-fuzz tests
Playroom/host integration tests
browser E2E tests
performance benchmarks
```

Focused tests isolate syntax, diagnostics, lowering, validators, and runtime operations. Source-to-runtime tests prove
that the public compilation and execution path preserves the accepted behavior. Runtime invariant and state-validation
tests cover explicit serializable state and restore boundaries. Future integration and browser tests cover concrete
Playroom/host surfaces after those surfaces exist.

New author-facing syntax and source-reachable observable behavior require
representative source-to-runtime coverage. Runtime-only primitives without a
source route retain focused public or trusted-boundary coverage until one
exists. For the solver's forget handoffs, count only completed source probes as evidence, never as an unreachability
proof; revisit both handoff witnesses when a feature runs a component's first computation inside a decision.

End-to-end testing does not replace focused unit, validator, and invariant tests.

## Reproducibility requirements

Tests and benchmarks should use:

- fixed RNG seeds;
- bounded loops, recursion, depth, generated input, and total work;
- clear scenario names;
- failing source, seed, mutation, and boundary context in assertion output;
- no external network dependency in ordinary unit tests;
- no real-time sleeping;
- clean deterministic CI behavior;
- the focused checks run and what they showed, in the pull request's Verification.

For desktop corpus-kit updates, establish running readers from central-queue declarations rather than process-table
visibility; the evidence covers only that declaration boundary. Protect undeclared readers with atomic
temporary-file-and-rename writes and before/after hashes, claiming only what the records establish. Take declared paths
whole and identify linked kits by real-directory identity and real-path ancestry where links resolve, outside the
hidden-corpus sandbox; state bind-containment and retrospective log-to-attempt join limits.

Desktop corpus-kit readers admit caught bindings only as direct arguments of total guards with one result type, except
explicitly classified enclosing-catch sites; text guards use guarded property reads and nullish fallback. A caught-value
text guard returns a string property as read, otherwise JSON text, otherwise a description of the value. Keep guard
admission closed, and exercise every guard and reader template against the same enumerated thrown values. Snapshots
preserve JSON serialization's exact text whenever it returns a string, without JavaScript recursion on that successful
path; otherwise descend one level with a marker, applying the depth-1,000 cap only to that descent.
