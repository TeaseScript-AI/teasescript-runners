# Contract

What a read of a key may see when the exact path does not answer it: the join of the key's stores, its prefixes' stores
and its literals, or its written type, which keeps only the stores' marks and emptiness (`keyContract`,
`key-contract.ts`). A key's contract is one demand per pass (`contractOf`).

Entry points: the `Contract` class (`../contract.ts`), one per pass in an analysis; most of its methods delegate to a
function of the same name here, such as `contractOf`, `contractRead` and `receiverKinds` (`key-contract.ts`).
`frontier/` answers the reads below a push, `prefix-index/` a prefix's stores and layers, `written-source.ts` what a
value still is as written, `option-edits.ts` whether a store may have changed a form field's menu. Admission and the
consumers also use its key cursors (`key-ids.ts`), labels (`labels.ts`) and written types as terms (`terms.ts`).

It reads the definitions (`../definitions.ts`), the exact path, `../indexes/` and the solver, and, through its pass, the
value side's `Values.narrowingMark` and `Values.proofOf` (`classes.ts`) and `Values.valueItems` (`gather.ts`,
`literal-index.ts`, `value-kinds.ts`); from `../values.ts` it imports only the type `ReadRoute`. It imports nothing from
`../admission/` or `../consumers/`. Its modules call one another through `Contract` where a direct import would close a
value-import cycle, which `check:imports` refuses; type-only imports between them remain.

Rules: ADR 0021 rules 1.7 (a value the compiler cannot know), 1.8 (operations) and 2.6 (a typed default,
`written-default.ts`); V30 §19 (choices);
[`contract.md#section-2-f12`](../../../../docs/specifications/type-inference-accepted-record/contract.md#section-2-f12),
[`contract.md#r4-215`](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-215),
[`sharing.md#r4-15`](../../../../docs/specifications/type-inference-accepted-record/sharing.md#r4-15),
[`sharing.md#r4-23`](../../../../docs/specifications/type-inference-accepted-record/sharing.md#r4-23),
[`solver-and-work.md#r4-44`](../../../../docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44)
and
[`solver-and-work.md#r4-196`](../../../../docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-196).
