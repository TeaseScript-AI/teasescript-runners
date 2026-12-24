# ADR 0035: They and them for a speaker

**Status:** Accepted
**Decision source:** the owner's decision of 24 December 2026, relayed by his assistant and recorded in comment
**176353** on #8739, which gives it in English and not as a quotation. *(Assistant)* marks the assistant's proposal, to
which the owner did not object.

## Decision

**They/them is a third set of words for a speaker.** `gender: "nonbinary"` fills four terms:

| Term | Word |
| --- | --- |
| `heShe` | "they" |
| `himHer` | "them" |
| `hisHer` | "their" |
| `himselfHerself` | "themself" |

A creator sets one gender:

```tease
global speaker vera {
    firstName: "Vera"
    gender: "nonbinary"
}
say "${vera.heShe} waited in ${vera.hisHer} room."
```

**No extra word such as `isAre`.** The creators' reference says, with an example, that "they" takes "are", also for one
person: `"${vera.heShe} is waiting"` goes wrong, `"${vera.heShe} waited"` and `"${vera.hisHer} room"` go right.

**The words without a usual third form stay the creator's to set** *(Assistant)*: `manWoman`, `boyGirl`, `maleFemale`
and the body and action words. A read of one that is not set fails, as for any gender that gives the term no word.

The other rules of [V30 §37](../specifications/accepted-syntaxes-v30.md#gender-defaults-and-overrides) hold for the third
set as for the other two, for a speaker, the player and the player profile (#8739's scope).

## Not decided

Which genders a player can choose in the Playroom's profile.
