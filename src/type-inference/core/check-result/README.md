# Check result

What the candidate route publishes from the core's answers: the plan's runtime checks, the warnings that owe them and
the refusals of what the slice does not cover yet.

Governed by:

- `docs/specifications/accepted-syntaxes-v30.md` §10 (function calls and arguments), §11 (function definitions), §17
  (return statements) and §18 (`otherwise`);
- `docs/decisions/0021-static-types.md`, rule 1.5 (per-call untyped parameters, defaults, and annotated
  parameter/result enforcement) and rule 1.10 (no false error, no silent acceptance: what the compiler cannot prove is
  checked when the script runs, with a warning). The core answers an untyped parameter from all its calls together, not
  per call, but for a store judged per call (`per-call-stores.ts`, accepted record r4-466 "A store per call"); that
  limit is why a check into an untyped function place declines the program (R1), but a return in a
  function whose parameters all have a written type, which takes its result's scalar check as a variable's (r4-504),
  and returns that disagree whatever a call passes, V30 §17's error (r4-556).

- `slice-index.ts`: the slice's statements, expressions and spans by site, a store's declaration (`DECLARED`), and the
  refusal of a construct outside the slice.
- `transfers.ts`: the values stored into a function's places (`Transfer`), their declarations and labels.
- `store-contracts.ts`: the contract each store's check reads (`Contracts`).
- `runtime-plan.ts`: the plan's runtime checks (`runtimeChecks`) and the lost-check gate.
- `literal-cell-checks.ts`: a collection literal's unproved cell checked where the literal is built when a form loses
  its value (V30 §12, ADR 0021 rules 1.3 and 1.7; #4461), and the regions refused where such a cell gets no place
  (`literalCellChecks`).
- `literal-cell-forms.ts`: the expression forms a literal cell's check may stand on (`CARRIED`, `ORDERED`), shared
  with the reservation before any pass (`../admission/literals/reserve.ts`), so that its imports do not reach the rules.
- `kept-checks.ts`: whether one type plan takes every value of another, as a kept check or a load of the same key does.
- `insertions.ts`: the refusals of an `add` or `addAll` whose list, element type or argument the route does not follow
  (#3706).
- `call-items.ts`: the proof that a receiver's initial items and inserts fit its inferred check in each call (#6475).
- `call-shapes.ts`: the errors of a built-in call in a shape V30 calls wrong, from its syntax alone by the rules the
  runtime shares, which the route gives ahead of its screen (#5697).
- `settled-receivers.ts`: the receivers whose items settle their element when the script runs: whether their adds
  publish an `AddCheckPlan` together, and the warning of each add whose comparison can fail (#3706, V30 §11).
- `settled-comparisons.ts`: which adds of such a receiver can fail their comparison: one another add, itself or its own
  batch may precede with an item of another kind at a path both hold (#6090).
- `null-reads.ts`: the property reads of a possible `null` the route gives ADR 0021 rule 1.9's error at, not its
  refusal (#4579).
- `constant-writes.ts`: the writes through a constant into its data (V30 §12, TSV004): an error, or a warning and the
  plan's `constantWrite` where the value may be a speaker or a handle. Their errors are told in place of a refusal.
- `observations.ts`: whether every use of a written union through untyped parameters and returned selections
  only observes it (r4-512).
- `otherwise.ts`: whether an `otherwise`'s fallback can run (TSV062).
- `tested-steps.ts`: whether the tested path of `is` finds something each time, nothing each time, or either
  (`TestedSteps`), by which the ways (`ways.ts`) count `null` among what it answers (V30 §13, ADR 0021 rule 4.6).
- `ruled-out-selections.ts`: the `.first`, `.last` and `.random` of a list or a set the fold knows empty that a check
  keeps from running, by the ways (`ways.ts`) and the length of a list known empty, where TSV043 is not given (V30 §§13, 16,
  #7135); `reached.ts`: the flow nodes reached from the entry of every region except startup, and from every label (ADR
  0022 §4.3), and the live nodes, reached from their region's own entry alone, by which a warning is reported.
- `conversion-operands.ts`: a conversion's value by the kinds that may reach it, `null` included, through `otherwise` and
  a read's exact store, cut to the proof at a read, and whether a way brings one that converts (V30 §13, #4960); read by
  the operand's admission and its error.
- `lengths.ts`: the known lengths a wait, a timer, a say's pacing or a show button's timeout cannot have (TSV010,
  TSV011).
- `argument-values.ts`: the values `takePhoto`'s tags, `askImage`'s filters, `askBooleans`' lists and a text prefill
  cannot have, written in the call or folded from what is written there; one read through a variable keeps the run's
  check, as a run may never bring it to the argument (TST004, TST005, TSV039, TSV043; V30 §20, §41, #7439).
- `media-values.ts`: the known values a play's options cannot have (TSV036).
- `own-handles.ts`: the refusal of a play written as a value with a block whose variable has a written type or may
  hold more than its handle, which the blocks read as their own handle or as the variable as #6421 decides.
- `answer-comparisons.ts`: an `askChoice` answer compared with a value no button returns (TSV046, V30 §19);
  `stored-asks.ts`: every `askChoice` stored into a variable that holds nothing else.
- `query-from.ts`: a script query's `from:` that names no file that runs something (TST006, V30 §41).
- `tag-picks.ts`: a `showImage tagged` no package image can match (TST002, V30 §41).
- `dict-keys.ts`: a dict literal's keys shown twice (TSV007).
- `held-names.ts`: which names the dict or the object of a variable can ever hold (V30 §40), for
  `../../missing-names.ts`, and through `AddedWays` for the ways it asks (`FilledNames.ways`); no other check asks it.
- `known-regexes.ts`: a regex literal that no search can use (TSV064, V30 §8).
- `start-values.ts`: a start value's `TSV055` where the analysis proves a list shown in `${…}` or a random element's
  receiver a list or set, a global's or a speaker property's (V30 §12, #5939), told with an operator's proved errors
  (`provedErrors`) and in place of the part refusal; and the start value refused by name by the type its startup check
  enforces, or where the plan has no check the type the analysis proved the value fits: a start value of more than
  literals with neither, or with one that leaves a part open (#4156's step 4).
- `storage.ts`: the errors of ADR 0021 rules 6.2 to 6.4 over the loads and saves of each literal storage key, and each
  key's type (`storageKeyDiagnostics`).
- `reader-differences.ts`: the properties in which two loads of a key that do not agree differ, for that error.
- `check-result.ts`: what the compiler consumes of the analysis (`coreCheckResult`).
