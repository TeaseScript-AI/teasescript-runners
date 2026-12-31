# Lowering

The stateful pass that turns one checked file's AST into plan instructions. It holds the instruction list, the
temporaries, loops and pending jump targets, and compiles functions and blocks.

- **Entry:** `compiler.ts` (`InstructionCompiler`). Production compilation constructs it only in
  `../compile-program.ts`, once per file; `tests/plan/lowering-subtree-scans.test.ts` also constructs it directly. Its
  public members serve `../compile-program.ts`, the modules beside it and that test.
- **Dispatch:** statements and expressions are dispatched in `compiler.ts` to modules beside it, each lowering one
  family of constructs. Most are `CompileTask` generators (`src/compile-continuation.ts`: compile-time continuations
  only, which no runtime state holds).
  - `say.ts`: messages.
  - `asks.ts`: asks.
  - `ask-question.ts`: the question an ask says before it opens.
  - `interactions.ts`: buttons, popups, exports, and what every interaction shares.
  - `background.ts`: timers, media and permanent buttons, and the variables their blocks share.
  - `calls.ts`: calls and `load`, with a `default:` that runs only when it is needed.
  - `control-flow.ts`: `if`, `switch`, loops, and an `and`/`or`/`otherwise` whose right side runs instructions.
  - `file-store-and-lock.ts`: file store and lock calls.
  - `expression-plans.ts`: the plan of an expression that runs no instructions, and the parts the others share.
  - `fixed-values.ts`: an enum's data, each entry's written once in the plan (`InstructionPlan.fixed`) and referred to
    by its uses.
- **Imports:**
  - `src/plan/model.ts` and `src/plan/source-location.ts`;
  - the type analysis's result types (`src/type-inference/backend.ts`);
  - `src/static-types/annotations.ts` (`typeFromAnnotation`);
  - `../errors.ts`;
  - the shared language tables and the AST in `src/`, such as `src/conversions.ts`, `src/lazy-defaults.ts` and
    `src/list-methods.ts`.

  It imports no runtime, parser or name-pass code directly; `src/static-evaluation.ts`, which it imports, reads the
  runtime's value operations (`src/runtime/values/`).

**Who changes it:** the compiler coordinator (`docs/ORCHESTRATION.md`, "Repository ownership"). A new instruction or
expression shape is a plan format change (`src/plan/README.md`).

**What governs it:**

- ADR 0015: the plan is versioned JSON-safe data, and its control-flow targets are explicit, valid instruction
  positions.
- V30, the section of each construct, for evaluation order and effects.
- ADR 0022 §4 and §5: endings and transfers.
- ADR 0024: the variables a block shares.
- ADR 0021 §7: fallbacks and defaults.
- ADR 0021 §4 and "Consequences": type tests, which the plan carries with their type descriptions
  (`expression-plans.ts`).
