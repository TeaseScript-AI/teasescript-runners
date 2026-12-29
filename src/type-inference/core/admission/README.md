# Admission

Which type each unwritten place takes: the earliest eligible store in source order decides a place's path, a written
type decides its domain, and a copy of a written binding brings that type. It also finds the stores that conflict with a
decision, which the next pass leaves out, and the boundary checks of external data; it records no diagnostic itself.

Entry points: the `Admission` class (`../admission.ts`), in an analysis one per pass, made by `Consumers`; its methods
call the functions here. A memo that one file alone uses is kept in that file, in a module-local `WeakMap` keyed by the
`Admission` (as `classes.ts` keeps the written types' names). `tests/type-core/type-core-public-fields.test.ts` holds
the closed list for `Admission`, a few such memos included: a name it refuses belongs in the file of the one algorithm
that uses it, or on the list with its reason. `decide` (`decision.ts`) gives one place's decision at a path, from
`scanAt` (`scan.ts`); `publish` (`boundaries.ts`) publishes the boundary checks. `literals/`, `transfers/` and
`landings/` hold the literal, transfer and copy-landing parts.

It reads the contract side and the value side's answers (`Values.valueItems`) through its pass, and `../inherited/` for
copies' inherited types; it imports nothing of the consumers.

Rules: ADR 0021 rules 1.1 to 1.3, 1.5 (an unwritten parameter's default) and 1.6 (source order); V30 §13 and §16;
[`admission.md#section-5-a2`](../../../../docs/specifications/type-inference-accepted-record/admission.md#section-5-a2),
[`admission.md#r4-154`](../../../../docs/specifications/type-inference-accepted-record/admission.md#r4-154),
[`admission.md#r4-375`](../../../../docs/specifications/type-inference-accepted-record/admission.md#r4-375) and
[`sharing.md#r4-72`](../../../../docs/specifications/type-inference-accepted-record/sharing.md#r4-72).
