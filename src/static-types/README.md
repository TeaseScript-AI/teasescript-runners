# Static types

The operations on compile-time types (`StaticType`, `src/static-types.ts`): what a written type means, what a number
derives from, object properties, and how a type is named for authors. It holds no analysis of its own. The constraint
backend and the checks beside it read it.

- **Entry:** no single one. `src/static-types.ts` holds the type itself and its constants; each file here is imported
  where it is needed.
  - The checks beside it use `type-names.ts`: `src/builtin-call-checks.ts`, `src/switch-cases.ts`,
    `src/argument-kind-rules.ts`, `src/prefill-rules.ts` and `src/store-fixes.ts`.
  - The constraint backend, `src/type-inference/core/`, uses `annotations.ts`, `property-tables.ts` and
    `type-names.ts`.
  - Lowering uses `annotations.ts` (`typeFromAnnotation`) for a written type it puts in the plan.
  - `src/static-types.ts` itself reads `origins.ts` and `property-tables.ts`.
- **Files:**
  - `annotations.ts`: written types.
  - `origins.ts`: what a number derives from.
  - `property-tables.ts`: object properties.
  - `type-names.ts`: written names and descriptions.
- **Imports:** `src/static-types.ts`, `src/ast.ts`, `src/source.ts`, `src/values/value-kinds.ts` and
  `src/compile-continuation.ts`; nothing from the type analyses that use it, the plan or the runtime directly.

**Who changes it:** the compiler coordinator (`docs/ORCHESTRATION.md`, "Repository ownership").

**What governs it:** ADR 0021, by the rules its files cite:

- rule 1.2, what a number derives from; rule 1.4, the properties an object can have; rule 1.7, a value the compiler
  cannot know.

ADR 0026 §4 governs the time types: a calendar duration stays one in every result. V30 §13 (explicit types) gives the written forms.
