# Moments

One table of what each expression holds where it stands, and what each variable, parameter and result may ever hold.
One forward walk over the flow graph makes it, on the first question (`momentsOf`), once per program. **Nothing in a
compile asks it yet**; the older answers it is to replace, and in what order, are in
[ADR 0033](../../../../docs/decisions/0033-one-place-knows-what-a-value-may-be.md).

Two questions, two types, so that an answer to one is not taken for the other (`moments.ts`):

| Question | Ask | Where its meaning ends |
| --- | --- | --- |
| What does this expression hold, here and now? | `Moments.now(value, path)`: `HoldsNow` | Over every way that leads here and every call of the function it is in, not per call. |
| What may this variable, parameter or result ever hold? | `Moments.mayHold(place, path)`: `MayHold` | Its written type where it has one, whatever is stored today; else all that code that may run ever gives it (ADR 0021 rule 1.11), also where no way arrives, as after a call that ends the session. |

Both answer for code that may run, and for that alone. Code that cannot run gives nothing to either, and what stands in
it is `not known`: it is checked by itself (#7492). No answer here proves that code cannot run; `FlowNode.mayRun` says
that. One trace is left: a function that only a block that cannot run calls, beside running code, counts as code that
blocks run, so a stop may leave its variables wider.

An answer is one of three words. **`not known`** proves nothing: ask elsewhere, and never read it as "any kind" or as
"none". **`nothing`**: no value arrives. **`known`**: its kinds, and four marks beside them: `outside` (it may also be
data from outside, which decides no kind), `unsettled` (a copy of a written union's value: the kinds are all it may be
of, and none of them is decided), `unasked` (it is no `null` only by a test outside the body it is read in, V30 §13) and
`unmet` (no value passes the test before it: the kinds are the test's, for the code that is written there).

**A question about two values is one question.** Whether a value fits a place, or what meets in `a + b`, a reader never
finds out by setting one `now` against a `mayHold` or another `now`: after `put(1, 2)` and `put("a", "b")` each argument
is a number or a text, and only this table can come to know which came together (#2768). The first reader that needs such
a question adds it here.

`not known` is what a form the walk does not follow ends in: an expression no form in `expressions.ts` names, a part of
a value more than `DEEPEST` levels down, a variable that a node still finds changed after `PATIENCE` rounds, an element
that a test names by a key found only when the script runs, and all code that no way leads to or that cannot run. A new
form is therefore safe before it is precise.

## How the walk goes

- **Ways** (`walk.ts`, `work-queue.ts`). What holds is carried from node to node and joined where ways meet. A
  condition keeps two states, for true and for false (`FlowGraph.outcomeOf`), so no condition is walked by itself and a
  stop inside one ends what was tested before it. A test never closes a way: what rule 1.11 of ADR 0021 lets run is
  walked, also where no value passes the test. What a variable is there (`unmet`) ends where a way with a value joins.
- **Calls.** A callee is entered with what its code names, and the caller goes on with what the callee may have
  changed. Every call of a function enters the one body.
- **Stops** (`../flow-graph/stops.ts`). A block begins only where the script stops, with what holds there, and what
  blocks changed counts after every stop from which one of them may have run. A block that a block sets begins before
  the stops are asked again, so that a story of screens, each opened by a button of the one before, costs what its
  screens cost.
- **Values** (`values.ts`, `maps.ts`, `steps.ts`). A value is made once and never changed, so two equal ones are one
  object, and a join of two that were joined before is a lookup. That keeps the work in proportion to the script; its
  own counter is `momentSteps`.
- **Expressions** (`expressions.ts`, `types.ts`) say what each form gives, from the language's own tables
  (`operator-table.ts`, `method-categories.ts`), and `script.ts` where in the script each thing stands.

No function here calls itself over the source; those that call themselves go down a value, `DEEPEST` levels at most.

`tests/helpers/type-core/moment-watch.ts` sets the table against real runs: each value a script stores, passes or
returns must be one the table allows, and a run that watched nothing fails.
