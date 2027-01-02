# The type checker: building and reviewing a change

Read this for a change to the type checker, beside
[`IMPLEMENTATION-AND-REVIEW.md`](IMPLEMENTATION-AND-REVIEW.md), which it does not repeat.

## The twelve maxims

The faults that cost us the most while the first type checkers were built, each with what to do instead.

1. **Not known is not fine: warn and check.** If the checker cannot tell whether the kind of a value fits, or whether it
   is `null`, it warns the creator (on strict that is an error) and the run checks the value. Finding nothing wrong does
   not prove that it is right.

   "Cannot tell" is for what the compiler really cannot know, such as a value from a save, and for the rare case that it
   realistically cannot prove ([the vision](#the-vision-and-the-goal)); the owner hears of such a case, with its script.
   Anything else that stands in the script, or hangs on an answer that an ask can give, it can know: that goes by the
   owner's rule, and a checker that does not follow it yet is not finished there. One build warned where one of two
   answers surely stops the play, and the owner stopped the whole build for it (2027-01-02).

   One thing goes otherwise in the new checker, a value that is not there, such as a place in a list or a key of a dict
   ([ADR 0044](../decisions/0044-the-rules-of-the-type-checker.md), rule 11): no message, and the run checks. It is an
   error where a way to the stop can be shown: a choice of the player, a chance, a fixed place such as `[1][1]`, or an
   interrupt, also before the first wait (rule 8). From a save or from outside it is a warning, and an error on strict.
   Wherever this page speaks of V30's warning and the check, it means this maxim.

   A question that runs out of its own work counts as not known under this maxim; the whole compile's work limit still
   refuses, with `TSC012`. And each set that the checker builds has an end: two prototypes hung, one on
   lists in lists in lists, one on "everything but `null`" split into single kinds.
2. **An error only where V30 gives one,** and V30 as ADR 0044 changes it. An error means that the code breaks a rule of
   the language, such as two types in one variable. What the checker cannot tell goes as maxim 1 says.

   An error also needs what the rule asks and no more. A wrong kind needs no play that comes to the line; a `null` or a
   value that is not there needs one of the ways of maxim 1. A prototype that asked a play for both gave an error on 1
   of 81 plain mistakes in a whole Tease, and without that demand on all 81.
3. **A proof takes away the warning, never the check.** The compiler can be wrong, and then the script must stop there
   instead of saving a wrong value without a word. The seventh build left out the check of the item in `say [x, 2][0]`,
   and one fault planted in the checker put a text on the screen where a number belongs (comment 207514 on #9472).
4. **One question, one answer, one place.** What a value may be is worked out in one place, and everybody asks there.
   Work it out twice and the two drift apart, until one of them is wrong. So no second walk: what a script did to a
   list, a dict or a menu before a line is asked of the one place that follows it. Two pieces of #1111 built a walk of
   their own in the old checker, and both were parked (comments 208472 on #9798 and 208501 on #9793).
5. **One rule beats ten exceptions.** When a rule seems to need an exception, look for the rule that covers both cases.
   The old checker became too hard to change through exceptions that each looked small.
6. **Judge what a value is, not how it is written.** `2.5`, a variable that holds 2.5 and a function that returns 2.5
   get the same answer, except where V30 itself looks at the spelling, as with `2` and `2.0`.
7. **A fact holds until something can change it, no longer and no shorter.** Where `x != null` is true, `x` is not
   `null` until a store, a call, a wait or the line that starts an interrupt (ADR 0044, rule 8) may change it. Believe
   it for longer and a wrong value gets in; forget it too soon and right code gets an error. In `eat(x, clear())` the
   seventh build took the check of the first argument for a fact about `x`, which `clear()` had emptied meanwhile, and
   stopped a right play as a fault of the compiler (207514).
8. **What one call brings says nothing about another call.** A function called once with a number and once with a text
   is checked for each kind of call by itself. Joining them gave errors in right scripts and let wrong values through,
   and nearly all of the old checker's 948 warnings on a possible `null` in the converted Teases come from it. A line
   that a call does not come to, since a test on the kind stands before it, says nothing for that call.
9. **A proof must earn its place.** Begin with what maxim 1 gives. Add a proof only when it takes away a warning
   that creators really meet, and take it out when nothing changes without it.
10. **When a fault returns, change the construction, not the script.** A second fault of the same kind means that the
    way it is built lets it happen. Find the other places with the same cause, and build it so that the fault cannot
    happen. When one mend breaks another script, the rule is wrong. Three faults of one layer of the seventh build came
    back after both design rounds (comment 207535 on #7927).
11. **A forgotten place must not compile.** When you add a kind of value or statement, TypeScript must point out every
    place that does not handle it yet. So no `default` branch that quietly takes the rest. A form that a piece does not
    take yet is refused by name and counted, never guessed at, so that the count says what is still owed. (A prototype
    may give it no message and count it; what lands may not.)
12. **The checker cannot judge itself.** Write down what V30 says the answer is before you run the script, and let
    somebody who did not build it try to break it. What the old checker answers is only a hint.

    The cases come before the first build: every rule at every kind of place, each property present and absent, each
    collection empty, filled and with a member twice. One parked piece of the old checker got all its 2,671 listed
    cases right, and the faults sat beside the list (208472).

## Lessons of the earlier builds

Seven builds of piece 0, the first piece of the new checker, and a row of prototypes were made up to 1 January 2027, and
none landed. What they taught beside the maxims, each with the case that showed it. How a prototype was built is an
example here and no accepted design.

**The construction**

- **The text decides the kind of a place, before anything asks what runs.** The one exception is a copy, which asks what
  stands in its source at that line (ADR 0044, rules 1 and 10). That is a question of its own, asked before the kinds
  and without knowing any: which lines that fill the source can have run before the copy. No other kind hangs on the
  order of the work or of the script. All seven builds worked the kind out from what comes where, and most of their
  faults came from there: one small script got its error in 34 of 44 orders of the work, and a plan in the other ten
  (207514).
- **A later step never changes what an earlier one said.** The prototype that came out best has three: the kinds, by the
  text; what may stand at each line, rather too much than too little; and, only for what is then in doubt, whether the
  player can bring it about. With the kinds fixed first, there is nothing to go round for.
- **Ask one doubt at a time, with only the variables that it hangs on,** and first the cheap question. Two ways count as
  one only when they agree in everything that can still matter: a prototype left out whether a button had been pressed,
  and an error in ordinary scripts was gone. Keeping answers from one doubt for the next won it no time; keeping results
  after one changed line in the editor can, which was measured and not built.
- **What the seventh build's review left standing** is worth reading before you build the same part anew: one row for
  each form of the language, the circles found from the text beforehand, what a call brings back, the separate look at
  the finished plan, and the stop of its own (207514, "What stands"; 207535). It is what held there, before ADR 0044,
  and no design to follow.

**The tests**

- **The owner's scripts on every version** (owner, 2027-01-02). The scripts that the owner decided on, each with the
  answer that they gave or agreed to, stand in `~/work/evidence/new-type-checker-plan/owners-scripts/check.mjs`. They go
  into the test suite too (their assistant's choice, told to the owner). Their assistant runs them on each version, and
  the owner gets the result with every departure first. Only a decision of the owner changes an answer there.
- **The judge stands beside the build from the first day:** a player that plays every answer, and every order of the
  buttons and other interrupts, by today's rules, knows nothing of the checker, and is kept up with the rules. A
  prototype that was good on every list had three faults that the judge found the same evening. Most faults that such
  players reported of the checker were their own, by rules that had changed.
- **Known scripts prove little.** Use fresh ones too, by writers who never saw the checker, scored once before anybody
  tunes on them; random ones, also large; and all relatives of a fault, not the fault alone.
- **All converted Teases on the first day, with the real parser.** The first hour of that gave two hangs, a crash and
  five wrong answers that no list had.
- **Shuffle every order that the source does not fix,** start once from nothing with the final kinds, and hold the
  answer against the rules: the same answer in every order shows only that the order does not matter. 10,000 scripts in
  many orders showed no difference in the seventh build, which had the 34 of 44 above.
- **Plant mistakes in whole Teases and count how many get their error.** It is the one number that says what a creator
  gets; the 1 of 81 above showed only there.

**The way of working**

- **The parser first** (owner, 2027-01-02). No part of the new checker is built before the parser knows the owner's
  newest spelling for that part. Seven builds of the new checker read `(string | integer)[]`, a month after the owner
  had chosen `list[string | integer]`.
- **The plan comes early.** The first review has a plan in it that was played on the real engine; a checker that only
  gives messages is not judged. The prototypes gave messages only, so none shows how the plan serves one function that
  is called with a text and with a number.
- **The first review comes at a point named beforehand,** with the profile at an ordinary and at the largest size in it,
  and the first full run is reported whatever it shows. One first build went on hardening itself for eleven hours
  (comment 196631 on #7927), and one builder waited sixteen runs. Who leaves the plan says so the same hour.
- **Play `main` before you write what `main` does.** A coordinator wrote, from the ADR, that a possible `null` is a
  compile error; `main` warns at some places (#9801).

## The vision and the goal

The owner's vision (V30, "Compile errors, warnings, and checks when the script runs"; #2512, owner, 2026-11-24): the
compiler checks what it realistically can, and gives a compile error only where the code is certainly wrong, which in
the new checker includes code that goes wrong at one choice of the player (ADR 0044, rule 2). What it realistically
cannot prove, or a rare edge case, compiles on normal with V30's warning and is checked when the script runs; maxim 1
says what strict makes of it. Easy and frequent cases belong in the checker, not in the runtime. A choice that shapes
the language still comes to the owner when it arises.

The goal is a finished compiler: every V30 rule implemented. To the owner, V30 completely implemented and every
converted Tease running are the same goal. A rule a Tease uses gets a slight priority, but a workable plan comes first,
and a rule built that frees no Tease is finished work all the same: it need not be built again. The question for a
form is whether it is allowed language that ought to work, not whether a converted Tease uses it. A rule is built now
where that is cheaper and may wait where building it later is cheaper, never because no Tease uses it; one that proves
technically infeasible becomes a talk with the owner about the rule (owner, 2026-12-20 and 2026-12-21).

## Simplify first

**Where a change meets complexity in the type checker, it cleans that up; it never makes it more complex** (owner,
2026-12-28, #7927). The aim is 9.5 out of 10 for maintainability: an agent finds what it needs, and has to understand
relatively little to make one change. Correctness repairs are then easier to make too, and one may be combined with the
simplification. Maxims 4, 5 and 10 say what is simpler here; an exception on an exception means that the rule is
wrong.

- READY gives the lines of `src/type-inference/` and the rows of `exceptions.tsv` before and after. A change that makes
  either grow says which rule it stands for, or that part is cut (coordinator, 2026-12-28).
- **A repair solves the family, not the one place where the fault showed** (owner, 2026-12-24, #1430). Whoever finds a
  fault, builder or reviewer, asks at the first one what caused it and what else shares that cause (coordinator).
- **In the new checker (`src/type-inference/checker/`), whether a file or a function holds a second job is asked earlier
  and more critically** than [Code structure](IMPLEMENTATION-AND-REVIEW.md#code-structure) asks it (owner, 2026-12-29,
  comment 195221 on #1430). The old checker had functions of over a thousand lines; the new one starts clean, and later
  parts and several agents at once build on it. No number steers this: a large file or a large function may be the best
  solution, but often it is not (owner, 2026-12-29, comment 195008 on #7927). How this is done is the coordinator's
  (comment 195221): the question is asked at every READY, every first review and every landing there, whatever the size,
  and READY and the first review each say of the files and the long functions whether each is one thing, and where two
  agents who each add a part would edit the same function.

## Two phases

Every form of the language goes through two phases, and each new form again; the coordinator names the phase in the
assignment (owner, 2026-12-06). A form is in phase 1 while a script that uses it validly by V30 is refused, that is,
while a `refused` row of `tests/helpers/core-refusals.ts` or `player-refusals.ts` beside it holds a test of it; a
`differs` row waits on a missing or different error or warning instead (#7288).

Where this section lets a proof remove a run-time check, moves a check to compile time, or lets a check cover only what
was not proved, it speaks of the old checker (#7927). In the new one maxim 3 holds, and a check looks at what is
stored or read, not at a whole collection at each copy (ADR 0033, decision 7).

- **Phase 1: the form compiles.** What the checker does not prove keeps its run-time check and V30's warning. A review
  asks for no proof that removes such a check: that is phase-2 work, and the change that makes the form compile files
  its phase-2 issue with the form's warning count. A builder may still prove a case where that costs about as much as
  the run-time check, stating how many sites it proves over the converted set. A proof or a lifted refusal that a round
  shows unsafe is taken out, back to the base's answer for the whole form the deciding place sees, neither repaired nor
  built again in that change. A gate that keeps part of a lifted refusal is a new construction (owner, 2026-12-08,
  2026-12-09), built only where (owner, 2026-12-12, 2026-12-17) that part lets a creator write a form V30 accepts that
  the base refuses; the count over the converted scripts stands beside that, not as its measure. Such a gate is meant to
  end the family, not to open the next round's: it is shown by scripts that pass the ordinary-use sentence ([Realism and
  outcome](IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome), point 1) with their answers written first, it is written
  as the closed list of forms it admits, and it is built once, with one round that reads it whole; where that round
  shows the gate unsafe too, the whole lift comes out. A proof shown unsafe gets no gate: it comes out whole and its
  run-time check stays.
- **Phase 2: the checker takes over.** Checks move to compile time, the most frequent and easiest first, so that a
  creator can write a script without warnings by giving outside data a written type. Where a language rule from
  before the type checker makes a check costly for little use to creators, the coordinator may propose a small change
  of the rule to the owner.

A warning records its kind: one V30 keeps (outside data, a place without a written type), or one that stands only
because the checker lacks a rule. Phase 2 lowers the second kind, counted by kind over the converted Teases, the
repository's own scripts and the generated families (over a folder of packages, the base's and the head's side by side:
"warnings by kind" of `tools/refusal-count.mjs run`). A change that removes a warning shows the proof or the compile
error that replaces it, and one that moves a warning to the first kind says why. A run-time check covers what was not
proved, not the whole value again. A construct the checker does not model leaves every value it can affect unproved:
no ground to refuse the script, and none to keep a proof made without it.

## Before a proof or a run-time check

A change that adds a proof or chooses a run-time check starts from what the checker already answers (maxim 4), so that
what was found is not lost. READY and the first review answer: which existing answer did you try, on what inputs, where
does it stop being valid, and what remains to compute? They show two cases that force the distinction and the checks
each plan emits; where a case cannot yet produce a plan, its exact refusal stands in its place. A proof must also be
worth the code that every later builder has to understand (maxim 9). [Which query answers a
question](../../src/type-inference/core/README.md#which-query-answers-a-question) names each existing answer and where
it ends.

In the new checker of [ADR 0033](../decisions/0033-one-place-knows-what-a-value-may-be.md), decision 6, also:

- "Not worked out yet" is no answer, not even "not known": what is made of such a value waits too. So "nothing has come
  yet" and "nothing comes" are two answers, and what each store brings stays apart until all of it is in. A prototype
  judged a copy while the kind of its source was still on its way, and the error landed on the wrong line; the seventh
  build joined the first few stores early and lost the rest (207514).
- A check that the run has made counts as a test: after it, the value is known to fit.
- A kind of call is what types the arguments have, whether they may be `null`, which are left out, and who the speaker
  is. What the script's own variables hold is no part of it (comments 190558 and 190792 on #7927).
- The few places where V30 itself looks at the spelling, as with `2` and `2.0`, stand together in one table.
- The separate look at the finished plan, and the places where the checker stops at a fault of its own, do work twice
  on purpose. They only guard and give no answer of their own, and the look starts from the plan, never from what the
  checker saw.

## What blocks a type-checker change

Until the switch of [ADR 0033](../decisions/0033-one-place-knows-what-a-value-may-be.md) decision 6 there are two type
checkers, each with its own measure. V30 stands here with ADR 0021 and the owner's decisions on it; for the new one,
where [ADR 0044](../decisions/0044-the-rules-of-the-type-checker.md) says otherwise, that record goes before both.

- **The old one, which every compile asks,** is measured against V30 and its own answers at the change's base, never
  against another checker. The base is an alarm and not the judge: a difference that V30 asks for blocks nothing. Only
  what cannot wait is still repaired in it (agreed by the owner, 2026-12-25, comment 184731 on #7927).
- **The new one** is measured against V30 alone, as ADR 0044 changes it, in every piece and at the switch. That it must
  agree with the old one was never the owner's requirement and is off the table (owner, 2026-12-28, comment 189760 on
  #7927). So the points below that name the base, and what the rest of this page says of a base's answers, are not for
  it. In their place, a missing error that V30 asks for blocks it. A difference from the old one is a place to look, and
  a finding only with the sentence of V30 that the new answer breaks (coordinator, same comment). A store or use of
  which the language asks a type, and that has no check in the plan, blocks it too, proved or not (maxim 3; ADR 0033,
  decision 7). Its tests name the sentence of V30 behind each expected answer, found by reading that section whole and
  what ADR 0021 rejected, and set a wrong script beside each right one.

In both phases a change blocks only on:

- a crash, or a compile or run that ends without a diagnostic, at a size [`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md)
  admits;
- a compile error or a refusal for code V30 does not call wrong, or a run that differs from what V30 says;
- a value that reaches a use, also from a restored save, the host or stored data, with no check at compile time and
  none when the script runs (#1526's condition 1, in
  [`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md#coarse-type-core-bounds)); a run-time check that admits more than V30
  allows at that place is no check;
- a compile error the checker gave at the base that becomes a warning, unless that error was false;
- a script that compiled at the base and gets more warnings, or more of the second kind, without the change saying why;
- a script that planned at the base and is refused at the head, unless V30 gives that script a compile error at that
  place: then no test pins the base's plan;
- code that the change leaves harder to change than it needs to be, as point 2 of
  [Realism and outcome](IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome) says (owner, 2026-12-28).

What the base already answers at that place (its reading, check, warning or error) is never a blocker of this change:
the change claims the refusals it shows lifted, with the count over the converted scripts beside them even where it is
zero, and a form still refused goes to an issue with its witness. A fault the base shows for the same expression at a
place the base plans is the base's: it holds the lift only where a converted script the lift frees meets it (owner,
2026-12-08, 2026-12-09). Anything else, such as a message's wording, goes as
[Realism and outcome](IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome) says.

**The exceptions list.** `src/type-inference/core/exceptions.tsv` lists the places found so far where the checker
decides by how a value is written (its spelling, what stands beside it, how deep it is nested, how many calls a function
has) where a rule for the whole operation or store would decide by the value. Each row names the issue whose rule
replaces it, or the reason it stays; `exceptions-entries.tsv` beside it names, by the row's id, the entries of the
accepted record that state the place, or `none`. The list's count is the measure of the milestone "Type checker 2.5": it
goes to zero, or each row that stays has its reason (owner, 2026-12-19, #7424). A change that adds such a place adds its
row, and the row's line of entries, in the same pull request; a new condition at a place that has a row changes that
row. A new row's id is the issue it is added for, `i9527`, or `i9527-2` for a second row, so that the changes for two
issues never take one id. Where their rows meet in a merge conflict, keep both rows and both lines of entries; the
list's test refuses a row without its line. A change that builds the replacing rule removes the row and its line, and
one that builds part of it narrows the row's form. READY of a change that adds, removes or changes a row gives the count
before and after. Whoever finds such a place without a row adds the row in the pull request at hand: it is repaired
there, with no round of its own, and an older place is no fault of the change that found it.
