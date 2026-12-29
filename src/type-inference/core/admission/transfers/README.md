# Transfer deciders

How a decision reads the values the carriers transfer: a decider's groups and regions (`regions.ts`), the earliest
decider a transfer reads (`transferredDecider`, `transferred-decider.ts`), the written decider over a written type's
paths (`writtenDecider`, `written-decider.ts`), and a task's contributions to the held view (`heldInput`,
`held-input.ts`).

Entry points: `transferredDecider` and `writtenDecider`, called by the scan (`../scan.ts`); `heldInput`, called by
`../held.ts`.

It reads admission's state, the contract side, the value side's answers (`Values.valueItems`, through its pass),
`../../indexes/plus-index.ts` and `../../inherited/`; nothing of the consumers.

Rules: ADR 0021 rules 1.1 to 1.3, the earliest contribution in evaluation order deciding a path (`../scan.ts`).
