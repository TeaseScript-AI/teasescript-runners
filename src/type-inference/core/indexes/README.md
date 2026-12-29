# Indexes

The pass's indexes of the program: the guard index (`GuardIndex`, `guards.ts`), which reads a test guards and which also
makes the narrowing queries; the handler index (`HandlerIndex`, `handlers.ts`), the keys a timer, media or button block
may store and whether one may have been registered before a node runs; the places whose type may rest on code that
cannot run (`restingOnDeadCode`, `dead-stores.ts`); and the `+` index (`plus-index.ts`), a closed term's objects.

Entry points: `GuardIndex` and `HandlerIndex`, made by `createPass` (`../answers.ts`) in an analysis; `marked`
(`guards.ts`), called by the contract side, admission and the exact path; `restingOnDeadCode`, called by
`DefinitionIndex.restsOnDeadCode` (`../definitions.ts`), which keeps its answer; `indexedPlus`, called by
`../contract/operations.ts` and `../values.ts`.

It reads the program, the definitions, `../narrowing/` and `unknownItem` (`../contract/kinds.ts`), and the contract's
`+` index through its pass; nothing of admission or the consumers.

Rules:
[`contract.md#section-3-2-guarded`](../../../../docs/specifications/type-inference-accepted-record/contract.md#section-3-2-guarded)
(a guarded read's items are marked); the exact path's condition X7 (`../exact-path.ts`) reads the handler index.
