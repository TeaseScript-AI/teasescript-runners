# Runtime benchmark

Computations creators plausibly write, played as generated code by `tools/benchmark-runtime.mjs` (#827, #1693, #1695):
compiled, generated and loaded as a page plays them, in a release build's session. `manifest.json` gives each source its
useful unit (cell, turn, call and so on), and its seed and clock (one for all), and states the texts that independent
references give (the suite's results from the research's reference implementations, a probe's expected output) and,
as `ending`, how a workload or a failure probe ends: `halted`, or `failed` with the fault's code (`docs/runtime/ERRORS.md`).

- `workloads/`: the seven suite workloads (`suite: true`, the CPU summary's geometric mean), the issue and list loops,
  a search over a garden grid at 500 moves, the six waits (1,024 to 32,768 retained values, 20 or 2,000 instructions
  between waits; CI's count test leaves out the two of 32,768, which the CPU comparison keeps), and the two full
  10,000-move garden searches, with hedges and without, which are on demand (`onDemand`): CI compiles them but does not
  play them. The earlier search was replaced with a computation of our own (#8502): do not compare the `garden-lamps`
  cases' figures with its figures.
- The interactive workloads (#1797), small extracts of the mechanism of a converted package that `origin` names, with
  neutral texts: accepted answers to helpers 19 frames deep, completed forms, committed storage writes and a failed one,
  completed file operations, entered files of a project, and a text of 65,536 code points (300,032 on demand) and a list
  of 10,000 items. Beside them, `garden-lamps-rests-150` is the garden search at 150 moves with a 10 ms rest every 1,000
  steps of light, inside a function's loops. Their sizes are workload dimensions, not limits. Packages
  DisciplineClinic, Toy and ToyExpanded, and the research's other measured packages, are holdouts: never an `origin`,
  never tuned against.
- `tapes/`: a tape is the input of a case that needs the host: its calls in order, `{ kind, args }` as the Playroom's
  debug export names them (`completeAction`, `updateInteraction`, `observeTime`, `reportMediaLoad`,
  `pressPermanentButton`), with literal action IDs, a `completeAction`'s recorded media store answers
  (`admissionQueries`), and `unit: true` on each call that completes a useful unit. What the calls give is the
  baseline's, never the tape's.
- `references.mjs`: the interactive workloads' texts computed in plain JavaScript from each fixture's parameter and tape;
  `tools/benchmark-runtime.test.mjs` checks the manifest against them.
- `probes/`: small semantic probes of evaluation order, capture (`{ before: rows, removed: rows.removeLast() }`),
  copies and references, loops, defaults, waits in calls, the target-before-right-hand-side failure at three seeds, a
  two-file project, a runtime failure and a seeded draw at two seeds. Each also runs restored from its save's text, and
  forked, at every cut, where the session
  that replaces it must be another one with the same state and the same save and must give the same cuts, as does a
  case with `restoreEachCut`.
- `baseline.json`: per case, its source hash (and tape hash), its texts and every cut (each `run`, `observeTime` or tape
  call return): status, RNG state, number and digest of the events, the digest of the whole state (`inspectState`)
  without its `format` and `version`, and an observation's or a tape call's outcome, its kind and the digest of all of
  it. The baseline is a regression oracle of the current runtime and compiler, not a performance requirement. Generated
  code counts no work (ADR 0027), so it holds no count of work per case; the CPU comparison measures cost on demand.

## Driving a case

A case drives `run`, as the Playroom does, to each wait or the end. Without a tape it observes each wait's deadline.
With one, every host call is the tape's next entry, `observeTime`
too; after a call that leaves nothing to run, such as a form edit or a refused answer, the next follows at once. The
tape must be used up exactly when the session stops waiting, and each `unit` call must complete. Every session the
case makes receives its host calls through a guard (`checkedHostSession`), which compares each call's method and data
arguments, where the session receives it and before it runs, with the tape's entry, read from the tape alone, and a
`completeAction`'s media store questions and answers with the entry's recorded ones: a different call fails there,
also one with the same effect. A tape entry gives as many arguments as its call takes. A project case
(`project`, `files` in order) compiles with `compileProject`; `fresh` adds session options such as
`persistentScriptStorage`. `saidSha256` states a case's texts by the SHA-256 of their canonical JSON when they are long.
`edits` (`tapeEdits` for the tape) make a variant from another case's file, so that the variants share one file, in
order: `{ replace, with }` replaces a text the file holds exactly once, `{ repeat, times }` makes the one run of that
whole line `times` lines long. The hashes are the result's.

Two valid plays are outside this schedule, and their tests play them elsewhere: a pending ask with no tape (the case
fails "waits for something other than time"), and a second media load report before the `run` the first one owes (the
driver runs first, so the tape keeps an entry).

## Exact results

```sh
pnpm run build:typescript
pnpm run benchmark:runtime --count-only           # plays all but the on-demand cases (--all adds them); compiles all
pnpm run benchmark:runtime --count-only --update  # rewrite the baseline after an intended change
```

CI runs the check as `tests/runtime/engine/runtime-benchmark.test.ts`. A PR that changes a result on purpose updates the
baseline with `--update` (with `--all`, so the on-demand rows follow too) and says in its text why each case moved; the
diff shows one line per cut. A manifest statement, a tape's problem or a restored or forked run that differs fails even
under `--update`, and so does a case of the manifest that does not compile, played or not (on-demand ones included), so
that no case drops out of the comparisons below unseen (#7260).

## Paired CPU comparison

`--cpu --base <dist> --candidate <dist> --out <dir>` loads both builds in one process, requires the candidate to give
the base's results at every cut and both to hold the manifest's statements, then runs them
interleaved, the builds' order alternating per round, after tagged warmup rounds. The timed part is the drive
(`run`), `observeTime` and tape calls, with the guard's comparisons outside it and its record of the
media store's answers inside; every timed run is recorded outside those calls and must equal its build's untimed
record. `<dir>` gets `samples.jsonl` (raw CPU microseconds per sample) and `summary.json`:
per case and build the CPU per execution and per unit, the paired `base / candidate` speed in
matching rounds as median [min–max], and the suite's geometric mean of those medians. CPU is reported, never checked.
The command runs itself again under node's `--no-concurrent-recompilation` (the summary's `execArgv`): with V8
compiling in the background, one build's copy of the runtime could stay in Maglev while the other reached TurboFan for
a whole case, and identical builds read 0.70 on `log-text-processing` (#7260). Each build also loads its own instance
of a case's generated module, as a page's Worker does, even where both generate the same text.
Identical builds still read between about 0.8 and 1.2 in a single run for the cases of a few milliseconds or less an
execution (`transfer-project`, `file-store`, `helper-input`, `wait-1024-20`): read such a case by its median over three
runs, and the suite by its geometric mean. `wait-32768-20`, whose time goes mostly to collecting garbage, does not only
spread but leans below 1 for identical builds (0.825, 0.889, 0.870, 1.211 and 0.822 in five runs, #7318), so its median
reads below 1 too where nothing changed.

Run it on a queue worker, not on a developer machine, with both trees pinned by commit. With the defaults (9 measured
rounds after 3 warmups, 7 executions per sample) CI's cases take a few minutes; time the full garden searches in a job
of their own (`--cases garden-lamps-no-hedges,garden-lamps`, one execution per sample):

```sh
sx-job submit --campaign <tag> --commit base=<sha> --commit head=<sha> --checkout <head sha> --timeout 30m -- \
  bash -c 'cd "$SX_CHECKOUT" && node tools/benchmark-runtime.mjs --cpu --base "$SX_TREE_base/dist" \
    --candidate "$SX_TREE_head/dist" --out "$SX_OUT/cpu"'
```

## Cross-build comparison

`--compare --base <dist> --candidate <dist> [--all]` is the runtime's level-3 comparison
([Checks and corpora by component](../../docs/testing/RUN-CHECKS-AND-RECORD-EVIDENCE.md#checks-and-corpora-by-component)):
every case selected, probes included, plays on both builds plainly, restored from its save's text at every cut and
forked at every cut, and each cut also records the SHA-256 of the session's save text. The candidate's plain run must
give the base's cuts, saves included; on each build the restored and forked runs must give the plain run's cuts and
saves, and each case must hold the manifest's statements. A case the compiler refuses on both builds, with the same
message, is named `LEFT OUT` with that message, not compared; one it refuses on one build differs, and so does a
generation, a load or a play that fails, named with its case, build and play, after which the comparison goes on. The
last line is `equal` or
`differs`, with the count left out; nothing is timed. With `--all`, as a step's evidence runs it, it is a queue job of
its own:

```sh
sx-job submit --campaign <tag> --commit base=<sha> --commit head=<sha> --checkout <head sha> -- \
  bash -c 'cd "$SX_CHECKOUT" && node tools/benchmark-runtime.mjs --compare --base "$SX_TREE_base/dist" \
    --candidate "$SX_TREE_head/dist" --all'
```
