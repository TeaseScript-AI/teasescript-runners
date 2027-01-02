# ADR 0041: Enums

**Status:** Accepted; built are the declaration, a read of an entry's data by its name, and `toObject()`
**Decision source:** the owner's decisions of 30 December 2026, given to their assistant: the word (about 17:15Z), an
entry as text (18:28Z), the form as a whole in seven points (18:54Z), an entry as a choice (19:43Z), and `.next`
(23:51Z). Dutch in quotation marks is their own wording (speech to text, which writes "inum" for enum and "0" for
`null`); the English after it is this record's rendering.
*(Told)* marks what their assistant told them with the points, *(Assistant)* its reading of their words, and *(Record)*
what this record adds.

Built: the declaration, with the errors on its names and its data; a read of an entry's data by its name, as
`Exercise.squats.level`; and `toObject()`. Not built: every other use of an enum (#9514).

## Context

The owner wants a limited, known set: all exercises stand in it, and whoever adds one is done ("als je een exercise
toevoegt, dat je gewoon klaar bent"). It serves to make buttons of, to pick from at random, to go on to the next one,
and for a `switch` in which nothing can be wrong, since all that fits is known. Each player's own numbers, such as the
level of an exercise, can grow, but never by changing a thing that others share: "Ik ben in ieder geval tegen gedeeld
veranderen" ("I am against shared changes, in any case").

They came to this form after others that pressed an object and an enum into one, which did not feel right to them. Their
measure: "Hoe minder uitzonderingen en hoe minder unieke dingen, hoe mooier. […] Dat dingen gewoon logisch werken."
("The fewer exceptions and the fewer unique things, the better. That things simply work logically.")

The example does not compile until the rest is built:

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

**`exercise.next` gives the entry that comes after, and `null` after the last one.** "Dit is toch al bekend wat hij dan
geeft, die laatste, dat is nog 0. Dat is toch al besproken. Met otherwise ga je weer terug. Kun je nooit ongemerkt
rondgaan." ("It is already known what it gives then, the last one, that is `null`. We have discussed that already. With
otherwise you go back again. You can never go round unnoticed.")

- *(Told)* So the script says what happens at the end: `exercise.next otherwise Exercise.squats` begins again,
  `exercise.next otherwise exercise` stays at the last, and `if exercise.next is null { … }` does something else.
  Whoever forgets it hears from the compiler that `null` can come.
- *(Told)* `.previous` does the same before the first entry.
- *(Told)* Neither has parentheses, since each only reads ([ADR 0042](0042-parentheses.md)).

**What is about one entry stands on the entry, what is about all of them on the list.** *(Told)* `next` and `previous`
stand on the entry, and all else goes through `toList()`. So the first and the last entry are `Exercise.toList().first`
and `.last`, and the length and `random()` stand there too. There is no `Exercise.first` and no `Exercise.last`: behind
`Exercise.` stand the names that the creator chooses, and `enum Place { first, second, third }` must stay possible.

- *(Told)* The price: no field of an enum's data may be called `next` or `previous`. The compiler says so and proposes
  another name, such as `nextRoom`. An ordinary object may have such a field.
- "In het geval dat jouw bevindingen positief zijn, mag het gewoon, vind ik het prima, dan ben ik akkoord." ("If your
  findings are positive, it may simply go ahead, I am fine with it, then I agree.", 31 December 2026, about 14:55Z.)
  Their next sentence: "Mocht jij zien dat dit soort termen wel problematisch zijn wanneer andere programmeertalen dit
  hadden, dan moeten we even opnieuw over nadenken, wat we dan wel willen." ("Should you see that such terms are a
  problem where other languages had them, then we have to think again about what we do want.") The findings are about
  reserved words in other languages. *(Assistant)* They are positive, but for one: it became hard in Kotlin when a word
  was added later, since existing code could clash with it. In Kotlin and Dart people meet such a word when it is very
  common or the names come from generated code, and then rename the field. None of the 74 enums that the prototypes
  wrote has a field `next` or `previous`.
- *(The compiler coordinator's)* What is added later follows the same rule: about one entry, it stands on the entry and
  takes its word from the fields of the data. About all of them, it goes through `toList()`, `toSet()` and the like, and
  takes no word from the names of the entries. *(Record)* By the owner's condition above, a word that is added later
  goes back to them.

Not built: `next` and `previous` on an entry, #9514.

**The data of an entry is worked out where the entry is used.** A mistake in it that the compiler did not catch stops
the play there. A story that never uses the entry plays to its end. "Ja, optie C is prima." ("Yes, option C is fine.",
31 December 2026, 13:10Z.) For testing with GOD alone, each enum's data may be worked out once beforehand, if that is
easy; where it costs more than it brings, it is left out (owner, 2026-12-31, 14:38Z). *(Told)* The other two readings
were a stop at the start of the session and one at the first use of the enum, whichever entry that is of. Under each,
the compiler tells a mistake that it sees while the creator writes. *(The compiler coordinator's, with the runtime and
Playroom coordinator's line)* The message stands at the mistake in the declaration and says where the entry was used.

**An entry can be a button,** and comes back as the entry, at `askChoice`, `askChoices` and `askForm` ([ADR
0018](0018-first-standard-library-poc-contract.md#askchoice)).

**An entry whose name in the script changes** is found again in a save by its lasting ID
([ADR 0040](0040-lasting-ids-under-names.md)).

**What a new version of a Tease does with the other data of a save,** such as a level that begins higher, the creator
writes by hand, with `lastVersion` ([ADR 0043](0043-the-version-of-a-tease-and-old-saves.md)).

## Not decided

- *(Told)* Named to them as still open, or shown in passing: a warning for a `switch` that leaves an entry out; what
  stands on the buttons that an enum makes; how an enum is used in all files (`global enum`).
