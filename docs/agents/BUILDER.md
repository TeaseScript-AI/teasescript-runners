# Builder rules

The rules the runtime and Playroom coordinator's builders and the compiler coordinator's builders share, and repository
facts a builder needs, beside [`DEVELOPMENT-WORKFLOW.md`](../DEVELOPMENT-WORKFLOW.md) and
[`IMPLEMENTATION-AND-REVIEW.md`](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md), which win where they differ. Which
machine runs a check, the queue, the forge's settings and the review models are the agent environment's and the
coordinators' repository's.

## Commits and pushes

Push the repairs of one review round in one push.

Put no whole Tease or story with sexual content into the repository, on any branch, nor anything that reads plainly as
a sexual interactive story: the repository must be mirrorable on GitHub without being blocked or banned (owner,
2026-12-06). A single line or a word of a Tease is fine, a word for a body part included, as long as it is not made
sexual. What an agent may see is another matter: a Tease's pictures and text are normal imagery, kink, bondage, BDSM and
sex included. Nobody needs to look for it on purpose, judge a Tease's content, or act as if they may not see it (owner,
2026-12-16, 2026-12-22). Every converted Tease is normal material to work with: a school, a uniform or a file name
proves nothing. Minors are not okay (owner, 2026-12-22): if a Tease you are working with plainly makes a minor part of
sex, stop working with it and tell your coordinator.

## Turns cost the whole context

Each turn re-reads your whole context, so a turn that only waits, or reads one small thing, costs as much as one that
writes code.

- Submit a phase's jobs together (its suite, check, planted changes and count) and wait once (owner, 2026-11-28), with
  one `sx-job wait <ids>` run as a background command. In T3 it wakes you when it ends only once registered with
  `t3_background_wait` (the `t3-agent-messaging` skill). Do not wait in short slices with `--max` in the foreground,
  and do not poll `sx-job status`, `sleep` or a log in between. While it runs, do other work or end the turn.
  The jobs READY waits on may go first: submit them with `--for ready` (with `--checkout` also
  `--merged-with main`, or the pull request's base), or raise queued ones with
  `sx-job priority now --for ready <ids>`; a reviewer's own runs take `--for review` (`compiler-replay.mjs messages`
  and `crossing` pass it on), and `--for lead` is a coordinator's.
