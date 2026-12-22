# Consumer stores

The store rule, each store fitting its destination's written or decided type: each admitted store's check and a key's
decision on demand (`stores.ts`), the stores at a key a stop left undecided, checked against its complete type where
admission proves one (`enclosing.ts`), the marks a store
or a literal admission decides no type for leaves (`fresh.ts`), mixed literals, joins and `askChoice` answers
(`mixed.ts`), and what reaches a place only through copies (`reach.ts`).

Entry points: `admittedStores`, `decide`, `requiredStores`, `mixed`, `mixedJoin` and
`mixedChoices`, called by `Consumers` (`../../consumers.ts`); `bindingsOf` (`bindings.ts`), called by
`../../messages/stores.ts`.

It asks admission for each decision (`Admission.decide`; its own `decide` charges and records it) and reports through
`../reports/`; it decides no place itself.

Rules: ADR 0021 rules 1.1 and 1.3; V30 §11, §13 and §19;
[`admission.md#r4-154`](../../../../../docs/specifications/type-inference-accepted-record/admission.md#r4-154);
[`stops-and-finishing.md#r4-180`](../../../../../docs/specifications/type-inference-accepted-record/stops-and-finishing.md#r4-180) and
[`stops-and-finishing.md#r4-183`](../../../../../docs/specifications/type-inference-accepted-record/stops-and-finishing.md#r4-183).
