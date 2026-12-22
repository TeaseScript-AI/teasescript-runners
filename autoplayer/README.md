# The autoplayer

A prototype that plays a compiled script every way a player could and reports what it found. What it is for is in
[`docs/planning/AUTOPLAYER.md`](../docs/planning/AUTOPLAYER.md); its state and results are on issue #7745. Experiments
live on the branch `poc/autoplayer`, and a version that works better comes here.

```sh
pnpm run build:typescript                # once, and after a change to src/ or autoplayer/
node dist/autoplayer/play.js --seconds 20 autoplayer/scripts/corner-time.tease
node dist/autoplayer/play.js --seconds 20 --jobs 4 --out DIR PACKAGE_FOLDER...
```

`scripts/` holds small scripts for the planning document's own examples. Converted Teases stay outside the repository.
A play uses a whole core for as long as it lasts, so on a machine others work on it goes through its job queue.

## How it plays

- **It moves only by what a player or the world can do** (`world.ts`): answers, presses, time passing, random draws,
  taking a while, leaving, playing again later. It reads the session, and never sets a value in it.
- **It plays long stretches from an archive of live sessions** (`search.ts`). A session is copied with `fork` wherever
  play showed something new, and later play starts from those copies, mostly the ones used least.
- **It learns what to answer from what the script compares.** When an answer meets another value in a comparison, that
  value, and for a number its neighbours, become answers to try at that question. A month or a day read from the clock
  gives dates to come back on, and a measured time gives how long to wait or think.
- **It repeats what brings a comparison closer.** A comparison seen with one result only is a target. The stretch of
  play that brought it closer is played again for as long as that helps, over many sessions if need be.
- **It walks to a missed comparison by a map** (`play-map.ts`) of what earlier play showed: which input at which place
  led where, and which code ran on the way.
- **It stops when nothing new comes** for as many steps as it had made by its last news, and at least `--patience`.

## What it knows of the run

- The generator's `"counted"` form (`src/compiler/javascript/meter.ts`): the release program, which also tells its host
  each instruction that runs and each way a condition takes. The autoplayer's host side is `meter.ts` here, which also
  ends a run that never waits.
- `engine.ts` wraps three entries of the library a program is given, to see comparisons, text methods and clock reads.

## Reading a report

The report gives two percentages: of the code a run can reach, and of all code. Before any play, `knowledge.ts` works out
from the plan which values each variable can hold and which code that leaves in reach; what it cannot tell counts as
reachable. Code that ran though it was called out of reach is reported, and means that working-out is wrong.

`crash`, `frozen`, `slow`, `stuck` and `long` are findings about the script, `broken` one about the runtime. A finding's
way is shortened by playing it again; `NOT REPLAYED` marks a finding that did not return. A `missed` line is a
comparison only ever seen with one result, with how close play came.

`--seconds` counts processor time, so a busy machine changes a run less, though not nothing. One run says little about a
change to the search: compare several seeds, over several scripts.

## What it does not do yet

- Tell a loop with no way out from one it has not left yet.
- Read a regular expression to find a text that matches it.
- Fail a save, a photo upload or a lock, or answer a form with more than a few combinations.
- Try the draws of a shuffle or a normal distribution by choice.
