# ADR 0044: The rules of the type checker

**Status:** Accepted; being built. The owner's yes of 2 January 2027 is for piece 0, which may land when its review
approves it; the switch to the new type checker needs their own yes (#7927)

**Decision source:** the owner's decisions of 1 January 2027, given to their assistant and recorded on #7927: the rules
with how wide each goes (comment **208655**), and decisions 95 to 104 with the owner's words (comment **208656**). The
words under rules 1, 2 and 5 are of the same talk and stand in their assistant's notes. Dutch in quotation marks is
their own wording (speech to text); the English after it is this record's rendering.

**(R)** marks their assistant's reading of how wide a rule goes, told to the owner and not their own words; *(Told)*
what their assistant told them with a question; *(Record)* what this record adds.

Not built: all rules, #7927

## Context

The accepted rules asked of a line "does it go well there?", with "perhaps" a warning
([ADR 0021](0021-static-types.md) rule 1.10). An answer of the player fell under "perhaps", and a wrong kind on a line
that never runs was a warning. The owner means something else by right code: "Mijn definitie van goede kloppende code is
dat het niet uit moet maken wat de creator of wat de player invult. De player moet op alle knoppen kunnen drukken en dan
moet het gewoon goed gaan." ("My definition of good, right code is that it must not matter what the creator or the
player fills in. The player must be able to press every button, and then it must simply go well.") They want a type
checker that is logical to a creator and does not get in the way: "Geen onnodige zinloze errors" ("No needless,
pointless errors").

They called the first seven points of their assistant's draft the starting points they have in mind, and asked whether
these are logical and can be built. They asked for the rules themselves, each with how wide it is meant.

**This record goes before an older text that says otherwise, marked or not**, within what its rules say. Where the older
sentence is a decision of the owner, or two rules here meet, the owner is asked; what an agent fills in meanwhile is
told to them at once and never written down as theirs (owner, 2027-01-02). It goes before the texts of ADR 0021, ADR
0033, V30, the [type inference's accepted record](../specifications/type-inference-accepted-record/README.md) and any
other accepted text. V30 says the rules themselves since 2 January 2027 (owner: "Zorg ervoor dat V30 up-to-date is"), in
[§13](../specifications/accepted-syntaxes-v30.md#the-rules-of-the-type-checker), without the older text beside them; in
the other texts a line at a sentence names this record, and one found later is set right with the change that meets it.
Today's compiler does not do all that they say until #7927 builds them. What no rule here speaks of stays as it is.

## Decision

1. **One place has one type, from its first line on.** The first value in the text decides it, or the type that is
   written. Dead code decides nothing (rule 5). Another kind is an error, and more kinds need a written union.

   Every type: text, numbers, booleans, dates, times, durations, lists, sets, dicts, objects, speakers. Every place: a
   variable, a field of an object, a value in a dict (R). Whether it also holds for what a function gives back is asked
   of the owner (V30 §13). A `global` that two files fill with different kinds is an error that names both places
   *(Told)*.

   Said again on 2 January 2027, after a ruling in the night had let rule 3 go before this rule: "Het maakt niet uit
   welke van deze twee draait. Dit is gewoon een error, want je kunt gewoon niet. tekst en een getal in dezelfde
   variabelen zetten zonder een union te schrijven." ("It does not matter which of these two runs. This is simply an
   error, because you simply cannot put a text and a number into the same variable without writing a union.")

   "moet je niet meerdere soorten types in dezelfde variabele kunnen stoppen als de variabele geen union is. Ook al
   loopt die regel toevallig nooit." ("you must not be able to put several kinds of types into the same variable if the
   variable is no union. Even if that line happens never to run.") It says that a wrong kind on a line that happens
   never to run is an error at that line. They went on: "Dat breekt misschien wel weer de regel van dode code, maar ik
   heb geen idee. Want we zeiden dat dode code geen effect mocht hebben. Ik weet het even niet meer." ("That may break
   the rule of dead code again, but I have no idea. For we said that dead code was to have no effect. I do not remember
   just now.") On 2026-12-20 and 2026-12-29 they chose that code that cannot run makes no error of code that runs. On 2
   January 2027 they said: "Dode code zorgt er niet voor dat goede code een error krijgt. Toch? Of zie ik dat verkeerd?"
   ("Dead code does not make good code get an error. Right? Or do I see that wrong?") Asked with the script of `prize`
   under rule 5, they said the same day, 13:09Z, that dead code has no effect on living code and gets a warning. So
   "happens never to run" is an error, and "certainly never runs" a warning.

   - **1a. Where the script stores `null` later, the type is `T?` from the first line on,** by itself: after `let toy =
     "rope"`, `toy = null` makes `toy` a `string?` from its `let`. With a written type such as `string` it is an error.
     A later use without a test is an error too (shown at 20:54Z). Every type, "Voor alle types" ("For all types"), and
     every place of rule 1 (R).

     "Ja, oké, dat vind ik op zich wel prima" ("Yes, okay, I am fine with that"), with two things: the error names the
     line that made it empty, and the editor shows the one type with what stands in it at that line.
   - **1b. Where the script stores a number with decimals later, a whole number is a `number` from the first line on,**
     by itself. With a written `integer` it is an error. Whole numbers only (owner, 2026-10-27).

   The type is read once from the whole text and never changes further on (owner, 2027-01-01, 21:26Z and 21:31Z).
2. **Every choice that the player can make counts.** If one of them goes wrong, it is an error. A test before it mends
   it.

   Every ask, button and form, and chance too (R). It is about the kind and about `null`; for a value that is not there,
   rule 11 (R). Where a whole number is needed, the value of a `number` counts, and where the compiler cannot tell, it
   is a warning (owner, 2026-12-29).

   "Op iedere volgorde die het script toelaat, moet het gewoon goed zijn." ("In every order that the script allows, it
   must simply be right.") *(Record)*:

   ```text
   let winner = null
   if askChoice("Did Ann win?") { winner = "Ann" }
   say winner.length                // error: with No there is no winner
   ```
3. **What goes well at every choice gets no message.** The checker follows variables that belong together. Only where it
   cannot tell, it warns and checks in play. It is about what a place holds at a line: whether it is `null`, and which
   side of a written union (R). It never makes two kinds in one place right: that is an error whichever of the two lines
   runs (owner, 2027-01-02). Within that it holds everywhere but for rule 8, and also behind a function that always ends
   the Tease (R). A test on `null` that was not needed gets no message either (R), against ADR 0021 rule 4.5 and V30
   §13, which warn of a test that is always true or always false; of other such tests it does not speak.

   Shown to them, with `winner.length` right in both:

   ```text
   let won = askChoice("Did Ann win?")
   let winner = null
   if won { winner = "Ann" }
   say "On we go."
   if won { say winner.length }
   ```

   ```text
   let winner = null
   let done = false
   if askChoice("Did Ann win?") {
       winner = "Ann"
       done = true
   }
   say "On we go."
   if done { say winner.length }
   ```

   "Ik wil dat de typechecker B en C kan volgen. […] Dus niet waarschuwen, maar gewoon. Geen error, helemaal niks. Niet
   op reageren, want de code is goed daar." ("I want the type checker to be able to follow B and C. So no warning,
   simply no error, nothing at all. Do not react to it, because the code is right there.") B and C are these two. For
   these two scripts there is no message, without a condition. Further the checker follows as far as it can, and where
   it cannot, it warns (told to the owner, 2027-01-01).
4. **A value from outside is unknown, unless a `default:` with a value or a written type says what it is.** Unknown: a
   warning and a check in play. Saves, JSON, the website, a library. ADR 0021 rules 1.7 and 6.2 have the details. (A
   library: R.) On 2026-12-07 the owner chose a warning and a check for `global level: integer = hostLevel`; whether
   this rule takes that warning away is asked of them (V30 §13).
5. **A wrong kind is an error also where the line happens never to run. In dead code it is a warning, and dead code
   changes nothing in the code that runs.** "Want ik vind niet dat if [false] prijs is ring effect moet hebben op de
   levende code, wel moet je waarschuwing krijgen dat prijs een conflict heeft." ("For I do not think that `if false {
   prize = "ring" }` should have an effect on the living code; you should get a warning that `prize` has a conflict.", 2
   January 2027, on `let prize = null`, that line, and `prize = 3`.) A function that is called counts as live, "Maar het
   aanroepen hoeft niet per se daadwerkelijk te gebeuren." ("But the call need not really happen."); one that nothing
   calls is dead. A call in dead code does not count: a function that only dead code calls is dead as well, and so is
   what that function calls, unless living code calls it too ("Ja, dan doen we 1, dat is prima." ("Yes, then we do 1,
   that is fine."), 2 January 2027, 13:24Z).

   All kinds. What is dead, in their words: "if is false, Of via een variabele die gewoon altijd vals is of een
   statement die altijd onwaar is, omdat we dat weten. Niet omdat het toevallig afhangt van wat de player invult." ("`if
   false`, or through a variable that is simply always false, or a condition that is always untrue, because we know
   that. Not because it happens to depend on what the player fills in.", 1 January 2027, 19:05Z.) ADR 0021 rule 1.11 has
   the list: code that certainly never runs, such as the block of `if false`; a function that nothing calls; a file that
   nothing goes to, and the block of a button or timer that nothing shows or starts (R, from their decision of
   2026-12-20 that an unfinished side-track does not stop the script from compiling).

   On this rule, put to them with only the function that nothing calls: "Ik denk dat dat wel klopt, ja. Dat lijkt me een
   goede basis, denk ik." ("I think that is right, yes. That seems a good base to me, I think.")
6. **A function needs no types; each call is checked by itself.** A call skips what stands behind a test on the kind,
   such as `if what is string`. A flag does not count as such a test: what a call would store only behind a flag is an
   error, unless the kind is tested. That a flag is no test for a use either, and for `null`, is not said. Every
   function and parameter (R).

   Shown to them:

   ```text
   let last = "nothing"
   function reward(what, remember) {
       if remember { last = what }        // error for the 10; `if remember and what is string` mends it
       say "You get ${what}."
   }
   reward("a kiss", true)
   reward(10, false)
   ```

   "Als dat voldoende is, vind ik dit prima." ("If that is enough, I am fine with this."), of the added test. It
   replaces "right code" in their answer of 29 December on `give(5, false)` (ADR 0021 rule 1.11).
7. **A list holds one kind, unless a union is written.** Lists, sets, and the values of a dict (R).
8. **An interrupt counts from the line that starts it until it is gone; when it runs does not matter.** What it can
   change has to be tested from that line on, and a test holds until the script waits again. The block counts as a
   whole.

   Permanent buttons, timers, sound and video, and a piece of story that a library runs later: "Een callback van een
   library is toch een interrupt in mijn ogen" ("A callback of a library is an interrupt in my eyes, after all"). A
   piece that the library runs during the call itself is a part of that call (R). Not only `null`: another side of a
   union too (R).

   It also counts for what the block only reads: a variable that is filled only below the line that shows the button or
   starts the timer counts as empty in the block.

   ```text
   let toy = "rope"
   showPermanentButton "Drop" { toy = null }
   say toy.length                   // error, also before the script has waited
   ```

   ```text
   let name = null
   showPermanentButton "Greet" {
       say "You are " + name        // error: name is filled only below the button
   }
   name = "Ann"
   ```

   They were asked whether it is good that the checker does not look at the time, "ook als dat soms een error geeft op
   code die altijd goed gaat" ("also if that sometimes gives an error on code that always goes well"): "Ja, ik vind dat
   goed" ("Yes, I think that is good"). So this is a knowing exception to rule 3, about time only. Variables that belong
   together are followed through a block as well: a button that empties `toy` and sets `hasToy` to false makes `if
   hasToy` a test of `toy`. What is filled above the line that starts the block is filled in it. Both scripts were shown
   to them with no message, and they agreed (2027-01-01, 20:41Z). Their reasons: a beginner cannot follow why the same
   use is right above the `wait` and wrong below it, and a change of a `wait` must not bring an error at another line.
   On the second script: "Ik ben het eens met 1. Error op regel drie." ("I agree with 1. Error on line three.")
9. **Showing a variable that may be empty is a warning, never an error;** the player reads "null". Every type, in `${…}`
   and in `say`. Joining with `+` stops the play, so there it is rule 2. The tip is `${toy otherwise "nothing"}`.

   "ik denk dat de waarschuwing in principe het beste is. […] Maar geen error in ieder geval." ("I think that the
   warning is the best in principle. But no error, in any case.")
10. **A copy starts with what is in its source at that line. Empty: no kind yet. Only a type that the creator wrote goes
    along.** Lists, sets, dicts, and a variable that is still `null`; every written type, not only a union.

    | After | `mine.add(1)` |
    | --- | --- |
    | `let bag = []`, `let mine = bag`, and text into `bag` below it | right |
    | `let bag = ["apple"]`, `let mine = bag` | an error |
    | `let bag: list[string] = []`, `let mine = bag` | an error |

    "Dus je kopieert het type alleen als het geschreven is, niet als het automatisch afgeleid is." ("So you copy the
    type only when it is written, not when it was worked out by itself.")
11. **The type is right but the value is not there: an error where the compiler can show a choice at which the play
    stops,** and the message names that choice. Where one is shown, it is an error on normal and on strict alike.
    Nothing to show: no message, and the play checks.

    A place in a list, `.first`, `.last`, `.random()`, a key of a dict, a division by zero. Answers of the player and
    chance; the answers that an ask can give are known. A value from a save gives a warning on normal *(Told)*, and by
    rule 12 an error on strict. A place that is surely not there, as `[1][1]`, stays the error that it is.

    With `scores` holding Ann and Bo, and `scores[who]`:

    | `who` comes from | |
    | --- | --- |
    | `askChoice` with just those two | right |
    | the same with Kees as a third button | an error: "iemand kan op [Kees] drukken en dan crasht hij alsnog" ("somebody can press Kees, and then it crashes after all") |
    | `askText` | an error |
    | any answer, behind a test that the key is there, `scores.contains(who)` | right |
12. **Strict makes an error of every warning that says "the compiler cannot tell".** Values from outside, saves, and
    what the checker could not follow. Not the warnings on code that plays but was surely not meant, as in rule 9. How a
    script plays never changes.

    "laten we strikt nog even houden. […] We kunnen later altijd weer bepaalde categorieën errors uit strikt halen,
    mocht het vervelend zijn." ("let us keep strict for now. We can always take certain categories of errors out of
    strict later, should it be annoying.") Which warning falls under it is tuned later.

**Each message** names the line, the line that caused it, and what to write. **The compiler tells the editor** the one
type of a place, what surely stands in it at a line, and which interrupts may run at each place where the script waits,
so that the Writer's Den can show the blocks that belong together; how that looks is theirs, and for later.

## Not decided

Where two of these rules meet, or one can be read in two ways, the owner is asked; V30 §13 has
[the open ones](../specifications/accepted-syntaxes-v30.md#asked-of-the-owner) with what holds until they answer. Smaller
ones:

- **What the rules do not say, and how the compiler coordinator reads it** meanwhile. These readings are the
  coordinator's and not the owner's, who has not answered them. They stand in one list (#7927, comment **208662**),
  which counts where it differs from this summary:
  - a copy (rule 10) whose source is empty on one way and filled on another takes the kind along; where the compiler
    cannot tell, the copy's kind is not known: on normal a warning and a check, on strict an error (rule 12). The same
    where the source is a value of a dict or a place in a list and the text does not show what stands in it at that
    line; a field is followed as a variable is. Within dead code, the source is as the text leaves it there. A copy of a
    whole object starts each field as a variable would;
  - a written type goes along with a copy together with its strictness (rule 10): after `let lives: integer = 3` and
    `let copy = lives`, `copy = 2.5` is an error, and so is storing `null` into a copy of a written `string`. On
    2026-11-28 the owner chose the opposite on this very script; their words of 2027-01-01 were given on empty lists.
    Asked of them; V30 §13 says what holds meanwhile;
  - a variable inside a function without types has one type for each kind of call (rules 1 and 6);
  - a `null` that a `load` with a written type, as `integer?`, gives by its own default is an error at a later use
    without a test (rules 2 and 4). Without a written type the value is unknown: a warning (told to the owner,
    2027-01-01);
  - a word that a call passes, as `if field == "age"`, is no test on the kind, as a flag is not (rule 6). On 2026-12-29
    the owner was shown `answer("age", 30)` and `answer("name", "Ann")` as a script without a message (ADR 0021 rule
    1.11); by this reading it is an error, and `if field == "age" and value is integer` mends it. Asked of them (V30
    §13);
  - a number that gets decimals and is saved back makes its `load` read a `number` (rule 1b);
  - what "can show" covers in rule 11: an answer of an ask, a chance, a list or dict whose content stands in the text on
    every way, and a division by such a number. On normal, "cannot tell" is a warning for a kind or `null` and no
    message for a value that is not there, and that difference is meant.
- **A story without an end, on strict.** The page of the rules and the record of decision 104 call it an error there, by
  the owner's decision of the night of 30 December. That evening they made it a warning on strict too ([ADR
  0022](0022-multi-file-scripts.md) §4.5), and §4.5 stands. In the message that they answered with "optie 1 prima" on 1
  January their assistant had shown it as an error on strict, wrongly as their choice; they were told on 2 January.
- **Not said:**
  - which place settles first where places take their values from each other in a circle; ADR 0033 decision 3 has an
    answer;
  - whether a copy of a `number` whose type was worked out is a `number` (2026-11-28: "een number blijft een number") or
    starts with no type of its own (rule 10);
  - a fault other than a wrong kind on a line that happens never to run, such as `wait -5 s`; in dead code it is a
    warning by ADR 0021 rule 1.11;
  - whether rule 9 reaches a value from outside, which by ADR 0021 rule 1.7 stands in a sentence without a warning.
- **The converted Teases,** with some 950 warnings on a possible `null` today: what these rules make of them is still to
  be counted.

## Alternatives

- **"Perhaps" for an answer of the player** (ADR 0021 rule 1.10 from 2026-12-29): a warning where one press of a button
  stops the Tease.
- **Leaving out more than dead code** (rule 5), so that a wrong kind counts only where some way through the script
  reaches the line (ADR 0021 rules 1.6 and 1.11): which line decides a type then hangs on what runs, and what runs can
  hang on that type.
- **Interrupts by time:** with times and counts worked out, or with a use right until the first wait, a change of a
  `wait` brings an error at another line.
- **An error where the script stores `null` into a place without a written `T?`,** as several languages have it: the
  creator then has to write a type.
- **An error for an empty variable in a sentence** (rule 9).
- **A warning for a value that is not there** (rule 11), which the compiler coordinator advised for the cost of
  following lengths and numbers.
