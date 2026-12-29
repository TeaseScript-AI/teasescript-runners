# Flow graph

The parts of `buildFlowGraph` (`../flow-graph.ts`): the core's control-flow graph, built from the ASTs, not from the
plan, with every expression a node in evaluation order, so a definition and a read compare by dominance. `statements.ts`
and `expressions.ts` walk the source, `calls.ts` resolves calls and file transfers, `callables.ts` lists who can enter
whom (`FlowGraph.entrances`, which every such question reads) and finds from it what is recursive and what blocks reach,
`liveness.ts` decides liveness, defaults and returns, `literals.ts` gives literal facts, and `dominators.ts` the
dominators. `live-paths.ts` gives the nodes a live way from a fact's establishment passes before it
reaches a read (`liveCorridor`), which narrowing asks. `may-run.ts` decides which nodes may run by ADR 0021 rule 1.11's
list, beside liveness: from what the source writes with literals and switch names alone (`admittedSource`), a switch
name by the collector's switch reads (`switchReads`).

Facts for a walk that carries what is known along the ways, so that it reads no syntax: `stops.ts` says at which nodes
the script waits or a block may start (`stopsOf`): every place where the plan has one (`planWaits`, `blockStartAfter`)
but for a timer whose written length above zero the plan loses in a temporary, and more, since only the lowering knows
which values get an instruction of their own and that a lock call asks for its `password:` itself; `endings.ts` where a
region's code may end the running file, so where a file's caller goes on (`FlowGraph.endingsOf`); `FlowGraph.testAt`
gives the test an expression decides, and `FlowGraph.outcomeOf` the condition's value on an edge out of it. The tests
compare the stops and the ends with the plan's for the forms their corpus has (`type-core-flow-programs.ts`), so a new
behaviour inside a kind that stands needs a program there: no comparison finds a form that nobody wrote.

Entry points: `buildFlowGraph` and `dominators`, called by `CoreProgram` (`../program.ts`) once per analysis; tests also
call `buildFlowGraph`.

It reads the syntax, the language's shared modules, `../../narrowing-shapes.ts` and the collector's switch reads; no
answer of the analysis.

Rules: V30 §6 (a range a loop goes through has whole-number bounds); ADR 0022 §6 (the order a session sets up globals
and speakers); ADR 0021 rule 1.11 (what may run).
