# Type core

The core backend (`CORE_BACKEND`, `backend.ts`): it answers reads from the project's flow graph, as demands a solver
runs, and checks stores, uses and operations against those answers. It is the compiler's one backend (#5692,
`../README.md`); tests also call it directly.

## Query owners

- **The collector**: what the program is: its places, stores, reads and calls, and the order they run in. Entry:
  `CoreProgram` (`program.ts`), which calls `collectGraph` (`../collector.ts`), `buildFlowGraph` (`flow-graph.ts`) and
  `dominators`. It owns the constraint graph, the flow graph, the dominators and the work ledger (`CoreProgram.work`,
  `budget.ts`), made once per analysis. The passes read it as their `AnalysisInput` (`region/input.ts`), which
  `CoreProgram` gives for the whole program. Open `flow-graph/`.
- **Admission and contracts**: which type each unwritten place takes, and what a read sees.
  - Admission: `Admission.decide` (`admission.ts`, `admission/decision.ts`) gives a place's decision at a path. In an
    analysis each pass's `Admission` is made by its `Consumers`; it owns the pass's decisions, the stores it rejects for
    the next pass (`newlyRejected`) and the boundary checks of external data (`readChecks`); copies' inherited written
    types are the pass's `ReceivingDomain` (`inherited/`). Open `admission/`.
  - Reads: `Values.valueItems` (`values.ts`) answers a read from one definition by the exact path
    (`ExactPath.exactPath`, `exact-path.ts`, conditions X1 to X7), else from the key's contract (`Contract`,
    `contract.ts`), with its nearest narrowing (`narrowing/`, whose index and queries `indexes/guards.ts` makes). The
    answers are demands of the pass's `Solver` (`solver.ts`: a key's contract, the value at a definition, a value at a
    node), which owns them and solves their cycles. In an analysis `createPass` (`answers.ts`) makes these parts and the
    definitions (`definitions.ts`) for each pass; state a later solver run can observe is made through `retained/`. Open
    `contract/`, `narrowing/` and `indexes/`.
- **The consumers**: whether each store, use and operation fits, and what each owes when the script runs. Entry:
  `Consumers.check` (`consumers.ts`), which owns the pass's diagnostics (`Consumers.diagnostics`). Open `consumers/`.
- **The check result**: what the compiler gets. Entry: `coreCheckResult` (`check-result/check-result.ts`), called by
  `coreOutcome` (`backend.ts`). It reads the finished `Answers` (`answers.ts`), words each diagnostic (`coreMessage`,
  `messages.ts`, with `messages/`) and makes the plan's runtime checks (`runtimeChecks`,
  `check-result/runtime-plan.ts`); it owns no analysis state. Open `check-result/`.
