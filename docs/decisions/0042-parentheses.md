# ADR 0042: What does something or makes something new has parentheses

**Status:** Accepted; not built where it changes a form
**Decision source:** the owner's decisions of 30 December 2026, given to their assistant: `toys.random()` (about 14:58Z;
also in #9486), and the general rule (their own proposal of about 16:50Z, their yes of 18:54Z). Dutch in quotation marks
is their own wording (speech to text); the English after it is this record's rendering. *(Told)* marks what their
assistant told them, and *(Record)* what this record adds.

Not built: #9486 (`toys.random()`).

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

### 2. A draw is written `toys.random()`

"Doe maar met haakjes, toys.random()" ("Just do it with parentheses, toys.random()"). It replaces `toys.random` for a
list, *(Assistant)* and for a set, also where an older text still writes it. *(Told)* `toys.random` draws again each
time it is read, while a function without parentheses does nothing yet ([ADR
0037](0037-functions-handed-on-and-kept.md), decisions 3 and 6). *(Told)* What it costs: 63 of the 209 converted Teases
change, which a program can do.

## Not decided

- *(Record)* A dict's `keys` and `values`, which give a new list and have no parentheses (V30
  [§40](../specifications/accepted-syntaxes-v30.md#40-dictionaries)). They may not fit the rule. The owner was told that
  nearly all names after a dot fit it already and that `.random` was the exception; these two were not named to them.
- *(Record)* What the old form `toys.random` gives once it is replaced. Their assistant advises an error that names the
  new one.
