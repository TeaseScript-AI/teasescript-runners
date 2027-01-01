# Literal admission

A literal's and a list join's elements: the type all of a literal's elements fit at one path (its cell, `cell.ts`), the
check that a literal's elements have one type (`literalElements`, `elements.ts`) unless they are a form field's options
(`isFormOptions`, `form-options.ts`), a join's right operand against the
left operand's element type (`joinElements`, `join.ts`), the parts of a mixed error's sentence
(`mixed-sentence.ts`), and the literal cells checked where their literal is built, decided before any pass reads a
cell's type (`reserveCells`, `reserve.ts`, #4551), which `analyseCore` (`../../answers.ts`) calls while it indexes.

Entry points: `Admission.literalElements` and `Admission.joinElements` (`../../admission.ts`), which `Consumers.check`
calls with its reporters; `literalChildren`, `offendingAt`, `siteAt` and `storesAt` (`stores.ts`) through `Admission`;
the cell functions from `../scan.ts`.

It reads admission's state, the contract side and `../../inherited/`. It reports a mixed literal or join only through
the callbacks the consumers pass (`mixed` and `mixedJoin`, `../../consumers/stores/mixed.ts`) and imports nothing from
the consumers.

Rules: ADR 0021 rules 1.1 and 1.3; V30 §12, §16 and §40.
