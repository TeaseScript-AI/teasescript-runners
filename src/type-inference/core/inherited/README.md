# Inherited types

The written type a copy of a written binding brings into an unwritten place, as one service the solver and admission
share: each key's inherited type is a proof of the pass's solver (`inheritedProofOf`, `inherited.ts`), and the pass's
`ReceivingDomain` (`receiving-domain.ts`) holds what its runs found. `waiting.ts` joins the decisions that wait on each
other through copies; `reads.ts` runs one read now or yields it to the solver.

Entry points: `ReceivingDomain`, made by `createPass` (`../answers.ts`) in an analysis and read through `Admission`'s
getters; `copyGraph`, `inheritedProofOf` and `read`, called by `../admission.ts`; `inheritedAt`, `drive` and
`optionalOf`, called by `../admission/`.

It reads admission's state, the contract side, `../admission/landings/` and, through its pass, the value side's
`Values.valuePosition` and `Values.valuePositionAt` (`inherited.ts`); nothing of the consumers.

Rules: ADR 0021 rule 1.3;
[`admission.md#r4-375`](../../../../docs/specifications/type-inference-accepted-record/admission.md#r4-375) (one
solver-facing A4 service).
