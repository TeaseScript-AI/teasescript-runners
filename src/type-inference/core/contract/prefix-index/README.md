# Prefix index

A prefix's whole stores, which every key below it shares, and the layers below them through which a read finds a path's
sources. `stores.ts` gives a prefix's stores and the copy rings that cut them, `layers.ts` the layers and the reads
through them, `summaries.ts` a read's items, count and presence from the layers, and `tries.ts` the persistent tries the
layers are made of.

Entry points: `prefixStores` and `prefixWork` (`stores.ts`) and the summaries (`summaryItems`, `summaryCount`,
`summaryPresence`, `offendingStores`), called from `../../contract.ts` and `../key-contract.ts`; `replayLayer` from
`../../answers.ts`.

It reads the contract side, `../../definitions.ts`, `../../exact-path.ts` and the solver; nothing of admission, the
value side or the consumers.

Rules: [`sharing.md#r4-251`](../../../../../docs/specifications/type-inference-accepted-record/sharing.md#r4-251) (a
deep read forwards through a singleton layer).
