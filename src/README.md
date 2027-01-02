# Source

The compiler turns a Tease into a validated instruction plan and the JavaScript generated from it, which the runtime
runs. This page maps the folders
and the top-level modules. Each folder's README is the one that describes it, and `docs/ORCHESTRATION.md`, "Repository
ownership", decides who changes what.

## Folders, in the order a source travels

- `parser/`: the grammar's statement and expression families, reached through `parser.ts`, and the command tables
  (`parser/README.md`).
- `semantic/`: the name pass, reached through `semantic.ts` (`semantic/README.md`).
- `static-types/`: the operations on compile-time types (`static-types/README.md`).
- `type-inference/`: the type analysis, `analyzeTypes` (`type-inference/index.ts`), with the constraint backend of
  `type-inference/core/` (`type-inference/README.md`).
- `compiler/`: what runs after the checks, which lowers a project's checked ASTs into one plan (`compiler/README.md`).
  `compiler/lowering/` turns one file's AST into plan instructions (`compiler/lowering/README.md`).
- `plan/`: the compiled program as data, which the compiler writes and the generator reads, and the generated table's
  facts, which the runtime reads (`plan/README.md`, `plan/validation/README.md`,
  `plan/instruction-stream-analyses/README.md`).
- `compiler/javascript/`: the stage that turns a validated plan into an ES module and its table, from the plan alone
  (`compiler/javascript/README.md`).
- `values/`: what a value is, which every side reads: the shapes, the guards and the table of kinds
  (`values/README.md`).
- `runtime/`: the engine that runs the code generated from a plan on explicit, serializable state (`runtime/README.md`).
- `language-tooling/`: two jobs of the language tooling beside its entry `language-tooling.ts`: the token classes
  (`token-classification.ts`) and document formatting (`formatting.ts`).
- `editor/`: the Monaco adapters of the language tooling (`editor/README.md`).

The Playroom (`player/`) is outside `src/`: `player/README.md`.

## Top-level modules

- **The compiler's entries:**
  - `index.ts`, the authoring entry, which offers everything `playback.ts` does plus compiling, parsing and language
    tooling;
  - `compiler.ts` (`compileSource`, `compileProject`);
  - `package-names.ts`, what a script calls each file that the host gives, read once at the start of a compile;
  - `lexer.ts` (`lex`), `parser.ts` (`parse`) and `semantic.ts`, the entries of their stages;
  - `language-tooling.ts`, the language tooling that `editor/` maps, with `language-tooling/`.
- **The compiler's flow checks and the checks beside the passes:**
  - the flow checks: `reachability.ts` with `reachability-warnings.ts` and `block-runs.ts`, `speaker-flow.ts` and
    `way-facts.ts`;
  - the checks beside the passes, such as `builtin-call-checks.ts`, `operation-checks.ts`, `switch-cases.ts` and
    `storage-types.ts`.
- **The compile side's shared infrastructure:** `ast.ts`, `token.ts`, `diagnostics.ts`, `static-types.ts`,
  `expression-children.ts`, `static-evaluation.ts`, `static-number.ts`, `parse-continuation.ts` and
  `compile-continuation.ts`. Beside them,
  `external-data-capture.ts` captures data from outside as plain data, refusing accessors, cycles and unsupported
  values; `plan/`, the runtime and the Playroom read it. `stack-exhaustion.ts` tells a native stack overflow from another
  error, for the compiler, the runtime and the Playroom.
- **The shared value modules**, each read by more than one of the type analysis, `plan/` and the runtime:
  - the language's facts and conversions: `language-facts.ts`, `conversions.ts`;
  - the built-in families, such as `list-methods.ts`, `dict-operations.ts`, `duration.ts` and `temporal.ts`;
  - data tables, such as `speaker-terms.ts`, `tags.ts`, `project-paths.ts` and `interaction-limits.ts`.

  The top-level modules `plan/` imports are of this group, besides `external-data-capture.ts`, `capture-call.ts`,
  `lazy-defaults.ts`, `source.ts`, `diagnostic-codes.ts` and `validation-testing.ts`.

- **The rules both sides state:** `argument-rules.ts`, `operand-rules.ts`, `shown-text-rules.ts`, `range-checks.ts`
  and the other rule files beside them, such as `delay-rules.ts` and `loop-rules.ts`. A compile-time check and the
  runtime both read each one, so they report a rule in one text (`operand-rules.ts`).
- **Playback and the sidecar:**
  - `playback.ts`, the playback entry: what a play reads of its script, its snapshots, checkpoints and source view. It
    loads no compiler, parser, lexer or language-tooling module (`tests/player/playback-entry.test.ts`).
  - `session-formats.ts`, the session-data entry: the snapshot's and save's formats and revisions, the engine interface
    level and the revision check, for the Playroom's persistence to recognise another revision.
  - `source-debug-sidecar.ts` is built on the authoring side: it parses the source and classifies its tokens
    (`parser.ts`, `language-tooling/token-classification.ts`), only `index.ts` exports it, and the playback entry does
    not load it. It gives the source, token classes and spans that `runtime/debug/source-sidecar.ts` binds to a plan.
  - Modules the Playroom's page loads beside the runtime: `message-markup.ts`, the markup of a message's text, and
    `interaction-completion.ts`, the answer rules of the interactions the Playroom answers.
- **Test support:** `validation-testing.ts`, counters of validation work, which `index.ts` does not export.

## Imports between the groups

These are the directions the code has today:

- `src/` imports nothing under `player/` or `playground/`, and only the packages the repository's import check admits
  for it (`tools/repository-checks/imports.mjs`, B1 and B2). Between the folders here the check declares one direction:
  no chain of imports from `values/` reaches `runtime/` (B4). The files of `values/` and the top-level shared modules
  the check lists, such as `ast.ts`, `conversions.ts` and `temporal.ts`, import only each other; the check's header
  says which and how.
- `runtime/` imports no lexer, parser, name pass, type analysis or compiler module, and of `ast.ts` only the unit
  types, by type (`runtime/entries/values.ts`, `runtime/values/literal-rules.ts`). It imports `plan/`, `values/` and
  top-level shared modules.
- `plan/` imports no `runtime/`, `compiler/`, parser or AST module directly.
- The compile side imports runtime modules:
  - `static-evaluation.ts` and other top-level checks import `runtime/values/`;
  - `type-inference/core/` imports `runtime/values/`;
  - `reachability.ts` imports `runtime/scopes/activation-validation.ts`;
  - `source-debug-sidecar.ts` imports `runtime/debug/source-sidecar.ts`, the format it writes;
  - shared top-level modules import the runtime too: `tag-query.ts`, `choice-values.ts`, `regex.ts`,
    `operand-labels.ts`, `authored-presentation.ts` and `message-markup.ts` import `runtime/values/` by value;
    `handle-members.ts` and `text-operations.ts` import it by type only, and `random-functions.ts` imports
    `runtime/random/random-control.ts` by type only. Each of them but `authored-presentation.ts` is imported by the
    runtime in turn, so `runtime/` and they import each other.
- The compile side alone reads the plan's control-flow analyses: `plan/control-flow.ts` and `plan/dataflow.ts` the
  compiler's flow checks (`reachability.ts`, `block-runs.ts`, `speaker-flow.ts`), `plan/control-flow.ts` also `compiler.ts`,
  `way-facts.ts` and the generator. The runtime reads the generated table's facts, and of `plan/statement-units.ts`
  only its type.
