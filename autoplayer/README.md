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
  same answers and with the same luck. The other finds come first in the list; of one that is only like an older one,
  compare the two. What it says of a find holds for the way that the list gives. A commit of before the report kept each
  answer exactly (#9256) can only say "like" or "not known"; so can, of a lost save, one of before the report kept the look
  that showed it (#9406), and, of a session of days whose way goes on once a day has passed, one of before #9601.
- **It needs no build here,** but a pushed commit: this checkout's head, or the one in `converted-NEW@COMMIT`. With another
  commit for the older set it also plays what compiles now and did not before, with the same scripts.
- **`--all` plays every package, `--only HASH,...` those you name,** whether their scripts differ or not. With one set and
  two commits, that shows which finds the older commit gives too.
- **It searches the first side you name** and replays its finds on the second, so what only the second has is not listed.
  Compare a landing head with `main` both ways, at the same time if you like: `SET@HEAD SET@MAIN` and
  `SET@MAIN SET@HEAD`. Each list begins with which side was searched, and with which seeds and seconds: no find means none
  within those, not that none is possible.
- **Each run has its own lists,** `list.md` and `ways.md`, apart for each owner and direction. The last line printed gives
  their folder, under `~/work/autoplayer-sets/`.
- **The list names packages by hash** and holds no text of a Tease, so it can go on the forge. `ways.md` beside it holds
  the ways, the file names and the lines never reached, and stays off it.
- **Teases that are set aside are left out of both sets,** also with `--all`: those that the set-aside list names.
- **After 50 minutes it stops waiting,** but not the jobs: the same command with `--read` lists what has come.

### What a run says of itself

For this command and the two below, on a run and with `--read` alike:

- **The first line says whether the run is whole,** also in the files it keeps: "Complete", or "Incomplete" with how many
  of what it asked for failed or have no result. The lines below name them.
- **It fails, with exit status 1, unless the run is whole.** A script that calls one of these commands must expect that, and
  find the list or the figures printed and kept all the same. Where the queue refuses the jobs it ends without them, and a
  `--read` with no saved request keeps none.
- **A job that failed shows by what it did not bring.** `sx-job status --owner OWNER --campaign MARK`, which an incomplete
  run prints with its own MARK, finds that job; `sx-job again ID` runs it again, and `--read` then counts what it brings.
- **`--read` tells the last run that this owner asked for with the same sets, packages, commits and options,** from any
  checkout. Name the commits there: one left out is that checkout's own. Where another commit's command played the run, the
  first lines say which. Given again without `--read`, this command and `compare-plays.ts` play everything anew, and count
  only what that brings. A run from before #9602 is read from the commit that played it.
- **It tells what it saw.** The queue removes a job with its results a day or two after it ended. Each call keeps what has
  come by then, so a later one still counts it; what went before any call saw it has no result, and the whole reports of
  the plays go with their jobs.
- **For this command and `compare-plays.ts` the last result counts.** A result that cannot be read counts as none: where an
  earlier try brought a sound one, that one stands, and the run can then read as complete.
- **A play counts only if it ended well,** whatever it left. This checkout judges that, not the commit it plays.
  One that computes for more than four minutes is ended, and failed. What it waits for a processor does not count, but
  within its turns in `compare-plays.ts` it does.
- **A named set must not change:** a result is found again by the names of its set and packages, and by the commits and
  the options.

## What a watch costs, and whether a change makes play faster

One command gives the owner's four figures (#9137): how much slower play gets, how much it still reaches in the same
time, what it finds, and how often that is wrong. It plays the same packages, seeds and seconds with and without a watch,
or on two commits, and prints the noise, the base against itself, beside the first three:

```sh
node autoplayer/compare-plays.ts converted-SET --owner NAME --watch save --hard --rounds 3   # with and without a watch
node autoplayer/compare-plays.ts converted-SET --owner NAME --base COMMIT --hard --rounds 3  # this checkout's head beside another commit
```

- **`--hard` plays the six Teases it reaches least of,** `--only HASH,...` those you name, and neither the whole set.
  Add rounds until the noise is well below what you want to see; for the whole set one round does, over so many Teases.
  Give that run `--passive`: its hundreds of jobs then wait their turn in the queue.
- **`--seeds 3,4,5` names the seeds;** without it they are 1 and 2. The noise compares equal seeds, so it shows how steady
  one play is and hides the luck of the seed. Two seeds of one version reach more than a point apart in one package of six,
  so with two seeds a loss in one package can hardly be told from luck. To judge packages one by one, play those that
  matter with six or more seeds, and not the seeds that made you choose them. Hold a package's difference against the least
  and the most that a play of the base reached, which the table gives. A loss within those can be real all the same, and
  one beyond them can be luck.
- **A time can be an estimate:** a play notes its time only now and then. The table gives the least and the most that the
  notes allow; if those lie on both sides of 0, they do not show which side is slower.
- **What each figure counts, and when two runs may be compared,** stands at the head of `compare-plays.ts`, with what
  the plays' clocks leave out.
- **You judge the finds:** the list gives each find that only the head gave an ID, and `finds.md` has its text and way.
  The same command with `--read --right ID,... --wrong ID,...` counts them. Of the watch on kinds, a place that only
  takes what comes from outside is counted apart, and so is each name that the watch on names tells: that is no fault.
- **A find that only the base gave is not lost by that:** the head may just not have come there. Where both plays of the
  base in one unit gave it and the head did not, the output ends that list with a `new-teases.ts` command that names these
  finds and their packages. It searches the base again and plays the ways of what it finds there on the head, which is
  "the older set" in its list. That begins with each find you named:
  - "In the older set too" is shown again. "Its way does not lead to it" is gone, by that way: another may still.
  - All else is not known until you compare the two, and so is a find that this search did not come to.
  - A place that held several kinds is not played again: its line says whether the head's own search saw the same there.

  A comparison of a watch, or with other seeds than 1 and 2, gives no such command.
- The set-aside Teases, the pushed commit, the hashes and the 50 minutes are as for newly converted Teases.

## Whether a change alters nothing

For a change that should leave what it plays, finds and reports as it was:

```sh
node autoplayer/equal-plays.ts converted-SET --owner NAME --base COMMIT --steps 2000   # this checkout's head beside another commit
```

- **It asks each play for the same number of steps,** with both seeds and a clock that stands still, and compares the two
  reports field by field. Every pair of plays is told once: equal, different, not compiling, failed or without a result.
  One that failed is told with its side and the reason: over its processor time, its exit or signal, no report, its job
  ended during the play, or not begun. The command succeeds only if the run is whole, some pairs are equal, and the others compile on
  neither side.
- **A play that does not end costs no other pair its result.** Each pair that lacks a sound result has its turn in a call,
  whatever it had before: what stood behind a play that ended the job is played again, and that play in a job of its own,
  once. A call made again while an earlier call's job for one pair is still open may play that pair one time more than
  needed; it never tells a wrong result. Where a call ends before a pair had its turn, as when its wait runs out, a
  failure from before it is told as such.
- **It shows equal reports and nothing of time.** `compare-plays.ts` ends its plays by time, so that two versions of
  different speed play different stretches and their reports cannot be held against each other.
- **The same command goes on where it stopped,** from a checkout at the same commit: it waits for its jobs that still run,
  or plays what has no result or failed. What has one is not played again. `--read` only tells what has come.
- **`--hard`, `--only` and `--size` are as above.** Its jobs wait their turn in the queue. The whole set at 2,000 steps
  is about two hours of play in some fifty jobs: `--background` puts them behind all others.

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
- **What it tries before it knows a script** stands in `tries.ts`, one row for each: texts to type, ways to fill a form, and
  pauses of 10 seconds and 2 minutes. Each choice falls by chance; a form with two or more is also filled with every one the
  first, and every one the second where there is one.
- **It guesses a row of answers** (`rows.ts`), such as the cells of a grid that a script asks for one by one. Where it
  chooses freely and the session has a recent cell, it tries with a chance of 50 % to go on: after A1 with A2 or B1, and
  after A1 and A2 with A3. At the last sign it gives any answer. Not where the cells stand in a list, come as numbers or
  are asked in two questions.
  - **What it goes by:** the signs that a script looked up and found, by question and by length of the answer. An answer
    needs two signs at least. For the inferred position of each, one call must have found two different signs in the same
    text of three or more letters or digits that rise, such as `"ABCDEFG"`, each the one typed there, in capitals or not.
  - **When it guesses wrong:** a script's own signs that vary can match. `"aeiou"` can pass for a row. Looking up only the
    first or the last sign of `AA` can teach both positions. The same answer at two questions can teach the later one.
  - **What that costs:** answers. A guess is an answer like any other: only a fault that play meets, or a session that the
    script stretches beyond a day, is a find.
- **It pauses before an answer.** Where it chooses freely at a question, 7 in a hundred of what it does is a pause of a time
  that the script was seen to compare or keeps of a press, and 1 in a hundred one of those two. Before it knows any such time,
  the 7 go to those two.
- **It stops when nothing new comes** for as many steps as it had made by its last news, and at least `--patience`.

## What it knows of the run

- The generator's `"counted"` form (`src/compiler/javascript/meter.ts`): the release program, which also tells its host
  each instruction that runs, each way a condition takes, what goes into each variable, and the value that each
  expression leaves. The autoplayer's host side is `meter.ts` here, which also ends a run that never waits.
- `engine.ts` wraps entries of the library a program is given, to see comparisons, text methods, clock reads, what is
  looked up in a list or a dict, and what comes to a place that a value can crash.
- `playOn` (`src/runtime/chain/session.ts`) plays a session on through its waits in one operation and asks its host at
  each stop. `--each-wait` plays through the single operations instead. Both must give the same play, which `--steps N`
  shows: compare steps, sessions and code reached.

## Watches

A watch looks for what never stops a script, so that no other find shows it: a fault of the engine or the compiler, and
for `names` a name that the script asks for in vain. It
only reads the session that plays on: with the same `--steps` and seed, the play is the same with and without it. Each
watch is on unless `--off` names it. The report says which were on, how often each looked during the search, how much
it left out and what that took. The list over a set adds these up over all its plays, since "none found" says little
where a watch looked at little.

**`save`** (`save-watch.ts`): where the script waits, it writes the session's save, reads it back with the engine's own
reader and compares the session that gives with the one that plays on. A find of the kind `save` is one of these:

- **The save loses something:** the two sessions differ. They are compared by all that `inspectState` shows and by the
  variables that only a timer, a button or a sound still keeps; where those are equal, by the save that the session read
  back writes itself.
- **The engine refuses the save it wrote,** or writes none.

Each thing lost is one find, however many lines and values it shows with; the report names a line that shows it.

It looks at the first, second, fourth, eighth and so on time that play comes to a wait. A wait counts as another one
where another number of time limits (its own included), sounds or buttons (none, one, more) runs beside it. Looking at
every wait made play four to seven times slower. In a script with thousands of waits and a large state even this took up
to four fifths of the time, so looking stops for a while once it took a twentieth of the play's time, or half of that
for a wait it looked at before. A long play therefore looks at more waits than a short one.

An earlier find of a save is played again apart from the search, with the watch at every wait, to the end of its way
([Earlier finds](#earlier-finds)). Whatever a save loses in a play that the watch looks at is a find: in the search, in
such a play, and in those by which the report shortens a way and plays it again, also where a shorter way is not taken.

What it does not see:

- **What a block lost while another still keeps it.** A timer, a button and a sound can keep the same variables, and the
  engine shows those once, without whose they are.
- **The end of a long text, and the difference between two handles that read alike,** in a variable that only a block
  still keeps: the engine shows those as Debug's previews.
- **The sign of a zero.** A save turns `-0` into `0`, and everywhere in a script the two are the same.
- **What the engine keeps outside `inspectState` and `variables`.** Of that, how often the flow broke (`flowBreaks`)
  starts from 0 in a session read back, which is meant so.

**`kinds`** (`kinds-watch.ts`): a place holds one kind of value unless the script says otherwise. At every store the
watch takes the kind of what comes, and over all plays it keeps which line brought which kind to which place: a
variable, a global, or a part of one. So a number in one play and a text in another show too. A speaker's properties are
one place under all its names. It also looks at what the value takes the place of, for a kind that no line was seen to
bring. A place that held several kinds is one of these:

- **The compiler let another kind through:** nothing from outside comes there without a type, or the script wrote a type
  that a value breaks. The line that is wrong is one of those the report names.
- **Not sure:** what nobody described comes there from outside, and values of the script's own too. Or the watch cannot
  tell where a value came from: a variable keeps taking a part of itself, as `node = node.next`, or the way back leads to
  one variable again, more than six steps deeper. Or a second kind came only in a play in which GOD had changed a value,
  though no such value goes there.
- **It takes whatever comes from outside:** a creator who writes no type for a save or JSON may find anything there.
  That is no fault, and the compiler cannot check it, so it stands under a heading of its own.

Where data from outside comes without a type, the plan tells (`unknown.ts`, `origins.ts`): no value carries a mark. A
report gives each line with its kinds, how often it brought them, in how many plays at least, and what the player did
until play first came there, without the luck it took.

After the search it plays up to 20 of its ways again, each with one part of a stored value or of JSON of another kind.
It starts no other and takes no further step once they took a twentieth of the play's time and a quarter of a second.
The report names what it put in, into which part of what which line reads: `[]` is each element of a list, a set or a
dict, `.price` a property. It counts the stores of these plays among those it looked at. Of the other finds in them only
those of the watch on values count.

What it does not see, and why:

- **A wrong value where no second kind ever comes,** as `let n = "a"` where a number was meant, and an emptied value
  that goes on under another name. There is nothing to compare with; only the compiler knows what belongs there.
- **What a function gives back and what goes into a save,** until a place takes it. That is not built yet. A value that
  no place ever keeps has only the run's own checks.
- **Where a value came from that a dict's `remove` gave.** The watch can blame the compiler for one out of loaded data,
  or out of a dict whose written type names several kinds (#9532).
- **A store into what a call gives back,** as `pick().size = 1`, but for a speaker: the plan names no place there.
- **A function's own variables more than 12 calls deep, or of a call or a block that 200 newer ones stand after.** A
  function that calls itself would have no end of them. The report counts these stores.
- **What the language allows:** a whole number beside a half one, `null`, and the kinds that a written union or `object`
  leaves open, also in a copy: it does not follow the `is` that tells them apart.
- **Other values from outside than came and than it tried:** two of a number, a text and `true` at each of the first 12
  parts of a value, down to six steps deep. It puts in no `null`, list or missing part, and only into what the search
  read. More would take time from the search.

**`values`** (`value-watch.ts`): the compiler concludes which kinds of value each expression can leave where it stands.
The watch holds every value against that, each time the expression runs, and its parts too. So a wrong value shows also
where the run checks nothing: in a comparison, in a text, on a lasting button. A find of the kind `value` names the
expression, what it left and what the compiler had concluded. One of the two is wrong: the checker's conclusion, or the
value that the generator or the runtime made. One fault can show at many expressions, since each that reads the value is
a find; start with the one that runs first. An expression is known by its line, where it begins there, and a fingerprint
of its whole text.

What the compiler concluded comes from the checker's table of moments (`concluded.ts`, the only place that asks it). It
is kept with the compilation in the cache.

It looks at every number, text, `true`, `false` and `null`, and at whether a list, set, dict or object may stand there.
At the parts of those, and at a value such as a duration or a date, it looks the first 20 times an expression runs, and
then at the 32nd, 64th, 128th and so on, since a loop over a long list would else take most of the play. Only the first
12 of these finds in a play get their ways shortened.

An earlier find of a value is played again as one of a save is ([Earlier finds](#earlier-finds)), with every value looked
at whole. Each look tells what is wrong, and whether that is all: it is not where the compiler does not know what may
stand there, or where the value has more parts than are looked at. Then the find is not gone.

It also looks in the plays that the watch on kinds makes with other values from outside. A find that only such a play
showed says what GOD had put in, as there, and what the player did in it. It is kept apart from the same find of a play
without that value, which is the one told where both are there. No way proves it: its way is not shortened or played
again, and it is unsure until such a play shows it once more. The next play may still try its steps, without that value.

What it does not see, and why:

- **A wrong value of the right kind,** as 3 for 4.
- **What the compiler does not know the kind of.** Data from outside without a written type stays unknown, with its
  parts. The checker also does not follow everything, as what a player chose. It can lose track of a path through a key
  of a dict, or through a worked-out number in a list, that the script tests with `is`, `case is` or a comparison with
  `null`, as in `ages["ann"] is integer`. That can affect each read of the same path written the same way, also before
  the test. The report counts all these expressions.
- **What the compiler made for itself:** the parts of a `case`, of an ask or of a default, and the target of a `+=`. No
  creator wrote those, and the checker answers only for what is written. Where the compiler made another expression at the
  same words of an instruction, the watch looks at neither, since the checker answers for one of the two; but it does
  look at the last step of a tested path, as in `o["a"]["b"] == 2`. The report counts an expression as the compiler's
  own only if that holds each time its words came by.
- **What leaves no value of its own in the program:** a literal, whose kind is written in the program; what `+=` leaves
  in a variable or a part, or `x = x + ...`, which the runtime joins in its own store; whether a default is still to be
  worked out; that the path in a test, as in `o["a"]["b"] == 2`, leads nowhere; the steps of a path that is written to or
  whose method is called, and the name of what is called. A wrong value there shows where an expression reads it.
  In `a otherwise b otherwise c otherwise d` where `a` is no `null`, the watch looks at `a otherwise b` and at the whole,
  and not at the one between: it has the same value.
- **Some rounds of a loop, for a value's parts and for a value such as a duration or a date:** see above.
- **The parts of a value past the first 500,** those nearest to the whole first.

**`names`** (`names-watch.ts`): the script asks for a name in the save, in a dict or in an object, and goes on where it
is not there: a `load`, `contains`, `get`, a tested path. The watch keeps which names it asked for in vain, and over all
plays which names the script ever put there. The report tells each name of the first kind that is not of the second:
every time GOD checked it, it was missing. It gives the lines that asked, how often they did, and, where one was there,
the name that looks like it (`src/nearest-name.ts`). Names that the same lines asked for stand together: the script works
those out, as `"room${n}"`.

**That is a fact and no fault.** The name can be wrong, as a `feeling` where every play held `mood`. It can also be right:
a key that another Tease of the same creator saves, or a name that only a rare way fills, which leaves the report once a
play takes that way. Each run counts its own plays only, the list over a set those of both seeds.

**A key counts as saved when the script saved a value under it.** Saving `null` takes the key out, as `delete` does. A key
that only GOD put into the save of a play does not count: GOD puts there what the script asks for, a wrong key too.

What it does not see, and why:

- **A wrong name that is right elsewhere.** The names of all dicts count together, and so do those of all objects: a
  name in one dict counts as there for each.
- **What a player or a website brings.** GOD starts without a player's save, and its JSON is only what the script holds or
  a player types. Where a read of JSON needed its default every time, the report names its line: a name that only the
  right data holds counts as never there. The default may have completed a part of that JSON.
- **What no play asked for.** A play in which GOD changed a value from outside takes a name off the list where the script
  puts it there, and adds none.
- **A name at which the Tease stops:** that is a crash, and told as one.
- **An object that a built-in other than `fromJson` makes inside a list.** None does today. The watch takes the names of
  what a built-in gives itself, as `linearRegression` does, and looks inside JSON; elsewhere it would tell names that were
  there (`builtin` in `names-watch.ts`).
- **What a speaker or the player's profile lacks.** The compiler refuses a name that no line gives to a speaker, and the
  profile's names are the engine's own.
- **Names longer than 200 characters** (an emoji counts as two or more) **and more than 1,000 asked for or 5,000 held,** of
  the save, of dicts and of objects each: a script can work out names without end. The report counts the reads whose name
  it could not keep; then the count and the lines of a name can be too few. Where one seed held too many, the list over a
  set leaves out what the other asked for, and counts it. A name that looks like it is sought for the 100 names asked for
  most.

## Reading a report

The report gives two percentages: of the code a run can reach, and of all code. Before any play, `knowledge.ts` works out
from the plan which values each variable can hold and which code that leaves in reach; what it cannot tell counts as
reachable. Code that ran though it was called out of reach is reported, and means that working-out is wrong.

**The first leaves out what stands only behind a crash at which every session that came there ended,** since nothing more
can be played there (#9339). The report then says `left out`: how many instructions, and the percentage with them, which
a mended script opens again. `not reached` still names their lines. Other ends, as a freeze, change nothing. A longer
play that finds a way past the crash counts that code again, so its percentage can be lower though it reached more. What
comes after the `call` of a file that the project does not have yet is left out too, and where the `call` names the file
also when no play came to it: none gets past it before the file is there.
So `compare-plays.ts` counts all reachable code, and the list of `new-teases.ts` adds that figure as "with all" wherever it
differs. A play by a commit from before #9339 has the figure with all alone. Two plays that reach as much can still be
different plays: compare their finds and reports before you say that only the measure moved.
The count of all reachable code moved with #9339 too: the default of an argument that every call supplies left it. That is
one instruction in most of the packages where it happens; the pull request #9565 lists them.

Where the working-out cannot prove that code needs a way past the crash, the code counts, and the percentage stays too
low. These cases are known:

- **A `call` of a file is taken to come back,** also where that file always crashes or exits (#9579).
- **Values are not told apart by call:** where `price(0)` always crashes and `price(2)` does not, what follows
  `price(0)` counts.
- **What comes first is not known:** the block of a timer that is set just before a crash counts, and so does what follows
  a wait during which a block always crashes.

`crash`, `frozen`, `slow`, `stuck` and `long` are findings about the script. `ours`, `broken`, `save` and `value` are
faults of the engine or the compiler, in a script that need hold no mistake: a session that failed with a code marked a
defect in [the runtime's error codes](../docs/runtime/ERRORS.md#code-catalog), a runtime that threw, and what the watches
on saves and on values found. A `missed` line is a comparison only ever seen with one result, with how close play came.

`scene` is no fault: play came to a scene that is not there yet, a file still to write or one that has nothing to play
(`TSR073`). The report lists these behind the finds as `SCENE NOT THERE YET`, once for each scene, with the best way to it,
also where several lines lead there. Once the scene is written the next play says that the find is `GONE`.

`enum` is a mistake in the data of an enum's entry, which stops a play only where that uses the entry. GOD finds it also
where no play came: before it plays, it works out the data of each entry that a line of the script uses, for
`E.toObject()` of every entry, and leaves out an entry that no line uses, which can stop no play. Such a find has no
way, stands under `enums` in the report's file and not among its `findings`, and is worked out anew for each report.

A finding's way is shortened, then played again both through `playOn` and through the ordinary operations, but for a
`slow` or a `long` one, which takes too long for the second; `NOT REPLAYED` marks a finding that did not return by the
same way, of whose way not every answer is known, or that came only after GOD had put another value into what comes from
outside. All finds of a play get 90 seconds of processor time for this together; what the script computes at that moment
still runs to its next stop. `CUT SHORT` says that this stopped a replay, beside how many finds read `NOT REPLAYED`, for
whatever reason; what reads `GONE` may then still show by another way. **A way is what its last play did,** and each
world writes its own as it plays (`World.way`, `acts.ts`):

- the option, button or field by its text, and which one of those that say the same;
- which line made a permanent button, and what its block says where another line reads the same;
- where each was asked or drawn: the text of the line, the place in that line, and the calls that led there;
- what a form sent, untouched fields included, and the edits it kept when it was refused, with whatever came next;
- the time that the player let pass, with what came due by itself in it and which line had started that; and the moment
  of a return;
- every draw by its function and as what it gave: the number, or the card and not its place in the list.

What the search asked for (`Input.key`) can mean something else at another question, on a shorter way or in a changed
script, so nothing is told or compared by it. `tests/helpers/autoplayer/ways.ts` checks a report's ways: it plays them
step by step, without the search and without the code that compares ways or judges a find.

`long` is a session that took the script more than a day. Of a pause that GOD makes itself, only what the script is seen to wait
through without a break counts: a question whose time runs out, and the waits and such questions right after it. That is the
least it can be. So a session of days can be missed where a timer, a sound or another request comes between, and an earlier
`long` find that was mended reads `UNSURE` where GOD's own pauses pass a day by themselves.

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
| `.random()`, `.first`, `.last`, `removeFirst()`, `removeLast()`, a list's choices offered to the player | an empty list | yes |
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
- **What a script only tests is left out:** `game["mood"] == "calm"`, `!=`, `is` and `switch` go on where nothing is
  there.
- **Two different answers to one question show how a value moves with it,** and so which answer brings it to the breaking
  value: for `100 / (2 * n - 90)` that is 45. Where the value does not move in a straight line, each new answer gives a
  better guess. A value that only takes the right one of many answers at random, such as a hash, stays out of reach.

## Earlier finds

A search finds something in one play and misses it in the next. So a play begins with what earlier reports found
(`earlier.ts`): it gives the same answers at the same questions, with the same outcome for each random draw (`moves.ts`).
This costs the search none of its time. Each earlier find ends in one of four ways:

- **Shown again:** it is a finding of this report, marked `known`, with the place where it is now. A fault is known by its
  line and its place in it, the expression that failed, what its message says and the call it came through
  (`isSameFault` in `earlier.ts`).
- **Met another way:** its own way no longer led to it, but another play of this run did. It is a finding of this report,
  not marked `known`. What a watch found, a lost save or a wrong value, does not end so.
- **`GONE`:** the whole way was played and no longer leads to it. Another way still may: the search looks for that.
- **`UNSURE`:** anything else; the report names the first thing that stood in the way.

Only `gone.ts` calls a find gone, and only where it can prove that. It lays the way beside what play did: each answer and
each draw must be the same, at the same site, in the same order, and the report must have played the way to the find and
tell all that it did (`EVIDENCE`; a report of before that proves nothing). Then one of four things must show it:

| What play came to after the way | What it proves gone |
| --- | --- |
| The session ended by itself. | any find but one of a watch; a session of days if this one took a day at most, the player's pauses included |
| It waits, or draws what the way does not know, and nothing that it still holds can come to the find's line. | a crash, or a script that nothing can go on in |
| It waits at the question where a session of days ended, after a day at most, the player's pauses included. | that session |
| The very look that showed it finds nothing wrong, and nothing else on the way loses or leaves the same. | a lost save, a wrong value |

A `scene` needs no way: its name says which one it is, so it is gone where nothing in the script can lead to it as not
there.

Anything else is `UNSURE`. Another crash proves nothing, since the find can lie behind it. A freeze is gone only where
the session ends, since the line that a report names for it is a guess. Three kinds of case always stay unsure, also where
a reader would call them the same or gone:

- **A fault that can be the find or one that looks like it.** Its line was reworded, or is one of several that read the
  same of which one is gone; or a script hangs at another line. That the same answers lead there does not tell which it
  is, so it is listed as a new find, beside the old one. So is each crash inside a function or a called file that play now
  enters by a reworded call, by another one or by none. An autoplayer from before `EVIDENCE` did not say exactly which
  call it was: the first play that reads its report lists each crash inside a function as new, with the old one beside it
  as unsure, also where the script did not change. From the next report on it is known again.
- **A way through a file that a `call` leads to.** Which line called the file is not recorded, so nothing is proven by an
  answer, a draw, a save or a value in it. The way is still told, and shows the find again where it is still there.
- **A question that keeps coming back.** The last answer is given again, up to 30 times, and the find can show in a later
  round. That a round seemed to change nothing proves nothing: the clock may have gone on, or a count that nobody sees.

What is gone or unsure stays in the report, with the three shortest ways to it, so that every next play tries it again.

**A lost save or a wrong value is known in two ways.** What the save lost, or what is wrong with which expression, says
which fault it is, whichever way leads there: that is told once, and is `known` where an earlier report had it. What a
report proves of it is one look: the wait by its line or the expression by all that it says, the calls that led there,
each by its line and a fingerprint of all that it says, the step, and the how manieth look there it was.

- **Each find of each earlier report gets its own answer:** the same, gone or unsure, by its own look. The other reports
  and their order change nothing. The report keeps the answers (`Report.answers`), and a comparison of two sets reads
  them.
- **A person reads one outcome for each fault,** told from all answers (`Report.outcomes`): gone only where every find of
  it is gone, and where it shows, how many of its earlier finds are unsure.
- **Three ways to each look go on to the next play,** the unsure ones first and then the shortest. Two ways that part only
  in the place of an option are two, since that place is all there is to go by once the option has another name.
- **All of the way must be the same,** the draws after the look included. A line that is gone is another way here.
- **A report from before `WATCH_EVIDENCE` proves nothing of a save,** nor does a play by such a commit: it did not keep
  that look. Its ways are still played again.
- **A find that takes a value of GOD's own proves nothing,** whatever way it tells.

The script may have changed since the report. A question and a draw are known by the text of their line:

- A line that moved is the same line.
- An answer or a draw whose line is no longer in the script is left out; the draws around it still get their outcomes. A
  press of a permanent button, time that the player took and a return answer no question, so they are never left out.
- An option, a button or a drawn card that moved is the same one. Where several say the same, it is the one with that
  place among them, as long as there are as many. A field of a form is known by its key, whatever its label says.
  What this gives is a moved line that did not change, and a list on a line of its own: a menu that is written in its
  question's line and then sorted makes that another line, and leaves the find unsure unless it shows.
- A question whose line now reads differently gets the answer the way had for it, if it still takes one.
- An answer that is another one now leaves the find unsure unless it shows: an option of another name, a form that no
  longer takes all of it, a return at another moment.
- A question or a draw that the way does not know gets an answer of the autoplayer's own.
- A draw of the way that play no longer makes, or makes in another order, leaves the find unsure as well.

In the last four cases the way is tried up to six times, with other answers and other guesses at what changed. If the find
shows, it is shown; else it is unsure.

A script with a mended find often goes on, with questions and draws the way never came to. What play does after the way's
last answer does not matter where nothing that the session holds leads to the find (`reach.ts`). By the plan's own control
flow, no run comes to its line from the code that waits, from what called or was interrupted by it, or from a block of a
timer, a sound or a button that is there; a block that waits its turn leaves this open. While code runs, at a draw, the
session does not say what called it, so there no call and no block of the whole script may lead to the line. If that line
is no longer in the script, it can be any new line that a value can break in the same way; the report keeps a fingerprint
of each line for that. In a script whose code goes round, a mended find is therefore often unsure.

## What it does not do yet

- Tell a loop with no way out from one it has not left yet.
- Find every session that a patient player can make last for days: one play meets it and the next does not, so play a
  script with several seeds. What one of them found, the next plays show again.
- Make a text for a regex with a flag group, a Unicode class or quoted text in it, or one of 200 characters or more.
- Fail a save, a photo upload or a lock, or answer a form with more than a few combinations.
- Try the draws of a shuffle or a normal distribution by choice.
