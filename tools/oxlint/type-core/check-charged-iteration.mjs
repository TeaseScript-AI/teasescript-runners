/**
 * long-comment -- the rule's claim: what it checks and what it leaves to the witness rows (#4831, 53926)
 * Checks charged bodies, ordinary loops and copies, and resolved calls and references. Narrowing uses `OUTSIDE`;
 * the region and the six adapter functions use the region boundary rows: each declaration TypeScript resolves for a
 * callee or getter at a site, by caller and call form, and the presence and order of a row's named charge in the
 * function the row names. Admitted only: an adapter's name bound to its top-level function in `backend.ts`;
 * `regionalOutput` opening with `const options = regionalOptions(request.options, regional, debit);`; `regionalOptions`
 * opening with its `debit` call in place of a charge; the options pass's `flatMap` arrow, after the options text charge,
 * with no entry charge of its own; `answerAt`'s syntax-link `for` loop in its exact text, two units a link. A field read
 * by a computed key, a destructuring assignment or a spread where a getter may stand is reported. Unseen: which value
 * an argument holds at a row (a callback handed in as a debit, a rebinding or shadowing of a name a row reads, a
 * variable-cost callee's mode, operands or path, what a callback handed to a charged pass returns); an ambient adapter
 * declaration; a second declaration under a name a checked one already has (file, owner, member); a callable member of
 * a property whose type at the read is not callable; `regionalOutput` opened by a ledger charge instead, or its
 * options statement written with type arguments or a qualified callee. For these the witness rows, the at-limit runs
 * and the growth rows are the oracle.
 * TypeScript limits: no proof of callee internals, callback provenance, or implicit native execution (such as
 * class field initialization or iterator machinery), a retained maker handed on as a value whose call no longer
 * resolves to its declaration. Narrowing also trusts constructor aliases. Kept text has its own check.
 */
import { readdirSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { Project, ts } from "ts-morph";

import { objectsLanguage } from "./objects-language.mjs";
import { refuseRunAlone } from "./run-alone.mjs";

refuseRunAlone(import.meta, "charged-iteration");

const OBJECTS_FILE = "src/type-inference/core/contract/objects.ts";
const REGION = "src/type-inference/core/region/";
const BACKEND = "src/type-inference/core/backend.ts";
const ADAPTER = new Set([
  "regionalOutput",
  "proofsOf",
  "occurrence",
  "answerAt",
  "sourceGraph",
  "regionalOptions",
]);

/** The folders whose every module is checked, a new one too, but those `UNCHECKED` names. */
const CHARGED_FOLDERS = ["src/type-inference/core/narrowing/", REGION];
const UNCHECKED = new Set([
  // a fixed table of the value kinds, and lookups in it
  "src/type-inference/core/narrowing/kind-bits.ts",
  // charges its walks, but not each body on entry
  "src/type-inference/core/narrowing/transport.ts",
  // itself the charge of each regional unit: an entry charge would count the unit twice
  `${REGION}debit.ts`,
  // interfaces alone, whose bodies stand elsewhere: a call of a member needs its row
  `${REGION}input.ts`,
  // walks a node's fields: its callers charge a copy by its text, and `visit` a walk for names by record and list member
  `${REGION}syntax-walks.ts`,
]);
/** The checked modules of folders the lint does not take whole. */
const CHARGED_FILES = [OBJECTS_FILE, "src/type-inference/core/flow-graph/live-paths.ts", BACKEND];
/** Whether the lint checks the module at `path`, from the repository's root. */
const isChargedModule = (path) =>
  CHARGED_FILES.includes(path) ||
  (path.endsWith(".ts") &&
    !UNCHECKED.has(path) &&
    CHARGED_FOLDERS.some((folder) => path.startsWith(folder)));
/** The modules the lint checks in the repository at `root`. */
export const chargedModules = (root) =>
  [
    ...CHARGED_FILES,
    ...CHARGED_FOLDERS.flatMap((folder) =>
      readdirSync(resolve(root, folder), { recursive: true }).map(
        (file) => folder + file.split(sep).join("/"),
      ),
    ),
  ].filter(isChargedModule);

const ITERATION_FILE = "src/type-inference/core/charged-iteration.ts";
const CHARGE = "src/type-inference/core/budget.ts:WorkLedger.charge";

const core = (file, names) => names.map((name) => `src/${file}:${name}`);

/** A lookup, a field, an arithmetic step or a fixed number of steps; or a lazy iterator, walked through `each`. */
const CONSTANT = [
  ...[
    "Array.at",
    "Array.entries",
    "Array.pop",
    "Array.push",
    "Map.get",
    "Map.has",
    "Map.set",
    "Map.values",
    "Map",
    "Set",
    "WeakMap",
    "Math.max",
    "NumberConstructor.isInteger",
    "ReadonlyArray.entries",
    "ReadonlyMap.get",
    "ReadonlySet.has",
    "Set.add",
    "Set.delete",
    "Set.has",
    "WeakMap.get",
    "WeakMap.set",
  ].map((name) => `lib:${name}`),
  ...core("dict-operations.ts", ["dictMethod"]),
  ...core("list-methods.ts", ["listMethod"]),
  // (a value kind's bits in a fixed table, `narrowing/kind-bits.ts`)
  ...core("type-inference/core/narrowing/kind-bits.ts", ["kindBits", "tagBits"]),
  ...core("type-inference/core/budget.ts", ["WorkLedger.charge", "keepText", "textUnits", "keep"]),
  // (a ledger's fields, its running total and its ceiling: a structural query's own share, `narrowing/events.ts`'s
  // `#slot`, whose callback charges on entry)
  ...core("type-inference/core/budget.ts", [
    "WorkLedger",
    "WorkLedger.total",
    "WorkLedger.capped",
    "CapReached",
  ]),
  // (fixed bookkeeping around one call of its callback: `testMentions`' inline arrow, which charges on entry)
  ...core("type-inference/core/budget.ts", ["WorkLedger.shared"]),
  ...core("type-inference/core/contract/operations.ts", ["operatorOf"]),
  ...core("type-inference/core/definitions.ts", [
    "DefinitionIndex.declaringCallable",
    "DefinitionIndex.keysBelow",
    "DefinitionLists.live",
    "DefinitionLists.spanBetween",
  ]),
  ...core("type-inference/core/flow-graph/dominators.ts", [
    "Dominators.dominates",
    "Dominators.edom",
    // (an array read: a node's immediate dominator)
    "Dominators.idom",
    // (array reads: where a node's interval in the dominator walk starts and ends)
    "Dominators.dfsIn",
    "Dominators.dfsOut",
  ]),
  ...core("type-inference/core/flow-graph/model.ts", [
    "FlowGraph.isDeadEdge",
    "FlowGraph.ownerOf",
    // (a map read by a statement's site)
    "FlowGraph.placeOf",
    // (an array read: a node's edges, which the caller walks charged)
    "FlowGraph.predecessors",
    "FlowGraph.statementAt",
    "FlowGraph.successors",
  ]),
  // (map and set reads: a node's counterpart across the view, and whether a source node holds a call the view reads)
  ...core("type-inference/core/identity-view.ts", [
    "IdentityView.sourceOf",
    "IdentityView.substitutes",
    "IdentityView.viewOf",
  ]),
  // (an item copied without one mark: its fields are fixed)
  ...core("type-inference/core/items.ts", ["makeItem", "ownItem", "provedItem"]),
  // (one step's lookups)
  ...core("type-inference/core/method-categories.ts", ["memberName", "selectsElement"]),
  // (a site's key, and the place at a site read by it)
  ...core("type-inference/core/program.ts", ["placeAt", "siteKey"]),
  ...core("type-inference/core/projection-steps.ts", ["propertyStep"]),
  // (lookups: `CoreProgram` gives them for the whole program)
  ...core("type-inference/core/region/input.ts", [
    "AnalysisInput.accessStep",
    "AnalysisInput.effectNode",
    "AnalysisInput.exprAt",
    "AnalysisInput.functionRegion",
    "AnalysisInput.live",
    "AnalysisInput.place",
    "AnalysisInput.position",
    "AnalysisInput.positionEnd",
    "AnalysisInput.reached",
  ]),
  // (a module's retained collection, made at its first use)
  ...core("type-inference/core/retained/retained.ts", ["retainedModule"]),
  // (a retained set made empty or from entries written out: `RETAINED_COPIES` refuses any other call)
  ...core("type-inference/core/retained/retained.ts", ["set"]),
  // (a lazy walk of a parsed file, every record it yields taken through `each`)
  ...core("parser/syntax-nodes.ts", ["syntaxNodes"]),
];

/** Charges its own work to the ledger: a kept text or array, a memoised list built charged, the items it merges. */
const CHARGING = [
  // (a forward worklist: each node it takes calls the analysis's charged `successors`, each edge its charged
  // `transfer`, each join its charged `join` and `equals`)
  ...core("plan/dataflow.ts", ["solveForward"]),
  ...core("type-inference/core/budget.ts", ["keptArray", "keptParts"]),
  ...core("type-inference/core/contract.ts", ["Contract.refReceiver"]),
  // (a store's value demand, N5's leaf: what it reads is the value side's charged work)
  ...core("type-inference/core/exact-path.ts", ["ExactPath.defVal"]),
  ...core("type-inference/core/definitions.ts", [
    "DefinitionLists.definitionsOf",
    // (a key's prefixes among a set, one charged visit per trie step, its build the program's shared work: G3 3b)
    "KeyTrie.above",
    "keptParent",
    "DefinitionLists.eventList",
    "DefinitionLists.readSignature",
    // (a binary search and a climb over each prefix's definitions, charged `rdQueries` and `rdWalk`)
    "DefinitionLists.reachingDef",
    "DefinitionLists.singleSite",
    // (a key's storers, a charged step each; a set's call sites, a charged step per callable and caller reached and per
    // merged position and offset, kept per key)
    "DefinitionIndex.storersOf",
    "DefinitionIndex.callEvents",
    "DefinitionIndex.callEventsOf",
  ]),
  // (the program's narrowing index, built charged at its first read, `NarrowingIndex.of`, and shared after)
  ...core("type-inference/core/indexes/guards.ts", ["GuardIndex.narrowing"]),
  // (the pass's narrowing queries, made once and kept: the events' and the routes' constructors charge, the
  // transport's sets up fixed state)
  ...core("type-inference/core/indexes/guards.ts", ["GuardIndex.narrowings"]),
  ...core("type-inference/core/items.ts", ["mergeItems"]),
  ...core("type-inference/core/operator-table.ts", ["operationItems"]),
  ...core("type-inference/core/region/input.ts", [
    "AnalysisInput.blockReachable",
    // (the regions around a node, one `regionWalks` unit each)
    "AnalysisInput.handlerOf",
    "AnalysisInput.inBlockCode",
  ]),
  // (a key's read at a node: the value side's charged work, as `valueItems`)
  ...core("type-inference/core/values.ts", ["Values.keyItems", "Values.valueItems"]),
  // (the proof query's reads of `Values`: a chain's binding, each projection step walked charged once per place; the
  // read node a test or a copy names, through that walk and the copies' charged build)
  ...core("type-inference/core/values.ts", ["Values.stableBinding", "Values.provedRead"]),
];

/**
 * Walks no more than the step that calls it charges (a plain making is that step's own work): a key's or
 * path's text or steps, made or read where the step charges one unit per step or the text as kept (a key's text escaped
 * as its label is made, `stepLabel`); a parenthesis or sign `peel` charges; a literal's parts and text, an expression's
 * parts (`childrenOf`), an operand's items and a read's loops, each charged at the call.
 */
const STEP = [
  "lib:Number",
  "lib:String.replace",
  "lib:String.startsWith",
  ...core("expression-children.ts", [
    "expressionChildren",
    // (a statement's own expressions and an expression's parts, as `expressionChildren`: each taken charged, r4-451's
    // holding walk)
    "expressionParts",
    "statementExpressions",
  ]),
  ...core("switch-cases.ts", ["caseLiteral"]),
  ...core("type-inference/core/budget.ts", ["joinParts"]),
  ...core("type-inference/core/definitions.ts", ["keyBelow", "keyOf", "keyPath", "keyPlace"]),
  ...core("type-inference/core/exact-path.ts", ["withoutEmpty"]),
  ...core("type-inference/core/indexes/handlers.ts", ["HandlerIndex.afterSomeCreation"]),
  // (one step's spelling conversion: a stored step's leading quote stripped)
  ...core("type-inference/core/projection-steps.ts", ["propertyName"]),
  ...core("type-inference/core/region/input.ts", ["AnalysisInput.targetRoot"]),
  // (a site's source text, kept as charged text at the call: `RouteTests.text`)
  ...core("type-inference/core/region/input.ts", ["AnalysisInput.textAt"]),
  ...core("type-inference/narrowing-shapes.ts", ["conditionShape"]),
];

/** Known gaps in the core's own charging, filed: the call is listed, the gap is the core's. */
const FILED = [
  // the prefixes of a key, copied at once and charged one unit each (#1220)
  ...core("type-inference/core/definitions.ts", ["DefinitionIndex.ownedAway", "keptPrefixes"]),
  ...core("type-inference/core/indexes/handlers.ts", ["HandlerIndex.handlerTouches"]),
  // the event search's binary search, charged two units whatever its length (#1221)
  ...core("type-inference/core/definitions.ts", ["DefinitionLists.certain"]),
];

const OUTSIDE = new Set([...CONSTANT, ...CHARGING, ...STEP, ...FILED]);

/**
 * objects.ts's own allowlist, the whole of what it may call outside the charged helpers: none of the narrowing modules'
 * entries apply to it. Each is only called there, never used as a value, and a call handed a collection of any size
 * must be in `OBJECTS_COLLECTIONS`.
 */
const OBJECTS_OUTSIDE = new Set([
  // Fixed work: a lookup, a store of a value whole, a charge, a key's own text, a step's name.
  ...[
    "Array.pop",
    "Array.push",
    "Map",
    "Map.get",
    "Map.has",
    "Map.keys",
    "Map.set",
    "Map.values",
    "ReadonlyMap.get",
    "ReadonlyMap.has",
    "ReadonlySet.has",
    "Set",
    "Set.add",
    "Set.has",
    "WeakMap.get",
  ].map((name) => `lib:${name}`),
  ...core("type-inference/core/budget.ts", ["WorkLedger.charge", "joinParts", "keptArray"]),
  ...core("type-inference/core/contract.ts", [
    "Contract.work",
    "Contract.keep",
    "Contract.keepText",
  ]),
  ...core("type-inference/core/definitions.ts", ["keyOf", "keyPlace", "DefinitionLists.live"]),
  ...core("type-inference/core/region/input.ts", ["AnalysisInput.place", "AnalysisInput.isHost"]),
  ...core("type-inference/core/contract/terms.ts", ["writtenOf"]),
  ...core("type-inference/core/items.ts", ["firstWriter"]),
  ...core("type-inference/core/contract/value-kinds.ts", ["valueRoute"]),
  ...core("type-inference/core/invocations/invocation.ts", ["Invocations.resultOf"]),
  ...core("type-inference/core/method-categories.ts", ["measuresLength", "selectsElement"]),
  ...core("type-inference/core/contract/literal-index.ts", ["nodeAt", "pathAt"]),
  ...core("type-inference/core/contract/key-ids.ts", ["isPathSteps", "restRef", "stepsRest"]),
  // Solver, index and receiver boundaries, charged as they build, and the inherited key and type bridges, among them
  // `Contract.keyStopped`, which scans the stopped paths: reviewed inherited dependencies, not fixed work.
  ...core("type-inference/core/solver.ts", ["Solver.proven"]),
  ...core("type-inference/core/contract.ts", [
    "Contract.keyStopped",
    "Contract.literalIndex",
    "Contract.valueReceiver",
    "Contract.prefixStores",
  ]),
  ...core("type-inference/core/contract/literal-index.ts", ["lackingAt"]),
  // #5087's presence query: the read's own source decision (its exact path charges `exactQueries` and `rdQueries`, its
  // reads the solver's demands), a guard lookup charged per tested prefix (`eventSteps`), and a typed default's place,
  // whose `typedCallWritten` asks a parse's `Contract.landsIn` (memoised per value, its key text charged when made) or
  // a load's `keyDeclaration` (one lookup in the key index, charged per load when the index is built)
  ...core("type-inference/core/values.ts", ["Values.keySource"]),
  ...core("type-inference/core/indexes/guards.ts", ["GuardIndex.narrowed"]),
  ...core("type-inference/core/contract/value-kinds.ts", ["typedDefaultPlace"]),
  ...core("type-inference/core/contract/class-groups.ts", ["readGroupsAt", "othersAt"]),
  ...core("type-inference/core/contract/key-contract.ts", ["receiverWalk"]),
  ...core("type-inference/core/contract/frontier.ts", ["pushedSlot"]),
  ...core("type-inference/core/contract/terms.ts", ["termAt"]),
  ...core("type-inference/core/contract/key-ids.ts", [
    "canonicalKey",
    "keyBelowIn",
    "keptKeyBelowIn",
    "keyWalk",
    "KeyWalk.prefix",
    "memberStepOf",
  ]),
]);

/**
 * The calls objects.ts may hand a collection of any size (an array, an iterable, an unknown type; not a literal one),
 * each with what it does with it. Any other allowed call handed one fails: it could walk it for one charge.
 */
const OBJECTS_COLLECTIONS = new Set([
  // no walk: a collection stored, looked up or added whole, as one value
  ...["Array.push", "Map.get", "Map.has", "Map.set", "Set.add", "Set.has", "WeakMap.get"].map(
    (name) => `lib:${name}`,
  ),
  // no walk: an instanceof test, a record's rest or the array itself, a lazy view of the steps
  ...core("type-inference/core/contract/key-ids.ts", ["isPathSteps", "stepsRest", "restRef"]),
  // charged as they build: each entry of a list once (`invSteps`), the list's groups kept per list
  ...core("type-inference/core/contract/class-groups.ts", ["readGroupsAt", "othersAt"]),
  // no walk, the array kept whole and charged by its length (`keepArray`)
  ...core("type-inference/core/budget.ts", ["keptArray"]),
  // charged by the text it scans (`invSteps`)
  ...core("type-inference/core/contract/key-ids.ts", ["memberStepOf"]),
  // the pushed slot's text charged as kept (`keptParts`)
  ...core("type-inference/core/contract/frontier.ts", ["pushedSlot"]),
  // the made key's text charged as kept; an array rest's text per call is the inherited key/path bridge's accounting,
  // as `KeyWalk.prefix`'s is
  ...core("type-inference/core/contract/key-ids.ts", ["keptKeyBelowIn"]),
  // inherited: the written type's walk (`writtenTypeSteps`, #1194)
  ...core("type-inference/core/contract/terms.ts", ["termAt"]),
]);

/** The conversions to text, constant only for a primitive. */
const CONVERSIONS = new Set(["lib:Number", "lib:String"]);

/** The collection constructors that walk an argument. */
const WALKING_CONSTRUCTORS = new Set(["lib:Map", "lib:Set", "lib:WeakMap", "lib:WeakSet"]);

/**
 * The retained makers that copy the entries their second argument hands them: a call the checker resolves to one,
 * however its callee is written, hands it no entries or entries written out.
 */
const RETAINED_COPIES = new Set(["src/type-inference/core/retained/retained.ts:set"]);

const SYNTAX = "#4877";
const SEMANTIC = "#4883";
const SETUP = "#4884";
const VALUES = "#4885";
const VALIDATE_SEMANTICS = "src/semantic.ts:validateProjectSemantics";
const SESSION_DECLARATIONS = "src/project-globals.ts:sessionDeclarations";
const inRegion = (file, name) => `${REGION}${file}.ts:${name}`;
const adapter = (name) => `${BACKEND}:${name}`;
const answers = (member) => `src/type-inference/core/answers.ts:Answers.${member}`;
const syntax = (name) => `src/expression-children.ts:${name}`;

const regionRows = (kind, form, callees) => callees.map((callee) => ({ kind, form, callee }));
const atSite = (kind, caller, callee, details = {}) => ({
  kind,
  form: "call",
  caller,
  callee,
  ...details,
});
const residual = (caller, callee, issue, walk, details) =>
  atSite("residual", caller, callee, { issue, walk, ...details });
const bindings = (kind, callee, target, sites, owner) =>
  sites.flatMap(([form, ...callers]) =>
    callers.map((caller) => atSite(kind, caller, callee, { form, target, owner })),
  );
const localSites = (file, ...names) => names.map((name) => inRegion(file, name));
const driverSites = (...names) =>
  localSites("specialize", ...names.map((name) => `specialize.${name}`));

const optionsCharge = {
  wrapper: adapter("debit"),
  input: "regional.file.source",
  units: "one per character",
  order: "before the hot session-declaration pass",
};
const positionsCharge = {
  wrapper: inRegion("request", "positions"),
  input: "generated positions and their separator",
  units: "one per position and separator",
  order: "before building each position and repeating its padding",
};

const REGION_BOUNDARIES = [
  ...regionRows("callee", "call", [
    ...[
      "copied",
      "debitedArray",
      "each",
      "flatMapped",
      "holds",
      "joined",
      "mapped",
      "passing",
      "some",
      "sorted",
      "steps",
    ].map((name) => `${ITERATION_FILE}:${name}`),
    inRegion("debit", "regionalDebit"),
    CHARGE,
  ]),
  atSite("callee", inRegion("binder", "relevantFormals"), inRegion("syntax-walks", "namesRead")),
  atSite(
    "callee",
    inRegion("specialize", "specialize.hostOf"),
    inRegion("syntax-walks", "identifiersOf"),
  ),
  atSite(
    "callee",
    inRegion("specialize", "specialize.globalsOf"),
    inRegion("syntax-walks", "identifiersOf"),
  ),
  atSite("callee", adapter("sourceGraph.contract"), answers("place"), {
    target: "CoreAnswers.place's empty-path contract and element solver demand",
  }),
  ...regionRows("bounded", "call", [
    ...[
      "Array.entries",
      "Array.pop",
      "Array.push",
      "Map.get",
      "Map.has",
      "Map.set",
      "Map.values",
      "NumberConstructor.isFinite",
      "NumberConstructor.isInteger",
      "ReadonlyArray.entries",
      "ReadonlyMap.get",
      "ReadonlyMap.has",
      "ReadonlyMap.values",
      "ReadonlySet.has",
      "Set.add",
      "Set.delete",
      "Set.has",
      "String",
      "String.charCodeAt",
    ].map((name) => `lib:${name}`),
    ...core("dict-operations.ts", ["dictMethod"]),
    ...core("function-arguments.ts", ["boundParameterName"]),
    ...core("handle-members.ts", ["handleMethodNames"]),
    ...core("list-methods.ts", ["listMethod"]),
    ...core("source.ts", ["createSourcePosition", "createSourceSpan"]),
    ...core("text-operations.ts", ["isTextMethod"]),
    ...core("type-inference/core/check-result/slice-index.ts", [
      "SliceIndex.findExpressionAt",
      "SliceIndex.knows",
      "SliceIndex.site",
    ]),
    ...core("type-inference/core/flow-graph/model.ts", [
      "FlowGraph.expressionAt",
      "FlowGraph.sitesOf",
    ]),
    ...core("type-inference/core/identity-view.ts", [
      "IdentityView.sourceOf",
      "IdentityView.viewOf",
    ]),
    ...core("type-inference/core/method-categories.ts", ["methodCategory"]),
    ...core("type-inference/core/operator-table.ts", ["operatorRow"]),
    ...core("type-inference/core/program.ts", [
      "CoreProgram.functionRegion",
      "CoreProgram.live",
      "CoreProgram.place",
    ]),
    answers("isHost"),
    answers("program"),
    answers("wholeDefinitions"),
  ]),
  ...regionRows(
    "bounded",
    "get",
    core("type-inference/core/program.ts", ["CoreProgram.functions", "CoreProgram.ownPlaces"]),
  ),
  ...regionRows("bounded", "new", ["lib:Error", "lib:RangeError"]),
  ...regionRows("bounded", "new", ["lib:Map", "lib:Set"]).map((row) => ({
    ...row,
    fixedTable: true,
  })),
  ...regionRows("bounded", "instanceof", [
    adapter("CandidateOutsideSlice"),
    adapter("GatesMet"),
    "src/type-inference/backend.ts:TypeAnalysisRefused",
    ...core("type-inference/core/budget.ts", ["BudgetExhausted", "CapReached"]),
  ]),
  ...regionRows("bounded", "receiver", ["lib:Number"]),
  atSite(
    "bounded",
    adapter("regionalOutput"),
    "src/type-inference/backend.ts:TypeAnalysisOutcome.facts",
    { target: "retained facts object" },
  ),
  atSite("bounded", inRegion("request", "hostName"), "lib:String.startsWith", {
    fixedPrefix: true,
  }),
  ...[
    [
      inRegion("request", "regionalRequest"),
      inRegion("specialize", "requestOf"),
      inRegion("specialize", "debit"),
      ["call", "each"],
    ],
    [
      inRegion("request", "receivingRequest"),
      inRegion("receiving", "receive"),
      inRegion("receiving", "StatementDriver.debit"),
      ["call"],
    ],
  ].map(([caller, wrapper, debit, shapes]) =>
    atSite("precharge", caller, inRegion("syntax-walks", "copiedText"), {
      charge: {
        wrapper,
        debit,
        // (`call`: a direct call of `debit`; `each`: a `for…of` over `each` whose body is one)
        shapes,
        input: "copied spans and their separators",
        units: "one per character",
        order: "before entering the request builder",
      },
    }),
  ),
  ...["regionalRequest", "receivingRequest"].map((caller) =>
    atSite("precharge", inRegion("request", caller), "lib:String.repeat", {
      charge: positionsCharge,
    }),
  ),
  ...[
    [SESSION_DECLARATIONS, "call"],
    ["lib:ReadonlyArray.flatMap", "call"],
    ["lib:Set", "new"],
  ].map(([callee, form]) =>
    atSite("precharge", adapter("regionalOptions"), callee, { form, charge: optionsCharge }),
  ),
  residual(
    inRegion("receiving", "receiversIn"),
    syntax("nestedStatements"),
    SYNTAX,
    "Eager nested statements.",
  ),
  ...[
    ["statementExpressions", "statement", "Eager statement expressions."],
    ["nestedStatements", "statement", "Eager nested statements."],
    ["handlerBlocks", "statement", "Eager statement handler blocks and media cues."],
    ["expressionParts", "expression", "Eager expression operands."],
    ["handlerBlocks", "expression", "Eager expression handler blocks and media cues."],
  ].map(([callee, argument, walk]) =>
    residual(inRegion("source-calls", "sourceInventory"), syntax(callee), SYNTAX, walk, {
      argument,
    }),
  ),
  residual(
    adapter("regionalOptions"),
    VALIDATE_SEMANTICS,
    SEMANTIC,
    "Synthetic-program host-name setup, scope visits, and cold survey and sort.",
  ),
  residual(
    adapter("proofsOf.probe"),
    adapter("analysed"),
    SETUP,
    "View, slice-index, graph and dominator setup before the analysis charge.",
  ),
  residual(
    adapter("regionalOutput"),
    adapter("routeOutcome"),
    SETUP,
    "Analysis view, slice-index, graph and dominator setup before the charge.",
  ),
  residual(
    adapter("regionalOutput"),
    adapter("routeOutcome"),
    VALUES,
    "Full publication's shared value-path preparation and keptName's eager reserved-name copy.",
  ),
  residual(
    adapter("answerAt"),
    answers("at"),
    VALUES,
    "Full occurrence read: Values.valueRoute and Values.#valueAt/stepsAfter path preparation.",
  ),
  residual(
    adapter("sourceGraph.readOf"),
    answers("at"),
    VALUES,
    "Full identifier read: Values.valueRoute and Values.#valueAt/stepsAfter path preparation.",
  ),

  ...bindings("callee", adapter("debit"), "regionalDebit.debit", [
    ["call", adapter("regionalOptions")],
    ["reference", adapter("regionalOutput"), adapter("proofsOf.probe")],
  ]),
  ...bindings("callee", inRegion("specialize", "debit"), "regionalDebit.debit", [
    ["call", inRegion("specialize", "requestOf")],
    [
      "reference",
      ...localSites("specialize", "specialize", "answer", "requestOf"),
      ...driverSites("run", "probeOnce", "resultOnce", "attempt"),
    ],
  ]),
  ...bindings("callee", inRegion("request", "debit"), "regionalDebit.debit", [
    ["call", ...localSites("request", "positions", "positions.<callback>")],
    ["reference", ...localSites("request", "regionalRequest", "receivingRequest")],
  ]),
  ...bindings("callee", inRegion("receiving", "StatementDriver.debit"), "regionalDebit.debit", [
    ["call", inRegion("receiving", "receive")],
    ["reference", inRegion("receiving", "receive")],
  ]),
  ...bindings(
    "bounded",
    inRegion("specialize", "rethrow"),
    "regionalDebit.rethrow's retained stop",
    [["call", ...driverSites("run", "probeOnce", "probeOnce.<callback>", "resultOnce", "attempt")]],
    inRegion("specialize", "specialize"),
  ),
  ...bindings(
    "callee",
    inRegion("specialize", "run"),
    "backend.census and backend.lifted → regionalOutput",
    [
      ["call", inRegion("specialize", "answer"), ...driverSites("run")],
      ["reference", ...driverSites("resultOnce", "attempt")],
    ],
  ),
  ...bindings(
    "callee",
    inRegion("specialize", "receiverOf"),
    "receiverIndex's charged lookup",
    [["call", ...driverSites("drive")]],
    inRegion("specialize", "specialize"),
  ),
  ...bindings("callee", inRegion("specialize", "Proofs.root"), "backend.proofsOf.root", [
    ["call", ...driverSites("vectorUnder.<callback>")],
  ]),
  ...bindings("callee", inRegion("specialize", "Proofs.probe"), "backend.proofsOf.probe", [
    ["call", ...driverSites("probeOnce")],
  ]),
  ...bindings(
    "bounded",
    inRegion("specialize", "census"),
    "backend.census's fixed record insertion",
    [["call", ...driverSites("heard")]],
    inRegion("specialize", "specialize"),
  ),
  ...[
    ["readOf", "expression"],
    ["declaration", "binding"],
    ["sources", "binding"],
    ["contract", "binding"],
  ].map(([member, caller]) =>
    atSite(
      "callee",
      inRegion("source-type", `sourceTypes.${caller}`),
      inRegion("source-type", `SourceGraph.${member}`),
      { target: `backend.sourceGraph.${member}` },
    ),
  ),

  ...bindings(
    "callee",
    adapter("sources"),
    "sourceTypes's returned callback",
    [["reference", adapter("proofsOf.root")]],
    adapter("proofsOf"),
  ),
  ...bindings(
    "callee",
    adapter("types"),
    "sourceTypes's returned callback",
    [["reference", adapter("proofsOf.probe.<callback>")]],
    adapter("proofsOf.probe"),
  ),
  ...bindings(
    "callee",
    inRegion("producers", "read"),
    "backend.occurrence's returned callback",
    [["call", inRegion("producers", "provedKind")]],
    inRegion("producers", "provedKind"),
  ),
  ...bindings(
    "callee",
    inRegion("producers", "source"),
    "sourceTypes's returned callback",
    [["call", inRegion("producers", "provedKind")]],
    inRegion("producers", "provedKind"),
  ),
  ...bindings(
    "callee",
    inRegion("binder", "prove"),
    "specialize.vectorUnder's vectorFrom arrow",
    [["call", inRegion("binder", "vectorFrom")]],
    inRegion("binder", "vectorFrom"),
  ),
  ...bindings("callee", inRegion("request", "at"), "positions's returned callback", [
    [
      "call",
      ...localSites(
        "request",
        "regionalRequest",
        "receivingRequest",
        "receivingRequest.<callback>",
        "stubsFrom.<callback>",
        "stubsFrom.<callback>.<callback>",
      ),
    ],
    ["reference", ...localSites("request", "regionalRequest", "receivingRequest")],
  ]),
  ...[
    ["start", "call or constraint start offset"],
    ["end", "call or constraint end offset"],
  ].flatMap(([member, target]) =>
    bindings(
      "callee",
      inRegion("receiving", member),
      `receive's charged ${target} arrow`,
      [
        [
          "call",
          inRegion("receiving", "between"),
          ...(member === "start" ? [inRegion("receiving", "between.<callback>")] : []),
        ],
      ],
      inRegion("receiving", "between"),
    ),
  ),
  ...[
    ["own", "screen.own and screenStatement.own"],
    ["assignable", "screenStatement's charged outer-place lookup"],
    ["dependent", "screen.dependent"],
  ].flatMap(([member, target]) =>
    bindings(
      "callee",
      inRegion("eligible", member),
      target,
      [["call", inRegion("eligible", "admitted")]],
      inRegion("eligible", "admitted"),
    ),
  ),
  atSite("callee", inRegion("eligible", "screen.dependent"), inRegion("eligible", "dependence"), {
    target: "callDependence's returned callback",
    owner: inRegion("eligible", "screen"),
  }),
  atSite("callee", inRegion("eligible", "screen"), inRegion("eligible", "ScreenInput.live"), {
    form: "reference",
    target: "specialize.locateOnce.live",
  }),
  ...[
    [
      "stop",
      ...localSites("eligible", "screen", "admitted"),
      inRegion("receiving", "receive"),
      ...driverSites("screened", "attempt"),
    ],
    [
      "told",
      inRegion("eligible", "failing.stop"),
      inRegion("receiving", "receive"),
      ...driverSites("screened", "attempt"),
    ],
  ].flatMap(([member, ...callers]) =>
    bindings("callee", inRegion("eligible", `Failing.${member}`), `failing.${member}`, [
      ["call", ...callers],
    ]),
  ),
  ...bindings(
    "callee",
    inRegion("eligible", "report"),
    "specialize's charged attempt and receive census arrows",
    [["call", inRegion("eligible", "failing.stop")]],
    inRegion("eligible", "failing"),
  ),
  ...bindings(
    "callee",
    inRegion("specialize", "report"),
    "specialize's charged attempt census arrow",
    [
      ["call", ...driverSites("reportActuals")],
      ["reference", ...driverSites("attempt")],
    ],
  ),
  ...[
    ["rootCalls", inRegion("receiving", "receive")],
    [
      "callsOf",
      ...driverSites(
        "depthOf",
        "drive",
        "closureOf",
        "stubsOf",
        "expands",
        "proverOf",
        "settledOf",
        "locateOnce",
      ),
    ],
    ["callsIn", ...driverSites("closureOf", "probeOnce", "resultOnce", "attempt")],
  ].flatMap(([member, ...callers]) =>
    bindings(
      "callee",
      inRegion("source-calls", `SourceInventory.${member}`),
      `sourceInventory.${member}`,
      [["call", ...callers]],
    ),
  ),
  ...[
    "closureOf",
    "calleesOf",
    "copiedOf",
    "screened",
    "rootedIn",
    "stubsOf",
    "owns",
    "building",
    "globalsOf",
    "hostOf",
    "run",
  ].map((member) =>
    atSite(
      "callee",
      inRegion("receiving", "receive"),
      inRegion("receiving", `StatementDriver.${member}`),
      { target: `specialize.${member === "owns" ? "claim" : member}` },
    ),
  ),
  ...bindings("callee", inRegion("specialize", "Located.live"), "specialize.locateOnce.live", [
    ["call", ...driverSites("settle", "reportActuals")],
  ]),
  ...bindings("callee", inRegion("specialize", "live"), "specialize.locateOnce.live", [
    ["call", inRegion("specialize", "contextsFrom")],
    ["reference", ...driverSites("screenOf")],
  ]),
  ...bindings(
    "callee",
    inRegion("specialize", "kinds"),
    "probeOnce's returned callback and backend.proofsOf.probe's returned callback",
    [["call", ...driverSites("vectorUnder.<callback>", "probeOnce.<callback>")]],
  ),
  atSite("callee", inRegion("specialize", "contextsFrom"), inRegion("specialize", "vectorsOf"), {
    target: "specialize.vectorsOfCall",
    owner: inRegion("specialize", "contextsFrom"),
  }),
];

/** The checker's configured scope, so a fixture can run through it as `checkChargedIteration` does. */
export const CONFIGURED = Object.freeze({
  files: chargedModules(resolve(import.meta.dirname, "../../..")),
  iteration: ITERATION_FILE,
  charge: CHARGE,
  outside: OUTSIDE,
});

/** The diagnostics of the charged modules of the repository at `root`. */
export function checkChargedIteration(root) {
  const project = new Project({
    tsConfigFilePath: resolve(root, "tsconfig.json"),
    skipAddingFilesFromTsConfig: true,
  });
  const files = chargedModules(root);
  for (const file of files) project.addSourceFileAtPath(resolve(root, file));
  project.resolveSourceFileDependencies();
  return chargedIterationDiagnostics(project.getProgram().compilerObject, root, {
    ...CONFIGURED,
    files,
  });
}

/**
 * @param {ts.Program} program
 * @param {string} root
 * @param {{ files: readonly string[], iteration: string, charge: string, outside: ReadonlySet<string> }} rules
 * @returns {{ fileName: string, line: number, column: number, message: string }[]}
 */
export function chargedIterationDiagnostics(program, root, rules) {
  const checker = program.getTypeChecker();
  const fileOf = (node) => {
    const sourceFile = node.getSourceFile();
    return program.isSourceFileDefaultLibrary(sourceFile)
      ? "lib"
      : relative(root, sourceFile.fileName).split(sep).join("/");
  };
  const charged = new Set(rules.files.filter((file) => file !== BACKEND));
  const diagnostics = [];
  const report = (node, message) => {
    const sourceFile = node.getSourceFile();
    const location = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    diagnostics.push({
      fileName: fileOf(node),
      line: location.line + 1,
      column: location.character + 1,
      message,
    });
  };

  /** The declaration a name refers to, through imports. */
  const declarationOf = (node) => {
    let symbol =
      node.parent !== undefined && ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
    if (symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.declarations?.[0];
    return declaration === undefined ? undefined : { symbol, declaration };
  };
  /** The name `OUTSIDE` lists a declaration by: its file, then its class or interface and its own name. */
  const nameOf = ({ symbol, declaration }) => {
    // (a constructor's parameter property is its class's)
    const owner =
      ts.isParameter(declaration) && ts.isConstructorDeclaration(declaration.parent)
        ? declaration.parent.parent
        : declaration.parent;
    const member =
      owner !== undefined &&
      (ts.isClassLike(owner) || ts.isInterfaceDeclaration(owner)) &&
      owner.name !== undefined
        ? `${owner.name.text}.`
        : "";
    return `${fileOf(declaration)}:${member}${symbol.name}`;
  };
  const names = (node, name) => {
    const target = declarationOf(node);
    return target !== undefined && nameOf(target) === name;
  };
  const callable = ({ symbol, declaration }, node) => {
    if (ts.isFunctionLike(declaration) || ts.isClassLike(declaration)) return true;
    const type = checker.getTypeOfSymbolAtLocation(symbol, node);
    return type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0;
  };
  /** Whether a name stands where it is called (`f(…)`, `this.#f(…)`, `new F(…)`), not used as a value. */
  const called = (node) => {
    const at =
      ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
    return (
      (ts.isCallExpression(at.parent) || ts.isNewExpression(at.parent)) &&
      at.parent.expression === at
    );
  };
  /** Whether every value a type holds is a primitive, which converts to text in constant work. */
  const primitive = (type) =>
    type.isUnion()
      ? type.types.every(primitive)
      : (type.flags &
          (ts.TypeFlags.StringLike |
            ts.TypeFlags.NumberLike |
            ts.TypeFlags.BooleanLike |
            ts.TypeFlags.BigIntLike |
            ts.TypeFlags.Null |
            ts.TypeFlags.Undefined |
            ts.TypeFlags.Void |
            ts.TypeFlags.EnumLike)) !==
        0;
  const converts = (expression) => !primitive(checker.getTypeAtLocation(expression));
  /** Whether a value of a type may be a collection of any size: an array, an iterable, or a type not known. */
  const collection = (type) => {
    if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) !== 0)
      return true;
    if (type.isUnion()) return type.types.some(collection);
    // (a branded primitive is a primitive)
    if (type.isIntersection()) return !type.types.some(primitive) && type.types.some(collection);
    if (primitive(type)) return false;
    return (
      checker.isArrayLikeType(type) ||
      type
        .getProperties()
        .some((property) => String(property.escapedName).startsWith("__@iterator"))
    );
  };
  /** The call a name stands at the callee of, if any. */
  const callAt = (node) => {
    const at =
      ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
    return (ts.isCallExpression(at.parent) || ts.isNewExpression(at.parent)) &&
      at.parent.expression === at
      ? at.parent
      : undefined;
  };
  /**
   * Each distinct declaration a name resolves to, through imports: one per named target and accessor kind, the one
   * with a body where overloads give several.
   */
  const targetsOf = (node) => {
    const first = declarationOf(node);
    if (first === undefined) return [];
    const found = new Map();
    for (const declaration of first.symbol.declarations) {
      const target = { symbol: first.symbol, declaration };
      const key = `${nameOf(target)} ${ts.isGetAccessor(declaration) ? "get" : ts.isSetAccessor(declaration) ? "set" : ""}`;
      const known = found.get(key);
      if (
        known === undefined ||
        (concreteBody(known.declaration) === undefined && concreteBody(declaration) !== undefined)
      )
        found.set(key, target);
    }
    return [...found.values()];
  };
  const calleesOf = (expression) =>
    ts.isPropertyAccessExpression(expression)
      ? targetsOf(expression.name)
      : ts.isIdentifier(expression)
        ? targetsOf(expression)
        : [];
  const calls = (expression, file, names) => {
    if (!ts.isCallExpression(expression)) return false;
    const target = declarationOf(
      ts.isPropertyAccessExpression(expression.expression)
        ? expression.expression.name
        : expression.expression,
    );
    return (
      target !== undefined && fileOf(target.declaration) === file && names.has(target.symbol.name)
    );
  };

  /** Whether a function is an arrow handed straight to the iterator, which charges each step it calls it for. */
  const iterated = (fn) => {
    if (!ts.isArrowFunction(fn) || !ts.isCallExpression(fn.parent)) return false;
    const callee = fn.parent.expression;
    const target = declarationOf(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
    return (
      fn.parent.arguments.includes(fn) &&
      target !== undefined &&
      fileOf(target.declaration) === rules.iteration
    );
  };
  /** Whether a statement charges a positive unit: `charge(counter)`, or `charge(counter, n)` with `n` a positive number. */
  const charges = (statement) => {
    if (
      statement === undefined ||
      !ts.isExpressionStatement(statement) ||
      !ts.isCallExpression(statement.expression) ||
      !ts.isPropertyAccessExpression(statement.expression.expression) ||
      !names(statement.expression.expression.name, rules.charge)
    )
      return false;
    const amount = statement.expression.arguments[1];
    return amount === undefined || (ts.isNumericLiteral(amount) && Number(amount.text) > 0);
  };

  const isAdapter = (node) =>
    ts.isFunctionDeclaration(node) &&
    ts.isSourceFile(node.parent) &&
    node.name !== undefined &&
    ADAPTER.has(node.name.text);
  /** Each identifier of `backend.ts` that names an adapter binds only its top-level function declaration, or is reported. */
  const adapterNames = (node) => {
    if (ts.isIdentifier(node) && ADAPTER.has(node.text)) {
      const symbol =
        ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
      const declarations = symbol?.declarations ?? [];
      if (
        declarations.length === 0 ||
        !declarations.every(
          (declaration) =>
            isAdapter(declaration) &&
            declaration.name.text === node.text &&
            fileOf(declaration) === BACKEND,
        )
      )
        report(
          node,
          `\`${node.text}\` binds other than its top-level function in backend.ts, the form the region rule enters.`,
        );
    }
    ts.forEachChild(node, adapterNames);
  };
  const checkedRegion = (node) => {
    const file = fileOf(node);
    if (file.startsWith(REGION)) return charged.has(file);
    if (file !== BACKEND || !rules.files.includes(BACKEND)) return false;
    for (let owner = node; owner !== undefined; owner = owner.parent)
      if (isAdapter(owner)) return true;
    return false;
  };
  const regionCaller = (node) => {
    const path = [];
    for (let owner = node.parent; owner !== undefined; owner = owner.parent) {
      if (!ts.isFunctionLike(owner)) continue;
      const name = owner.name ?? owner.parent.name;
      path.unshift(
        name !== undefined && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name))
          ? name.text
          : "<callback>",
      );
    }
    return `${fileOf(node)}:${path.join(".")}`;
  };
  const concreteBody = (declaration) => {
    if (ts.isFunctionLike(declaration)) return declaration.body;
    if (
      ts.isVariableDeclaration(declaration) &&
      (declaration.parent.flags & ts.NodeFlags.Const) !== 0 &&
      declaration.initializer !== undefined &&
      ts.isFunctionLike(declaration.initializer)
    )
      return declaration.initializer.body;
    return undefined;
  };

  const directCall = (statement) => {
    if (statement === undefined) return undefined;
    const value = ts.isExpressionStatement(statement)
      ? statement.expression
      : ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1
        ? statement.declarationList.declarations[0].initializer
        : undefined;
    const retained =
      value !== undefined && ts.isNonNullExpression(value) ? value.expression : value;
    const call =
      retained !== undefined &&
      ts.isElementAccessExpression(retained) &&
      retained.argumentExpression.getText() === "0"
        ? retained.expression
        : retained;
    return call !== undefined && ts.isCallExpression(call) ? call : undefined;
  };
  /** The statements that run before `node` in its own function, outermost block first. */
  const statementsBefore = (node) => {
    const runs = [];
    for (let child = node; child.parent !== undefined; child = child.parent) {
      const parent = child.parent;
      if (ts.isFunctionLike(parent)) break;
      if (!ts.isBlock(parent)) continue;
      runs.unshift(parent.statements.slice(0, parent.statements.indexOf(child)));
    }
    return runs.flat();
  };
  const precedingCall = (node, name, accepts = () => true) =>
    statementsBefore(node).some((statement) => {
      const prior = directCall(statement);
      return prior !== undefined && resolvedCall(prior, name) && accepts(prior);
    });
  const chargeShapes = {
    call: (statement, name) => resolvedCall(directCall(statement), name),
    each: (statement, name) => {
      if (
        !ts.isForOfStatement(statement) ||
        !calls(statement.expression, rules.iteration, new Set(["each"]))
      )
        return false;
      const body = statement.statement;
      const only = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : body;
      return resolvedCall(directCall(only), name);
    },
  };
  /** Whether a named charge's statements, each of its `shapes`, run before `node` in their order. */
  const precededBy = (node, name, shapes) => {
    let at = 0;
    for (const statement of statementsBefore(node))
      if (at < shapes.length && chargeShapes[shapes[at]](statement, name)) at += 1;
    return at === shapes.length;
  };
  const copiedTextIngress = REGION_BOUNDARIES.filter((row) => row.charge?.debit !== undefined);
  const checkCopiedTextIngress = (node, caller, callee, form) => {
    const ingress = copiedTextIngress.find((row) => row.caller === callee);
    if (ingress === undefined) return;
    const { wrapper, debit, shapes } = ingress.charge;
    if (form !== "call" || caller !== wrapper || !precededBy(node, debit, shapes))
      report(node, `\`${callee}\` needs the copied-text precharge in \`${wrapper}\` before entry.`);
  };
  const resolvedCall = (node, name) => {
    if (node === undefined || !ts.isCallExpression(node)) return false;
    const targets = calleesOf(node.expression);
    return targets.length > 0 && targets.every((target) => nameOf(target) === name);
  };
  /** Whether `regionalOutput` opens with `const options = regionalOptions(request.options, regional, debit);`, by parameter. */
  const optionsFirst = (fn) => {
    const first = ts.isBlock(fn.body) ? fn.body.statements[0] : undefined;
    if (
      first === undefined ||
      !ts.isVariableStatement(first) ||
      (first.declarationList.flags & ts.NodeFlags.Const) === 0 ||
      first.declarationList.declarations.length !== 1
    )
      return false;
    const [declaration] = first.declarationList.declarations;
    const call = declaration.initializer;
    const [request, regional, debit] = fn.parameters;
    const parameter = (node, declared) =>
      ts.isIdentifier(node) &&
      declared !== undefined &&
      declarationOf(node)?.declaration === declared;
    if (
      !ts.isIdentifier(declaration.name) ||
      declaration.name.text !== "options" ||
      declaration.type !== undefined ||
      call === undefined ||
      !ts.isCallExpression(call) ||
      call.questionDotToken !== undefined ||
      !resolvedCall(call, adapter("regionalOptions")) ||
      call.arguments.length !== 3
    )
      return false;
    const [options, ofRequest, ofDebit] = call.arguments;
    return (
      ts.isPropertyAccessExpression(options) &&
      options.questionDotToken === undefined &&
      options.name.text === "options" &&
      parameter(options.expression, request) &&
      parameter(ofRequest, regional) &&
      parameter(ofDebit, debit)
    );
  };
  /** Each getter a type's field `key` reads, on every member of a union. */
  const gettersOf = (type, key) => {
    const found = [];
    for (const member of type.isUnion() ? type.types : [type]) {
      const symbol = checker.getPropertyOfType(checker.getApparentType(member), key);
      for (const declaration of symbol?.declarations ?? [])
        if (
          ts.isGetAccessor(declaration) &&
          !found.some((known) => known.declaration === declaration)
        )
          found.push({ symbol, declaration });
    }
    return found;
  };
  const readsGetters = (type) =>
    (type.isUnion() ? type.types : [type]).some((member) =>
      checker
        .getPropertiesOfType(checker.getApparentType(member))
        .some((property) => property.declarations?.some(ts.isGetAccessor)),
    );
  const literalText = (key) =>
    ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) ? key.text : undefined;
  /** A binding pattern's key as text: a name or a literal, written plainly or in brackets. */
  const bindingKey = (key) =>
    ts.isIdentifier(key)
      ? key.text
      : literalText(ts.isComputedPropertyName(key) ? key.expression : key);
  /** Whether the checker resolves `call` to a `RETAINED_COPIES` maker's declaration. */
  const retainedMaker = (call) => {
    const declaration = checker.getResolvedSignature(call)?.getDeclaration();
    const symbol =
      declaration?.name === undefined ? undefined : checker.getSymbolAtLocation(declaration.name);
    return symbol !== undefined && RETAINED_COPIES.has(nameOf({ symbol, declaration }));
  };
  /** A read of field `text` of `type` by other than a property name: its getter's row; reported if `text` is unknown. */
  const fieldRead = (node, type, text) => {
    if (text === undefined) {
      if (readsGetters(type))
        report(
          node,
          "A computed key may read a getter past the region's getter check. Read it by name.",
        );
      return;
    }
    for (const getter of gettersOf(type, text)) regionBoundary(node, getter, "get");
  };
  /** Whether an object literal is written to, as an assignment's or a loop's target, whole or nested. */
  const assigned = (node) => {
    let at = node;
    while (
      ts.isArrayLiteralExpression(at.parent) ||
      ts.isObjectLiteralExpression(at.parent) ||
      ts.isPropertyAssignment(at.parent) ||
      ts.isParenthesizedExpression(at.parent) ||
      ts.isSpreadElement(at.parent)
    )
      at = at.parent;
    const parent = at.parent;
    return (
      (ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        parent.left === at) ||
      ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === at)
    );
  };
  const constantDeclaration = (node) => {
    if (node === undefined || !ts.isIdentifier(node)) return undefined;
    const declaration = declarationOf(node)?.declaration;
    return declaration !== undefined &&
      ts.isVariableDeclaration(declaration) &&
      (declaration.parent.flags & ts.NodeFlags.Const) !== 0
      ? declaration
      : undefined;
  };
  const hotDeclarations = (node) => {
    if (!resolvedCall(node, SESSION_DECLARATIONS) || node.arguments.length !== 1) return false;
    const [files] = node.arguments;
    if (!ts.isArrayLiteralExpression(files) || files.elements.length !== 1) return false;
    const program = declarationOf(files.elements[0])?.declaration;
    if (!(
      program !== undefined &&
      ts.isBindingElement(program) &&
      ts.isObjectBindingPattern(program.parent) &&
      (program.propertyName ?? program.name).getText() === "program" &&
      ts.isVariableDeclaration(program.parent.parent) &&
      program.parent.parent.initializer?.getText() === "regional.file"
    ))
      return false;
    return precedingCall(node, VALIDATE_SEMANTICS, (call) => {
      const [files] = call.arguments;
      if (files === undefined || !ts.isArrayLiteralExpression(files) || files.elements.length !== 1)
        return false;
      const [file] = files.elements;
      return (
        ts.isObjectLiteralExpression(file) &&
        file.properties.some(
          (property) =>
            ts.isShorthandPropertyAssignment(property) &&
            property.name.text === "program" &&
            declarationOf(property.name)?.declaration === program,
        )
      );
    });
  };
  const hotGlobals = (node) =>
    resolvedCall(node, "lib:ReadonlyArray.flatMap") &&
    ts.isPropertyAccessExpression(node.expression) &&
    hotDeclarations(node.expression.expression);
  const precharged = (node, charge) => {
    if (charge.debit !== undefined) return true;
    if (charge === optionsCharge)
      return precedingCall(
        node,
        charge.wrapper,
        (call) =>
          call.arguments.length === 1 &&
          call.arguments[0].getText() === "regional.file.source.length",
      );
    return precedingCall(
      node,
      inRegion("request", "at"),
      (call) =>
        ts.isVariableDeclaration(call.parent) &&
        call.parent.name.getText() === "whole" &&
        precedingCall(
          call,
          charge.wrapper,
          (wrapper) =>
            ts.isVariableDeclaration(wrapper.parent) &&
            wrapper.parent === constantDeclaration(call.expression),
        ),
    );
  };
  const regionMatches = (row, node, target, caller, callee, form) => {
    if (row.callee !== callee || row.form !== form) return false;
    if (row.caller !== undefined && row.caller !== caller) return false;
    if (row.owner !== undefined && regionCaller(target.declaration) !== row.owner) return false;
    if (row.charge !== undefined && !precharged(node, row.charge)) return false;
    if (row.charge === optionsCharge) {
      if (callee === SESSION_DECLARATIONS) return hotDeclarations(node);
      if (callee === "lib:ReadonlyArray.flatMap") return hotGlobals(node);
      return (
        node.arguments?.length === 1 &&
        hotGlobals(constantDeclaration(node.arguments[0])?.initializer)
      );
    }
    if (row.charge === positionsCharge)
      return (
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isStringLiteral(node.expression.expression) &&
        node.expression.expression.text === " " &&
        node.arguments.length === 1 &&
        node.arguments[0].getText() === "whole.end.offset + 1 - length"
      );
    if (row.argument !== undefined && node.arguments[0]?.getText() !== row.argument) return false;
    if (row.fixedTable) {
      const args = node.arguments ?? [];
      return args.length === 0 || (args.length === 1 && ts.isArrayLiteralExpression(args[0]));
    }
    if (row.fixedPrefix) {
      const declaration = constantDeclaration(node.arguments[0]);
      return (
        declaration !== undefined &&
        declaration.initializer !== undefined &&
        ts.isStringLiteral(declaration.initializer)
      );
    }
    return callee !== "lib:String" || node.arguments.every((arg) => !converts(arg));
  };
  const seenRegionSites = new Set();
  const regionBoundary = (node, target, form) => {
    const caller = regionCaller(node);
    const callee = nameOf(target);
    checkCopiedTextIngress(node, caller, callee, form);
    const body = concreteBody(target.declaration);
    if (form !== "new" && body !== undefined && checkedRegion(body)) return;
    const rows = REGION_BOUNDARIES.filter((row) =>
      regionMatches(row, node, target, caller, callee, form),
    );
    if (rows.length === 0 || rows.some((row) => seenRegionSites.has(row))) {
      report(node, `\`${callee}\` (${form}) has no region boundary row for \`${caller}\`.`);
    } else {
      for (const row of rows)
        if (row.kind === "residual" || row.kind === "precharge") seenRegionSites.add(row);
    }
  };
  const regionReference = (node) => {
    const at =
      ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
    for (const target of targetsOf(node)) {
      if (!callable(target, node)) continue;
      // (a read of a property with both accessors runs its getter, checked as one)
      if (ts.isSetAccessor(target.declaration) && target.symbol.declarations.some(ts.isGetAccessor))
        continue;
      if (ts.isGetAccessor(target.declaration)) {
        regionBoundary(at, target, "get");
        continue;
      }
      if (callAt(node) !== undefined) continue;
      const parent = at.parent;
      const instanceTest =
        ts.isClassLike(target.declaration) &&
        ts.isBinaryExpression(parent) &&
        parent.right === at &&
        parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword;
      const numberReceiver =
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === at &&
        ["isFinite", "isInteger"].includes(parent.name.text) &&
        callAt(parent.name) !== undefined;
      regionBoundary(
        at,
        target,
        instanceTest ? "instanceof" : numberReceiver ? "receiver" : "reference",
      );
    }
  };
  const syntaxLinkLoop = (node) => {
    if (!ts.isForStatement(node) || regionCaller(node) !== adapter("answerAt")) return false;
    const statement = node.statement;
    return (
      charges(statement) &&
      node.initializer?.getText() === "let link: Expression = node" &&
      node.condition?.getText().replace(/\s+/g, "") ===
        'link.kind==="propertyAccessExpression"||link.kind==="indexExpression"||link.kind==="parenthesizedExpression"' &&
      node.incrementor?.getText() ===
        'link = link.kind === "parenthesizedExpression" ? link.expression : link.object' &&
      statement.expression.arguments[0]?.getText() === '"regionSteps"' &&
      statement.expression.arguments[1]?.getText() === "2"
    );
  };

  for (const file of rules.files) {
    const sourceFile = program.getSourceFile(resolve(root, file));
    if (sourceFile === undefined) throw new Error(`${file} is not in the program.`);
    const outside = file === OBJECTS_FILE ? OBJECTS_OUTSIDE : rules.outside;
    const region = file === BACKEND || file.startsWith(REGION);
    const iterators = new Set(region ? ["each", "steps", "debitedArray"] : ["each", "steps"]);
    const visit = (node) => {
      if (
        ts.isCallExpression(node) &&
        retainedMaker(node) &&
        node.arguments
          .slice(1)
          .some(
            (entries) =>
              entries.kind !== ts.SyntaxKind.NullKeyword && !ts.isArrayLiteralExpression(entries),
          )
      )
        report(node, "A retained maker copies the entries handed it uncharged: make it empty.");
      if (region) {
        if (ts.isElementAccessExpression(node))
          fieldRead(
            node,
            checker.getTypeAtLocation(node.expression),
            literalText(node.argumentExpression),
          );
        else if (
          ts.isBindingElement(node) &&
          ts.isObjectBindingPattern(node.parent) &&
          node.dotDotDotToken === undefined
        )
          fieldRead(
            node,
            checker.getTypeAtLocation(node.parent),
            bindingKey(node.propertyName ?? node.name),
          );
        else if (ts.isObjectLiteralExpression(node) && assigned(node))
          report(
            node,
            "A destructuring assignment reads fields past the region's getter check. Read each by name.",
          );
        else if (
          ts.isSpreadAssignment(node) &&
          readsGetters(checker.getTypeAtLocation(node.expression))
        )
          report(
            node,
            "An object spread reads each getter of its operand past the region's getter check.",
          );
      }
      if (region && (ts.isCallExpression(node) || ts.isNewExpression(node))) {
        const targets = calleesOf(node.expression);
        if (targets.length === 0 || targets.some((target) => ts.isGetAccessor(target.declaration)))
          report(
            node,
            "An unresolved or computed callee escapes region boundary checking. Name its callable.",
          );
        else
          for (const target of targets)
            regionBoundary(node, target, ts.isCallExpression(node) ? "call" : "new");
      }
      // Unresolved/opaque calls could hide a native copy (including an any-cast method).
      if (file === OBJECTS_FILE && ts.isCallExpression(node)) {
        const expression = ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name
          : node.expression;
        const target = declarationOf(expression);
        if (target === undefined)
          report(node, "An unresolved call escapes charged-work checking. Name a typed callable.");
        else if (
          fileOf(target.declaration) === OBJECTS_FILE &&
          !ts.isFunctionLike(target.declaration) &&
          !(
            ts.isVariableDeclaration(target.declaration) &&
            target.declaration.initializer !== undefined &&
            ts.isFunctionLike(target.declaration.initializer)
          )
        )
          report(node, "An opaque local callable has no checked body. Name its charged function.");
      }
      if (file === OBJECTS_FILE && ts.isClassLike(node) && (node.heritageClauses?.length ?? 0) > 0)
        report(
          node,
          "Class inheritance can copy through a base constructor. Use an explicit charged operation.",
        );
      // A local constructor alias bypasses the ordinary declaration check; fail closed in the newly covered module.
      if (file === OBJECTS_FILE && ts.isNewExpression(node)) {
        const target = declarationOf(node.expression);
        if (
          target === undefined ||
          (!ts.isClassLike(target.declaration) && !WALKING_CONSTRUCTORS.has(nameOf(target)))
        )
          report(node, "A constructor alias escapes charged-copy checking. Name the constructor.");
      }
      // Instance fields run before a constructor body: only fixed, non-calling initializers here.
      if (
        file === OBJECTS_FILE &&
        ts.isPropertyDeclaration(node) &&
        node.initializer !== undefined
      ) {
        const value = node.initializer;
        const fixed =
          ts.isLiteralExpression(value) ||
          value.kind === ts.SyntaxKind.TrueKeyword ||
          value.kind === ts.SyntaxKind.FalseKeyword ||
          value.kind === ts.SyntaxKind.NullKeyword ||
          (ts.isNewExpression(value) &&
            (value.arguments?.length ?? 0) === 0 &&
            (() => {
              const target = declarationOf(value.expression);
              return target !== undefined && WALKING_CONSTRUCTORS.has(nameOf(target));
            })());
        if (!fixed)
          report(
            value,
            "A field initializer can run before entry charging. Move it into the charged constructor.",
          );
      }
      // a body repeats as often as it is entered: a recursion, a function used as a value, a call through anything
      if (ts.isFunctionLike(node) && node.body !== undefined && !iterated(node)) {
        const first = ts.isBlock(node.body) ? node.body.statements[0] : undefined;
        const entry = directCall(first);
        const adapterEntry =
          region &&
          isAdapter(node) &&
          ((node.name.text === "regionalOutput" && optionsFirst(node)) ||
            (node.name.text === "regionalOptions" &&
              entry !== undefined &&
              calleesOf(entry.expression).length === 1 &&
              calleesOf(entry.expression)[0].declaration === node.parameters[2]));
        const optionsArrow =
          region &&
          ts.isArrowFunction(node) &&
          ts.isCallExpression(node.parent) &&
          node.parent.arguments.includes(node) &&
          regionCaller(node) === adapter("regionalOptions") &&
          hotGlobals(node.parent) &&
          precharged(node.parent, optionsCharge);
        if (!charges(first) && !adapterEntry && !optionsArrow)
          report(
            node.name ?? node,
            "A function body goes uncharged: charge a positive unit as its first statement, or hand it as an " +
              "arrow straight to `charged-iteration.ts`.",
          );
      }
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
      if (
        (ts.isForStatement(node) && !(region && syntaxLinkLoop(node))) ||
        ts.isForInStatement(node) ||
        ts.isWhileStatement(node) ||
        ts.isDoStatement(node)
      )
        report(node, "A raw loop goes uncharged. Walk with `each` or `steps`.");
      else if (ts.isForOfStatement(node) && !calls(node.expression, rules.iteration, iterators))
        report(node, "A `for…of` loop goes uncharged unless it walks `each(…)` or `steps(…)`.");
      else if (ts.isSpreadElement(node)) report(node, "A spread walks its operand uncharged.");
      else if (ts.isBindingElement(node) && node.dotDotDotToken !== undefined)
        report(node, "A rest element copies uncharged.");
      else if (ts.isParameter(node) && node.dotDotDotToken !== undefined)
        report(node, "A rest parameter copies uncharged.");
      else if (ts.isSpreadAssignment(node)) {
        // (in objects.ts any object spread: an `object`-typed operand may be an array)
        const type = checker.getTypeAtLocation(node.expression);
        if (
          file === OBJECTS_FILE ||
          type.getStringIndexType() !== undefined ||
          type.getNumberIndexType() !== undefined ||
          checker.isArrayLikeType(type)
        )
          report(node, "The spread of an object with an index signature copies it uncharged.");
      } else if (
        ts.isYieldExpression(node) &&
        node.asteriskToken !== undefined &&
        (node.expression === undefined || !ts.isCallExpression(node.expression))
      )
        report(node, "A `yield*` walks its operand uncharged unless the operand is a call.");
      else if (ts.isElementAccessExpression(node)) {
        const type = checker.getTypeAtLocation(node);
        if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0)
          report(node, "A callable reached by a computed member escapes this check. Name it.");
      } else if (ts.isTemplateSpan(node) && converts(node.expression))
        report(node.expression, "A template converts an object to text uncharged.");
      else if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.PlusToken ||
          node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) &&
        (converts(node.left) || converts(node.right))
      )
        report(node, "A `+` converts an object to text uncharged.");
      else if (
        (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) &&
        !ts.isPartOfTypeNode(node) &&
        !declares(node)
      ) {
        if (region) {
          regionReference(node);
          return;
        }
        const target = declarationOf(node);
        if (target !== undefined && callable(target, node)) {
          const where = fileOf(target.declaration);
          if (!charged.has(where) && where !== rules.iteration) {
            const name = nameOf(target);
            if (!outside.has(name))
              report(
                node,
                `\`${name}\` is not in OUTSIDE (tools/oxlint/type-core/check-charged-iteration.mjs): list it with why a call ` +
                  "walks nothing uncharged, or walk through charged-iteration.ts.",
              );
            // (in objects.ts an allowed function is only called, so the rule below sees each call's arguments; a getter
            // is read, not handed on)
            else if (
              file === OBJECTS_FILE &&
              callAt(node) === undefined &&
              !ts.isGetAccessor(target.declaration)
            )
              report(
                node,
                `\`${name}\` is used as a value, so its calls' arguments escape this check: call it directly, ` +
                  "in an arrow if a helper needs a callback.",
              );
            else if (
              file === OBJECTS_FILE &&
              !OBJECTS_COLLECTIONS.has(name) &&
              (callAt(node)?.arguments ?? []).some(
                (argument) =>
                  !ts.isArrayLiteralExpression(argument) &&
                  collection(checker.getTypeAtLocation(argument)),
              )
            )
              report(
                node,
                `\`${name}\` is handed a collection of any size, which it may walk for one charge: walk it ` +
                  "through charged-iteration.ts, or list the call in OBJECTS_COLLECTIONS with what it does with it.",
              );
            else if (CONVERSIONS.has(name) && called(node) && node.parent.arguments.some(converts))
              report(node, `\`${symbolText(node)}(…)\` converts an object to text uncharged.`);
            else if (
              WALKING_CONSTRUCTORS.has(name) &&
              ts.isNewExpression(node.parent) &&
              node.parent.expression === node &&
              (node.parent.arguments?.length ?? 0) > 0 &&
              // (a table written out in full has a fixed size)
              !ts.isArrayLiteralExpression(node.parent.arguments[0])
            )
              report(node, `\`new ${symbolText(node)}(…)\` walks its argument uncharged.`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    if (file === BACKEND) {
      adapterNames(sourceFile);
      sourceFile.forEachChild((node) => {
        if (isAdapter(node)) visit(node);
      });
    } else visit(sourceFile);
    if (file === OBJECTS_FILE)
      objectsLanguage({
        checker,
        sourceFile,
        iteration: rules.iteration,
        outside,
        fileOf,
        nameOf,
        report,
      });
  }

  return diagnostics.sort(
    (a, b) => a.fileName.localeCompare(b.fileName) || a.line - b.line || a.column - b.column,
  );
}

/** Whether a name is the one a declaration gives (a function's, a field's, a variable's), not a reference. */
function declares(node) {
  const parent = node.parent;
  return (
    parent !== undefined &&
    parent.name === node &&
    (ts.isDeclarationStatement(parent) ||
      ts.isClassElement(parent) ||
      ts.isTypeElement(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassExpression(parent))
  );
}

function symbolText(node) {
  return ts.isIdentifier(node) ? node.text : node.getText();
}
