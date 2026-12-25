# Moments

One table of what each expression holds where it stands, and what each variable, parameter and result may ever hold.
One forward walk over the flow graph makes it, on the first question (`momentsOf`), once per program. **Nothing in a
compile asks it yet**; the older answers it is to replace, and in what order, are in
[ADR 0033](../../../../docs/decisions/0033-one-place-knows-what-a-value-may-be.md).

Two questions, two types, so that an answer to one is not taken for the other (`moments.ts`):

| Question | Ask | Where its meaning ends |
| --- | --- | --- |
| What may this expression hold, here and now? | `Moments.now(value, path)`: `HoldsNow` | Over every way that leads here and every call of the function it is in, not per call. |
| What may this variable, parameter or result ever hold? | `Moments.mayHold(place, path)`: `MayHold` | Its written type where it has one, whatever is stored today. Without one, and for a part that a written type leaves open, as `object` does its properties and `list` its elements (V30 §11, §12): all that code that may run ever offers it (ADR 0021 rule 1.11), a store that does not fit included, and also where no way arrives, as after a call that ends the session. What type the place takes (rules 1.1 and 1.6) is a third question, not answered here. |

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
- `unsettled`: it is a copy of a value of several kinds beside `null`, of a written union or of a part that a written type
  leaves open, or tests on different ways leave several kinds. None of them is decided. The mark stands on the copy, not
  on the value that was copied.
- `unasked`: the body it is read in found it so. A test around the call may be all that rules out a `null` or another
  kind, and the body does not inherit that (V30 §13), so ask what the variable may hold.
- `unmet`: no value passes the test before it. The kinds are the test's, for the code that is written there.

