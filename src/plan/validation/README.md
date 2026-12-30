# Plan shape validation

The shape checks of a plan from outside: each instruction, expression, type plan and interaction, the file table and the
start values that lead `main.tease`. A check reads unvalidated data and reports into plan validation's error list; the
checks that read across instructions are `../instruction-stream-analyses/`.

- **Entry:** `../validation.ts`, the only importer, calls `validatePlanFiles` (`files.ts`), `validateStartupPrefix`
  (`startup-prefix.ts`), `validateInstruction` (`instructions.ts`) and `validateTypePlan` (`type-plans.ts`).
- **Files:**
  - `instructions.ts`: the instructions, by kind.
  - `file-store-lock-media.ts` and `interaction.ts`: the instructions with large payloads.
  - `expressions.ts` (`validateExpression`): the expression trees, without recursion.
  - `type-plans.ts`: runtime type checks, type tests, storage key types and form answers.
  - `files.ts`: the file table and its labels.
  - `startup-prefix.ts`: the global and speaker start values, and that no assignment replaces a speaker's name.
- **Imports:**
  - `../model.ts`, `../validation-support.ts` and `../expression-children.ts`;
  - two stream analyses (`../instruction-stream-analyses/execution-regions.ts` and
    `../instruction-stream-analyses/instruction-facts.ts`);
  - the language's shared tables, such as `src/list-methods.ts`, `src/conversions.ts`,
    `src/interaction-limits.ts` and `src/regex.ts`.

  It imports no compiler or runtime code directly; `src/regex.ts`, which it imports, reads runtime value modules.

**Who changes it:** the compiler coordinator, and a change also needs the runtime and Playroom coordinator's line
(`docs/ORCHESTRATION.md`, "Repository ownership"): the runtime executes the module generated from the plan (ADR 0028,
point 2), but a session still loads the plan, validates it and reads parts of it (#6047).

**What governs it:**

- ADR 0015 ("Compile-time and runtime representations"): a plan is JSON-safe data, without closures, class instances,
  `Map`, `Set` or `undefined`, validated before it runs, and a malformed one is rejected with structured errors.
- ADR 0022 §6.3 and §6.4: globals and speakers are set up once at session start in one deterministic order, from
  initializers restricted to literals, earlier globals, operators without side effects and `load … , default:`
  (`startup-prefix.ts`).
- ADR 0021 ("Consequences"): the plan carries the type descriptions of its runtime checks and type tests
  (`type-plans.ts`).

The V30 section of each construct gives its shape; `../model.ts` states the shape the plan stores.
