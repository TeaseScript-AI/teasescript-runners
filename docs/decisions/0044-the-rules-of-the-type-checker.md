# ADR 0044: The rules of the type checker

**Status:** Accepted; not built. The owner has given no yes to build yet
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

**This record goes before every older sentence that says otherwise, marked or not**, within what its rules say: of ADR
0021, ADR 0033, V30, the
[type inference's accepted record](../specifications/type-inference-accepted-record/README.md) and any other accepted
text. At the sentences known so far stands a line that names this record; one found later gets its line with the change
that meets it. The old text stays until #7927 builds the rules; today's compiler does not do all that it says. What no
rule here speaks of stays as it is.

## Decision

1. **One place has one type, from its first line on.** The first value in the text decides it, or the type that is
   written. Another kind is an error, and more kinds need a written union.

   Every type: text, numbers, booleans, dates, times, durations, lists, sets, dicts, objects, speakers. Every place: a
   variable, a field of an object, a value in a dict, what a function gives back (R). A `global` that two files fill
   with different kinds is an error that names both places *(Told)*.

   "moet je niet meerdere soorten types in dezelfde variabele kunnen stoppen als de variabele geen union is. Ook al
   loopt die regel toevallig nooit." ("you must not be able to put several kinds of types into the same variable if the
   variable is no union. Even if that line happens never to run.") So the text decides, and not which line may run.

   - **1a. Where the script stores `null` later, the type is `T?` from the first line on,** by itself: after
     `let toy = "rope"`, `toy = null` makes `toy` a `string?` from its `let`. With a written type such as `string` it is
     an error. Every type, "Voor alle types" ("For all types"), and every place of rule 1 (R).

     "Ja, oké, dat vind ik op zich wel prima" ("Yes, okay, I am fine with that"), with two things: the error names the
     line that made it empty, and the editor shows the one type with what stands in it at that line.
   - **1b. Where the script stores a number with decimals later, a whole number is a `number` from the first line on,**
     by itself. With a written `integer` it is an error. Whole numbers only (owner, 2026-10-27).

   The type is read once from the whole text and never changes further on *(Told)*.
2. **Every choice that the player can make counts.** If one of them goes wrong, it is an error. A test before it mends
   it.

   Every ask, button and form, and chance too (R). It is about the kind and about `null`; for a value that is not there,
   rule 11.

   "Op iedere volgorde die het script toelaat, moet het gewoon goed zijn." ("In every order that the script allows, it
   must simply be right.") *(Record)*:

   ```text
   let winner = null
   if askChoice("Did Ann win?") { winner = "Ann" }
   say winner.length                // error: with No there is no winner
   ```
3. **What goes well at every choice gets no message.** The checker follows variables that belong together. Only where it
   cannot tell, it warns and checks in play. Everywhere but for rule 8, and also behind a function that always ends the
   Tease (R). A test on `null` that was not needed gets no message either (R), against ADR 0021 rule 4.5 and V30 §13,
   which warn of a test that is always true or always false; of other such tests it does not speak.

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
   simply no error, nothing at all. Do not react to it, because the code is right there.") B and C are these two. It is
   no longer "as far as it works reliably" for two variables that belong together.
4. **A value from outside is unknown, unless a `default:` with a value or a written type says what it is.** Unknown: a
   warning and a check in play. Saves, JSON, the website, a library. ADR 0021 rules 1.7 and 6.2 have the details. So a
   value from outside that goes into a place with a written type gets no message, on strict either, and the play checks
   it (the compiler coordinator, #7927, comment 208675, point 2).
5. **A wrong kind is an error also where the line never runs. In what nothing starts yet it is a warning.**

   All kinds. Nothing starts yet: a function that nothing calls; a file that nothing goes to, and the block of a button
   or timer that nothing shows or starts (R, from their decision of 2026-12-20 that an unfinished side-track does not
   stop the script from compiling).

   On this rule, put to them with only the function that nothing calls: "Ik denk dat dat wel klopt, ja. Dat lijkt me een
   goede basis, denk ik." ("I think that is right, yes. That seems a good base to me, I think.")
6. **A function needs no types; each call is checked by itself.** A call skips what stands behind a test on the kind,
   such as `if what is string`. A flag does not count as such a test. Every function and parameter.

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
   goed" ("Yes, I think that is good"). So this is a knowing exception to rule 3. Their reasons: a beginner cannot
   follow why the same use is right above the `wait` and wrong below it, and a change of a `wait` must not bring an
   error at another line. On the second script: "Ik ben het eens met 1. Error op regel drie." ("I agree with 1. Error on
   line three.")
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
    | `let bag: string[] = []`, `let mine = bag` | an error |

    "Dus je kopieert het type alleen als het geschreven is, niet als het automatisch afgeleid is." ("So you copy the
    type only when it is written, not when it was worked out by itself.")
11. **The type is right but the value is not there: an error where the compiler can show a choice at which the play
    stops,** and the message names that choice. Where one is shown, it is an error on normal and on strict alike.
    Nothing to show: no message, and the play checks.

    A place in a list, `.first`, `.last`, `.random()`, a key of a dict, a division by zero, a count that is not whole
    (R). Answers of the player and chance; the answers that an ask can give are known. A value from a save gives a
    warning on normal *(Told)*, and by rule 12 an error on strict. A place that is surely not there, as `[1][1]`, stays
    the error that it is. Every place that needs a whole number (ADR 0021 rule 1.2) goes as a count does *(Record)*.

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

- **What the rules do not say, and how the compiler coordinator reads it** meanwhile. These readings are the
  coordinator's and not the owner's, who has not answered them. They stand in one list (#7927, comment **208662**),
  which counts where it differs from this summary:
  - a copy (rule 10) whose source is empty on one way and filled on another takes the kind along; where the compiler
    cannot tell, the copy's kind is not known: on normal a warning and a check, on strict an error (rule 12). The same
    where the source is a value of a dict or a place in a list and the text does not show what stands in it at that
    line; a field is followed as a variable is. In code that never runs, the source is as the text leaves it there. A
    copy of a whole object starts each field as a variable would;
  - a written type goes along with a copy together with its strictness (rule 10): after `let lives: integer = 3` and
    `let copy = lives`, `copy = 2.5` is an error, and so is storing `null` into a copy of a written `string`. V30 §12
    says the opposite: the first makes `copy` a `number`, the second makes the copy optional;
  - a variable inside a function without types has one type for each kind of call (rules 1 and 6);
  - a variable that one choice empties is an error at a later use without a test (rules 1a and 2), and so is a `null`
    that a `load` gives by its own default (rules 2 and 4);
  - a word that a call passes, as `if field == "age"`, is no test on the kind, as a flag is not (rule 6). On 2026-12-29
    the owner was shown `answer("age", 30)` and `answer("name", "Ann")` as a script without a message (ADR 0021 rule
    1.11); by this reading it is an error, and `if field == "age" and value is integer` mends it. They are told;
  - a number that gets decimals and is saved back makes its `load` read a `number` (rule 1b);
  - what "can show" covers in rule 11: an answer of an ask, a chance, a list or dict whose content stands in the text on
    every way, and a division by such a number. On normal, "cannot tell" is a warning for a kind or `null` and no
    message for a value that is not there, and that difference is meant.
- **A property that only some objects have** (V30 §15, a warning): whether it is a value that is not there, as rule 11
  has it. That rule's list does not name it.
- **To be shown to the owner:** that under a button that can empty a variable each `say` ends the test (rule 8). And a
  variable used after a label that a `goto` can reach past its `let`, and a speaker's `title` that only one `if` gives;
  until then their decision of 2026-12-29 stands for these two (ADR 0021 rule 1.10).
- **A story without an end, on strict.** The page of the rules and the record of decision 104 call it an error there, by
  the owner's decision of the night of 30 December. That evening they made it a warning on strict too
  ([ADR 0022](0022-multi-file-scripts.md) §4.5), and their words of 1 January do not speak of it. So §4.5 stands, and
  rule 12 leaves it out *(Record)*.
- **Not said:**
  - whether a value in what nothing starts yet can decide a type (rules 1 and 5);
  - which place settles first where places take their values from each other in a circle; ADR 0033 decision 3 has an
    answer;
  - a fault other than a wrong kind on a line that never runs, such as `wait -5 s`; a warning by ADR 0021 rule 1.11;
  - whether rule 9 reaches a value from outside, which by ADR 0021 rule 1.7 stands in a sentence without a warning.
- **The converted Teases,** with some 950 warnings on a possible `null` today: what these rules make of them is still to
  be counted.

## Alternatives

- **"Perhaps" for an answer of the player** (ADR 0021 rule 1.10 from 2026-12-29): a warning where one press of a button
  stops the Tease.
- **A wrong kind counts only where the line may run** (ADR 0021 rules 1.6 and 1.11): which line decides a type then
  hangs on what runs, and what runs can hang on that type.
- **Interrupts by time:** with times and counts worked out, or with a use right until the first wait, a change of a
  `wait` brings an error at another line.
- **An error where the script stores `null` into a place without a written `T?`,** as several languages have it: the
  creator then has to write a type.
- **An error for an empty variable in a sentence** (rule 9).
- **A warning for a value that is not there** (rule 11), which the compiler coordinator advised for the cost of
  following lengths and numbers.
