# Flow graph

The parts of `buildFlowGraph` (`../flow-graph.ts`): the core's control-flow graph, built from the ASTs, not from the
plan, with every expression a node in evaluation order, so a definition and a read compare by dominance. `statements.ts`
and `expressions.ts` walk the source, `calls.ts` resolves calls and file transfers, `callables.ts` finds recursion and
what blocks reach, `liveness.ts` decides liveness, defaults and returns, `literals.ts` gives literal facts, and
`dominators.ts` the dominators. `live-paths.ts` gives the nodes a live way from a fact's establishment passes before it
reaches a read (`liveCorridor`), which narrowing asks.

Entry points: `buildFlowGraph` and `dominators`, called by `CoreProgram` (`../program.ts`) once per analysis; tests also
call `buildFlowGraph`.

It reads the syntax, the language's shared modules and `../../narrowing-shapes.ts`; no answer of the analysis.

Rules: V30 §6 (a range a loop goes through has whole-number bounds); ADR 0022 §6 (the order a session sets up globals
and speakers).