- **Per-call answers**: a function, or a root statement receiving a call's result, the candidate route answers per
  call (#2768). Entry: `specialize` (`region/specialize.ts`, with `region/receiving.ts` for statements), which
  `backend.ts` runs past the base's liftable refusals; its publisher is `publishInvocations`
  (`check-result/invocation-checks.ts`). Open `region/`. Which call reaches a use in the ordinary analysis:
  [below](#which-query-answers-a-question).
- **The storage keys**: which loads read each storage key written as a string literal, and which declares its type
  (ADR 0021 rule 6.2). Entry: `storageKeyIndex` (`storage/key-index.ts`), made once per program by the consumers' first
  stage; the check result reads it through `Answers.storageKeys` for the storage rules' errors
  (`check-result/storage.ts`). Open `storage/`.
- **The moments**: what each expression holds where it stands, and what each place may ever hold, from one walk of the
  program. Entry: `momentsOf` (`moments/moments.ts`). No part above asks it, and none is to: it goes with this checker
  ([ADR 0033](../../../docs/decisions/0033-one-place-knows-what-a-value-may-be.md), decision 6). Open `moments/`.

### Which query answers a question

A fact a change needs about a value is asked of the finished analysis, not worked out again. The last column says where
an answer stops being the one asked for.

| Question | Entry point | Where its meaning ends |
| --- | --- | --- |
| May this code run (ADR 0021 rule 1.11)? | `CoreProgram.mayRun` (`program.ts`), a node's `mayRun` (`flow-graph/may-run.ts`); for any place in the source `mayRunAt` (`check-result/slice-index.ts`), `null` where no code stands: it starts from the expression or statement it is given, else from the one exactly at the site, and without a node of its own follows the syntax outward (`parkedFault` asks it for a diagnostic, `refusalCannotRun` for a refusal, both but in a parameter's default, whose fault stays an error). | Only the list's forms are dead: a call counts as returning, a default as run at its function, and a switch or an equality of literals decides a condition. Three other questions stay apart. How far the checker's own proof reaches: `CoreProgram.live`, and `liveWay` for an edge, which also end at a call no callee returns from and leave out a default every call supplies. What types and values rule out on the plan: `DeadWays` (`src/way-facts.ts`). What certainly runs has no shared answer: `SpeakerFlow` (`src/speaker-flow.ts`) proves it on the plan for its own report. |
| What value arrives here? | `Answers.at` (`answers.ts`): the items, route, place and obligations at the node `flowNodeAt` (`check-result/slice-index.ts`) finds; it unwraps parentheses. | A literal, a call or an operation has no place. The collector gives `(n)` its inner value (`Collector.#expression`, `../collector.ts`); `answerAt` (`backend.ts`), the regional proofs' lookup, does not unwrap. |
| What did a type test prove? | `Answers.bindingAt`, then `Answers.typeTestAt` (the nearest narrowing, where it is an `is` test); `Answers.valueContract` (the kinds the value's type allows, a test's proof applied); `Answers.provedAllowed` (the proof query). | `typeTestAt` gives the nearest test, not whether a store since ended it, which `Values` asks of the narrowing events (`holds`). |
| What does the variable allow over all stores? | `Answers.place(id, path).contract`: its written type, else every kind stored into it, with a collection's `elements`; a path asks below the place. | Not the value at a read: after `let a: number = 3`, `at` answers the read `a` with `integer` and the place allows `number`; which one a change needs depends on its use. `decidedNumberUse` (`consumers/operations/operands.ts`) composes both for one use, and leaves out parameters, guarded reads and reads the proof query proves. |
| Which argument feeds which parameter, with which neighbours? | `CallSite.actuals` (`invocations/call-site.ts`): a call's actuals by parameter; `Arrivals` (`invocations/arrivals.ts`): every call with its arguments, the writers of each variable, `reacher`, which facts arrived together at a function's parameters per chain of calls, `inventory`, construction B's row of each call at a parameter (parked, a value's fact, a copy or a gap) with its first gap, `provedIn`, whether a statement runs whenever its function is entered, and `mayRun`, the one may-run answer; `transferAt` (`check-result/slice-index.ts`) and `Answers.transferPlace`: where an argument, a default or a return lands. Compare the judge in `FunctionPlaces` (`check-result/function-places.ts`) and `composeDirect` (`function-requirements/compose.ts`). | A supplied `null` is an actual, an omitted parameter takes its default, a dead call's argument is a `dead argument` transfer, and a relayed read stands for its formal's values. `reacher` follows only a chain of calls each made whenever its function runs, outside blocks, never back into a function it is answering, with each fact proved, and gives a reason for any other. `inventory` reads a call at its entry through `mayRun` (one that may not run is parked, no gap), takes a copy or a value's fact from a call in a function only where that whole call is `provedIn` its function, and gives any call it cannot explain, one in a block's handler, or one the program does not name, as a gap. The judge leaves a guarded item unjudged; `composeDirect` skips a parameter its function stores into, and keeps verdicts and coverage, not which actuals came together. |
| Which call reaches this use, and which check runs? | One live call and no recursion: `DefinitionLists.singleSite` (a function's parameter, under Where to look); at a call, `Answers.applied`: whether its callee's environment answers it (`application`, `invocations/environments.ts`); inside a function, `Answers.oneEnvironment`: the function, where it has one live call and one environment; a retry per call: `specialize` (`region/specialize.ts`); the checks a plan gets: `runtimeChecks` (`check-result/runtime-plan.ts`). | Elsewhere an unwritten parameter's read joins all its calls (`keyContract`). An environment binds only scalars or `null` as arguments of a live call outside block code, a read only where it gives one non-null item at the call. |
| Has this list an element here? | `selection` (`consumers/operations/projections.ts`): the element contract, else the exact value at the node; an `empty` item says it may have none. | A test of `.length` narrows nothing (`testForm`, `narrowing/narrowings.ts`); only a list the fold knows empty decides one (`check-result/ruled-out-selections.ts`). What `selection` finds is not published: the read checks itself (`readChecksItself`, `result.ts`). |
| Has this dict an entry here? | `dictEntries` (`contract/dict-sizes.ts`), for a node `Answers.dictEntries`: `none` where an upper bound on its keys is 0, `some` for a literal written there with entries. | `maybe` is every other dict: a filled one that a variable holds too (#9796), and any whose changes the walk does not follow (block code, another file, a receiver it cannot name). It knows no key's name. |
| What does this argument's property hold? | `Answers.valueContract` at the argument's node, with the path `[propertyStep(name)]`. | Every kind the property's type allows, not the value at this call. `Arrivals.reacher` keeps one fact per argument: ask two properties of one argument with a reacher each, or as one fact that holds both. |
| Must this function's known returns agree, whatever a call passes? | `Answers.returnsMustAgree` (`invocations/summary.ts`): a closed list over the branches' tests (`GuardIndex.plainTests`), less the functions whose result may rest on code that cannot run (`restingOnDeadCode`, `indexes/dead-stores.ts`). | `false` says only that the list does not name the function: a test in a called function, an equality or a test held in a variable may choose, or not. `true` counts a call as one that returns (ADR 0021 rule 1.11), so it does not see a helper that ends the script for one type. |
| Where does a built-in list method have its parts? | Its contract: `src/list-methods.ts`. Its run: `src/runtime/values/collection-operations.ts` for a read, `src/runtime/entries/methods.ts` with `src/runtime/native/operations/collection-changes.ts` for a change. Its result: its category in `method-categories.ts`, by the result word of its contract; a new word fails to compile until it has one. Which operation is a method: `operation-rows/gives.ts`. The collector handles `add`, `addAll` and `get`. `intersection` and `difference` (`filtered`) have an answer in `values.ts` only (#8080, 1c); `union` is `joinOperands`. Its argument types: `LIST_TAKES` (`consumers/operations/signatures.ts`), an `addAll`'s `addedList` there; its options that are true or false: `methodOptions` there, and the property a `sort`'s `by:` names: `methodElements`. A count's or an index's whole-number check: by the method's name, in `operation` (`consumers/operations/operations.ts`; `get`'s in `operations` there), with its sentence in `COUNT_RULES` (`messages/words.ts`). A known wrong value: `staticDiagnostics` (`check-result/check-result.ts`). | A new method left out of `operation` gets no count check, and nothing says so. A known wrong value is an error only where the call itself shows it ([`argument-values.ts`](check-result/argument-values.ts)'s header, #7439); `removeAt`, `repeat` and text counts still follow a variable, so do not copy them. |

## Where to look

- A place that decides by how a value is written, where a rule for the whole operation or store would decide by the
  value, has its row in [`exceptions.tsv`](exceptions.tsv), with the issue whose rule replaces it
  ([What blocks a type-checker change](../../../docs/review-and-audit/TYPE-CHECKER.md#what-blocks-a-type-checker-change)).
- A write is a definition: `DefinitionIndex` (`definitions.ts`) indexes the tracked stores, adds, clears, removals,
  bindings and returns of a key at its node, without evaluating values; a write to a temporary dictionary view makes no
  definition.
- A store's place is decided in `admission/decision.ts` (`decide`); the consumers ask for it, and check each store
  against it, in `consumers/stores/stores.ts` (`decide`, `admittedStores`).
- A read is answered in `values.ts` (`Values.valueItems`), from `exact-path.ts` or `contract/key-contract.ts`
  (`contractOf`, `contractRead`); where the exact path answers a variable's own store, `written-read.ts`
  (`writtenRead`) decides whether the read takes the variable's written kind.
- A consumer's diagnostic is recorded in `consumers/reports/diagnostics.ts` (`error`) or `consumers/reports/warnings.ts`
  (`warning`). `CoreAnswers` (`answers.ts`) joins them with the written types' own errors (`written.ts`); `messages.ts`
  words them (`coreMessage`) and `check-result/check-result.ts` publishes them to the compiler (`coreCheckResult`).
- A function's parameter is read across three files; none owns it alone. `definitions.ts` (`DefinitionIndex`) makes each
  call's argument, and a default, a definition of the parameter at the function's entry. Where the function has exactly
  one live call and no recursion (`DefinitionLists.singleSite`), the exact path may answer a read from that argument
  (`exact-path.ts`, X3), a written parameter's too. Where it does not, `contract/key-contract.ts` (`keyContract`) gives
  a written parameter its written type and an unwritten one its arguments' join, with an unknown of the deferred reason
  when `singleSite` does not hold. Admission too counts an argument as a store that decides its parameter only where
  `singleSite` holds. A default is judged once, at the function, not at each call that omits it
  ([V30 §11](../../../docs/specifications/accepted-syntaxes-v30.md#11-function-definitions)). ADR 0021 rule 1.5 types
  an unwritten parameter per call; the core joins its calls. The answers per call start elsewhere: the rows on arguments
  and calls [above](#which-query-answers-a-question), and `check-result/per-call-stores.ts` for a store in the body.
  The reads from a call to its callee's result and parameters, and the four facts read of a function as a whole
  (`singleSite`, a default, the deferred parameters and result), go through `invocations/` (its README).
- A speaker's fields: each own field, which its block alone declares, and each built-in field is a place of the program
  (`speaker-fields/`; V30 §37), and the default speaker is a variable that `speaker name` stores into and a message
  without `as` reads where it begins. `receiver.ts` decides which speakers an access's receiver holds, from its
  items; `bind.ts` binds an access whose speakers are named to their fields, unless it goes through a value inside a
  speaker's block; `settle.ts` repeats both until the bound program confirms them
  ([r4-554](../../../docs/specifications/type-inference-accepted-record/contract.md#r4-554)), and leaves out a store
  into several speakers' own fields, a read of several that a test names, one of several speakers' own fields that
  differ in type, a field that may hold a speaker or, from its block, outside data, and a `bubble` or `prose` that any
  store gives outside data. Any access left out is opaque
  and owes its member check (`speakers`,
  `consumers/operations/uses.ts`), where the stores of `player.copyFrom(playerProfile)` owe none; a read of the player
  profile's person field is the operation `speakerField`, text or a list of texts (`givesOf`); a declaration's built-in field whose value may not fit `SPEAKER_FIELD_KINDS`
  (`slice-answers.ts`) puts the program outside the slice. The flow check of speaker properties
  (`../../speaker-flow.ts`) alone answers whether a built-in field is there, from the reads and stores
  `check-result/speaker-flow-input.ts` lists. A speaker's name or the
  contextual `speaker` read as a value is the atom `speaker`; the route takes such a value only at the positions
  `SPEAKER_POSITIONS` (`slice-syntax/speaker-positions.ts`) lists, and refuses `toJson` of a value that may hold one
  where an arm marked `part` took a speaker into a value (`outsideAnswers`, #4553). Both tables share their shape
  (`slice-syntax/positions.ts`).
- A say value is the message handle; in a project containing a say value, the route takes a handle only at the
  positions `HANDLE_POSITIONS` (`slice-syntax/handle-positions.ts`) lists, and its `text` is text where the receiver decision finds
  message handles and no other reference kind
  ([r4-467](../../../docs/specifications/type-inference-accepted-record/contract.md#r4-467)). Another handle's property
  of one type that is never `null` has that type where the decision finds handles alone but for `null`
  ([r4-529](../../../docs/specifications/type-inference-accepted-record/contract.md#r4-529)); both are
  `handleMember`'s (`RECEIVER`, `contract/key-contract.ts`).
- An operator's operand kinds and result kind are the runtime's table, `operator-table.ts` (`OPERATOR_ROWS`).
- Private memos: state a later solver run can observe is made through `retained/` (`Retained`, `retainedModule`); an
  algorithm keeps its memos in its own file, in a module-local `WeakMap` keyed by their owner (`consumers/README.md`;
  `admission/walk.ts` by the `Admission`, `contract/levels.ts` by the `Contract`).
  `tests/type-core/type-core-public-fields.test.ts` holds the closed list for `Admission` and `Contract`: a name it
  refuses belongs in the file of the one algorithm that uses it, or on the list with its reason.
- Limits: the work limit and its stop (`WorkLedger`, `BudgetExhausted`, `budget.ts`), the read depth and the statement
  nesting, each of which refuses the analysis (`analysisRefusal`, `stop-diagnostics.ts`, which places it; ADR 0021 rule
  1.10, #2801). The stop seam that remains (a stopped decision's key, `Contract.stop`, and its gate, `settledOwed`,
  `check-result/runtime-plan.ts`) is reached by no compile.

## Run order

`CORE_BACKEND.analyze` first answers the errors read from syntax alone (`syntaxErrorOutcome`), as `coreOutcome` and
`coreGates` do: a written type the union rule refuses with its TSV075 errors (`writtenTypeResult`, from
`writtenTypeErrors`, `written.ts`), else a built-in call whose arguments V30 calls wrong by their syntax alone, with its
TSV020, TSV022 or TSV043 errors (`callShapeResult`, `check-result/call-shapes.ts`, #5697: their number and names, a
malformed written public key, a lock's openers all `false`; other known values are judged by the check result, later, in
`knownArgumentErrors` and `staticDiagnostics`); it then refuses
syntax outside the slice (`outsideSyntax`, `slice-syntax.ts`, the first refusal of
`syntaxRefusals`, whose walk past it `tools/refusal-count.mjs` reads); `coreOutcome` reads each
identity call as its argument (`identityView`, `identity-view.ts`) and runs `analyseCore` (`answers.ts`). That indexes
the program once and then runs passes. Each pass's `createPass` makes fresh indexes and parts, and its `Consumers.check`
checks the admitted stores, the ingress stores, and literal and join elements, settles the store targets, walks the
operations, uses, receivers and speakers, and publishes admission's boundary checks. Passes repeat until the rejected
stores are stable or repeat as a cycle. A stop at a limit (`budget.ts`) refuses the analysis (`analysisRefusal`,
`stop-diagnostics.ts`; #2801). The written types' own
errors (`writtenTypeErrors`, `written.ts`) are added to the answers; `written-union-reads.ts` refuses the reads of
written unions the screen hands it (`screenReads`) or of types only #3965's names take, a store's key declaration
(`keyDeclarations`), a cell (`unionCellReads`) and any other read (`unionReads`); `outsideAnswers` (`slice-answers.ts`)
refuses what the answers do not follow, an add among them (`check-result/insertions.ts`), but plans past one at a use
whose runtime check is the route's own contract there (a member read; a dict key; a `case`, which compares; the operand
positions of `runCheckedPosition`) with `TSV078` there, or its own warning there standing in (`RunChecked`,
`slice-syntax.ts`; #5691); an error of the core's own there stands, with no plan. `coreCheckResult` makes the result.
An operand there that only a possible `null` keeps out goes to the required check's one decision, as any use's `null`
(`nullOperands`, `slice-answers.ts`; r4-558): its error stands in place of the refusal, else its warning in place of
`TSV078`, or outside data's own where the operand may hold that too (r4-551). Both are published with the rest, so not
where `provedErrors` answers alone.
