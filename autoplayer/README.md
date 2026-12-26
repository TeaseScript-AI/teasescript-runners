# The autoplayer

A prototype that plays a compiled script every way a player could and reports what it found. What it is for is in
[`docs/planning/AUTOPLAYER.md`](../docs/planning/AUTOPLAYER.md); its state and results are on issue #7745. Experiments
live on the branch `poc/autoplayer`, and a version that works better comes here.

```sh
pnpm run build:typescript                # once, and after a change to src/ or autoplayer/
node dist/autoplayer/play.js --seconds 20 autoplayer/scripts/corner-time.tease
node dist/autoplayer/play.js --seconds 20 --jobs 4 --out DIR PACKAGE_FOLDER...
```

`scripts/` holds small example scripts, among them the planning document's own. Converted Teases stay outside the
repository.
A play uses a whole core for as long as it lasts, so on a machine others work on it goes through its job queue.

With `--out DIR`, a report is kept as `DIR/<name>.json`, and the next play into the same folder first plays again what
that report found (see below). `--earlier DIR` adds the reports of another folder, as often as you name one;
`--off earlier` leaves all of them out, for a play that shows what the search finds by itself; give it another folder,
since its report replaces the one there.

## Newly converted Teases

What a newly converted set changed is played once before a player meets it:

```sh
node autoplayer/new-teases.ts converted-NEW converted-OLD --owner NAME --size   # says how much it is, and stops
node autoplayer/new-teases.ts converted-NEW converted-OLD --owner NAME          # queues it, waits and lists the finds
```

- **It plays the packages whose scripts differ,** 30 seconds with each of two seeds, and then the older set's version, which
  first gets the ways of those finds. "In the older set too" means the same line crashes there, or never ends, after the
  same answers. The other finds come first in the list; of one that is only like an older one, compare the two.
- **It needs no build here,** but a pushed commit: this checkout's head, or the one in `converted-NEW@COMMIT`. With another
  commit for the older set it also plays what compiles now and did not before, with the same scripts.
- **`--all` plays every package.** With one set and two commits, that shows which finds the older commit gives too.
- **The list names packages by hash** and holds no text of a Tease, so it can go on the forge. `ways.md` beside it holds
  the ways, the file names and the lines never reached, and stays off it.
- **Teases that are set aside are left out,** by the list that every tool reads and by one hash in `new-teases.ts`.
- **After 50 minutes it stops waiting,** but not the jobs: the same command with `--read` lists what has come.

## How it plays

- **It moves only by what a player or the world can do** (`world.ts`): answers, presses, time passing, random draws,
  taking a while, leaving, playing again later. It reads the session, and never sets a value in it.
- **It plays long stretches from an archive of live sessions** (`search.ts`). A session is copied with `fork` wherever
  play showed something new, and later play starts from those copies, mostly the ones used least.
- **It learns what to answer from what the script compares.** When an answer meets another value in a comparison, that
  value, and for a number its neighbours, become answers to try at that question. A month or a day read from the clock
  gives dates to come back on, and a measured time gives how long to wait or think.
- **It makes answers that fit what the script asks of a text** (`texts.ts`): one that matches the regex, has the length,
  or holds the part where the script looks for it, also in a piece of the answer or after its case was changed. Where the
  script looks the answer up in a text of its own, what stands there is tried. Where an answer already has one thing the
  script asks for, the next is added to it. The elements of a list and the keys of a dict in which the script looks the
  answer up are tried too.
- **It repeats what brings a comparison closer.** A comparison seen with one result only is a target. The stretch of
  play that brought it closer is played again for as long as that helps, over many sessions if need be, with about a
  third of the steps at most.
- **It aims at the values that crash a script** (`risks.ts`), such as a divisor of exactly 0; see below.
- **It walks to a missed comparison by a map** (`play-map.ts`) of what earlier play showed: which input at which place
  led where, and which code ran on the way. Mostly that is a comparison that keeps code closed, and one time in four any:
  such a walk also meets crashes and sessions of days that no closed code points to. Once new code hardly comes any more,
  most walks are of that kind.
- **It asks the plan what a condition waits for** (`knowledge.ts`) when play took one of its ways only: which
  instructions write the variable or the stored value it reads. It walks to one of those by the map, then to the
  condition. Often it does so as a new player, who has not yet given the answer that a script keeps. Where the code is a
  count, it comes by many times, and where an input should lead there and does not, it goes back and tries the others.
- **It reads the question** for what it names as an answer: a text in quotes or bold, a word in capitals, a number.
- **It stops when nothing new comes** for as many steps as it had made by its last news, and at least `--patience`.

## What it knows of the run

- The generator's `"counted"` form (`src/compiler/javascript/meter.ts`): the release program, which also tells its host
  each instruction that runs and each way a condition takes. The autoplayer's host side is `meter.ts` here, which also
  ends a run that never waits.
- `engine.ts` wraps entries of the library a program is given, to see comparisons, text methods, clock reads, what is
  looked up in a list or a dict, and what comes to a place that a value can crash.
- `playOn` (`src/runtime/chain/session.ts`) plays a session on through its waits in one operation and asks its host at
  each stop. `--each-wait` plays through the single operations instead. Both must give the same play, which `--steps N`
  shows: compare steps, sessions and code reached.

## Reading a report

