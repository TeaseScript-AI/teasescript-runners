# Invocations

The reads that go from a call to its callee's result and parameters, the four facts the analysis reads of a function as
a whole, which arguments arrived together, and the store gate's verdicts (ADR 0021 rule 1.5; #3844, #7245).

- `call-site.ts`, `CallSite`: one per call, made when the program is indexed (`CoreProgram.callSites`, by the call's
  result value). It holds the call's constraint, the node its result is read at (`node`; the callee is entered at the
  flow graph's `callIn`) and its callee's signature, and binds an argument to its
  parameter by position or by name (`formalOf`; a call's arguments by parameter, `actuals`; each with its expression
  as written, `null` for an unmatched or doubled one, `bindings`: one walk for both). Readers that run before
  any pass use it: the consumption index, the definitions' argument bindings, the nesting routes, a function's
  requirements.
- `arrivals.ts`, `Arrivals` (`arrivalsOf`, made once a program, after the analysis): every call of an author function
  with its arguments by parameter, as written too (one that reads the caller's own unwritten parameter passes it on),
  whether its result node is live (a call whose callee cannot return is not) and whether it is made whenever its
  function runs (at the body's top level after only plain `let`s, assignments, `say`s and `wait`s), the writers of
  each variable, and `reacher`: for one reader, the combinations of facts each such chain of calls brings to a
  function's parameters, carried call by call and shared by the parameters asked, never joined over the calls; a chain
  it does not follow gives its reason (`IncompleteReason`), which each reader answers. Readers:
  `../check-result/per-call-stores.ts` (a store's error at each call, accepted record r4-466),
  `../check-result/chosen-check.ts` (through `Answers.arrivals`: the calls, their arguments and the writers),
  `../function-requirements/compose.ts` and `../check-result/call-items.ts` (each argument of a parameter).
- `invocation.ts`, `Invocations`: one per pass (`CorePass.invocations`). It gives the pass's readers of a call's
  result the place it is read from (`resultPlace`, `resultOf`): the value side, the contract side, classes, object
  shapes, identity, admission's copy walk and the warnings' origin.
- `summary.ts`, `FunctionSummaries`: one per pass (`CorePass.summaries`). It gives what the pass knows of a function as
  a whole: `singleSite`, a parameter's default, and the deferred parameters and result that `CoreAnswers` reports.
- `gate.ts`: `bindingGate` refuses a transfer (an argument, a default, a `return`) where the destination has no
  declaration or no written type. `bodyGate` tells whether an assignment in a function body stores into an
  untyped parameter or its property; without a finding or a check there, that store compiles.
  `carriesPartChecks` identifies the stores where lowering can attach part checks, a `let` or an assignment;
  `storeCarriesPartChecks` asks a definition whether its own store is one of them that `bodyGate` lets through.
- `environments.ts`, `Environments` (`CorePass.environments`) and `appliedResult` (#2768 step 3a): a live call, at a
  file's top level or in a function's body, of a function with no written result type that stores only into its own
  variables and registers no block, jumps nowhere and calls no file or cycle, is answered by its callee's environment
  only where each argument for a parameter it reads is of scalar kinds with its own fields alone (`BOUND_FIELDS`), and
  a read only where its answer at the call is exactly one non-null item: a pass of its own (`environmentPass`) that
  reads the body with each such parameter bound to the call's argument (`Binding`), one per distinct input (its kinds
  and marks, `itemsSignature`, widened as V30 §12 widens the parameter over all calls). A call in the bound body is
  answered from that environment (a relay, at most `RELAY_DEPTH` deep). The value side (`Values`) and the contract
  side (`contractOfValue`) read a call's value from it; the function gates read it for a function with one call site
  (`../check-result/function-places.ts`). Where a call's answer so meets a refusal, the route answers the request
  again without environments (`../backend.ts`).

Every other answer is the shared one: a call reads its callee's result place, a gate refuses every place without a
written type unless publication covers the parameter or the answer over all calls stands in (`FunctionPlaces`,
`OverAllCalls`), and each fact is asked of its owner
(`DefinitionLists`, `DefinitionIndex`) at the moment it is asked, through the owner's memo and charge.
