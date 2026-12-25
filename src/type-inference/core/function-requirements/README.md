# Function requirements

What each function's body requires of each of its parameters (`functionRequirements`, `derive.ts`; the records,
`model.ts`): the values that depend on the parameter inside the program (its reads, a copy into a variable only it
writes or into a local variable with a written type, a literal holding it, a value an operator or method makes from it,
a call's result), and one record per use of each, by what the use requires of the value's kind and what enforces it when
the script runs. A resource limit (`docs/RESOURCE-LIMITS.md`) is no such requirement: it can fail at any use, one of
form `none` too, as for a value of any written type (`TSR084` at a shown value's notation). A written type is a
requirement, never the end of dependence: where this index cannot follow the value past it (a written global, a part
reached through an owner), the store is fixed only where the written type is one scalar kind, else `unsupported`. A use
the table has no row for is `unsupported`, never skipped; `relational`, `parameter-store` and `captured` are uses whose
requirement is not one at their own site. The records describe the body only: no call's argument, no answer of the
analysis and no runtime check is read or made here.

Three entry points read an indexed `CoreProgram` (`../program.ts`).

- `functionRequirements` gives this index's tests every record of every parameter.
- `directRequirements` gives `composeDirect` a parameter's own records (its assignments and its reads' uses) and
  two flags for the records beyond its reads, each place beyond made once however many parameters reach it.
- `immediateRequirements` gives `../check-result/observations.ts` one consumption's record without following
  dependencies.

It reads the program's graph and indexes (`consumersOf`, `projOf`, `opOf`, `occurrenceOf`, `placeBySite`), the flow
graph's nodes and regions, the written types (`../contract/terms.ts`) and the command operand table
(`../slice-syntax/operand-rules.ts`); it charges every step to the program's work ledger (`indexSteps`).

Rules: ADR 0021 rule 1.5 (a parameter without an annotation: the compiler works out once, from the body, what the
function requires of it, and checks every call against that); V30 §11.

`compose.ts`, `composeDirect`: for each parameter without a written type that the body does not assign to, and whose
body-requirement walk reaches no store into a parameter (`DirectRequirements.storesParameter`), each call's
argument (`Arrivals.callsOf`, `../invocations/arrivals.ts`) and the default, judged through the callback `FunctionPlaces` gives
(`answers.guardedRead`), against the closed rows of a direct use (a condition, a `repeat` count,
an operator's operand, a store, a result or an argument of a written type): a use every call fits or leaves unknown,
and the default fits, is judged per call (accepted record [r4-466](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-466)).
An argument that reads another such parameter outside its tests' guard regions (a relay, r4-466) stands for that
parameter's values: the relays are composed by
their strongly connected components (`../indexes/nesting/components.ts`), producers first, so a cycle's members share
one union; a parameter that relays is covered where every parameter it relays to is. It makes no message and no check;
publication does.
