# Native values

Values that live on the JavaScript side (#1694): arrays, `Map`s and sets with an index, with their copy, `==` and keys,
which code generated from a Tease runs on (#1695). Their key, hash and set index are the canonical form's
(`assembledKey`, `textHash` and `MemberIndex` in `../values/serializable-values.ts`), given the native shape.

A list's and a set's reading methods read native values as they are, through read-only views (`NativeView`), by the
reader the compiler's fold shares on canonical values (`readValues`). Operators, interpolation and a say's text read
native values too. A list search and `==` or `!=` keep nested set indexes for that read alone. List removal uses each
set's own index. Generated code copies an operator or method result where it keeps it.

`sort` reads a list of scalars and leaf records as it is and converts one that holds a composite. `shuffle` and
`.random()` convert candidates only where random control asks for the draw's support. A fault can convert an invalid
operand to describe it. The type checks of typed stores, `is`, adds and `+=` read native values
through their views too, by the matcher that checks canonical ones (`values/type-checks.ts`). An add whose check
settles on the list's items reads canonical copies in `settleItems` (`operations/settled-items.ts`). Other shared rules
use canonical copies where they read values. Generated code copies a `+=` current value where it is read when an author call or a change in place stands before the join (`src/compiler/javascript/README.md`), and reads any other at the join.

Kept once: the canonical form, which snapshots, checkpoints and hosts keep, native values converting to and
from it at those edges (`values/codec.ts`); the rules of operators, text and type tests, which the runtime library
(`../entries/library.ts`) calls, its costs stated at the families' interfaces (`../entries/README.md`,
"Built per call"); the loop checks (`../values/loop-checks.ts`); and the rules of the built-in functions the library
calls (`../entries/calls.ts`).

- `values/`: the values, their canonical form, copies, `==`, keys and sets.
- `operations/`: reads of native values, an index store's check, prepared references, the owner of the
  speakers' properties (`speakers.ts`), the kinds a list's items settle for an add's check (`settled-items.ts`), and
  the check of a write that may reach a constant's data (`constant-writes.ts`).
