# Consumers

The parts of `Consumers` (`../consumers.ts`): free functions that take the walk first. `operations/` checks operands,
receivers and calls; `stores/` decides and checks stores; `reports/` records findings and answers whether a proof on
every way into a read, or the one the store that reaches the read alone carries (a copy, a scalar literal), discharges
a use (`proved.ts`, #4440, #4545); the files here name values, and say once what the only option of an `askChoice` may
be where it is read (`sole-option.ts`, for its check, the operand's gates and the refusal at a `return`). The
naming, property-presence, default-source,
copies-only reach, literal landing, quiet-proof, property-search and fix-fact (a read's presence, a site's expected
kinds) algorithms keep their memos in module-local `WeakMap<Consumers, …>` bindings keyed by the walk (#2797); the label
recipes alone stay on the walk (`Consumers.labels`), which a test oracle observes until #2801.

What governs it: ADR 0021 (`docs/decisions/0021-static-types.md`) §1, rules 1.2 and 1.7 (the type stores decide, host
data), and in `docs/specifications/type-inference-accepted-record/`:

- `stops-and-finishing.md`: r4-459 (a limit refuses the whole analysis); it supersedes r4-180 and r4-183, the restart
  after a stopped decision;
- `admission.md` r4-154 (rule A2 where a whole copy meets a place);
- `contract.md` r4-162 (words, not a code form, for a fact not proved);
- `solver-and-work.md` r4-44 (a decision on a component's completed solve).
