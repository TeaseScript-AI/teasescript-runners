# Type inference

The compiler's static type check, governed by [ADR 0021](../../docs/decisions/0021-static-types.md). It runs once every
name resolves, reads the project's files together, and gives each file's type diagnostics, the runtime checks of the
values it cannot know, and the facts the lowering and the plan's checks read.

## Entry points

- `analyzeTypes` (`index.ts`), the compiler's one call (`../compiler.ts`): a `TypeAnalysisRequest` (the files in project
  order with their text and the name pass's picks, and the options) in, a `TypeAnalysisOutcome` out. Its `checked` is
  the `TypeCheckResult` the compiler consumes: each file's diagnostics, `runtimeChecks`, `formShapes`, `ways`,
  `unreachable`, `speakerFlow`, `storageTypes`, `known`, `untoldWays`, and `coreChecks`, which only the core gives. Its
  `facts()` are the settled facts two analyses are compared by.
- `missingNames` (`missing-names.ts`), which the core asks last: the diagnostics of the names that no line of the script
  fills in (V30 §25 and §40).
- `backend.ts`: these types and `TypeAnalysisBackend`, which the core implements (a test helper makes another).

## Backends

The core, `CORE_BACKEND` (`core/backend.ts`; its map is `core/README.md`), is the compiler's one backend (#5692). It
covers a stated slice of the language; a program outside it throws `CandidateOutsideSlice`, which the compiler reports
as `TSC014` without a plan; in code that cannot run, a refusal the analysis can go on past is a `TSC014` warning instead
(ADR 0021 rule 1.11). Tests may give another backend through `compileSourceWithBackend` and
`compileProjectWithBackend` in `../compiler.ts`, which throw that refusal instead, or call `CORE_BACKEND.analyze`
directly.

The core reads `collector.ts` (`collectGraph`, the constraint graph whose types are `graph.ts`'s), `syntax-evidence.ts`
and `narrowing-shapes.ts`.

`checker/` is the backend that is to take the core's place, piece by piece (`CHECKER_BACKEND`, ADR 0033, #7927; where to
start is in [`checker/README.md`](checker/README.md)). No compile asks it: a test does, through
`compileProjectWithBackend`. It imports nothing of `core/`, and no other file of `src/` imports it (B9 in
`tools/repository-checks/imports.mjs`). Where it comes to a form that it does not take yet, it gives `TSC014` at that
form.

The core fills `storageTypes` (ADR 0021 rules 6.2 to 6.5): `storageKeyDiagnostics` (`core/check-result/storage.ts`) reads the
literal-key index ([`core/storage/`](core/storage/README.md)), reports rule 6.2 and 6.3 errors, and gives each key the
narrowest of its loads' readers (rule 6.5), else its declared type; `sessionDefaults` there reports a default that
holds a value with an identity (`TSV043`).

## Where the rules are

- [ADR 0021](../../docs/decisions/0021-static-types.md): the type rules, cited by number (rule 1.3).
- [V30](../../docs/specifications/accepted-syntaxes-v30.md): the language, cited by section (V30 §13, explicit types).
- [The accepted record](../../docs/specifications/type-inference-accepted-record/README.md): the core's accepted design,
  one page per topic, its entries cited by page and anchor
  ([`contract.md#r4-215`](../../docs/specifications/type-inference-accepted-record/contract.md#r4-215)); its
  [labels](../../docs/specifications/type-inference-accepted-record/README.md#labels) name the rules the code cites by
  label, such as the exact path's X1 to X7.
- [`docs/DIAGNOSTICS.md` "Messages"](../../docs/DIAGNOSTICS.md#messages): how a diagnostic is worded.
