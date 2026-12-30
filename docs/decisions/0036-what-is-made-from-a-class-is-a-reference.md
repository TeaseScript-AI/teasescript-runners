# ADR 0036: What is made from a class is a reference, everything else stays a copy

**Status:** Accepted; not built. Classes will be built, and soon (owner, 2026-12-30); how they are written stands in
[ADR 0038](0038-how-a-class-is-written-and-extended.md)
**Decision source:** the owner's decision of 28 December 2026, given to their assistant and written down in comment
**190693** on #7927. Dutch in quotation marks is their own wording (speech to text); the English after it is this
record's rendering. *(Record)* marks what this record adds.

## Context

For later, the owner has something like classes in mind: "een soort van template één keer bouwt en dat je die meerdere
keren kunt hergebruiken" ("that you build a kind of template once and can reuse it several times"), with its data and
its functions in it. The new type checker (#7927) has to leave room for it
([ADR 0033](0033-one-place-knows-what-a-value-may-be.md), decision 9).

The choice put to them: a second name for a thing made from such a template stands for the same thing, or for a copy.

## Decision

**What is made from a class is a reference. Everything else stays a copy.** "Maar dan maken we het definitief. Een klas
is een reference en al het andere blijft een kopie." ("But then we make it final. A class is a reference and everything
else stays a copy.")

Everything else, as they named it: "lijsten, dicts en gewoon objecten blijven in het kopieën en onze gewone variabelen
ook" ("lists, dicts and plain objects stay copies, and our ordinary variables too").

*(Record)* So this script keeps saying 0. Had `toy` been made from a class, `mine` would be the same toy, and the script
would say 5:

```tease
let toy = { level: 0 }
let mine = toy
mine.level = 5
say "${toy.level}"
exit
```

**The word stays `class`.** When `shape` was chosen for a named shape (2026-12-29; #3930), the owner asked whether "class"
should become "structure", and left it, since everybody knows "class" quite well: "Laten we dat maar niet doen" ("Let us
not do that").

*(Record)* No accepted text changes. [ADR 0014](0014-core-runtime-value-semantics.md) goes on for all that is copied.
Speakers ([ADR 0032](0032-speakers-as-objects.md), decision 1) and handles, such as those of timers, media, cameras,
messages and buttons (V30 §12), are references already and stay so.

## Reasons for and against

These are the assistant's and the compiler coordinator's, not the owner's words.

- **For:** a thing with functions and a timer of its own is one particular thing, such as one button that opens again
  after two seconds. The timer's block has to change that button later. With copies, nobody could say which copy it
  changes once the button was taken out of a list.
- **For:** in a loop, or in a function that it is handed to, a change reaches the thing itself. With a copy that change
  is lost without a word, as it is with an object today.
- **For:** the type checker has to follow references anyway, because of speakers.
- **Against:** a creator has to learn that a thing made from a class is shared and an object in braces is not, though
  both look alike afterwards. Keeping a thing as it was, to compare later, needs a way to ask for a copy.
- **Against:** a test on a shared thing stops counting as soon as other code may have changed that thing through another
  name. The creator then gets a warning and a check in the run where a copy would have given certainty.

## Not decided

- What a `save` of the thing itself keeps. For a speaker it keeps who it is and not what its fields hold (ADR 0032,
  decision 7). That a field with a `load` goes on in the next session is decided
  ([ADR 0038](0038-how-a-class-is-written-and-extended.md), decision 5).
- A list, dict or object as a reference, under a name of its own: only a possibility, if creators ask for it.
