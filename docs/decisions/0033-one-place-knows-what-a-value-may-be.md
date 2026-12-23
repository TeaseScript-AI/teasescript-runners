# ADR 0033: One place knows what a value may be

**Status:** Proposed; the table is built (`src/type-inference/core/moments/`), and nothing in a compile asks it yet
**Decision source:** The compiler coordinator's decision of 2026-12-22 on #7927 (comment 153377, with 153383); the
prototype and its review on #7611 and #7927 (comment 153352)

Not built: the readers' move, #7927

## Context

The checker asks all day what a value may be at a place and a moment: of which kinds, whether `null` is among them,
whether it came from outside. Several parts each work out a share of the answer, from the definitions, the contracts,
the narrowing of a test, the copies. Each is right on its own cases and wrong on another's, and a repair of one leaves
the others wrong. A creator meets that as a right script that is refused, a warning caused by an unrelated line, or a
`null` that lands in an `integer` without a word:

```tease
let xs = [1, null]
function flip { xs.reverse() }
flip()
let k: integer = xs[0]
```

## Decision

1. **One walk, one table.** The flow graph is walked forward once, with what every variable holds carried along. The
   table keeps what each expression gave where it stands, and what each place ever took. One language form has one
   reading in it, and it takes that from the language's own tables.
2. **Two questions, two types.** "Holds now" and "may ever hold" are asked and answered apart, so that no reader can
   take one for the other.
3. **"Not known" is an answer.** Where the walk does not follow a form, or reaches a limit, it says so. No reader may
   read it as "anything" or as "nothing": it asks elsewhere or keeps its check.
4. **The walk decides nothing about what runs.** ADR 0021 rule 1.11 alone does. Code that cannot run by it is left out,
   so it changes no answer. All other code is walked: a test that no value passes still leaves its arm in the table,
   marked, and what it gives a variable ends with the arm.
5. **The table belongs to one compile** and is made on the first question. No second whole analysis stands behind it.
6. **A reader moves with its old code deleted in the same change**, one family of readers per change (#7927).

## What it answers, and what it does not

It answers what a value may be here and now, over all ways and all calls, and what a place may ever hold.

It does not answer:

- **which store or call** brought a kind, so it can word no message that names one;
- **what one call brings.** Every call enters the one body, so a function's parameter holds what all its calls give
  (#2768);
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

The order and what must be mended on the older side before each stand in #7927. After the last, the watch that sets the
table against real runs stays, and the older answers and this table of families go.

## Cost while the older answers stand beside it

Today nothing: no compile makes the table. When the first family moves, a compile pays for the walk beside the older
answers until the last has moved. Measured on the change's own head:

@@FIGURES@@

## Alternatives

- **Mending each part where it fails.** That is what was done since the first of them; the same cause came back in
  another part (the record is on #7611).
- **A question per place, answered backward on demand.** It repeats work where places share ways, and a loop or a block
  needs an answer for the whole ring at once. The older answers work so, and their caches are what made them hard to
  keep right.
- **One analysis per call.** It would answer #2768 too, at a cost that grows with the calls of calls. It cannot stand on
  this table, which no longer knows which values came together, but it can grow in it, by a key that also names the kind
  of call. It is not needed for one answer per place.
