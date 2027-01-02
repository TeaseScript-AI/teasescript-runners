# ADR 0037: Functions handed on and kept: named pieces, a function as a value, `join` and `sort`

**Status:** Accepted; built is only `sort` with a field (decision 5), and decision 3 holds on a condition
**Decision source:** the owner's decisions of 30 December 2026, given to their assistant and written down in comments
**196779** on #7581, **196969** and **197195** on #7927, and **198876** on #9459 (decision 6). They chose between forms
that their assistant put to them with examples. Dutch in quotation marks is their own wording (speech to text); the
English after it is this record's rendering. *(Told)* marks what their assistant told them with a choice, *(Assistant)*
its reading of their words, and *(Record)* what this record adds.

Built: `sort(by: "level", descending: true)` ([V30 §16](../specifications/accepted-syntaxes-v30.md#16-lists)). Not built:
all else here, which #7581 lists; named pieces are #9456, the `key` piece and `join` with a
piece #9458, a function as a value #9457, and decision 6 #9459.

## Context

The owner wants functions passed on, and soon: "ik wil ze niet ooit, ik wil ze binnenkort implementeren" ("I do not want
them some day, I want to implement them soon"). Three uses put to them sounded useful to them: a scene for "done" and
one for "failed", a library that calls the creator's code later, and a rule of one's own for sorting or filtering. They
added code for each item in a `join`, so that a list can be made up with Markdown that depends on the item, and can
count up or down. They expect the most of it from libraries, and from a creator who builds "een soort librarietje" ("a
kind of little library") for themselves.

The examples of what is not built do not compile.

## Decision

### 1. A piece of story is handed over as a named piece in braces

```text
let clothes = ["shoes", "shirt"]
function playRound(mine, hers, won(), lost()) {
    if mine > hers { won() } else { lost() }
    say "Cards away."
}

playRound(18, 20) {
    won { say "Good pet." }
    lost {
        say "Off with the ${clothes.first}."
        clothes.removeFirst()
    }
}
```

The function names its pieces in its first line, and the call fills them in. "Ja, ik denk dat optie A prima is" ("Yes, I
think option A is fine"), and "Ik denk dat het vriendelijker is dan de optie B is in ieder geval" ("I think it is
friendlier than option B, in any case").

- **What they want with it:** syntax highlighting that makes clear what belongs together.
- **They asked whether it gives the same freedom as handing over functions by name,** and whether `won` and `lost` can be
  used again elsewhere. *(Told)* Yes to the first. `won` and `lost` are no functions but open places in `playRound`, and
  what fills them belongs to that one call. A scene that is used more often is a function of its own, which the piece
  calls: `won { praise() }`. If that answer changes their choice, it comes back; they went on to the next subject.
- *(Told)* A piece can use the variables of the place where it is written, also inside a function. A piece that is left
  out is told by the compiler. `won: praise` in the call is an error that shows the braces.

### 2. A library may go on watching after its call, and then run your piece

```text
weather.watch(above: 25, persist: true) {
    crossed(degrees) { say "It is ${degrees} outside. Take that jumper off." }
}
```

(The names are invented.) The owner thinks of an interrupt on Arduino, "in de brede zin dat een library jouw code kan
draaien" ("in the broad sense that a library can run your code"), not of a timer alone. The story goes on after the
call, and the creator does not have to poll: "Ik zou niet weten als dat niet als een interrupt is, wanneer moet die dan
wel gaan lopen, die code?" ("If it is not like an interrupt, I would not know when that code should run then").

*(Told)* One difference from Arduino: the piece runs only where the story waits, as at a `say`, a question or a `wait`,
never between two other lines, by what they had decided for every block, and, as they agreed on 2026-12-28, where a line
starts such a block itself and at the end of a `noInterrupts` block ([ADR
0016](0016-resumable-pending-action-runtime-contract.md#where-other-code-runs)). *(Told)* The watch goes on in a next
file too.

### 3. A function with a name is an ordinary value, everywhere, also in a `save`

```text
function reward { say "Good. You may sit." }
function punishment { say "To the corner." }

let fate = [reward, punishment].random()
fate()
save fate as "tomorrow"
```

`reward` is the function itself, and `reward()` runs it. It goes into a variable, a list, a set, a dict and an object.
The owner had given the rule themselves: "alles wat in een set past, dan past de functie ook in. Dan zou ik hem gewoon in
het algemeen breed doortrekken dan" ("whatever fits in a set, a function fits in too; then I would simply carry it
through broadly, in general"). And of the options: "Overal ook in een save" ("Everywhere, in a save too").

**The condition:** "ik kies hier zo A. Onder [voorbehoud]" ("I choose A here; with a reservation"). They were told that
nobody had played this yet, that the prototype swarm was testing it, and that it comes back to them if the type checker
turns out not to carry it reliably. So this decision holds as long as that trial shows that the type checker does. On
2026-12-30 they heard that the trial failed there: no warning on an old save, and a good script refused. The condition
is not met, and it comes back to them if the next trial fails too.

**A save holds a reference to the function, never its code.** They reasoned so themselves: an updated script then runs
its updated function from an old save too. *(Told)* Today that would be the function's name and its file, as it is for
a file. It becomes a lasting ID, with the name as an alias ([ADR 0040](0040-lasting-ids-under-names.md)), so that a
renamed function is found again.

**A function that uses a variable of its own file cannot go into a `save`** until that variable is a global: "dan moet je
gewoon de boel in een global stoppen. […] Dus die zijn er altijd" ("then you simply have to put the lot in a global; so
those are always there"). *(Told)* The compiler says so at the `save`. A global begins at its start value again the next
time, unless it is loaded.

- *(Told)* What is written in braces at a call stays with that call, and is not a value. A kept function can be run in
  it: `won { fate() }`.
- *(Told)* A function with an ordinary parameter can be handed a function, as in `later(praise)`, since a function fits
  everywhere. That does not bring back handing over a scene by name (decision 1).
- *(Told)* `[reward(), punishment()]` runs both at once, the best-known mistake with this. It gets a warning; today it
  gets none.

### 4. `join` takes a piece that says what each item looks like

```text
say toys.join("\n") {
    line(toy, position) {
        if toy.level > 2 { return "No. ${toys.length - position} **${toy.name}**" }
        return "No. ${toys.length - position} ${toy.name}"
    }
}
```

"Ja, ik kies optie A hier" ("Yes, I choose option A here"). `join` goes through the list, and `line` gives the text for
one item. In the example `position` begins at 0. It is the same form as `won { … }`.

*(Told)* One can forget the `return`, which the compiler can say. A loop inside the message itself can come beside it
later, and so can filtering and searching with a piece. The research that this came from also lets the piece leave out
`position`; the owner was not told so.

### 5. `sort` takes a field with `by:`, and a piece for what is worked out

```text
toys.sort(by: "level", descending: true)

toys.sort() {
    key(toy) { return toy.level + toy.cost }
}
```

"Dus ik denk dat C het beste is om gewoon beide te doen. Voor alle simpele gevallen kun je gewoon by gebruiken. En wil
je iets complex, dan kan dat" ("So I think C is best, to simply do both. For all simple cases you can simply use `by`.
And if you want something complex, you can").

*(Told)* Without `descending: true` the lowest comes first. `by:` is the word that `max(toys, by: "level")` has already
(V30 §13). A misspelled field, as `"levle"`, is a message of the compiler that names the fields there are.

### 6. `left.raise`, the function of one toy without parentheses, is a value that remembers its toy

```text
let actions = [left.raise, right.raise]
let action = actions.random()
action(1)
```

`left` and `right` are made from a class with a function `raise(steps)` ([ADR
0038](0038-how-a-class-is-written-and-extended.md)). `action(1)` raises the one that was drawn. "Dat lijkt me dat A de
juiste keuze is" ("It seems to me that A is the right choice"), they said after following the script line by line. That
`action(1)` does not show which toy it is, is fine with them: "Maar dat weet je ook niet, want hij is random gekozen"
("But you do not know that either, since it was picked at random").

*(Told)* The other option was an error, with a function of your own around each toy's. That is less to build, and could
have become this one later without breaking a script.

## Not decided

- **What a save keeps of `left.raise`** (decision 6).
- *(Record)* What `end`, a `goto` and `return` do in a piece; `descending:` beside a `key` piece; how a type names a
  function; and what a call does with a kept function that takes other arguments. The research pages beside the plan
  hold proposals for some of these, none put to the owner.

## Alternatives considered

The reasons are the assistant's, as told to the owner.

- **For a piece of story (1):** functions by their name, `playRound(18, 20, won: praise, lost: strip)`, as on Arduino. It
  is short, but the scene is read in another place than where it happens, and `praise()` instead of `praise` is a known
  beginner's mistake. Or both forms: two ways to do one thing.
- **For a function as a value (3):** everywhere but in a `save`, an exception to the owner's rule; or not kept at all,
  with a file for each scene, or a `switch`.
- **For a list (4):** a loop inside the message, in which other rules hold than elsewhere in a text; or the loop that
  works today, the roundabout way. No comparison was found of which form people like best.
- **For sorting (5):** `by:` alone, which cannot sort by a sum; or the piece alone, much more code for one field. A
  function that compares two items, as JavaScript has, was advised against: a small mistake in it gives a wrong order
  without a word.
