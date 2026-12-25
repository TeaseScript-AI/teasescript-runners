# Moments

One table of what each expression holds where it stands, and what each variable, parameter and result may ever hold.
One forward walk over the flow graph makes it, on the first question (`momentsOf`), once per program. A compile asks it
so far only what another call can bring ([Any call](#any-call)); the older answers it is to replace, and in what order,
are in
[ADR 0033](../../../../docs/decisions/0033-one-place-knows-what-a-value-may-be.md).

Two questions, two types, so that an answer to one is not taken for the other (`moments.ts`):

| Question | Ask | Where its meaning ends |
| --- | --- | --- |
| What may this expression hold, here and now? | `Moments.now(value, path)`: `HoldsNow` | Over every way that leads here and every call of the function it is in, not per call. |
| What may this variable, parameter or result ever hold? | `Moments.mayHold(place, path)`: `MayHold` | Its written type where it has one, whatever is stored today; else all that code that may run ever offers it (ADR 0021 rule 1.11), a store that does not fit included, and also where no way arrives, as after a call that ends the session. What type the place takes (rules 1.1 and 1.6) is a third question, not answered here. |

**Both say "may".** A kind in an answer is one that the walk could not rule out; none surely comes. An answer can end a
check. An error needs, besides, the proof of ADR 0021 rule 1.10 that the run can really happen.

Both answer for code that may run, and for that alone. Code that cannot run gives nothing to either, and what stands in
it is `not known`: it is checked by itself (#7492). No answer here proves that code cannot run; `FlowNode.mayRun` says
that. One trace is left: a function that only a block that cannot run calls, beside running code, counts as code that
blocks run, so a stop may leave its variables wider.

An answer is one of three words. **`not known`** proves nothing: ask elsewhere, and never read it as "any kind" or as
"none". **`nothing`**: no value arrives, as at an element of an empty list, or from an operator on kinds that it does
not take. **`known`**: its kinds, and four marks beside them. The kinds of a list are those of the list alone: ask each
part for its own answer, which may be `not known`.

- `outside`: it may also be data from outside, which decides no kind.
- `unsettled`: it is a copy of a written union's value. The kinds are all it may be of, and none of them is decided. The
  mark stands on the copy, not on the value that was copied.
- `unasked`: the body it is read in found it so. A test around the call may be all that rules out a `null` or another
  kind, and the body does not inherit that (V30 §13), so ask what the variable may hold.
- `unmet`: no value passes the test before it. The kinds are the test's, for the code that is written there.

**A question about two values is one question.** Whether a value fits a place, or what meets in `a + b`, a reader never
finds out by setting one `now` against a `mayHold` or another `now`: after `put(1, 2)` and `put("a", "b")` each argument
is a number or a text, and only this table can come to know which came together (#2768). The first reader that needs such
a question adds it here.

`not known` is what the walk ends in where it does not follow a form, so a new form is safe before it is precise:

- an expression that no form in `expressions.ts` names. Everyday ones are `toList()` of a range, `average` and `median`,
  most fields of handles and speakers, what `askChoice` gives, the answer to an `askForm` field without a `type:`,
  `askForm` over a dict, and a load whose type is written neither for its target nor
  for its key nor for the variable that is its default, unless the default is a plain literal: the run checks a load by a
  type that also counts what code that cannot run stores (#7492);
- a part that the value does not have, and a variable that no running code fills;
- an element that a test names by a key found only when the script runs;
- a level of a value with more than `DEEPEST` levels below it: a long chain of objects loses the fields of its head, not
  those of its tail;
- a variable that a node still finds changed after `PATIENCE` rounds: in a long chain of copies in a loop, in a long ring
  of functions that each call the next, or in a long run of calls that goes back to functions called before in no order;
- all code that no way leads to or that cannot run.

A test that the walk does not follow, as one kept in a variable, leaves the answer as wide as before, without a word.
So does a copy of a list that is still empty: it takes along what its source comes to hold later (#6731).

## Any call

`momentsOf` says what the calls in the script bring. A function's own code is judged for every call that may come (ADR
0021 rule 1.11), so `momentsOfAnyCall` gives a second table, from the same walk made once more on its first question:

- **A parameter** holds whatever a call may pass: any kind where no type is written, else what the type leaves open, such
  as the parts of an `object`. A test or a store in the body says what it then is, as always. A part that neither named
  may be anything (`OPEN`, `values.ts`), and a list keeps the list types that a failed test ruled out (`without`), so
  that the same test once more decides.
- **A variable that is not the function's own** holds, where the body begins, whatever it ever takes: a call may come at
  any moment.
- **A call that passes nothing it does not pass today** brings nothing new, so what it gives and stores is `not known`
  here: the first table speaks for it. In a function, a callee that takes nothing is followed all the same, since what
  it does hangs on the other variables alone. The walk goes on with what the call does today until nothing changes any
  more, so that a value which a loop brings that call late still counts.

Ask it only beside the first table, through `Answers.ofAnyCall`: what the second has and the first has not is what
another call can bring. By itself it is wider than the analysis in places that no call decides.

## How the walk goes

- **Ways** (`walk.ts`, `work-queue.ts`). What holds is carried from node to node and joined where ways meet. A
  condition keeps two states, for true and for false (`FlowGraph.outcomeOf`), so no condition is walked by itself and a
  stop inside one ends what was tested before it. A test never closes a way: what rule 1.11 of ADR 0021 lets run is
  walked, also where no value passes the test. What a variable is there (`unmet`) ends where a way with a value joins.
  What many functions, blocks and timers set in one object, each its own field, is one change to whoever reads it: a
  visited node whose turn has passed waits until the sweeps over the others are done, then the calls that wait go on,
  and then the nodes that read what a variable ever takes are asked again.
- **Calls.** A callee is entered with what its code names, and the caller goes on with what the callee may have changed.
  Each call, and each entry into a file, has its own variables (V30 §14, §29), and a state speaks only of the calls that
  go on: the caller's own are as before the call, and what a call leaves behind when it is left counts for blocks alone.
  Every call of a function enters the one body. The first few that enter it another way than before wait for what it
  leaves then, the others go on with what it left so far. A call costs as many steps as it has files to start or
  parameters to fill, so n calls by a pattern that names n files cost n times n. The analysis reads most calls of a
  function that only gives back its argument as that argument (`identity-view.ts`), and those enter no body: where
  another call does enter it, the body holds what any call of it gives.
- **Paths** (V30 §5). A path is read, or changed, where its last key has run. When code ran since it named its variable,
  it may still lead through that variable, or have left it at a copy or a speaker. The walk does not ask which: a read
  gives what stood there before joined with what stands there now, and a change is joined with no change at all. A list
  position chosen before that code, as `last`, may then be any.
- **Stops** (`../flow-graph/stops.ts`). A block begins only where the script stops, with what holds there, and what
  blocks changed counts after every stop where any block may run: the walk keeps one sum for all blocks, so the change of
  a block that is set only later counts too, and code after a label that a block's `goto` leads to counts as a block's.
  A wait inside a block counts as a stop where the other blocks run, though blocks run one at a time. A timer that was
  stopped still counts, and so does the block of a button that was removed and a timer that a `goto` of its file ended.
  Of the values that a block stores in one variable each counts, not only the last. A block reads what any call of its
  function held in a variable, also what a call gave it after the script's last stop. All this is too wide, never too
  narrow. A block that a block sets begins before the visited nodes that wait, so that a story of screens, each opened
  by a button of the one before, costs what its screens cost.
- **Values** (`values.ts`, `maps.ts`, `pairs.ts`, `steps.ts`). A value is made once and never changed, so two equal ones
  are one object, and a join of two that were joined before is a lookup. That keeps the work in proportion to the script,
  but for what the calls cost (above), a chain of copies in a loop, a ring of functions and calls in no order, which cost
  up to `PATIENCE` rounds, and n keys that run code in one path, which come near n times n. Its own counter is
  `momentSteps`.
- **Expressions** (`expressions.ts`, `types.ts`) say what each form gives, from the language's own tables
  (`operator-table.ts`, `../operation-rows/gives.ts`, `method-categories.ts`), and `script.ts` where in the script each
  thing stands.

No function here calls itself over the source; those that call themselves go down a value, `DEEPEST` levels at most.

`tests/helpers/type-core/moment-watch.ts` sets the table against real runs: each value that a `let`, a `return`, an
argument, a parameter's default or an assignment to a whole variable (`+=` too) hands on must be one the table allows,
for the expression that gives it and for the place that takes it. What it does not see:

- a store into a part, an `add` or `addAll`, a `for`'s variable and a global's start value. Where the script reads one
  again, that read is compared for its own expression and its own destination: a wrong answer for what the list, the
  object or the variable itself may ever hold still passes;
- a wrong answer for a destination with a written type, which the plan's own check holds to that type;
- what stands behind an ask that its player does not answer, such as a password, a date, a photo or a popup. It presses
  each permanent button once, takes the first choice, submits a form as it opens and types a text or a number.

A script of the tests that hands a value on fails where its run compares none, but for those the test names. The test of
the deciding scripts holds at how many places their runs compared a value, and why at the others they did not.

`tools/moment-table/run.mjs` sets the table against another commit's, over the repository's scripts for the walk, case
files and a folder of converted packages. A change that must keep the table shows there that every place holds the same
whole value, and one that moves it what became of each answer: lost, gained, wider or narrower. It also shows which
scripts cost other steps, that a work limit between the two gives no wrong table, and that the audit of
`tests/helpers/type-core/moment-audit.ts` finds nothing in the packages.

A short script reaches what the walk does once it gives up on a variable only with `PATIENCE` lowered in a patched copy of
`walk.ts`. A parameter for it would be a way into the walk that only tests use.
