# The new type checker: where to start

One screen, 40 lines at most. A new row means that another goes, or that the code comes to name the place by itself.

What each file answers stands in its first lines: `head -n 4 src/type-inference/checker/*.ts`. The rules of the language
are in V30 and [ADR 0021](../../../docs/decisions/0021-static-types.md), and why it works so in
[ADR 0033](../../../docs/decisions/0033-one-place-knows-what-a-value-may-be.md).

**The road of a script:**

1. `lines.ts` and `expressions.ts` read the syntax into a graph of steps (`graph.ts`). Nothing behind them reads syntax.
2. `solving.ts` goes through it again and again. One time through (`pass.ts`, `walk.ts`) only finds; between two,
   `settling.ts` and `naming.ts` make one choice that lasts, by the one door `choosing.ts`.
3. `judge.ts` says of each line whether what comes fits: never, perhaps or always.
4. `messages.ts` makes the errors and warnings of that, and `bodies.ts` the checks of the plan.
5. `plan-check.ts` holds the finished plan against what each line asks.

| I want to add | Start at | The type check then names | Nobody names |
| --- | --- | --- | --- |
| A form that is refused today | its `case` in `lines.ts` or `expressions.ts` | nothing | an instruction that `plan-reading.ts` does not know: it throws at the first script that has one |
| A kind of step | `Step` in `graph.ts` | `forms`, `steps`, `takers`, `bodies` | `literals.ts`, if it can be a fixed value, and `plan-reading.ts` |
| A way to go on or not | `Turn` in `graph.ts` | `walk`, `endings`, `index` | `branchesOf` in `bodies.ts` |
| A kind of value | `ArmKind` in `values.ts` | its row in `KINDS` | its words and its type in the plan (`showing.ts`), its written name (`TAKEN_TYPES` in `making.ts`), its operators (`operators.ts`), whether a text shows it (`asking.ts`) |
| What a line needs of a value | `Need` in `forms.ts` | its row in `asking.ts` | nothing |
| What a test proves | `Test` in `graph.ts`, `deciding.ts` | little | `stands.ts`, `coming-back.ts`, `returns.ts` |
| A rule for which store decides | ADR 0033 first, then `settling.ts` or `disputes.ts` | nothing | a law in `solve-laws.ts`, where the rule is one |
| A choice that lasts | `Choice` in `choosing.ts` | `choosing`, the tracer and its planted fault | `order.ts`, where two can come first |
| A limit | `docs/RESOURCE-LIMITS.md`, its own section | nothing | what it forgets may never make an error (`checker.test.ts`) |

Every case with its answer stands in `tests/type-core-production/checker/scripts.txt`. Write the answer first.
