# Editor adapters

The Monaco adapters of the language tooling: they map the diagnostics, completions, hover, signature help, formatting
and token classes of `src/language-tooling.ts` and `src/language-tooling/` to Monaco's shapes, register them as Monaco
providers and watch editor models for the project overview. They do not import Monaco: the caller passes its values
in. They are no second grammar.

- **Entry:**
  - `monaco-providers.ts` (`registerTeaseScriptProviders`, `createTeaseScriptProviders`);
  - `model-diagnostics.ts` (`watchProjectDiagnostics`);
  - `monaco-mapping.ts` (`toMonacoMarkers`, `toMonacoCompletions` and the other mappings).

  No product code imports the folder today, as there is no editor UI (`docs/CODE-EDITOR.md`). Only tests call it: those
  in `tests/language-tooling/`, and `tests/type-core/candidate/type-core-candidate-route.test.ts`.

- **Imports:** `src/language-tooling.ts`, `src/language-tooling/` and their types, `src/source.ts`,
  `src/image-catalog.ts` and `src/script-header.ts`; no package, and nothing from the compiler, the plan or the runtime
  directly.

**Who changes it:** the compiler coordinator. A grammar change breaks it, so the one who changes the grammar keeps it
working (`docs/ORCHESTRATION.md`, "Repository ownership").

**What governs it:**

- `docs/CODE-EDITOR.md`: the future editor owns source authoring, and token colours come from the compiler's classes.
- V30 §41: the header the project overview gives each file.
