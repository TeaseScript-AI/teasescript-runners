# Generated code's plays and output

Tests play code generated from a Tease alone (`playGenerated`, `tests/helpers/generated-play/generated-play.ts`)
and state what each play must give; the comparison with the interpreter, and its commands `run.mjs` and `families.mjs`,
were retired (#1695). This folder holds the commands that read the generator's output, `bytes.mjs` and `version.mjs`,
and `base-head-play.mjs`, which plays a review's own scripts at two trees.

## Plays

`Play` (`tests/helpers/generated-play/play.ts`) decides each host operation from the session it plays. The plays
`first` and `last` press no permanent button, and `{ seed }` presses a shown, idle one at every third wait. With
`presses: "shown"` the play instead presses, at each stop before it answers, every shown, idle button it has not
pressed, except a button its own block led to (one shown while that block, or a block that block led to, may have run)
and a button of a block it pressed 10 times (`PRESSES_PER_BLOCK`, `generated-play.ts`). A press `executionPending`
refuses is made once more after runnable work drains, and again after the next accepted answer or time observation.
`playGenerated`'s `buttons` counts the buttons the play showed, those it left unpressed by the own-block rule (`again`)
and by the budget (`limited`), and the outcome of each press by kind (`pressed` taken, any other refused).

No other play observes time to a timer's deadline while an ask waits: it answers the ask at once, so such a timer's
block runs then only when time passes for another wait, as a pressed button's block's own. Under the `"due"` clock the
play lets due work run first: after its presses, before it answers an action time does not settle (an interaction, a
storage write, a capture, a file store, a lock), it observes time once so that the first block the runtime's read names
(`runtimeBlockWork`) is reached, and runs what became due, the block's own waits included, before it answers. That
block is a running timer's expiry block at its deadline, or a medium's next cue or finish block. The sample
(`sample-time.ts`) is strictly later than every time observed, at most the scene-time bound, strictly before the
presented ask's timeout and a parked ask's timeout as it resumes, and reports every running, loaded medium at 1× from
its last sample. For a medium it is the first such time at which the reported progress covers what the block needs,
when the runtime's own crossing confirms there, else the whole millisecond after it; a block already reached at the
observed time is left to catch-up. The runtime checks the chosen sample (`mediaSampleReaches`, `validateObservation`),
and a refusal throws: a refused report is never sent. Two differences from the earliest sample are declared and counted
as unresolved windows: a window whose first time fails the rounded crossing and holds no later whole millisecond gets
no sample, though a later fraction might confirm; and while a medium's read is `passLimit` (a silent repeat whose finish
lies in the last pass ordinal `skipSilentPasses` searches or past it, #4487), no sample is sent, since the read names
no finish time a report could stay before: the medium's window and each sample it withholds, a timer's or another
medium's, are counted. Where the whole millisecond is taken, an earlier confirming fraction is skipped. The play
observes at most once since the last answer: it adds at most one observation more than there are answers, so the answer
bound also ends a repeating timer, a block that asks again and blocks that never stop coming. An ask timing out is not
played. `playGenerated`'s `due` counts the observations and the unresolved windows.

A play ends `halted`, `failed`, `bound` (2,000 answers or 6 hours of scene time by default), or `unanswered: <kind>`
(an action the play does not answer). With `restoreAtStops`, a play saves, restores and continues at each stop and at
its end; it has no mode that picks other points to restore at. Not covered: controlled randomness (`randomControl`
stays off) and Debug's form (from S8). Blocking media
cannot repeat endlessly, so no play waits on an endless medium.

## Expected plays

The tests of `tests/runtime/entries/` and the chain (`tests/runtime/chain/`) check their plays
against rows in `expected/<stem>.json` beside each file (`tests/helpers/expected-play/`); the waiting fixtures' default
plays have one shared row each in `tests/runtime/chain/expected/fixtures.json` (`fixturePlay`). The rows are frozen: a
change of behaviour or a new row records its file again from generated code, as the file's header says, and is
reviewed as its difference; a change of shape is a one-off transform stated as a rule.

## Two trees' output (`bytes.mjs`)

`bytes.mjs` compares what the generator emits for every package of a folder, or with `--families` for every recorded
program of the families compiled with its host globals (#6201), on a base and a head tree, through the queue (#4373):
per program and form, the module and the table, the generator's version apart, or the refusal; and the plan and its
resume places. It prints counts, how many programs had a plan on both sides, and program digests only. Its header gives the command and the verdicts,
`bytes-shard.mjs`'s the comparison and its counts.

## The generator's version (`version.mjs`)

`version.mjs` holds that `GENERATOR_VERSION` moves where the generator's output for an unchanged plan does (#3294),
over a stored set of the stage's test programs and its record (`tests/fixtures/generator-version/`): CI compares the
record with the merge base's, and a compiled test holds that the build gives it. Its header gives the commands, the
rows, how the set grows and what it does not see.

## Scripts played at two trees (`base-head-play.mjs`)

`base-head-play.mjs` plays a case file's scripts, each with its expected answer, as generated code at a change's base
and head, plainly and restored and forked at every stop, and prints per case what misses its answer or differs: texts,
ending and failure, ask buttons, offered draw candidates and the final save, and member-index work where a case asks
(#6482). Its `submit` builds every case with this checkout's build first and queues nothing while one does not
compile, naming its diagnostics' messages. Its header gives the case form, the commands, what fails and the exit
statuses.
