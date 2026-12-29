# Copy landings

Where copies land paths in a place: whether copies land a path (`landed`), the place whose inherited type a place's is
at a path (`passThrough`, both `landed.ts`), and the pass's `Inheritance`, where copies of written types land through
copies' landings, with the paths they land below a prefix (`inheritance`, `landedBelow`, `inheritance.ts`).

Entry points: `inheritance` and `landedBelow`, called by `../decision.ts`, `../groups.ts`, `../admitted.ts` and
`../literals/elements.ts`; `landed`, `passThrough` and their key forms, called by `../../inherited/inherited.ts`.

It reads admission's state, the `ReceivingDomain` through its pass, the contract side and `../../positions.ts`; nothing
of the value side or the consumers.

Rules: ADR 0021 rule 1.3 (a copy of a binding with a written type keeps that type).