**A question about two values is one question.** Whether a value fits a place, or what meets in `a + b`, a reader never
finds out by setting one `now` against a `mayHold` or another `now`: after `put(1, 2)` and `put("a", "b")` each argument
is a number or a text, and only this table can come to know which came together (#2768). The first reader that needs such
a question adds it here.

`not known` is what the walk ends in where it does not follow a form, so a new form is safe before it is precise:

- an expression that no form in `expressions.ts` names. An everyday one is a load whose type is written neither for its
  target nor for its key nor for the variable that is its default, unless the default is a plain literal. The run checks
  a load by a type that also counts what code that cannot run stores (#7492);
- a part that the value does not have, and a variable that no running code fills;
- an element selected by a computed key beyond a plain variable;
- a part that a written type leaves open, once a value that is not known, or a whole one from outside, came to it;
- the 14th level (`DEEPEST`) and deeper of a value of more than 14, itself the first, also where the script writes it
  out (#8833);
- the fifth level and deeper of a value of more than five that comes to a place only after the node that gives it was
  asked again more than 8 times, a third of `PATIENCE`, unless the place already has one as deep. A tree that a helper or
  a loop builds of its own results is a level deeper on each round, and must end before the walk gives up on it. The walk
  cannot tell such a level from a value that the script writes out and that comes as late (#8833);
- a variable that a node still finds changed after `PATIENCE` rounds: in a long chain of copies in a loop, in a long ring
  of functions that each call the next, or in a long run of calls that goes back to functions called before in no order;
- code no way leads to, except that a call which always ends the session gives `nothing`. The stores after the call
  still count for their places (ADR 0021 rule 1.11).

A test that the walk does not follow, as one kept in a variable, leaves the answer as wide as before, without a word.

## How the walk goes

- **Ways** (`walk.ts`, `work-queue.ts`). What holds is carried from node to node and joined where ways meet. A
  condition keeps two states, for true and for false (`FlowGraph.outcomeOf`), so no condition is walked by itself and a
  stop inside one ends what was tested before it. A test never closes a way: what rule 1.11 of ADR 0021 lets run is
  walked, also where no value passes the test. What a variable is there (`unmet`) ends where a way with a value joins.
  What many functions, blocks and timers set in one object, each its own field, is one change to whoever reads it: a
  visited node whose turn has passed waits until the sweeps over the others are done, then the calls that wait go on,
  and then the nodes that read what a variable ever takes are asked again.
- **Calls.** A callee is entered with what its code names, and the caller goes on with what the callee may have
  changed. Every call of a function enters the one body. The first few that enter it another way than before wait for
  what it leaves then, the others go on with what it left so far. A call costs as many steps as it has files to start or
  parameters to fill, so n calls by a pattern that names n files cost n times n. The analysis reads most calls of a
  function that only gives back its argument as that argument (`identity-view.ts`), and those enter no body: where
  another call does enter it, the body holds what any call of it gives.
- **Paths** (V30 §5, §13). A copy shares its source's tests by relative path, including stable selections.
  A list or object literal prefixes those paths with the cell or field a later read asks for. A variable index
  can name a fixed cell when it still holds a literal position at the read. A dict literal remembers entries by
  text key after its last computed key, which may have replaced any earlier entry. A write to a key invalidates paths
  using that key in every copy. A write to the collection affects that copy alone. A path is read, or changed,
  where its last key has run. When code ran since it named its variable, it may still lead through that variable,
  or have left it at a copy or a speaker. The walk does not ask which: a read
  gives what stood there before joined with what stands there now, and a change is joined with no change at all. A list
  position chosen before that code, as `last`, may then be any.
- **Speakers** (`speakers.ts`, V30 §37). The value of a speaker is its name, so every copy leads to the same fields, and
  each field of each speaker is a place of its own, as a variable is. A store through the speaker's own name is followed
  from node to node. Of one through another name, a list or a parameter, every value counts at every read, whenever it
  is stored. The walk gives of a field only the speakers that it may hold, and else `outside`; once it has ended,
  `SpeakerFields.read` says what the stores leave there. A property that a speaker's block does not declare is in none
  but `player`: a store that may meet such a speaker is checked, and is an error where it can meet no other.
- **Stops** (`../flow-graph/stops.ts`). A block begins only where the script stops, with what holds there, and what
  blocks changed counts after every stop where any block may run: the walk keeps one sum for all blocks, so the change of
  a block that is set only later counts too, and code after a label that a block's `goto` leads to counts as a block's.
  A wait inside a block counts as a stop where the other blocks run, though blocks run one at a time. A timer that was
  stopped still counts, and so does the block of a button that was removed and a timer that a `goto` of its file ended.
  Of the values that a block stores in one variable each counts, not only the last. All this is too wide, never too
  narrow. A block that a block sets begins before the visited nodes that wait, so that a story of screens, each opened
  by a button of the one before, costs what its screens cost.
- **Values** (`values.ts`, `maps.ts`, `steps.ts`). A value is made once and never changed, so two equal ones are one
  object, and a join of two that were joined before is a lookup. That keeps the work in proportion to the script, but for
  what the calls cost (above), a chain of copies in a loop, a ring of functions and calls in no order, which cost up to
  `PATIENCE` rounds, and n keys that run code in one path, which come near n times n. Its own counter is `momentSteps`.
- **Expressions** (`expressions.ts`, `types.ts`) say what each form gives, from the language's own tables
  (`operator-table.ts`, `../operation-rows/gives.ts`, `method-categories.ts`), and `script.ts` where in the script each
  thing stands. Even for unknown operands, a successful operation gives only the kinds its rows allow.
  For `askForm`, the walk and the plan use `formOf` in `forms.ts` on the fields at the ask. Where a descriptor
  leaves the reply open, the receiving store checks it.
- **Lines** (`sources.ts`, TRIAL). Which store brought a value the walk does not keep. Where a message needs it, the walk
  goes once more, over the same values, and each store of a variable that the message is about puts its number on what it
  brings (`Value.by`). No answer comes of that second walk: where it ends in another value than the first, no line is
  known. Which store decided a type is read off the stores in their order (`takes.ts`, `Trail.decider`).
- **Stores** (TRIAL). `takes.ts` says what each place takes in each kind of call, `in-call.ts` and `views.ts` what an
  expression gives there, `ways.ts` which nodes such a call comes to and which it surely comes to, and `verdict.ts`
  holds each store to them. A store ends with a word (an error, a warning, a check) or with an account of `evidence.ts`,
  the only file that can make one; it says for each what shows it and how a play finds a false one. The walk joins the
  ways of `if hasKey` and `if not hasKey`; `branches.ts` says what a store behind the one never brings behind the other,
  so that it decides nothing there. The check stays.

No function here calls itself over the source; those that call themselves go down a value, `DEEPEST` levels at most, or
to a value that stands at the same node (`Walk.#read`).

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
