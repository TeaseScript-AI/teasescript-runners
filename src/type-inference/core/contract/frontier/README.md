# Pushed-read frontier

The parts of `../frontier.ts`: a read below a push (`p1 = p1.q`, a copy cycle through a projection), answered as the
join of the leaves its producers reach over a finite producer graph of the pass (#1655). `nodes.ts` makes the graph's
nodes and goals, `walk.ts` advances and drains them, `routes.ts` holds its decisions and routes, and `shapes.ts` the
receiver shapes.

Entry points: outside this folder only `../frontier.ts` imports these, and its modules import one another; the contract
side calls its `pushedRead`, `pushedSlot` and `pushedValueSlot` (`../key-contract.ts`, `../levels.ts`, `../objects.ts`).

It reads the contract side (`../literal-index.ts`, `../ingress.ts`, `../kinds.ts`), `../../indexes/` and
`../../positions.ts`; a slot is built as shared work and its answer kept for the pass (`frontier.reads`). A build that
declines or stops drops its unfinished goals and pending work (`rollback`); a declined slot stays in `frontier.reads` as
`null`, and its reason is counted (`frontier.declines`).

Rules: [`contract.md#r4-396`](../../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-396) (a
finite producer graph from empty sets) and
[`solver-and-work.md#r4-349`](../../../../../docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-349)
(shared work).
