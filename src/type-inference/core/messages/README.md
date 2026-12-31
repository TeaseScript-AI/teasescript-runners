# Messages

The sentence parts of the core's diagnostics, which `../messages.ts` (`coreMessage`) puts
together: a warning's first sentence and fix (`warnings.ts`), an error's sentence and fix
(`errors.ts`), a number beside a duration, its test and its fix (`duration-numbers.ts`), a sum of a date or a moment
without its unit or in the wrong order (`date-sums.ts`), the names and storage keys whose uses decide whether a wider
type compiles (`name-uses.ts`), the way from text or a number to the type of the value beside it (`other-types.ts`),
which values read a variable or stand in an ask's question (`operand-roles.ts`),
the asks without parentheses, what each took and the examples of an ask in a condition (`asks.ts`), a cause's sentences
(`causes.ts`), the store rule's subject and fix (`stores.ts`), the code forms a fix offers (`code-forms.ts`), how a
message names the source (`site.ts`), types and values in words (`words.ts`), and the storage rules' sentences
(`storage.ts`).

Entry points: production code outside this folder enters through `../messages.ts` (`coreMessage`, called by
`../check-result/check-result.ts`); the modules here import one another, and tests import some of them directly.

It reads a diagnostic's record and the source text, and two side records the consumers keep beside a diagnostic's rule,
never in it: the load with a default that a store warning's fix names (`originOf`,
`../consumers/reports/origins.ts`) and a copy-decided store's
declared bindings (`bindingsOf`, `../consumers/stores/bindings.ts`). Its other value imports from the core are helpers,
constants and memos: `fits` (`../admission.ts`), `REFERENCE` (`../contract.ts`), `propertyName` (`../program.ts`),
`declaredProperty`, `measuresLength` and `selectsElement` (`../method-categories.ts`), `staticTypeOfPlan`
(`../storage/plan-types.ts`), and `Retained` with `retainedModule` (`../retained/retained.ts`).

Rules: [`docs/DIAGNOSTICS.md` "Messages"](../../../../docs/DIAGNOSTICS.md#messages); ADR 0021 rules 1.4 and 1.9; V30 §8,
§13, §18 and §19;
[`contract.md#r4-171`](../../../../docs/specifications/type-inference-accepted-record/contract.md#r4-171) (a type
suggestion is a type at the type position).
