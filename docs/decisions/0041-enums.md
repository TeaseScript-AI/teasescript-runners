# ADR 0041: Enums

**Status:** Accepted; not built
**Decision source:** the owner's decisions of 30 December 2026, given to their assistant: the word (about 17:15Z), an
entry as text (18:28Z), an update (18:44Z), and the form as a whole in seven points (18:54Z). Dutch in quotation marks
is their own wording (speech to text, which writes "inum" for enum); the English after it is this record's rendering.
*(Told)* marks what their assistant told them with the points, *(Assistant)* its reading of their words, and *(Record)*
what this record adds.

Not built: #7581 lists it; no issue builds it yet.

## Context

The owner wants a limited, known set: all exercises stand in it, and whoever adds one is done ("als je een exercise
toevoegt, dat je gewoon klaar bent"). It serves to make buttons of, to pick from at random, to go on to the next one,
and for a `switch` in which nothing can be wrong, since all that fits is known. Each player's own numbers, such as the
level of an exercise, can grow, but never by changing a thing that others share: "Ik ben in ieder geval tegen gedeeld
veranderen" ("I am against shared changes, in any case").

They came to this form after others that pressed an object and an enum into one, which did not feel right to them. Their
measure: "Hoe minder uitzonderingen en hoe minder unieke dingen, hoe mooier. […] Dat dingen gewoon logisch werken."
("The fewer exceptions and the fewer unique things, the better. That things simply work logically.")

The example does not compile until this is built:

```text
enum Exercise {
    squats { text: "Squats", level: 1 }
    plank { text: "Plank", level: 1 }
}

let mine = Exercise.toObject()
let exercise = askChoice Exercise.toList()
mine[exercise].level += 1
say "${exercise.text}: level ${mine[exercise].level}"
```

## Decision

Of the seven points below they said "ja die zeven punten kloppen" ("yes, those seven points are right").

1. **The enum is fixed, and the word is `enum`.** *(Told)* Each entry has a name that the creator thinks up and, where
   wanted, data, which are an object.

   `variant` and `variants` were compared as the word. "Dan houden we het gewoon [enum]" ("Then we simply keep it
   enum"): it is a common name that most programmers will know, and a fairly advanced feature that a beginner will
   probably not use very much. They still want to keep it as friendly to beginners as possible.
2. **`let exercise = Exercise.squats` says which entry it is, and `null` means that none is chosen yet.** *(Told)* Its
   data can be read, as `exercise.text`, and not changed. The type is then `Exercise?`. `null` is no part of the enum,
   as they had asked, so no button and no random pick gives it.

   *(Told)* What the form costs: `exercise.level` and `mine[exercise].level` look like the same number, which eight of
   fifteen test readers found illogical; a warning should come where the script changes that level in `mine`. And there
   are two variables to keep.
3. **`toObject()` and `toDict()` give data of your own for each entry, which you can change.** *(Told)* The object is
   `{ squats: { … }, plank: { … } }`; the dict has the entries themselves as keys, and one can be taken out of it. That
   the dict, the list and the set stand beside the object is their wish: when one works, the others have to work too.
4. **`toList()` and `toSet()` give the entries themselves.** *(Told)* Their data are there to read. There is no
   `entries` beside it: two ways to make one list seemed odd to them. *(Told)* `Exercise.toList().random()` picks one.
5. **`mine.squats` is always squats, and `mine[exercise]` is the one in the variable.** *(Told)* The brackets are new
   for an object and only for one made from an enum; a plain object keeps to the dot. They find it clear, with one
   remark: it is written just as with a dict, which may confuse who is new to the code, so a good editor has to show
   what `mine` is.
6. **`${exercise}` shows the name, `squats`,** also where the entry has a text of its own. "Ja, ik denk dat squats het
   beste is, want […] de naam is er namelijk altijd het enige ding wat echt verplicht is. En dat is altijd consequent."
   ("Yes, I think squats is best, since the name is always there, the only thing that is really required. And that is
   always consistent.") Whoever wants a nicer name, with a space for instance, adds a field for it. It has to be
   readable, so a dump of the whole makes little sense. They asked for the advice and chose in the same message; that a
   review advised to show the text they heard afterwards, and did not come back on it.
7. **What does something or makes something new has parentheses.** For the owner this stands apart from enums, as a
   general rule: [ADR 0042](0042-parentheses.md).

**As a type.** With their yes they asked whether an enum can be used in types too: "misschien moet ook misschien in de
shapen werken natuurlijk en in de andere unions" ("perhaps it should also work in shapes, of course, and in the other
unions"). *(Assistant)* So an enum goes wherever a type goes, in a `shape` and in a union too.

### After an update, what this player already has comes from the save, and the rest from the enum as it is now

Their example: the creator changes the level at which an exercise begins to 3.

- **A player who never played that exercise** begins at 3: "Die heeft die optie nog niet eerder gespeeld, dan zou hij
  ook gewoon bij level 3 moeten beginnen."
- **A player who is at level 2** stays there: "zijn huidige level is 2 en de code vraagt wat is je huidige level, dan
  pak je gewoon 2 op."

The reason: when the creator changes something and everybody updates, it is logical that whoever updated changes along.
Of the rule as it was first put to them, and the IDs it rests on, they had said "Ik vind het allemaal prima. Als het
werkt" ("I think it is all fine. If it works"); they then corrected it to what stands here.

*(Told)* So a corrected text reaches a player with an old save too, a new entry comes in with its start value, and an
entry that the script took out for this player stays out. *(Told)* It rests on the lasting IDs
([ADR 0040](0040-lasting-ids-under-names.md)): the save finds the entry by its ID.

*(Told)* What the script wrote counts as what the player has, also where it is the same as the start value: a "no" that
the player answered must not get lost.

*(Record)* So a `load` of such data does more than any other. With any other `load`, a stored value that fits is
returned as it is, and an entry missing under a dict stays missing (V30
[§25](../specifications/accepted-syntaxes-v30.md#25-persistent-storage-and-keys); [ADR 0021](0021-static-types.md), rule
6.5).

## Not decided

- **`.next` and `.previous`.** The owner wants to keep `.next` and would not give it up for another form; how it works
  is not settled. They first thought that it needs parentheses too, since it does something. *(Told)* It would only read
  which entry comes after, without changing anything, so it has none. What it gives at the last one: in October they
  leaned to `null`.
- *(Told)* Named to them as still open, or shown in passing: a warning for a `switch` that leaves an entry out; what
  stands on the buttons that an enum makes; how an enum is used in all files (`global enum`).
