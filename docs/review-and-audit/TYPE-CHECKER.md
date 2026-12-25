# The type checker: building and reviewing a change

Read this for a change to the type checker, beside
[`IMPLEMENTATION-AND-REVIEW.md`](IMPLEMENTATION-AND-REVIEW.md), which it does not repeat.

The owner's vision (V30, "Compile errors, warnings, and checks when the script runs"; #2512, owner, 2026-11-24): the
compiler checks what it realistically can, and gives a compile error only where the code is certainly wrong. What it
realistically cannot prove, or a rare edge case, compiles with V30's warning and is checked when the script runs. Easy
and frequent cases belong in the checker, not in the runtime. A choice that shapes the language still comes to the
owner when it arises.

The goal is a finished compiler: every V30 rule implemented. To the owner, V30 completely implemented and every
converted Tease running are the same goal. A rule a Tease uses gets a slight priority, but a workable plan comes first,
and a rule built that frees no Tease is finished work all the same: it need not be built again. The question for a
form is whether it is allowed language that ought to work, not whether a converted Tease uses it. A rule is built now
where that is cheaper and may wait where building it later is cheaper, never because no Tease uses it; one that proves
technically infeasible becomes a talk with the owner about the rule (owner, 2026-12-20 and 2026-12-21).

## Two phases

Every form of the language goes through two phases, and each new form again; the coordinator names the phase in the
assignment (owner, 2026-12-06). A form is in phase 1 while a script that uses it validly by V30 is refused, that is,
while a `refused` row of `tests/helpers/core-refusals.ts` or `player-refusals.ts` beside it holds a test of it; a
`differs` row waits on a missing or different error or warning instead (#7288).

- **Phase 1: the form compiles.** What the checker does not prove keeps its run-time check and V30's warning. A
  review asks for no proof that removes such a check: that is phase-2 work, and the change that makes the form
  compile files its phase-2 issue with the form's warning count. A builder may still prove a case where that costs
  about as much as the run-time check, stating how many sites it proves over the converted set. A proof or a lifted
  refusal that a round shows unsafe is taken out, back to the base's answer for the whole form the deciding place
  sees, not repaired in that change. A gate that keeps part of a lifted refusal is a new construction (owner,
  2026-12-08, 2026-12-09), built only where (owner, 2026-12-12, 2026-12-17) that part lets a creator write a form V30
  accepts that the base refuses; the count over the converted scripts stands beside that, not as its measure. Such a
  gate is meant to end the family, not to open the next round's: it is shown by scripts that pass the ordinary-use
  sentence ([Realism and outcome](IMPLEMENTATION-AND-REVIEW.md#realism-and-outcome), point 1) with their answers
  written first, it is written as the closed list of forms it admits, and it is built once, with one round that reads
  it whole; where that round shows the gate unsafe too, the whole lift comes out. A proof shown unsafe gets no gate:
  it comes out whole and its run-time check stays.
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

A change that adds a proof or chooses a run-time check starts from what the checker already answers, so that nothing
is worked out a second time and what was found is not lost. Its prototype's page, and the prototype review, answer:
which existing answer did you try, on what inputs, where does it stop being valid, and what remains to compute? They
show two cases that force the distinction and the checks each plan emits; where a case cannot yet produce a plan, its
exact refusal stands in its place.
[Which query answers a question](../../src/type-inference/core/README.md#which-query-answers-a-question) names each
existing answer and where it ends.

## What blocks a type-checker change

A change is measured against V30 and the checker's own answers at its base, never against another checker. In both
phases it blocks only on:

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
  place: then no test pins the base's plan.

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
row. A change that builds the replacing rule removes both, and one that builds part of it narrows the row's form. READY
of a change that adds, removes or changes a row gives the count before and after. Whoever finds such a place without a
row adds the row in the pull request at hand: it is repaired there, with no round of its own, and an older place is no
fault of the change that found it.
