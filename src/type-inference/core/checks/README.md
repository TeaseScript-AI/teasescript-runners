# Checks

One consumer check outside `../consumers/`: `choiceValues` (`interactions.ts`), the kinds a button returns and a
choice's values, and with it `heldChoiceObject` (`choice-objects.ts`), the properties of a choice object that a variable
or a collection holds, both as the runtime's check of a choice takes them (V30 §19, TSR052).
`../consumers/operations/operations.ts` calls it for an interaction with a choice's evidence; it records through
`../consumers/reports/` (`error`, `warning`, `obligation`) and reads admission's kind predicates and the consumers'
names.
