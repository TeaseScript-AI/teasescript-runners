# ADR 0042: What does something or makes something new has parentheses

**Status:** Accepted; built
**Decision source:** the owner's decisions of 30 December 2026, given to their assistant: `toys.random()` (about 14:58Z;
also in #9486), the general rule (their own proposal of about 16:50Z, their yes of 18:54Z), and a dict's `keys` and
`values` (20:47Z and 22:23Z; comment 200369 on #9534); and given to the compiler coordinator, that the old form goes at
once (20:25Z to 20:28Z; comment 200167 on #9486). Dutch in quotation marks is their own wording (speech to text); the
English after it is this record's rendering. *(Told)* marks what their assistant told them, and *(Record)* what this
record adds.

Built: `toys.random()`, and an error that names it for the old form `toys.random` (#9486).

## Decision

### 1. The rule, for the whole language

**After a dot, what does something or makes something new has `()`. What a thing has, does not.**

The owner proposed it at an enum's `next`: "Moeten we niet op veel meer eigenlijk […] alles wat iets actie onderneemt en
dus iets verandert, haakje open, haakje sluiten erbij doen als een functie." ("Should we not, for much more, give
everything that takes an action and so changes something an opening and a closing parenthesis, like a function.")
Otherwise "blijft dit probleem terugkomen" ("this problem keeps coming back"), and it is easy to remember. When it came
back to them as the last of the points on enums, they said it stands apart from enums, "gewoon een algemene regel"
("simply a general rule").

*(Told)* What a thing has can be read, and what is yours can be changed with `=`, as in `mine.squats.level += 1`. So
`.first` and `.length` have none, and `.add()`, `.remove()` and `.pause()` do. An earlier wording, that without
parentheses you only read, was taken back, since that line changes something. The rule is for names after a dot;
commands that stand in front, such as `say` and `askText`, stay as they are.

**A dict's `points.keys` and `points.values` have none:** "Ja, laten wij het zonder haakjes blijven doen, dat is goed."
("Yes, let us keep doing it without parentheses, that is good.") *(Told)* They are what a dict has, as `points.length`
is. That a new list is made under the hood, a creator need not know. So after `let names = points.keys`,
`names.add("Mia")` does not reach `points`, which they find logical: "het is geen reference, het is een kopie" ("it is
not a reference, it is a copy").

### 2. A draw is written `toys.random()`

"Doe maar met haakjes, toys.random()" ("Just do it with parentheses, toys.random()"). It replaces `toys.random` for a
list, *(Assistant)* and for a set, also where an older text still writes it. *(Told)* `toys.random` draws again each
time it is read, while a function without parentheses does nothing yet ([ADR
0037](0037-functions-handed-on-and-kept.md), decisions 3 and 6). *(Told)* What it costs: 63 of the 209 converted Teases
change, which a program can do.

**`toys.random` goes in the same change that brings `toys.random()`;** the two never stand side by side: "we hebben toch
random aangepast dat het met haakjes is, er is niet beide" ("we did change random so that it has parentheses, there are
not both"). There are no users, so it does not matter that converted scripts do not compile for a few hours, until the
importer has followed; keeping both for a while is only double work. *(Record)* The compiler coordinator makes the old
form an error that names the new one. The forms that #1111 replaces, such as `askBoolean`, go in the same way (comment
200177 there), but without an error of their own ([V30
§20](../specifications/accepted-syntaxes-v30.md#askchoice-questions-askchoices-and-greyed-out-buttons)).
