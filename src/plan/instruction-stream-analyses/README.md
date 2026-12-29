# Instruction-stream analyses

The checks of plan validation that read across instructions: function ranges and prologues, the region each instruction
runs in, prepared messages and interactions, interaction results, and the whole-plan rules. Each one reports into plan
validation's error list and decides nothing else.

- **Entry:** `../instruction-stream-analyses.ts` (`analyzeInstructionStream`), called by `../validation.ts`. That file
  also checks loops, prepared references and control-flow targets itself. `../validation.ts` also calls
  `collectFunctionIds` and, when nothing else failed, `validateWholePlanRules` directly.
- **Files:**
  - `execution-regions.ts`: file boundaries, function ranges, each instruction's region (`createPlanValidationIndex`).
  - `function-definitions.ts`: the function table (`collectFunctionIds`, `validateFunctionDefinitions`).
  - `instruction-facts.ts`: which temporaries an expression reads, which an instruction's payload reads (its
    `temporary` expressions and prepared UI operands),
    which an instruction produces, and its explicit targets.
  - `instruction-summary.ts` (`summarizeInstructions`): the producers, targets and control sites that several checks
    share, gathered once per validation.
  - `label-positions.ts`: where labels may stand (`validateLabelPositions`).
  - `prepared-says.ts`: prepared messages (`validateCanonicalPreparedSays`), with `range-tree.ts`, its segment tree.
  - `prepared-interactions.ts`: what a prepared interaction's temporaries hold
    (`validateCanonicalPreparedInteractions`).
  - `interaction-result-handoffs.ts`: interaction results (`validateCanonicalInteractionResultHandoffs`).
  - `whole-plan-rules.ts` (`validateWholePlanRules`), over one control flow: jumps nest (`../structure.ts`); then labels
    stand where they may, loop controls name their innermost loop and `while` heads hold no `let`, loop or control;
    only when all of that holds, as they read the compiler's paths, names (`../names.ts`, `planNameProblems`) and
    temporaries (`../temporary-initialization.ts`, `../occupied-destinations.ts`).
- **Imports:** `../model.ts`, the plan analyses beside the folder (`../control-flow.ts`, `../dataflow.ts`,
  `../expression-children.ts`, `../names.ts`, `../occupied-destinations.ts`, `../structure.ts`,
  `../temporary-initialization.ts`, `../temporary-uses.ts`), `../validation-support.ts`, `src/validation-testing.ts`,
  and the ask tables `src/ask-options.ts` and `src/image-input.ts`.
  Only `src/plan/` (with `../validation/`), a test helper (`tests/helpers/semantic/backward-analyses-oracle.ts`) and
  a test (`tests/plan/prepared-say-range-tree.test.ts`) import the folder.

**Who changes it:** the compiler coordinator, and a change also needs the runtime and Playroom coordinator's line, as
these checks are part of the plan's validation (`docs/ORCHESTRATION.md`, "Repository ownership").

**What governs it:**

- ADR 0015: a plan is validated before it runs, and its control-flow targets are explicit, valid instruction
  positions.
- ADR 0022 §3: functions and blocks are local to their file, except global functions.
- V30 §26: labels and `goto`.
- V30 §14, for a name declared where it is already declared (`planNameProblems`): "A nested block may not redeclare a
  name visible from an outer scope", and "Separate sibling blocks may declare the same local name". A file's top level
  sees a root `let` from where it is declared, and a closed scope's name is free again, so `if c { let x = 1 }` and then
  a root `let x = 2` is valid; a file-local function's region sees the whole file root, and so does a block it creates.
  A block the top level creates, directly or through blocks, may not redeclare what stood there where it was created,
  and may what comes later. A read of a later variable is the source's name pass's to refuse, not checked here. A global
  function's region, and a block created in it, sees no name local to a file.
