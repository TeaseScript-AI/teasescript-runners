# Name pass

The parts of semantic validation, the name pass: what each name stands for and where it may be used, the arguments of
calls, transfer targets, start values and the initialization check. It reads the parsed AST and reports diagnostics;
what it finds (the variables each block shares, the files each glob may pick) goes on to the type analysis and lowering.

- **Entry:** `src/semantic.ts` (`validateSemantics`, `validateProjectSemantics`, `SemanticValidator`).
  `src/compiler.ts` calls `validateProjectSemantics`; the package index (`src/index.ts`) re-exports `validateSemantics`
  and its types. Its result types are also read by `src/compiler/project-flow.ts` (`FileSemanticResult`) and
  `src/reachability.ts` (`FileCallTarget`). The validator's routines here take the `SemanticValidator` as a type and are
  called by it; the helpers below also have readers outside the pass.
- **Files:**
  - `scope.ts`: what a name stands for, and the scopes it is looked up in.
  - `project-names.ts`: the project scope, holding host globals, then every file's globals, speakers and global
    functions.
  - `call-arguments.ts`: the arguments of calls.
  - `transfers.ts`: transfer targets and script references.
  - `start-values.ts`: start values, and what a value that is set before the story may use (`startValuePart`).
  - `header-version.ts`: what is wrong with a header's version.
  - `enums.ts`: the entries of an enum, and the errors of its uses. `enum-data.ts`: binds each right use to its enum
    before the pass begins, so that this pass and the later stages read one tree (`FileSemanticResult.program`).
  - `unknown-names.ts`: what a name that is not known may have been meant as, for the messages.
  - `nearest-file.ts`: the project's file nearest to a path that no file has.
  - `path-ids.ts`: every place that takes the path of something in the package (`writtenPathSites`), and the error for a
    lasting ID in a path that a script writes out there.
  - `initialization.ts`: the initialization check (TSV054).
  - `owned-storage-key.ts`: the storage key that the language keeps for itself (TSV087).
  - `diagnostics.ts`: the pass's diagnostic codes, and which errors stop the type check (`stopsTypeCheck`).
  - `expressions.ts`: expressions read without evaluating them.
- **Readers outside the pass:**
  - `src/compiler.ts` (`stopsTypeCheck`);
  - the type checks, for the `VariableSite` type of `scope.ts` (`src/type-inference/backend.ts`).
- **Imports:**
  - top-level modules, such as the AST, `src/project-globals.ts`, `src/project-paths.ts`,
    `src/reachability.ts` and `src/static-number.ts`;
  - the button and popup tables of `src/parser/buttons-and-popups.ts`.

  It imports no compiler, plan or runtime code directly; top-level modules it imports, such as `src/reachability.ts`
  and `src/operation-checks.ts`, read runtime modules.

**Who changes it:** the compiler coordinator (`docs/ORCHESTRATION.md`, "Repository ownership").

**What governs it:**

- V30 §12 (variable declarations), §14 (scope: block scope, no redeclaration of a visible name, the variables a block
  shares) and §29 (script files and paths).
- ADR 0022:
  - §2, targets;
  - §3, labels, file-local names, global functions and speakers;
  - §6, globals and their start values.
- ADR 0024: the variables a timer, media or button block shares.
- ADR 0023 §3 and §4, with V30 §41: which files a tagged pick may choose, by the tags of their headers
  (`transfers.ts`).
