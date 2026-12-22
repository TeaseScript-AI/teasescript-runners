# Consumer reports

How the consumers record what they find: an error at its site and the facts its fix's code forms read (`error`,
`withFacts`, `diagnostics.ts`), a warning and the check it owes when the script runs (`warning`, `obligation`,
`storeWarning`, `warnings.ts`), the kinds `${...}` shows (`expected.ts`), the records a test run leaves out
(`left-out.ts`), and a store warning's proved origin (`origins.ts`).

Entry points: `error` and `warning`, called by `../operations/`, `../stores/` and `../../checks/`. Errors and warnings
go to `Consumers.diagnostics`. `warning` first tries `required`, which asks the route query
(`NarrowingRoutes.required`, `../../narrowing/routes.ts`) and, where it proves a route without a check, records a
compile error instead; external data at a use that takes no `null` is asked as that `null` (`takesNoNull`), and a
literal default's `null` beside no known kind is not asked
([r4-496](../../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-496)).

It reads the consumers' walk, the contract side and the narrowing routes; the sentences are `../../messages/`'s, which
read `originOf` here.

Rules: ADR 0021 rules 1.1 and 5.6; V30 §8 and §13;
[`contract.md#r4-162`](../../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-162) (a fact not
proved gives words, never a code form).
