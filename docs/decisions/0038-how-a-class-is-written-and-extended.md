# ADR 0038: How a class is written and extended, and what its things remember

**Status:** Accepted; not built
**Decision source:** the owner's decisions of 30 December 2026, given to their assistant and written down in comments
**196779** on #7581, and **197020** and **197195** on #7927; decisions 5 and 6 (about 18:13Z and 18:28Z) from their own
messages. They chose between forms that their assistant put to them
with examples. Dutch in quotation marks is their own wording (speech to text); the English after it is this record's
rendering. *(Told)* marks what their assistant told them with a choice, and *(Record)* what this record adds.

Not built: #9459; no issue names decision 6 yet.

## Context

The owner wants classes, and soon ([ADR 0037](0037-functions-handed-on-and-kept.md), Context). What is made from a class
is a reference ([ADR 0036](0036-what-is-made-from-a-class-is-a-reference.md)). Their own case is a PID controller, written
once with its data and its functions, from which three are made. With an ordinary object that goes wrong today: a
function gets a copy, so the controller forgets its total each time.

The examples do not compile until this is built.

## Decision

### 1. A class is written as a function is

```text
class Pid(p: number, i: number, d: number) {
    let total = 0
    let last = 0
    function steer(error) {
        total += error
        let change = error - last
        last = error
        return p * error + i * total + d * change
    }
}

let speed = Pid(p: 2, i: 0.1, d: 0)
let depth = Pid(p: 1, i: 0, d: 0.5)
say "${speed.steer(5)}"
```

What you give stands on the first line, and what the thing keeps by itself stands with `let`. "En ik vind a het beste
eruitzien" ("And I find A the best looking").

*(Told)* Every name on the first line is a field. One with a start value, as `d: number = 0`, may be left out, and one
that is forgotten is told by the compiler before the play. What it costs: the data stand in two places.

### 2. Inside a class a field is written by its bare name, and a clash of names is an error

```text
class Toy(name: string) {
    let level = 0
    function raise(steps) { level += steps }
}
```

