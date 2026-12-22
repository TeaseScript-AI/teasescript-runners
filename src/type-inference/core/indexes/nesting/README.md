# Nesting

The parts of the nesting index (`../nesting.ts`, #2764): a cycle that nests a list, set or dict deeper on each turn is
cut one level below what enters it. Governed by
[ADR 0021](../../../../../docs/decisions/0021-static-types.md) rule 1.1 (where the cut lands) and rule 1.7 (the cut's
answer: a value known only when the script runs), and by
[r4-455](../../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-455) (routes, levels, the cut).

- `routes.ts`: the routes: the stores the contract reads, from a producer into a receiver.
- `levels.ts`: what a value brings by itself, read from the contract's own dispatch and tables.
- `components.ts`: strongly connected components and the positive-cycle test.
