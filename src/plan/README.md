# Instruction plan

The compiled program as data: the plan's format (`model.ts`), its capture and validation at the boundary, and the
analyses that read a plan alone. The compiler writes the plan, and the JavaScript generator
(`src/compiler/javascript/`) reads it. A play (`src/runtime/`) reads the table that the generator makes of it
("A play's facts", below) and no plan. Nothing here reads source, the AST or runtime state.

- **Format:** `model.ts` (`INSTRUCTION_PLAN_FORMAT`, `INSTRUCTION_PLAN_VERSION`), `source-location.ts` (spans),
  `part-steps.ts` (`readPartStep`: a part check's step by its shape; a shape given its own row of
  `PartStepShapes` needs a handler in every `PartStepReader`, though no type check sees a pattern index in a row or an
  old field's new meaning).
- **Fixed values:** `InstructionPlan.fixed`, an enum's data, each value once, before what refers to it. To the analyses
  a `fixed` expression is a leaf that names, draws and changes nothing and never waits, but that can stop the play.
- **Places:** `instruction-places.ts`, the conversions between an instruction and its resume places (`beforePlace`,
  `startedPlace`, `instructionOfPlace`), which the resume rows, the generator and the runtime use, and the types
  `ResumePlace` and `DebugPlace` (a Debug build's negative addresses, `debugAddress`) that only it makes: a slot
  declared as a place takes no sum (`++` and `--` still update a held one), and no caller holding a place hands it on
  as a number. A place is a plain number only at generated code's five entries (`await`, `due`, `save`, `take`,
  `releaseHandoff`), at an event row's `resume` in a debug table up to its check, at a save's frame under its checksum
  (`savedFramePlace`), at a copied activation's entry after the root binding (`activateRoot`), and where it is read: this module's arithmetic, `instructionOfPlace`, comparisons, dispatch
  positions and emitted text. A frame reads Debug's tables with its place of either kind (`byFrame`). Nothing guards a
  numeric parameter added later.
- **Boundary:**
  - `capture.ts` (`captureOrReuseInstructionPlan`) and `capture-support.ts` copy outside data once.
  - `validation.ts` (`validateInstructionPlan`, `validateCapturedInstructionPlan`) checks the envelope. It hands shapes
    to `validation/` and checks across instructions with `instruction-stream-analyses.ts` and its folder.
  - `load.ts` (`loadInstructionPlan`) reads JSON text.
  - `freeze.ts` freezes the plan the compiler built, and says whether a plan is frozen throughout.
  - `validated-immutable.ts` remembers a plan that passed.

  Callers: `src/compiler.ts` validates; `src/source-debug-sidecar.ts` captures; tools and the autoplayer load. Neither
  the runtime nor the Playroom does: both read a build's table. `plan-hash.ts` (`validatedPlanSha256`) gives the digest
  a build, its saves and its sidecar name a plan by.

- **Analyses,** and who reads them today:
  - `plan-analyses.ts` (`planAnalyses`): those a program's code and its table's facts are both written from, for the
    generator, each worked out once.
  - `control-flow.ts` (`PlanControlFlow`): the compiler's flow checks (`src/compiler.ts`, `src/reachability.ts`,
    `src/speaker-flow.ts`, `src/way-facts.ts`) and the generator. `dataflow.ts` (the worklist solvers): the flow
    checks.
  - `continuation-analysis.ts`: the generator (`src/compiler/javascript/generate.ts`) and `slot-order.ts`.
    `temporary-uses.ts`: the generator, the runtime's interaction entries and `src/operand-labels.ts`.
  - `names.ts` (`planNames`, which variable or global each read is): the generator
    (`src/compiler/javascript/`) computes it and reads from it the variables each instruction binds and
    what each name read refers to; plan validation reads its problems (`planNameProblems`: a name declared where it
    is already declared, a block sharing a name it cannot). `waits.ts` (`planWaits`, where a script may wait and where
    a block may start without a wait): `resume-rows.ts`, the generator's stores
    (`src/compiler/javascript/instructions/stores.ts`) and the checks of where a block may start (`src/block-runs.ts`).
  - `resume-rows.ts` and `slot-order.ts` (`regionSlots`): the generated code's waiting half. `resume-rows.ts` gives the
    resume places of a plan with their roles (`resumePlaces`) and rows (`resumeRows`: each place's role and its
    region), where a frame of each region is entered (`enteredPlaces`), and where a block may start
    (`blockStartAfter`, `wayPlaces`). All of it follows from a `ResumeLayout`: `planLayout` makes a plan's, for the
    generator, and `read-program-facts.ts` one of a play's facts. The runtime's entries call `awaitResumePlace`.
    `slot-order.ts` imports `PlanRegion` from `resume-rows.ts` as a type.
  - `variable-initialization.ts` (`slotLifetimes`): where a frame slot's lifetime ends on each way. Generated code clears
    its slots where `slotLifetimes` says, and nowhere else, except on a `goto` of a label, whose slots the driver clears
    (`rt.gotoLabel`).
  - `structure.ts` (`planStructure`, `regionStructure`): plan validation refuses a plan whose jumps
    do not nest.
  - `occupied-destinations.ts` (`occupiedCallDestinations`): the author calls some path reaches with their destination
    set, whose return the runtime's chain driver meets as a defect (`src/runtime/chain/README.md`, "The driver"); plan
    validation refuses each. It shares `temporary-runs.ts`, the run decomposition and persistent set, with
    `temporary-initialization.ts`; `held-roots.ts` reads the same nodes and what each reads.
  - `expression-children.ts` and `instruction-expressions.ts`: what a plan expression or instruction reads, for the
    compiler's flow checks (`src/compiler/project-flow.ts`, `src/speaker-flow.ts`) and the analyses here. Plan
    validation, `effect-facts.ts` here and the compiler's lowering read the first. The AST's counterpart is
    `src/expression-children.ts`. The first also says what a path's step and root are (`pathStep`, `heldRoot`), which
    expression reads a prepared reference or a temporary (`preparedReference`, `temporaryRead`), is a `load`'s value
    (`storedLoad`) or a method's receiver (`methodReceiver`), and what a call calls (`callTarget`), the second what a
    store writes (`storeTarget`) and which instructions give a variable their value (`valueStore`): the analyses here
    and the generator ask these, so a new kind is decided there once.
  - `instruction-roles.ts`: what several readers ask of an instruction, yes or no; the analyses here, the compiler's
    flow checks, the generator and the runtime ask it. Where a field of the model says it, the question reads the field
    (`callsFunction`, `playsMedia`); else every kind answers it in one table (`hasRole`), which refuses a kind that
    leaves one out. A question that one place asks is a complete `switch` there, and so is `isDeclaration`
    (`model.ts`), which the Playroom's main realm loads.
  - `prepared-parts.ts` (`preparedPart`): which part of a message or question an instruction prepares; asked by
    `continuation-analysis.ts`, `src/speaker-flow.ts` and `speaker-temporaries.ts`, the last for the generator
    (`src/compiler/javascript/generate.ts`).
  - `held-results.ts` (`hostResult`, `takersOfHeldResults`): the result an instruction gets from the host, with its slot,
    and the instruction that takes one no block interrupts; `resume-rows.ts`, `slot-order.ts` and the generator ask the
    first.
  - `instruction-draws.ts` (`instructionDraws`, `drawsByEffect`, `instructionDrawFacts`): which draws an instruction can
    take, at its own sites, and whether its work's effects can draw: the Debug form's unit rows (`drawUnits`,
    `src/compiler/javascript/statement-marks.ts`) and the sites `random-sites.ts` lists for a host's random control
    (`listRandomSites`).
  - `statement-units.ts` (`statementUnits`): which of Debug's positions start an author's unit, whether it runs rounds
    and whether it must copy the state to undo a change before a later draw.
  - `effect-facts.ts` (among them `expressionEffects`, `evaluatedChildren`, `changesAnything`, `mayChangeValue`,
    `mayChangeHeld`, `functionEffects`, `methodEffects`, `drawKind` and `writeDraws`): what evaluating an expression may
    do besides giving its value, from the contracts of the operations it calls; whatever it has no decision for counts
    as possibly doing everything. The generator (`src/compiler/javascript/expression-steps.ts`,
    `src/compiler/javascript/instructions/stores.ts`) asks whether an operand must be copied before a later call may
    change it,
    `instruction-draws.ts` here whether an instruction changes something before a later draw (`mayChangeBeforeDraw`),
    `say-staging.ts` here whether a `say`'s expressions change anything but the session
    generator, and the type core's messages (`src/type-inference/core/messages/site.ts`), by a called function's or
    method's name, whether a check placed before a statement still holds at a use in it.
  - `say-staging.ts` (`sayStagesSelectively`): whether a `say` stages on copies of only the snapshot parts it changes
    in place, instead of on a deep copy of the whole state: the generator, a play's facts and the runtime's
    `say` (`src/runtime/statement-rules/say.ts`).
  - `held-roots.ts` (`heldRootWrites`, `callFixedReferences`): the generator's refusal of a write to a variable a
    prepared reference still holds, and the references a `+=` join reads live across an author call
    (`src/compiler/javascript/instructions/stores.ts`). `callFixedReferences` walks the call edges back once per
    top-level variable that a join through a call reads and a function touches: work (functions + calls) × those
    variables, a product declared under #4589 (comment 61686). The largest counts in one script over the families'
    sources and the converted packages are 628 functions and 5 such variables; at eight times both the walk is below
    both type analyses. Its time, ms, on a call chain whose leaf writes every joined variable, one join per variable
    (jobs `12020013170ab1`, `1202002219b6bd`):

    | Functions × variables | Walk | Today's type analysis | The type core |
    | --- | --- | --- | --- |
    | 32 × 32 | 0.6 | 18 | 364 |
    | 64 × 64 | 0.9 | 8 | 257 |
    | 128 × 128 | 2.1 | 12 | 455 |
    | 256 × 256 | 4.9 | 20 | 626 |
    | 512 × 512 | 20.3 | 41 | 1,262 |
    | 1,024 × 1,024 | 110 | 60 | 2,514 |
    | 2,048 × 2,048 | 510 | 151 | 5,985 |
    | 4,096 × 4,096 | 1,696 | 349 | 9,329 |
    | 8,192 × 8,192 | 6,886 | 447 | 17,798 |
    | 4,096 × 64 | 61 | 264 | 2,340 |
    | 64 × 4,096 | 87 | 384 | 16,490 |
    | 5,024 × 40 (eight times both counts) | 67 | 178 | 1,798 |

