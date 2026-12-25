# ADR 0033: One place knows what a value may be

**Status:** Accepted; the table is built (`src/type-inference/core/moments/`); its first reader asks it what another call
can bring (#8235)
**Decision source:** Owner decision of 2026-12-24, relayed by the owner's assistant (comment 176341 on #7927); before it
the compiler coordinator's of 2026-12-22 there (comment 153377, with 153383); the prototype and its review on #7611 and
#7927 (comment 153352)

Not built: the readers' move, #7927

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

1. **One walk, one table.** The flow graph is walked forward once, with what every variable may hold carried along. The
   table keeps what each expression may give where it stands, and for each variable, parameter and result its written
   type, else all that it was ever offered, a store that does not fit included. One language form has one reading in it,
   and it takes that from the language's own tables.
2. **Two questions, two types.** "May hold here and now" and "may ever hold" are asked and answered apart, so that no
   reader can take one for the other. **Neither says that a kind surely comes**: a kind in the answer is one that the
   walk could not rule out. So an answer can end a check; an error needs, besides, the proof of ADR 0021 rule 1.10 that
   the run can really happen.
3. **"Not known" is an answer.** Where the walk does not follow a form, or reaches a limit, it says so. No reader may
   read it as "anything" or as "nothing": it asks elsewhere or keeps its check. A test that the walk does not follow
   leaves the answer as wide as before, without a word.
4. **The walk decides nothing about what runs.** ADR 0021 rule 1.11 alone does. Code that cannot run by it gives nothing
   to the code that runs, but for the trace that the folder's README names. Code that may run counts for its places,
   also where no way arrives, as after a call that ends the session; what an expression there holds is not known. In the
   arm of a test that no value passes, the value tested is marked, and so is what is made of it, but for a text that
   shows it and an `and` or `or`; both end with the arm. Anything else that the arm stores goes on after it, as from any
   code that may run.
5. **The table belongs to one compile** and is made on the first question. No second whole analysis stands behind it. For
   what a function's own code may meet at any call that may come (ADR 0021 rule 1.11), the same walk is made a second
   time on the first question about it, with each function entered as any call may enter it.
6. **A reader moves with its old code deleted in the same change**, one family of readers per change, or several
   together where they cannot be told apart safely (ruling 165743 on #7927).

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

A compile pays for the walk beside the older answers until the last family has moved; since #8235 one that asks about a
test or an `otherwise` makes it, and makes it twice where the script has a function. Measured on 209 real packages, one
walk alone beside the whole compile without it:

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
