# Consumer operations

The consumers' checks of operands, receivers, projections, calls' signatures and uses (`uses.ts`), and of fallbacks and
defaults; the kinds an operator's operand proves by its form (`proved-kinds.ts`). The property-presence and
default-source checks keep their memos in module-local `WeakMap<Consumers, …>` bindings keyed by the walk (#2797).

What governs it: ADR 0021 (`docs/decisions/0021-static-types.md`) §1, rules 1.2 (`null`), 1.4 (an object's
properties: a store of one its literal lacks), 1.5 (functions' results and unwritten parameters' defaults) and 1.8
(operations, by their operands' known types); §7, rule 7.2 (a `default:`).