- **A play's facts:** what a play reads of its plan, which the generated table holds, so that a play needs no plan
  (ADR 0028 point 1).
  - `generated-table.ts` describes the whole table: which code it is of, its places, its facts and the Debug form's part.
    A fact names an operand's span by its place.
  - `program-facts.ts` is their one description, from which both the types and the check of outside data come
    (`table-data.ts`). The table holds an input at the instruction, function, variable or file it is of (`TableFacts`),
    and a key at each use that stands by itself; `SITES` names every instruction kind with its facts. For a new fact,
    name what reads it, and write none that nothing reads. Where a kind's default, a projection, a region's end, a key
    or an expansion of the others answers it, across rows too, let the reader derive it. Stop before the reader would
    have to lower the source again, or to pair rows by a rule nothing states.
  - `write-program-facts.ts` writes them from the analyses here.
  - `table-spans.ts` is the form of a source span in the table, two numbers, with its writer and its reader, which gives
    each span its lines and columns before anything else reads it, so a play and Debug see a plan's own.
  - `read-program-facts.ts` reads them for a play (`ProgramFacts`): it checks the form of all but the Debug form's rows,
    which the build load holds against its result (`loadBuild`, `src/runtime/chain/build.ts`), refuses a malformed table
    by the place, and adds what follows: the instructions' numbers with the region of each (`table-regions.ts`), each
    region's slots with where a variable or a temporary stands (`table-slots.ts`), each file's entry and the names a
    start declares, each function's and block's ID, creator and parameters, the author calls, the draws of the entries
    and the resume rows. The load checks the form by a list: each value by its description; the order, the lack of
    repeats and the first row of each list whose description (`ordered`, `ascending`, `distinct`, `filled`) or reader
    asks for one, such as the instructions the places begin with (`openingInstructions`); and that each number
    leads to one row of what a play looks it up in. That a number leads to an instruction does not show that it is the
    one meant: a `goto` to an instruction that is no label loads. The load checks some orders, such as files by path and
    draws by instruction, but not the full order in which their writers give slots or Debug's marks. That the generator
    holds before it gives a table out, reading it back (`holdTable`, `src/compiler/javascript/held-table.ts`); a table
    damaged on its way is refused by its hash (`loadPublishedFile`, `playground/package-catalog.ts`). The reader cannot
    certify the choice of a valid row, diagnostic text, producer, control flow, effects, agreement of separate uses or
    fidelity to the module: for those the table's publisher answers, as for the module's code (#6047).

**Imports:** only shared modules, top-level ones such as `src/conversions.ts`, `src/project-paths.ts` and `src/tags.ts`,
and `src/values/value-kinds.ts` and `src/values/records.ts` (the record predicates `validation-support.ts` re-exports);
never `src/runtime/`, `src/compiler/`, the parser or the AST
directly. The repository's import check (`tools/repository-checks/imports.mjs`) does not state this direction; the
code keeps it.

**Who changes what** (`docs/ORCHESTRATION.md`, "Repository ownership"): the folder is the compiler coordinator's.

- A change to the format (an instruction's or expression's shape in `model.ts`, a version step), to the plan's
  validation (`validation.ts`, `validation-support.ts`, `validation/`, `instruction-stream-analyses.ts` and its folder),
  or to `slot-order.ts`, `resume-rows.ts` or `variable-initialization.ts`, which decide where a saved
  frame stands and what it holds, or to `effect-facts.ts` or `say-staging.ts`, which decide what the runtime copies,
  stages and keeps to undo, also needs the runtime and Playroom coordinator's line.
- The other analyses need none. `slot-order.ts` and `resume-rows.ts` came from the runtime lane in #2871, with the
  compiler coordinator's line.
- `planNames` and `regionSlots` are what the generator resolves names and numbers a frame's slots by
  (`slot-order.ts`'s header, `src/compiler/javascript/generate.ts`). Its version, `GENERATOR_VERSION`, "moves when a
  form's output changes for a plan that form generated before" (`src/compiler/javascript/model.ts`), so a change to
  either order moves it. So does a change of an answer that `regionSlots` reads, of `temporary-uses.ts` (a slot's
  order), `continuation-analysis.ts` (which temporaries are prepared references, and whether each keeps its root) or
  `names.ts` (the declarations), or that `blockStartAfter` reads, of `waits.ts` (the resume places); each also changes
  what a save holds.

**What governs it:**

- ADR 0015 ("Compile-time and runtime representations"): what runs comes from a versioned, JSON-safe plan, never the
  AST, and a malformed or unsupported one is refused.
- `names.ts` follows V30 §12 and §14 and ADR 0022 §3 and §5. With `slot-order.ts`, it keeps the variables a timer,
  media or button block shares with its creator as ADR 0024 decides.
- ADR 0021 ("Consequences"): the plan carries the type descriptions of the runtime checks and type tests.
- ADR 0023 ("Consequences"): script tags enter the plan with the script catalog, and image tags as a generated image
  catalog.