"Ik kies optie A die jij voorstelt. Ik vind dat eigenlijk een goed idee" ("I choose option A, which you propose. I
actually think that is a good idea").

*(Told)* With `let level = 1` in the file already, the class cannot have a `level`: the compiler says so, as it does for
a function today, and nothing goes wrong in silence. `self` stays, for the thing as a whole, as in `bag.add(self)`.

### 3. One class can extend another, from the start, and the word is `is`

```text
class Cage(name: string) is Toy(name) {
    let locked = false
    function lock { locked = true }
}

let cage = Cage("the small cage")
cage.raise(2)
cage.lock()
```

"laten we juist dat uitbreiden wel doen, dan is dat direct ook goed. Nu hoeven we dat later niet opnieuw te gaan bouwen.
Ik kies voor B" ("let us do that extending after all, then that is right at once too. Now we need not build it again
later. I choose B"). The sentence begins "met de juiste geschreven principe" ("with the right written principle"), which
speech to text has left unclear. Their assistant and its research had advised to begin without it.

*(Told)* `Cage` takes over all that `Toy` has and adds to it, and `(name)` hands the name on to `Toy`. It is of most use
for libraries and devices: a mod can build on the class of a library without copying it.

**The word:** "Ik kies voor het woord is" ("I choose the word is"). *(Told)* The line reads as a sentence, a cage is a
toy, and `cage is Toy` is `true` afterwards. The one word then does two things, to test and to extend; a line that begins
with `class` shows which. The owner asked whether other languages use the word so: Raku and Quorum do, most do not.

*(Told)* Things of different classes may stand in one list, each with its own function of the same name, as
`for toy in [Rope("the red rope"), Cage("the small cage")] { toy.use() }`. The compiler looks whether each of them has
`use`. The owner was told this beside the option without extending, as following from their choice that functions may
stand in a list (ADR 0037, decision 3).

### 4. A class that gives a function of its parent anew says which it means

```text
class Cage(name: string) is Toy(name) {
    also function raise(steps) { say "${name} is now at ${level}." }
}
class Glass(name: string) is Toy(name) {
    replace function raise(steps) {
        if level < 3 { Toy.raise(steps) }
    }
}
```

- **`also`:** the parent's function runs first, and then this one.
- **`replace`:** only this one runs. It can call the parent's, as `Toy.raise(steps)`.
- **Neither word:** an error that shows what can be chosen.

"Ik vind optie A prima" ("I find option A fine"). It answers the trouble they had been told of with decision 3: whoever
replaces a function and forgets to call the old one loses it without a word.

*(Told)* It is two words to learn. With `also`, this piece always runs, also where the parent's function stops halfway;
whoever does not want that uses `replace`. No language is known that does exactly this, and nobody has tried it with
beginners.

### 5. A thing remembers its fields with a `load` or `loadAndAutosave`, and the rest begins again

```text
class Exercise(name) {
    let sets = 0
    let total = load("total", default: 0)
    function finishSet {
        sets += 1
        total += 1
        save total as "total"
    }
}

let squats = Exercise("Squats")
let plank = Exercise("Plank")
squats.finishSet()
say "Set ${squats.sets} of today, ${squats.total} in all."
```

With one set each session, the third session says `Set 1 of today, 3 in all.` The idea is the owner's: the sets of one
workout begin at zero each time, while other data go along from session to session. They thought of `loadAndAutosave`
first, and then wanted an ordinary `load` and `save` to work too, for whoever wants to save at a moment of their own. Of
these four points together they said "Maar dit is wel logisch inderdaad, ja" ("But this is logical indeed, yes"):

1. A plain field, as `sets`, begins again each session.
2. A field with a `load`, as `total`, goes on from what was saved.
3. Each thing has a `total` of its own, although the class writes `"total"` once.
4. `let squats` is the same squats the next session, as `global squats` is. "global of [let] maakt alleen maar uit waar
   je hem kunt gebruiken" ("global or let only matters for where you can use it"), they had said before.

They had worked out the third point themselves: the creator writes the bare name in the class, and the compiler keeps
the things apart. Whoever does want things of one class to share something keeps it outside the class.

**It holds each time the line runs,** also after a `goto` back to it in one session: they saw no reason why that would
be different. *(Told)* A game made anew so has score 0 and the best score that was loaded.

- *(Told)* What remembers is the variable, with a lasting ID under it ([ADR 0040](0040-lasting-ids-under-names.md)), so
  a renamed `squats` keeps its total.
- *(Told)* A field whose `load` is forgotten begins again without a message. And a `load("level")` that is moved into a
  class reads something else there than outside it.
- *(Told)* Afterwards, as what follows from it: with `let game = Game(chosen)` after a choice of the player, two games
  would share one best score, for which the compiler should warn. Make each game in a variable of its own, and let
  `game` stand for the one that is played.
- A `load` in a class reads what belongs to its own thing, by their own reasoning, and what a class needs from elsewhere
  can better be handed to it. *(Told)* A `global` can be used in it too.
- *(Record)* It differs from a speaker: a `let speaker` makes somebody new each time it is reached ([ADR
  0032](0032-speakers-as-objects.md), decisions 2 and 7), so a guest's fields do not go on in the next session. They
  were told that a class works as a speaker does here; whether a speaker should follow was not asked.

### 6. A button of `askChoice` may give back a thing of a class

```text
let game = askChoice [
    { text: "Memory", value: memory },
    { text: "Dice", value: dice }
]
```

`memory` and `dice` are things of a class. Whoever presses Dice has `dice` in `game`, with its own score. *(Told)* It
takes away the `switch` that is needed otherwise, and a new game costs one line.

"Ik vind het een goed idee, maar ik wil de ask dingen consequent houden" ("I think it is a good idea, but I want to keep
the asks consistent"): the same goes for the other asks, where that is realistic. How it works at `askForm` and
`askChoices` is looked at as one whole with this ("Not decided").

## Not decided

- **What `save toys as "toys"` keeps** of a thing of a class, alone or in a list. Three ways were put to the owner on
  30 December; they answered with the idea of decision 5 and chose none of the three.
- **Which thing is which where one line makes several,** as in a loop, or where a thing has no variable of
  its own, as in `[Toy("Left"), Toy("Right")]`. *(Told)* It is being looked into.
- **How `askForm` and `askChoices` give back a thing of a class** (decision 6). It comes after the enums.
- **An extension that breaks because the library's class changed** in a new version. They were told of it with decision
  3, as a trouble that extending brings.
- *(Record)* Where a class's name is seen, whether one class can extend several, and what the block of a class may hold
  beside `let` and functions.

## Alternatives considered

The reasons are the assistant's, as told to the owner.

- **For the form (1):** one list with all fields below each other, `class Pid { p … total: 0 … }`. It does not show that
  `total` is not meant to be given, and after a colon stands a value there, where a shape has a type. A constructor of
  its own, as on Arduino, was advised against: every name is written three times.
- **For a field's name (2):** `self.level`. It shows at once whose field it is and names never clash, but the word stands
  in nearly every line, and whoever forgets it can change another `level` without a word.
- **For extending (3):** not at first, with the shared part as a field, `collar.device.stop()`; it could have come later
  without breaking a script. For the word: `extends`, known from Java and Godot, which says little to a beginner, and
  over which the owner stumbled; or a colon as in C++, which says nothing by itself.
- **For a function given anew (4):** one word, `override`, with a warning where the parent's function is not called. Who
  leaves it out on purpose gets that warning too.
