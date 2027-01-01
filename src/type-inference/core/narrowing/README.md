# Narrowing

The narrowing definitions and the route query. A null test or a type test of a stable path defines it at a branch entry
or in a right-operand region; a read takes its nearest (`NarrowingIndex`, `narrowings.ts`) unless an event after it
drops it (`NarrowingEvents`, `events.ts`); where a loop lies at the definition, at the read or between them, an event,
where the definition, the read or it is in or at a loop, only on a live way from the definition to the read that does
not pass the definition again (`liveCorridor`, `../flow-graph/live-paths.ts`, #4251), another by the span between them
and a call by its own policy, for a definition whose code and query stay within that walk's bound; past it, as before
#4251, any event between them in dominator order or in a loop around the read that the definition does not lie in, a
store whose value keeps the tested kinds excepted (#5115). Within the analysis bound, a call is an event only where it
may run a store of the path (`DefinitionIndex.callEvents`, `../definitions.ts`). Whether a read makes that walk's query,
and gets its own environment key for it, is one test (`#queries`); where an earlier condition answers first, a failing
join way or a reference receiver's `unmodelled` (the solver's, which the environment cannot ask), the key stands
without a query. The
route query (`NarrowingRoutes`, `routes.ts`, with the `route-*.ts` files and `statement-tree.ts`) finds a route without
a check by which a `null` or a written union's member reaches a use; a written type that holds `null` certifies its
`null` at a host value's store and at a parameter's entry, on a straight run to the use, where the query without it
found no route (`#writtenCertificate`). A `while` whose body's entry narrows a direct name, which a live `break` leaves,
and whose every live way out holds the name not `null`, closes its routes as a test does (`LoopExits`, `loop-exits.ts`,
r4-473): its false edge by the condition's falsity, each `break` by a fitting store or an admitted test on its own way
(`loop-exit-admission.ts`), solved forward with `src/plan/dataflow.ts`, an inner `while` once per name as its effect on
each proof bit.

An event of a definition is a store to a key it depends on, or a call that may run one: the tested path's key with the
keys below it, its prefixes' own, each index or key variable's, and, where a step is named `first` or `last` and reads an
element, that of an object's own field of the name, whose value the same read may give (r4-581, `#fields`). A change of a
collection the path reads an element of is one too. Another narrowing never is, nor, where the kinds asked are known, a
store to the tested path that keeps them (r4-129).

A join's proof (`NarrowingProofs`, `proofs.ts`) is a definition at a join of what each live way's parts allow, with the
proof around it, held where each part holds on its way (`NarrowingEvents.holds`). `kind-bits.ts` gives a proof's kinds
as bits. No read's answer takes it: only the proof query does (#4440). A `while`'s falsity is a definition at its way
out past a false condition like any branch's test (V30 §13), though that way out is no guarded region
(`GuardUse.falseExit`).

The validity query (`validity`, `validity.ts`, #7239) says of a read at a point: `held`, the kinds the proof's parts at
the read leave where each holds at the point (`provedParts`); `clear`, where no test anywhere names its root;
else `undecided`. Absence comes from the test inventory (`testMentions`, `mentions.ts`): one walk of the files as
written (`syntaxNodes`, `src/parser/syntax-nodes.ts`), before reach or outcome, marking each type test's, null
comparison's and `switch` subject's root. No production reader asks it yet.

Entry points: `GuardIndex.narrowing` and `GuardIndex.narrowings` (`../indexes/guards.ts`) make the index and the pass's
queries; `../values.ts` reads `narrowedItems`. The proof query (`provedAllowed`,
`proof-query.ts`) reads `NarrowingProofs` and the binding a read's chain takes its narrowing by
(`Values.stableBinding`). `provedFits` (`../consumers/reports/proved.ts`) asks it, and after the analysis a
conversion's operand (`Answers.provedAllowed`, `../check-result/conversion-operands.ts`). Where no part of a read's
proof holds, `provedThrough` asks `NarrowingEvents.reachingStore` for the whole store of its location
that reaches it alone, judged by `holds`, and takes the proof of the copy or the kinds of the literal it stores, where
that value runs no code: a text with an interpolation keeps the read's answer (#4545); a conversion's operand asks it
for the value a read takes (`Answers.exactStore`).
In an analysis the route query is asked only by `required` (`../consumers/reports/warnings.ts`), which makes the compile
error in place of the warning; after it, a conversion's operand asks whether a route brings a kind (`Answers.routeBrings`,
#4960); tests also ask it directly.

It reads the definitions and the flow graph, and through its pass the value side's answers and the contract; it imports
nothing from the contract side, admission or the consumers.

Rules: ADR 0021 rules 5.4 to 5.6; V30 §13;
[`contract.md#r4-403`](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-403),
[`contract.md#r4-129`](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-129),
[`contract.md#r4-444`](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-444),
[`contract.md#r4-451`](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-451),
[`contract.md#r4-460`](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-460) and
[`contract.md#r4-523`](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-523).
