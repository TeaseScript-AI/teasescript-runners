# Values

What a value of the language is, which the compiler, the runtime and the Playroom read alike. No chain of imports from
here reaches `src/runtime/`; the runtime's operations on values are in `src/runtime/values/`.

- `value-shapes.ts`: the shapes a snapshot holds values in.
- `value-predicates.ts`: narrowing a value to its kind.
- `value-kinds.ts`: one entry per kind of value, with the facts the compiler, the runtime and the editor read.
- `type-text.ts`: how a collection's type is written, for the parser, the type checker's messages and the runtime.
- `records.ts`: the two predicates on records that plan validation shares.

The import check (`tools/repository-checks/imports.mjs`, B4) holds the files here and the shared modules its
`SHARED_VALUES` lists to importing only each other. A shared module joins that list in the change whose import needs
it: the tooling orchestrator reads the line in its file, and the change's reviewer reads the module's role and its own
imports.