- READY and waiting only for the final review, approval or the landing order, wait warm until the landing order
  arrives or the change lands (owner, 2026-11-30, 2026-12-02): `node tools/issues/pull-request.mjs landed '#N'` as a
  background command, registered as above; the coordinator's message with the order wakes you during it.
  Use `t3_thread_send` to send READY to the coordinator before registering the wait, and a question or report that
  cannot wait for its end while it runs: T3 holds a final message until the wait ends.
  It ends at the latest after 55 minutes; on exit 3 (still open) run it again. The landing order normally comes with
  the approval; where it must wait, the coordinator says for what. On the order, land as
  [Merge](../DEVELOPMENT-WORKFLOW.md#merge) says; as a stack's lower builder, end once approved.
- Your pull request stays a draft until it lands, without a CI run of its own
  ([Merge](../DEVELOPMENT-WORKFLOW.md#merge), point 3), so a push needs no CI turn. Where a change does need its own run,
  waits for the turn keep one place per pull request (#7466), and a repair can be pushed while your own `ready` still
  waits for the check: run `node tools/issues/pull-request.mjs push '#N' --by NAME` beside it, which waits in the line
  for that check to end, then goes up and waits for its own.
- Keep `commands.md` in the change's evidence folder from the first command you work out (a queue chain, a build of a
  tree, the CI turn, a landing list, a brief's fields), each as the exact line that ran, and read it after a compaction
  instead of your own transcript, which a compaction cuts to a summary. Leave it out of `SHA256SUMS`, as it grows until
  the landing. A form you had to work out is also a friction line, so that it reaches the tool's header. A line about a
  wrong turn in the code names what
  [FRICTION.md](../FRICTION.md) asks under its class table.
- Put independent reads and searches in one turn: several tool calls in one message, or one bounded command that prints
  several small excerpts.
- Combine dependent steps in one command up to the first result you must judge: find and print a symbol
  (`agent-outline --show`), read each search hit's code (`agent-outline --grep`), follow a symbol across files
  (`agent-xref`), print only a check's failures, or an edit with the build or test that checks it (`apply_patch` and
  the run in one command; two calls in one message only where your harness runs them in order).
- To read a test file's cases, use `agent-outline --tests FILE`, and a list or record constant's rows with
  `agent-outline --cases NAME FILE` (each string cut short), not raw line ranges.
- For several changes or files at once, use `apply_patch` (`apply_patch --help`), with an `@@` anchor where a changed
  line is not unique; for one small change, the Edit tool. `apply_patch` refuses a patch whose context does not match; a
  replace script of your own does nothing, without a warning, when its text is missing.
- Before the first queue job, run `node tools/check-changed.mjs --quick`: it runs the fast checks CI runs on your
  changed files and the tool tests that load a tool you changed, and names the slow rest with their commands. Its last
  line names, after `STILL NEEDED`, those your change calls for, such as the held tests it frees: run them before READY
  with the one command it prints above (`--quick --needed`, which queues them all, with `--quick` itself where it has
  not passed on these files, and waits), since what nobody runs fails first in the landing's CI run. On the LXC
  `--quick` runs its light checks here, and queues
  nothing where one fails; else it hands itself to `focused-run`, which runs it on the queue, but for a change of
  documents alone, whose document checks it runs here (its header); the browser smoke runs there only as queue jobs, the
  whole of it with `node tools/player-smoke/queue-smoke.mjs`, and scenarios of your own in Chromium, Firefox and WebKit,
  on one commit or several side by side, with `node tools/player-smoke/three-engines.mjs` (their headers). The whole
  smoke that READY names runs on the head merged with `main`, pushed as a commit of its own where the head lacks
  `main`'s tip: no CI run plays it, and two changes that each pass alone can fail it together (#8745). To read your
  tree's type errors alone, run `focused-run node_modules/.bin/tsc --noEmit -p tsconfig.json`: about 10 s, here at low
  priority, never plainly; it also runs where `node_modules` is a symlink, where `pnpm exec` refuses to run. The whole
  suite is not among them; it runs in the landing's CI run.
- Before a queue job, check a `--route` case file for syntax errors, `TSV001` (a declared name that is protected or
  already in use, as a parameter named like a global) and `TSV052` (a case that can run past its end, where it stops)
  with `pnpm run probe --syntax --cases <file.json>`, and one name against the protected ones with
  `node tools/protected-names.mjs [NAME]`; both read the source with no build.
- Format once, at the end of an edit batch, with the repository's formatter on the files you changed, not after every
  edit: a reformat changes the text the next edit must match, so it forces a re-read first.
- In evidence, cite functions and tests by name; a line number is only an approximate pointer beside the name. Exact
  line numbers go stale at every rebase and formatter run, and each stale one costs a re-read.

## What reads the source

Some tests read source text, and some hold one part of the compiler against another, or a table of their own against
members listed at run time (both in `COMPARING_TESTS`), so a change can fail a test it does not name; `check-changed`
runs those of them that `tools/test-runner/source-reader-tests.mjs` lists and the change can fail (`--quick` names those
it leaves out, with the command that runs them), and `test-uses.test.mjs` beside it fails a new reader of source the
list lacks, within the forms and exceptions `test-uses.mjs`'s header names. Read each of these, with the helpers it
calls, before relying on it:

- `tests/plan/handle-operations.test.ts` and `tests/compiler-javascript/names.test.ts`;
- `tests/player/player-main-realm.test.ts`, with `tests/helpers/player/main-realm-graph.ts`;
- `tests/type-core/candidate/type-core-pass-rows.test.ts`, which reads functions the type core's operand table cites
  (`src/type-inference/core/slice-syntax/operand-rules.ts`, `check: { file, function }`). A citation that must change is in the
  compiler coordinator's file ([Repository ownership](../ORCHESTRATION.md#repository-ownership)).
- `tests/runtime/chain/trace-inventory.test.ts`, whose rows name functions and methods, `GeneratedRuntimeSession`'s
  included, in the `src/runtime/` files that `src/runtime/chain/session.ts` reaches;
- `tests/bridge/player-engine-bridge-protocol.test.ts`, which refuses an `import()` outside `loadWorkerPart` in the
  modules under `player/engine-bridge/`, but the two it names;
- `tests/player/player-persistence-operations-source.test.ts`, whose tables classify the persistence operations' uses
  of stores and the host in the session modules it scans under `player/vue/src/session/`, not in what they call: a new
  persistence operation needs its rows there.
- `tests/player/player-session-work-census.test.ts` and the text check (`tools/player-texts.mjs check`), which reach the
  code behind a call such as `player.prepareScript()` through its receiver's type: in `hostedScript.ts`, writing the
  session's signatures out locally hid `prepareScript` and `reportHostError` from the census and the two package
  preparation replies from the text check (#7477).
- `tests/bridge/player-bridge-event-steps.test.ts`, whose table needs a row for each new op a session of generated code
  admits (`player/engine-bridge/player-ops.ts`). Give a new table of a class's members a type over its `keyof`, as
  `player-bridge-random.test.ts` does: the type check then names a missing one, and no list needs it.

## Review rounds you start

- Give each round you start the effort that the coordinators' role-to-model table names for it, which your brief
  names; the coordinator starts a design round and the final review, not you (owner, 2026-12-15). `render.mjs` refuses
  a first round's and a final review's brief without `--answer`, your answer to
  [the question](../DEVELOPMENT-WORKFLOW.md#build-ask-build-again), so write it first. Each reviewer's brief, a test
  reviewer's included, carries as a settled entry the owner's decision that builds, tests, plays and benchmarks are
  queue jobs
  ([143352 on #7745](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/7745#issuecomment-143352)).
- Before the first round, and before a full test wave, sweep the change twice and repair what you find. Where it
  removes or renames a mechanism (a function, an option, a refusal, the word the text uses for it), search `src`,
  `tests` and `docs` for the old words and correct each place that still describes it as it was. Then read each comment
  in the list of `node tools/review-list.mjs --base origin/<base branch>` against the code at the head, and answer the
  reading list at its end in a comment on the pull request. Found by a reviewer, any of these costs review time, but
  starts no round by itself.
- A run before a reviewer: where something says what is right (today's checker, the change's base), the first code round
  starts only when your comparison over the build's case file is clean, or
  every difference is classed in the comparison ledger as an improvement or neutral; where nothing does, first write the script that lists every member (form, consumer,
  place), and put its output in the round's folder beside `review-list.txt` (owner, 2026-11-28).
- Play rows with host globals, stored values, answers (a lock's and a file store's replies, and a press of a shown
  permanent button, `{ "press": "TEXT" }`, included) or package images in the route's four held modes with
  `node tools/probe.mjs --route --run --domain <file.json> --cases <file.json>` on the queue (`tools/probe-route.mjs`'s header gives both files' form, and each refusal's reason), under a chosen work allowance with `--work-limit N` or a case's `workLimit`, in the release and
  the Debug build, live, restored and forked with `--every-path`, and with Step and Step to event with `--stepped` where
  a change moves where a block may start or Debug stops, with each message's time with `--message-times` where it
  matters when a line is said, not with a harness or hooks of your own; a commit
  that lacks today's probe (a prototype, a build begun before the probe changed) with main's probe and `--tree`, whose
  queue job `tools/probe.mjs`' header gives, not with the probe's files laid over that commit; show whether a session
  kept before a change goes on after it with `node tools/probe.mjs --play --saves-from FIRST_TREE <cases.txt>`, which
  saves each case at its waits on one commit and goes on with another's engine, in the release and the Debug build
  (`tools/probe/play.mjs`' header gives its queue job), not with a script of your own; compare the
  base's output with the head's with `node tools/probe.mjs --compare-route BASE HEAD`, that the head keeps each plan
  the base makes with `--compare-route --plans-kept BASE HEAD` (a moved refusal does not fail it), the warnings the
  head adds or drops where both plan, by code, place and first words, with `--compare-route --warnings BASE HEAD`
  (`tools/probe/warnings.mjs`' header), a row with its
  twin with `--compare-route --pairs PAIRS BASE HEAD` (a twin that moves code with the `places` PAIRS gives it,
  `tools/probe/compare.mjs`' header), and
  judge an output against answers written first (a plan's checks, what a run left in storage, an error or a warning at
  a place, `CODE at PLACE`, and a stop at a place whatever its code, `fail any at PLACE`, included), one or several
  admissible per case or run, with `node
  tools/probe.mjs --judge EXPECTED OUTPUT` (`tools/probe/judge.mjs`' header), not with `jq`, and both outputs, the
  misses the head inherits apart from those it makes, where both miss a wrong plan or a throw where the base gave
  neither, errors over a base refusal where only a plan is right, or a plan that lacks a check, a warning, a run or a
  stop of the base's plan (its line names what), an answer that newly misses what the base's plan gives right, such as
  a run the base passes, whatever else the base misses (its line names what), and a plan over a right base refusal whose
  runs no admitted answer gives, as `newly wrong`, with `node tools/probe.mjs
  --compare-route --judge EXPECTED [--by-case] BASE HEAD` (one line per case); check that a hint compiles once followed
  with `node tools/probe.mjs --follow --cases <file.json>`, a hint that shows only a part of a line by the case's
  `advice`, which says where that part goes, and play the projects as they then are from the case file `--into` writes
  (`tools/probe/follow.mjs`' header); lay an output out by its case file's named `axes`, not with a matrix script of
  your own, with `node tools/probe.mjs --matrix ROWS:COLUMNS --cases <file.json> OUTPUT` (`tools/probe/matrix.mjs`'
  header).
- Before the first round of a change that claims parity with another form or engine, or a bound on work, test the
  claim whole, not by sample. Parity: compare every member of the product the claim names (each form, position and
  subject, in both directions), listed from the deciding function's dispatch and crossed with every way a value arrives
  there (in the type checker: read directly, copied, stored and read by name, returned, a default or fallback, a kind
  only a declaration gives; in the runtime: written in the source, a host value, stored data read back, a player's
  answer, each also across a wait, restored from a save and forked, and reached through a call or after a `goto` or
  `end`), each with its expected answer; a generated case the route refuses counts as failed unless the list names it;
  and plant one wrong row per kind the comparison must reject, to see it rejected. A bound: name its dimensions and
  probe them crossed (width by depth), not one at a time, and again after each repair of a growth finding, over any
  dimension the repair adds. Each counterexample a reviewer finds outside your sample costs a round.
- Put the whole output of `node tools/review-list.mjs --base origin/<base branch>`, run in a checkout of the head, in
  the round's folder as `review-list.txt`. The command reads exports by pattern, so a destructured
  `export const { a } =` is not listed: add such an export to that list yourself. A change to `src/type-inference/`
  puts beside it the output of `node tools/oxlint/type-core/new-walks.mjs --base <merge base>` as `new-walks.txt`:
  each walk over the program the change adds, beside the walks over the same structure that stand. A reader
  says which items work out again what stands, and why; nobody answers it item by item.
- Put one line per claim in the round's folder as `plants.tsv`: the claim, the planted change, its verdict, and the test
  and suite it fails in. Either runner below writes it from `claims.tsv` beside the patches (`NAME<tab>CLAIM` a line).
  READY names the file and its count. Plant them with the mutant runner, not a script of your own:
  `sx-job mutants --patches DIR --owner O --worktree-onto SHA -- COMMAND…` on the queue (`sx-job mutants --help`), as
  `-- node tools/test-output-filter.mjs FILES`, or, where a worktree may run builds and tests, `node
  tools/run-mutants.mjs --patches DIR -- COMMAND…` there (its header is the contract). That a forgotten kind fails the
  type check, and that a new one plays right, is shown with `node tools/kind-twins/run.mjs run`, whose families
  `tools/kind-twins/families.mjs` lists, not with planted kinds of your own.
- Every change to the head after the round that approved it, a deletion or a rebase included, is reviewed as
  [Review rounds](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-rounds),
  [The final review](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#the-final-review),
  [Pull requests and rebases](../DEVELOPMENT-WORKFLOW.md#pull-requests-and-rebases) and
  [Merge](../DEVELOPMENT-WORKFLOW.md#merge) say.
- Start a later round only where [one is owed](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#findings-and-outcome)
  or the workflow asks for one; name in READY what you repaired without a round.
- A change that adds or grows tests also gets one test reviewer, beside your normal review round, so that no test
  stays that is not needed. It reviews each test the change adds or grows once, against [Test
  admission](../TESTING.md#test-admission-and-consolidation), asks only whether a test can go, be folded or be
  smaller, never for more coverage or whether the code is right, gives no blocker, and with no findings answers
  exactly `All clear`. It is not a review round (no `Rounds: N` count, score column or `Review round <n>` line).
  Tests a review round asked for are not sent to it; other tests a later repair adds or grows go, with the repair's
  head, the round's findings and their list, to a new test reviewer session.
- The test reviewer reads the tests the change adds or grows and only as much changed source as a test's obligation
  needs, and runs no test or probe. Its report begins `Test review (<reviewer>, <head>): <outcome>` and gives, per
  finding, the test's file and title, the admission criterion it fails and one fix.
- Apply each finding, or reject it with its reason. A reason to reject: your normal reviewer asked for the test, or it
  alone shows behavior someone relies on (name the mutant that survives without it). No reason: that your plan or your
  body lists the test, or that it holds a refusal of a form a coming slice admits (Test admission: a check that only
  freezes temporary incompleteness goes). Where you would reject a removal and are in doubt, the coordinator rules;
  so it does before you apply a finding that removes or weakens coverage your assignment asked for by name.
- The body's "Review scores" section has one line `Test review: remove A/N, fold A/N, smaller A/N`, each kind's
  applied findings over its findings, counting every test review of the change
  (`Test review: remove 3/3, fold 0/0, smaller 1/2`), or `Test review: none` when the change adds or grows no tests.
  Verification has one line per rejected finding with its test and reason.

## Stored baselines

READY says whether the change moves the baseline key, as `node tools/same-code.mjs --baseline <base> <head>` lists the
files that move it: those `tests/families/baseline-inputs.txt` lists, the oracle library the key hashes and the install
inputs, by spacing or comments alone too. One that moves it gets the landing replay
([Merge](../DEVELOPMENT-WORKFLOW.md#merge)).

READY of a change to `src/type-inference/core/**` carries the whole frozen survey at its head, unless
`tools/same-code.mjs` shows each of its files there changed in spacing and plain comments only, run and counted as
[Frozen retained state](../TESTING.md#frozen-retained-state) says. A change that touches only `core/messages/` and lands
in a list whose top carries the survey needs none of its own: READY says so and names its files. The survey catches a
write to what the core keeps between runs, and a message's words keep nothing. It runs whole once, at the head READY
names, and again only where a later repair changes `src/type-inference/core/**` (a type-core test file that a repair
adds or changes is surveyed alone); before that, run the focused tests or the frozen subset CI runs (`FROZEN_IN_CI`,
`tests/helpers/retained-subset.ts`). A change that may add, take away or move a warning runs it whole before its first
review round too, and READY carries that run unless a later repair changes `src/type-inference/core/**`: a test that
expects no warning does not say so, so no search finds it (#8667: three such test files showed only at READY, after
round 1 had approved).

A count of the candidate route's refusals over a folder of packages, per sentence and form, as a READY gives it for a
change to the route's syntax screen, comes from `tools/refusal-count.mjs` at base and at head (its header says how to
run it on a patched tree through the queue, and how to count a tree without the screen's `syntaxRefusals`).
Which published errors and warnings a change gains, loses or rewords, each whole and by kind, over every script of the
corpus and the repository: `node tools/compiler-replay.mjs messages BASE HEAD --owner O`, as a background command; for a
patch on a commit, as a prototype, `messages BASE --patch FILE --onto SHA --owner O`.
Whether a change to `src/parser/` tells of right scripts with one or two mistakes exactly the errors of these, beside
the base: `node tools/compiler-replay.mjs crossing tools/compiler-replay/crossings/*.mjs BASE HEAD --owner O`, with the
same `--patch`: one command for all of them and their totals, or for the files you name, your own list of forms and
mistakes too (`crossing.mjs`' header), not a script copied from another change's evidence.
What each held test meets (each refusal of the route, by stage, site and place, past the screen with its operand's
position and its held reason, or its failing line where it meets none)
prints on the queue with `sx-job submit --owner O --worktree-onto SHA -- bash -c 'cd "$SX_CHECKOUT" &&
TEASESCRIPT_LISTED=refusals node tools/test-output-filter.mjs dist/tests/…/NAME.test.js'`, the compiled test files
named (focused-run refuses a run with the variable set, and a `.ts` path fails;
`tools/test-runner/listed-outcomes.mjs`'s header gives the lines and the table of first refusals); with
`TEASESCRIPT_LISTED_FAILURES=1`, `TEASESCRIPT_LISTED_SINCE=REV` or `TEASESCRIPT_LISTED_CASES=PATH`, the failing lines,
the entries a list diff adds or moves, or the failing rows as probe cases. A head's outcomes against main's, by entry
added, removed, moved or freed, print with `node tools/test-runner/main-listing.mjs compare --commit SHA` (or `--patch
FILE --onto SHA`), which runs each commit's test files that can hold a listed test once on the queue and keeps their
outcomes (its header). While you work, add `--matching REGEX`, a pattern for the forms the change touches: it plays only
the held files that match, so it answers soon, for these alone. Both
commits need the tool's listing reporter (#6812): for a branch from before it, give the change as `--patch FILE --onto
SHA`, SHA a main commit that has it.
What each row of the screen's `DISPOSITIONS` walks, refuses and calls prints with `node tools/slice-conditions.mjs
--rows [--row KIND]…`.
What the walk's table of moments (`src/type-inference/core/moments/`) answers at a path in scripts of your own, on one or
several commits, patches or copies of that folder side by side, and whether a run agrees: `node
tools/moment-table/ask.mjs --cases FILE --version base=SHA --version head=SHA+PATCH`, not a script of your own (its
header gives the cases' form and what fails). `run.mjs` beside it compares two commits' whole tables.

## Fixes and families

A fix or a cleanup is defined by its defect family and is complete. Its issue or its pull request names the family and the command that
lists every place it has (code, comments, test titles, strings and documents alike). Within the scope agreed under
[Review convergence](../review-and-audit/IMPLEMENTATION-AND-REVIEW.md#review-convergence) and
[Design rounds](../DEVELOPMENT-WORKFLOW.md#design-rounds), a narrower claim with its residual included, done means that
command counts 0 at the head and a check refuses a new case, with no exemption for the family itself.

Before you write a repair, run each claim it rests on once at the base: that the named mutant survives the
test files the change touches, and that each source it names gives, on each route it names, the result it says the
base gives. A claim not run at the base is a guess; a finding or a row the run disproves
is reported, not repaired.

## The generator and runtime seam

Generated code calls the runtime through the type `GeneratedLibrary` (`src/runtime/entries/library.ts`). A change to
an entry's signature or to a constant's shape it takes changes what both sides rely on, even when it touches only one
side's files.
