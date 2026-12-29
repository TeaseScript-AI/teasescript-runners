# Retained state

`retained.ts` makes and changes the state the type core calls retained: what a solver run computes that a later run can
observe without a solver read. Module-local `WeakMap` memos elsewhere in the core, such as the consumers', are made
outside it. What may change in place is a closed list of kinds made here (`Retained.map`, `set`, `weakMap`, `weakSet`,
`record`, `arena`, `array`) and an owner's own fields, each change marked (`amend`); everything else `Retained` keeps is
plain data. With no instrument, as in production, they are the native structures and nothing is charged; a test installs
one (`withRetainedRecorder`, `tests/helpers/retained-instrument.ts`), which refuses any other write to retained state.
