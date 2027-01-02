# Compiler

The part of compilation that runs after the checks: it lowers a project's checked ASTs into one instruction plan, and
gives the project's flow check what it reads. Parsing, the name pass and the type analysis run before it, in
`src/compiler.ts`, which sequences the whole compilation.

- **Entry:** `src/compiler.ts` (`compileSource`, `compileProject`) calls `compileStableProject` (`compile-program.ts`)
  with the checked files in plan order, `main.tease` first. It also calls the flow-check readers of `project-flow.ts`:
  `referencedFiles`, `computedTargets`, `fileCalls` and `unusedUnreadable`.
- **Files:**
  - `compile-program.ts`: assembles the plan (files, functions, images, tags, storage types). It hands each file to
    the lowering pass (`lowering/compiler.ts`, `InstructionCompiler`) and freezes the plan. It also exports the types
    `LoweringTrace`, `SourceTrace` and `ControlOrigin`, which `src/reachability.ts` and `src/way-facts.ts` read.
  - `lowering/planned-bodies.ts` and `lowering/body-checks.ts`: the bodies that a type check gives a function
    (`PlannedBodies`), and the checks of each as instructions.
  - `source-trace.ts`: a plan read back as source. A function with several bodies stands in the plan once for each, and
    its line is still one line, so `src/compiler.ts` lowers such a project once more, each function once, for the
    checks that read it back.
  - `project-flow.ts`: what the project's flow check reads of the checked files.
  - `errors.ts`: `InstructionCompilationError`, a controlled failure while lowering.
  - `javascript/`: the generator stage, a validated plan to an ES module, with its own README.
- **Imports:**
  - `src/plan/` (the model, spans, `src/plan/freeze.ts`, the expression and instruction readers);
  - `lowering/`;
  - the type analysis's boundary types (`src/type-inference/backend.ts`);
  - the name pass's result type (`src/semantic.ts`) and one of its helpers (`src/semantic/expressions.ts`);
  - the flow checks' types and `knownReferenceFile` (`src/reachability.ts`, `src/speaker-flow.ts`,
    `src/way-facts.ts`);
  - the shared AST, project and tag modules of `src/`, such as `src/project-paths.ts` and `src/tag-query.ts`.

  Nothing in `src/runtime/` imports it, and no declared import rule (`tools/repository-checks/imports.mjs`) states
  that either.

**Who changes it:** the compiler coordinator (`docs/ORCHESTRATION.md`, "Repository ownership").

**What governs it:**

- ADR 0015: the runtime runs a compiled, versioned plan, never the AST.
- ADR 0022 §1: a package is one project whose files compile together into one plan, with `main.tease` its entry.
- ADR 0021 (Consequences): the plan carries the type descriptions of its runtime checks and type tests.
- ADR 0022 §6.3: globals and speakers are set up once at session start, `main.tease` first, then the other files in
  path order, each in source order (`compile-program.ts`).
- ADR 0023 ("Consequences"): script tags enter the plan with the script catalog, and image tags as a generated image
  catalog (`compile-program.ts`).
