# The autoplayer ("god mode")

The owner's intent for the autoplayer, also called the playtester (owner, 2026-12-20). It is a plan, not accepted
behaviour, and the examples show what he means; they are not a list of cases to test.

## What it is for

A creator's script can compile, with warnings, and still go wrong in a way only a run shows. The autoplayer plays a
compiled script through every way the script allows, side streets included, and reports what it found:

- **For the creator:** a warning the compiler cannot settle is tried at run time. The autoplayer says "this works" or
  "this goes wrong, and this is how a player gets here", so the creator knows whether the warning matters.
- **For us:** where the compiler accepted a script and the run then crashes, the compiler let something wrong through.
  That is a compiler defect, found without anyone playing.
- **For us, what never stops a script:** watches show a fault of the engine or the compiler before a player meets it,
  such as a save that loses something, or a text where the compiler promised a number. A watch only looks and never
  changes the play. It is on unless the owner is asked, and can be switched off by name, so that a dear one does not
  keep the autoplayer from code it would otherwise reach (owner, 2026-12-28, #9137).
- **Slow scripts:** code it has played to the end gets the "works, just slow" mark of the release roadmap's
  [Autoplayer mark for slow scripts](RELEASE-ROADMAP.md).
- **An idea to weigh, not decided:** the types it sees for values from outside could be written into the script as
  fixed unions, so that the compiler knows them next time.

## How it plays

**It knows everything about the script, and plays only as a player could.** It may read the code and use what the
compiler knows (which code no run can reach, which condition opens which code) to choose its moves: "if I pick this,
I take that path, where I have not been yet". It controls what a player or the world controls: choices, random draws,
what is typed, the date and the clock, how often a session is played. It never sets a variable or other state itself.

That limit is the point. Example: a script unlocks a part at 1,000,000 points but has no way to win points, only to
lose them. An autoplayer that set the points itself would reach the part and hide that no real player ever can. So
everything it reaches, a player can reach too, given time; it only gets there much faster.

**It reaches the hard places by playing.** Example: a part opens only after the Tease was played on 1 January five
times, with 1,000,000 points saved. The autoplayer collects the points by playing, moves the clock to 1 January, and
plays again until the part opens. Some code opens only by behaving, other code only by misbehaving (a punishment), so it
plays several runs, and together the runs should reach all reachable code.

**It tries values that break things.** Wherever a player types a number, it tries a whole number and a fraction, and
values such as -1, 0, 1 and a very large number. Where the script later compares the value (`if level == 20`, a
`switch`), it tries each value compared and one that matches none. Example: the script asks for a level from 1 to 10
but enforces nothing; with level -1 and 4 minutes of corner time per level the player gets -4 minutes, and the timer
crashes. The autoplayer should find that.

**Long play costs it nothing, and it says when that looks odd.** Ten years of corner time is a clock moved forward, but
it reports "this session took ten years to end; is that intended?". Some sessions never end by design, such as a card
game with a "Play again" button; how such a report stays useful there is still to be worked out.

**It runs on the runtime, not in the Playroom,** so it carries none of the Playroom's work.

## Checks while it plays

Beside the checks that every play has ([ADR 0033](../decisions/0033-one-place-knows-what-a-value-may-be.md), decision
7), the autoplayer is the first to get these (owner, 2026-12-28; comment 190793 on #7927). They are measured there, and
then the owner gets the figures:

- a Tease that waits for what cannot come, such as a button that is not there;
- a place that suddenly holds another kind of value, such as text where a number was (the owner's own idea);
- a change that is lost because it lands in a passing copy;
- a save that lacks something: it is saved, loaded back and compared;
- two names that share one list by mistake;
- a right script that the compiler refuses: the autoplayer plays it all the same.

**It remembers over all its plays what a place held** (owner, 2026-12-28; comment 191025 on #7927). So it also sees a
place that holds a number in one play and text in another. The owner wants to hear about values from outside the script
too, since the compiler cannot check those.

**Fewer false alarms must not cost real ones.** A check that gives many false alarms is made better. Creators use the
autoplayer too, to test whether their script is right.

**A check is on unless the owner is asked.** They help to find problems, so they are done. But some places take very
many plays to reach, such as code that runs only in the month of the player's birthday. If the checks make the
autoplayer so slow that it no longer reaches parts of a script, it must be possible to turn some of them off.

**An idea to look into, not decided:** the autoplayer first maps the script, how to get everywhere as fast as it can,
and then plays those routes with the checks on. Perhaps it need not check again what it already knows to be right.

## What it cannot promise

- **Reaching all code is not seeing every value in every combination.** A creator makes a value's range clear, for
  example by clamping what is typed. Whether the compiler should hint "this input has no bound; clamp it?" is open.
- **Neither the compiler nor the autoplayer reads the story.** That a number is an age is in the text, not the code, so
  neither knows that -10 makes no sense.
- **The aim is all reachable code.** The compiler can tell it which code no run reaches; the rest it should reach, and
  it is improved until it does. Where it has not reached something yet, it says so.

## For scripts that do not exist yet

The autoplayer is for any script a creator writes, not for the Teases we have. The converted SexScript Teases are a
good benchmark, but tuning it to them is overfitting: it would score well on them and fail on the next creator's
script.

## How it is built: an evaluating prototype

It is a tool, not production code, and stays a prototype until the owner decides to make it a product. So it is built
with common sense and few rules: a handful of tests where they help, no landing ceremony for every experiment, and
reviews that ask whether it works in practice: does it play real scripts, and are its results right in normal
situations. A way to break it with data no real script produces is not a finding. A reviewer here is more a sparring
partner, with ideas to make it better.

Its builders are free to experiment. When it gets stuck, they step back, brainstorm and try another strategy; a
fundamental change of strategy may be the best step. Different strategies may suit different situations, so the
autoplayer may scan which ones work and switch when one gets stuck. Reaching the same code with less work also counts,
since it lets more be tested: knowing when it has reached the end, and not playing in circles.

Its own limits and rules are the builders' own, to change whenever they stop serving the aim. They are never the
owner's, so nobody asks him leave to change one, also not after a compaction.

**Stop on a loop, not on a budget.** While the autoplayer keeps finding new code it is not stuck; when it finds nothing
new for long, it must be going round in a loop, and that is when it stops. Some limit is still needed, so that a run
does not go on for ever and a builder does not wait ten hours and go cold, but a limit is checked again and again: now
and then run with a much larger one, say ten times. If that reaches more code, the limit was too tight; with a right
limit, a larger one reaches nothing more, or only noise.

**Faster play is more testing.** Making the runtime do less work, or letting it give the autoplayer hints about which
choices matter, often helps more than another search trick.

**Test on a few, check on all.** A handful of Teases that represent the rest are enough to try an idea; the whole set
runs now and then, since a few hundred Teases of up to half an hour each take hours.

**Look at more than one percentage.** A strategy that reaches 500 new lines and loses 500 others leaves the coverage
the same and changed a lot. The builders make their own tools to analyse the results, and add an analysis whenever they
think it would help: there is more data than an agent can read.

**Beside `main`, never far behind it** (owner, 2026-12-21). Experiments live on a branch. A version that works and is
better than the last goes to `main` soon, in a folder of its own, after a light check that it works in practice. The
branch takes `main` over often, the compiler and the runtime alike, so that the autoplayer never plays on an old
version. An optimisation of the runtime that only helps the autoplayer is welcome where it does no harm to the rest.

**What went wrong before, and must not come back.** The first explorer (the "Branch explorer" of
`sexscript-importer/README.md` on the side branch `poc/sexscript-importer`) ran into all of the above:

- One budget became sacred. It was too small, so a change whose gain showed only after the budget looked useless and
  was dropped. The builder complained to the owner about hitting a limit it had set itself; when it raised the limit,
  the explorer got much further.
- An agent made up the rule that no change may make any script worse. A change that gained 10 % on one script was
  dropped for losing 0.1 % on another, reviews grew stricter, and a builder spent a whole day without landing any
  improvement.
- After a compaction, the builder took its own rules for the owner's and asked him leave to change them.

A change is judged on the whole; the converted Teases are a benchmark to learn from, never a gate. That explorer is
worth learning from, not copying.