The report gives two percentages: of the code a run can reach, and of all code. Before any play, `knowledge.ts` works out
from the plan which values each variable can hold and which code that leaves in reach; what it cannot tell counts as
reachable. Code that ran though it was called out of reach is reported, and means that working-out is wrong.

`crash`, `frozen`, `slow`, `stuck` and `long` are findings about the script, `broken` one about the runtime. A finding's
way is shortened, then played again both through `playOn` and through the ordinary operations; `NOT REPLAYED` marks a
finding that did not return. A `missed` line is a comparison only ever seen with one result, with how close play came.

`--seconds` counts processor time, so a busy machine changes a run less, though not nothing. One run says little about a
change to the search: compare several seeds, over several scripts.

A crash inside a function names the line that called it, and two calls that crash there are two finds: repairing one does
not repair the other. Of more than four calls, the others are one find together. A function that calls itself was called
where play first came into it, and a loop is one call.

## Values that crash a script

Some places run well with nearly every value and crash with one. The report counts them, since code that ran is not yet
code that cannot crash: how many crashed, how many ran without a crash and how near a value came, and how many never ran.
It counts the kinds in this table, so a script can still crash in another way.

| Place | Breaks with | Aimed at |
| --- | --- | --- |
| `/`, `%`, `mod()` | a divisor of 0 | yes |
| `list[i]`, `dict[key]` | an index past the end or below 0; a key that is not there | the index; not the key |
| changing `list[i]` | an index past the end or below 0 | no |
| `list.removeAt(i)`, `dict.remove(key)` | the same as `list[i]` and `dict[key]` | the index; not the key |
| `.random`, `.first`, `.last`, `removeFirst()`, `removeLast()`, a list's choices offered to the player | an empty list | yes |
| `text.substring()` | a position outside the text, an end before the start | yes |
| `take()`, `takeLast()`, `repeat()`, `padStart()`, `padEnd()` | a count below 0; no text to pad with | the count |
| `text.replace()`, `text.count()` | an empty text to look for | no |
| `average()` and the other functions of a list | too few values | yes |
| `chance()`, `sqrt()` and the other functions of one number | a number that the function does not take | yes |
| `pow()` and others that judge two numbers together, `randomWeighted()` | likewise | no |
| `randomInteger()` | an empty range | yes |
| `wait`, a timer | a time below 0, an empty range | yes |
| `repeat` | a count below 0 | yes |
| `toNumber()` and `toInteger()` without `default:` | a text that is no number | no |

"Aimed at" means that the search steers toward the breaking value. The other places it only counts, and breaks them with
what it types anyway: a word where a number is asked for, a half, a number far too large.

- **A place that the plan shows safe is left out** (`knowledge.ts`): a divisor that is always 4, a list written with
  elements that nothing takes away.
- **Two different answers to one question show how a value moves with it,** and so which answer brings it to the breaking
  value: for `100 / (2 * n - 90)` that is 45. Where the value does not move in a straight line, each new answer gives a
  better guess. A value that only takes the right one of many answers at random, such as a hash, stays out of reach.

## Earlier finds

A search finds something in one play and misses it in the next. So a play begins with what earlier reports found
(`earlier.ts`; `#follow` in `search.ts`): it gives the same answers at the same questions, with the same outcome for each
random draw. This costs the search none of its time. Each earlier find ends in one of three ways:

- **Shown again:** it is a finding of this report, marked `known`, with the place where it is now.
- **`GONE`:** the whole way was played and no longer leads to it, and the report says what that rests on: nothing had to be
  guessed, or one of the three reasons below. Another way still may: the search looks for that.
- **`UNSURE`:** the way could not be played as it was, so it says nothing; the report names what stood in the way.

What is gone or unsure stays in the report, with the three shortest ways to it, so that every next play tries it again.

The script may have changed since the report. A question and a draw are known by the text of their line:

- A line that moved is the same line.
- An answer whose question is no longer in the script is left out; the draws around it still get their outcomes.
- A question whose line now reads differently gets the answer the way had for it, if it still takes one.
- A question or a draw that the way does not know gets an answer of the autoplayer's own.

In the last two cases the way is tried up to six times, with other answers and other guesses at what changed. If the find
shows, it is shown; else it is unsure.

A script with a mended find often goes on, with questions and draws the way never came to. So after the way's last answer
a guess does not matter once play is past the find (`place.ts`):

- By the plan, no run can come to the find's line any more. If that line is no longer in the script, it can be any line
  that is new since the report and does the same kind of thing; the report keeps a fingerprint of each line for that.
- Play is back at the question that the way answered last. It gives that answer again, up to 30 times, until the find
  shows or a round leaves everything as it was. If neither happens, the find is unsure.
- For a session of days: play is at the question where that session ended, and too soon.

In a script whose code goes round, a mended find is therefore sometimes unsure.

## What it does not do yet

- Tell a loop with no way out from one it has not left yet.
- Find every session that a patient player can make last for days: one play meets it and the next does not, so play a
  script with several seeds. What one of them found, the next plays show again.
- Make a text for a regex with a flag group, a Unicode class or quoted text in it, or one of 200 characters or more.
- Fail a save, a photo upload or a lock, or answer a form with more than a few combinations.
- Try the draws of a shuffle or a normal distribution by choice.
