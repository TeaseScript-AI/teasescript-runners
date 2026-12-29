# ADR 0033: One place knows what a value may be

**Status:** Accepted; the table is built (`src/type-inference/core/moments/`), nothing in a compile asks it, and it goes
with the old type checker (decision 6)
**Decision source:** Owner decision of 2026-12-24, relayed by the owner's assistant (comment 176341 on #7927); before it
the compiler coordinator's of 2026-12-22 there (comment 153377, with 153383); the prototype and its review on #7611 and
#7927 (comment 153352); decision 7, owner, 2026-12-25 and 2026-12-28 (comments 184990 on #8953 and 190118 on #7927);
decision 8, owner, 2026-12-28 (comment 190215 on #7927); decisions 6, 9 and 10, owner, 2026-12-28 (comments 189724 on
#8953 and 188564, 189758, 189760, 189764, 189849 and 190243 on #7927)

Not built: decisions 6 to 10, #7927

## Context

The checker asks all day what a value may be at a place and a moment: of which kinds, whether `null` is among them,
whether it came from outside. Several parts each work out a share of the answer, from the definitions, the contracts,
the narrowing of a test, the copies. Each is right on its own cases and wrong on another's, and a repair of one leaves
the others wrong. A creator meets that as a right script that is refused, a warning caused by an unrelated line, or a
`null` that lands in an `integer` without a word. Here the test proves every number in the list whole. The first `say`
compiles, and the second is refused, since `i` "can have decimals" (#8602):

```tease
let labels = ["zero", "one", "two"]
let positions: number[] = [2]
let p = positions
if p is integer[] {
  say labels[p[0]]
  for i in p { say labels[i] }
}
```

## Decision

Decisions 1 to 5 and the sections after the decisions describe the table that stands unused on `main`. What of them
changes for the new type checker of decision 6 is the compiler coordinator's to propose (comment 190167 on #7927, point
1): it goes to the owner, old beside new, before the build starts, and until they have answered this text stands.

1. **One walk, one table.** The flow graph is walked forward once, with what every variable may hold carried along. The
   table keeps what each expression may give where it stands, and for each variable, parameter and result its written
   type, else all that it was ever offered, a store that does not fit included. One language form has one reading in it,
   and it takes that from the language's own tables.
2. **Two questions, two types.** "May hold here and now" and "may ever hold" are asked and answered apart, so that no
   reader can take one for the other. **Neither says that a kind surely comes**: a kind in the answer is one that the
   walk could not rule out. So an answer can end a warning, never a check (decision 7); an error needs, besides, the
   proof of ADR 0021 rule 1.10 that the run can really happen.
3. **"Not known" is an answer.** Where the walk does not follow a form, or reaches a limit, it says so. No reader may
   read it as "anything" or as "nothing": it asks elsewhere or keeps its warning. A test that the walk does not follow
   leaves the answer as wide as before, without a word.
4. **The walk decides nothing about what runs.** ADR 0021 rule 1.11 alone does. Code that cannot run by it gives nothing
   to the code that runs, but for the trace that the folder's README names. Code that may run counts for its places,
   also where no way arrives, as after a call that ends the session; what an expression there holds is not known. In the
   arm of a test that no value passes, the value tested is marked, and so is what is made of it, but for a text that
   shows it and an `and` or `or`; both end with the arm. Anything else that the arm stores goes on after it, as from any
   code that may run.
5. **The table belongs to one compile** and is made on the first question. No second whole analysis stands behind it.
   This does not close the room that decision 8 keeps open.
6. **One new type checker, built from zero, replaces the old one at once** (owner, 2026-12-28). It replaces the first
   decision 6, by which the old checker's readers moved to the table one family at a time (ruling 165743 on #7927).
   - **Who builds it:** the compiler coordinator's own builders, by the rules for production code, and only the
     coordinator lands it. The prototype showed that it can be done. None of its code or branches lands, and the new
     checker is no copy of it and no polished version of it.
   - **Where it starts:** from `main` without its type checker, with a new design.
   - **Where it stands meanwhile:** in a folder of its own on `main`. The old checker does all the work until the
     switch, so that today's Teases compile and can be tested all the while.
   - **Where it ends:** one last pull request switches the new checker on and deletes the old one and the unused table
     of moments. The two never share the work of a compile, and the old one does not stay for what the new one cannot
     do.
   - **What it is measured by:** the language's rules, never the old checker's answers
     ([The type checker](../review-and-audit/TYPE-CHECKER.md#what-blocks-a-type-checker-change)).
7. **The run keeps checking what the compiler has proved** (owner, 2026-12-25 and 2026-12-28). A proof takes the warning
   away, never the check. The check is always on, without a switch: in tests, for the autoplayer and for people who
   play. The compiler can be wrong; its fault is then caught when the script plays, and the autoplayer shows where the
   compiler and the run disagree. Should the check be felt on a slow phone, that goes to the owner, and making the check
   itself faster comes before a switch.

   **When such a check finds that the compiler was wrong, the Tease always stops** (owner, 2026-12-28; comment 190693 on
   #7927). The choice put to them was that it always stops, so that no wrong value gets into a save, or that it goes on.

   The compiler coordinator's reading (comments 190118 and 190218), not the owner's words: every store and every use of
   which the language asks a type has its check in the plan, proved or not; in a function called with several kinds, the
   check is exact for each kind of call; and a check looks at what is stored or read, not at a whole collection at each
   copy, which was 7 to 16 times slower on a trial.

   **The run checks more than types** (owner, 2026-12-28; comment 190793 on #7927):
   - **In every play, at once:** that code which the compiler says never runs does not run; that a function with more
     than one body runs the right one; and that a fault of our own engine is told as ours (#8962).
   - **First in the autoplayer,** then measured, and then the owner gets the figures: six more, which stand in
     [the autoplayer's plan](../planning/AUTOPLAYER.md#checks-while-it-plays).
   - **These checks are always on,** unless the owner is asked whether that may change. In the autoplayer some of them
     may have to be optional, where they make the plays so slow that parts of a script are no longer reached.

   Open with the owner: the words in which a player is told of such a stop (#8962), and how the autoplayer tells it.
8. **The editor checks the whole script when the creator pauses typing** (owner, 2026-12-28), and that check is made fast
   enough. The design leaves room for checking again only what changed, so that this can be added later without building
   the type checker again.
9. **The new type checker is built to be extended** (owner, 2026-12-28): more of the language is still to come, and not
   all that is accepted is built. The owner agreed that room for written shapes (#3930) and the faults known from the
   prototype go into the design from the start, where the compiler coordinator gains by it; the build plan (comment
   189939 on #7927) takes both up. Shapes themselves are not built with it. Enums are something the owner considers, and
   nothing of them is decided.

   **The owner does not want to build the type checker from zero once more for what comes later** (2026-12-28; comment
   190693 on #7927). Room is kept for what follows, and none of it is accepted as a feature by this:
   - **Libraries and mods.** They need not work yet on the day of the first beta.
   - **Functions passed to a function.** They may be useful for libraries, which is what they are meant for, and then
     have to work within a Tease too.
   - **A Tease over two devices** (#5462), which is not to be built right now.
   - **Something like classes** ([ADR 0036](0036-what-is-made-from-a-class-is-a-reference.md); room for it: comment
     190360 on #7927).
10. **What makes it fast is designed in from the start** (owner, 2026-12-28), not squeezed in afterwards: no generators
    where the depth is already bounded; no keys built as text, and no freezing per token, on the paths that run most;
    and one pass per structure, without a second walk or working an answer out again at each read. No speed figure is a
    bar, and a piece that departs from one of the three says why (compiler coordinator, comments 189764 and 189939).

## What it answers, and what it does not

It answers what a value may be here and now, over all ways and all calls, and what a place may ever hold. A number is as
wide as its place ever is, also before the store that widens it (V30 §12).

It does not answer:

- **which store or call** brought a kind, so it can word no message that names one;
- **what one call brings.** Today every call enters the one body, so a function's parameter holds what all its calls
  give (#2768; "Next", below). But each call and each entry into a file keeps its own variables: what one of them did to
  its own never narrows what another holds;
- **what type a place takes** (ADR 0021 rules 1.1 and 1.6): for a place without a written type a store always fits what
  the place may ever hold, as its own value is part of that;
- **whether a property is there at all**: an object that has it on one way only gives the property's kinds;
- **what a value must become later**: which uses still wait for a list's element type is asked backward, from the use;
- **what may run between two places** as a question of its own (#7439). It reads the table of stops
  (`flow-graph/stops.ts`), and the older askers should come to read that too;
- **what holds the first time a loop comes by a place.** The walk joins all rounds;
- **what code that cannot run would do.** It is checked by itself, against what the running code holds (#7492);
- **the values themselves.** It knows kinds, not that `i` is 2, but for a list's literal positions;
- **a property's own history through a call**: a call that writes one property of an object gives back the whole
  object, as wide as all its calls left it.

## What goes when a family of readers moves

**Replaced by decision 6** (owner, 2026-12-28): no family moves by itself. It stands here until the new design's text
takes its place.

| Family | Goes |
| --- | --- |
| The two askers of a read's type (#7214, #4784) | `source-type.ts`, `inferred-read.ts` and the facts kept for copies |
| Reads of written unions | `written-union-reads.ts` |
| Outside data that ends at a checked store | the promises, `checked-read.ts` and the gates of an add |
| Literal cells | `written-literal-lets.ts` |

These are the first four known; the readers after them are named in #7927 as they come. The order, and what must be
mended on the older side before each, stand there too. After the last, the watch that sets the table against real runs
stays, and the older answers and this table of families go.

## Cost while the older answers stand beside it

**Replaced by decision 6** (owner, 2026-12-28): no compile pays for both. The figures are those of the unused table's
walk.

Today nothing: no compile makes the table. When the first family moves, a compile pays for the walk beside the older
answers until the last has moved. Measured on 209 real packages, the walk alone beside today's whole compile:

| | The 149 with a plan | The 60 without a plan |
| --- | --- | --- |
| Share of the compile's time | 7.4%, median package 6.1% | 10.9%, median package 7.4% |
| Longest walk | 1.1 s | 2.5 s |
| Values not known | 1.5% | 4.1% |

The times come from busy machines and differ from run to run. In a few of the packages without a plan the walk takes up
to four times as long as the compile, which ends early there. The walk's own work is 9 steps per node of the flow graph,
19 at worst; for the largest package it is 0.9 million steps, beside the 16.1 million that its compile counts today. Of
149 packages with a plan, 125 supplied 41,165 comparisons with real runs. None contradicted the table.

Twice the script gives about twice the work, which a test holds on every form that the checker's own work is held to. It
grows faster for the few shapes that the walk's README names.

## Alternatives

- **Mending each part where it fails.** That is what was done since the first of them; the same cause came back in
  another part (the record is on #7611).
- **A question per place, answered backward on demand.** It repeats work where places share ways, and a loop or a block
  needs an answer for the whole ring at once. The older answers work so, and their caches are what made them hard to
  keep right.
- **One analysis per call.** It would answer #2768 too, at a cost that grows with the calls of calls.

## Next

The first reader needs "may hold here and now" for each kind of call, so that a helper called with two kinds gets an
error at the wrong call and not a warning for both. The table can grow it, by a key that also names the kind of call; a
prototype of the swarm did so for 15% more of the walk's work (ruling 165743 on #7927).
