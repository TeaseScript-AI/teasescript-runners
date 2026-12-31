import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type * as TypeScript from "typescript";

import {
  DRIVER_OWNERS,
  ENTRY_OWNERS,
  type EntryDeclaration,
  SESSION_OWNERS,
  type TraceOwnerRow,
} from "../../../src/runtime/chain/trace-owners.js";

// The value trace's inventory both ways (#3027 step 7), by the TypeScript checker: a value typed as a port face is
// used only as a dotted access's object, handed to a face, or tested for presence; each access of a port (any face
// member) is answered by branch rows (`ANSWERS`) along the calls the graph follows (`OFF_PATH`). Not seen (#4721): a
// face held without its type, a call given no body; the plays guard these and which branch runs (#3027 step 7).

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "../../../..");
// The build's `tsc` is the native one (`@typescript/native`), whose checker a test cannot load.
// EVIDENCE: the `typescript` package `package.json` declares, whose checker this reads.
const ts = createRequire(join(ROOT, "package.json"))("typescript") as typeof TypeScript;

/** The two modules that implement the ports; a path into them ends there. */
const PORT_FILES = ["src/runtime/chain/trace-hooks.ts", "src/runtime/debug/debug-trace.ts"];

/**
 * The session's operations whose row is the trace `#run` opens and ends (`where: OPERATE`). The other operations
 * `#run` runs answer by their own rows (`completeAction`, `applyExternalStorageEdit`) or record nothing (`none`).
 */
const OPERATIONS = [
  "session.observeTime",
  "session.reportMediaLoad",
  "session.resumeRandomDraw",
  "session.run",
  "session.runOn",
  "session.step",
  "session.stepToEvent",
];

/** The entries whose walk names a handed reference's adapters (`storeEntries`' `walked`); traced, an append only drops it. */
const WALKS = [
  "appendIndex",
  "appendProperty",
  "referenceValue",
  "storeIndex",
  "storeProperty.reference",
  "validateTarget.reference",
];

/**
 * Each occurrence a branch row's path reaches (`path owner port`, `#n` for an owner's n-th of one port), and the rows
 * it serves: an entry's (`entry`, `entry.variant`), the driver's or the session's (`driver.op`, `session.op`). Each
 * names the port's adapter (`draws` for a draw's or round's recorder, `store.member` for the store's; none names a
 * hook's, `hook.member`), and each row's adapter needs an occurrence.
 */
const ANSWERS: Readonly<Record<string, readonly string[]>> = {
  "src/runtime/chain/blocks.ts startChainBlock EntryTrace.blockHandle": ["driver.blockStart"],
  "src/runtime/chain/driver.ts complete EntryTrace.returned": ["driver.return"],
  "src/runtime/chain/driver.ts push EntryTrace.called": ["driver.frameInstallation"],
  "src/runtime/chain/session.ts GeneratedRuntimeSession.#run TraceStore.abandon": OPERATIONS,
  "src/runtime/chain/session.ts GeneratedRuntimeSession.#run TraceStore.close": OPERATIONS,
  "src/runtime/chain/session.ts GeneratedRuntimeSession.#run TraceStore.fail": OPERATIONS,
  "src/runtime/chain/session.ts GeneratedRuntimeSession.#run TraceStore.open": OPERATIONS,
  "src/runtime/chain/session.ts GeneratedRuntimeSession.applyExternalStorageEdit EntryTrace.storageEdited":
    ["session.applyExternalStorageEdit"],
  // A timed-out interaction's (the driver's due work) and an answered one's.
  "src/runtime/chain/waiting-kinds.ts generatedInteractions.deliver EntryTrace.answered": [
    "driver.otherWork",
    "session.completeAction",
  ],
  "src/runtime/entries/captures.ts captureEntries.hideCamera EntryTrace.stateChanged": [
    "hideCamera",
  ],
  "src/runtime/entries/captures.ts captureEntries.showCamera EntryTrace.stateChanged": [
    "showCamera.state",
  ],
  "src/runtime/entries/captures.ts complete.cataloged EntryTrace.photoCataloged": [
    "session.completeAction",
  ],
  "src/runtime/entries/captures.ts complete.deliver EntryTrace.answered": [
    "session.completeAction",
  ],
  "src/runtime/entries/globals.ts globalEntries.declareGlobal EntryTrace.globalWritten": [
    "declareGlobal",
  ],
  "src/runtime/entries/globals.ts storeGlobal EntryTrace.globalWritten": ["assignGlobal"],
  "src/runtime/entries/interaction.ts interactionEntries.take EntryTrace.taken": ["take"],
  "src/runtime/entries/library.ts runtimeLibrary.debugMode EntryTrace.hostStateRead": ["debugMode"],
  "src/runtime/entries/library.ts runtimeLibrary.lastVersion EntryTrace.hostStateRead": [
    "lastVersion",
  ],
  "src/runtime/entries/loops.ts loopEntries.forSource EntryTrace.loopSource": ["forSource"],
  "src/runtime/entries/media.ts mediaEntries.stopAudio EntryTrace.stateChanged": ["stopAudio"],
  "src/runtime/entries/messages.ts callMessage EntryTrace.messageRemoved": ["method.removeMessage"],
  "src/runtime/entries/messages.ts storeMessage EntryTrace.messageWritten": [
    "storeProperty.messageText",
  ],
  // The pause arm's round recorder reads the draws when it draws (`RoundRecorder.of`).
  "src/runtime/entries/methods.ts methodEntries EntryTrace.draws": ["method.pauseDueTimer"],
  "src/runtime/entries/methods.ts methodEntries.method EntryTrace.methodCalled": [
    "method.changing",
    "method.reading",
    "method.speakerPath",
  ],
  // A timer's method, a medium's, a button's removal.
  "src/runtime/entries/methods.ts methodValue EntryTrace.stateWritten": ["method.timed"],
  "src/runtime/entries/methods.ts methodValue EntryTrace.stateWritten#2": ["method.timed"],
  "src/runtime/entries/methods.ts methodValue EntryTrace.stateWritten#3": ["method.removeButton"],
  "src/runtime/entries/player-profile.ts playerProfileEntries.copyPlayerProfile.set EntryTrace.profileFieldCopied":
    ["copyPlayerProfile"],
  "src/runtime/entries/player-profile.ts playerProfileEntries.playerProfileField EntryTrace.hostStateRead":
    ["playerProfileField"],
  "src/runtime/entries/say.ts handleNotation.notation EntryTrace.stateRead": [
    "prepareSayText.handleText",
    "say.handleText",
  ],
  "src/runtime/entries/say.ts sayEntries.say.say EntryTrace.beginText": ["say.output"],
  "src/runtime/entries/say.ts sayEntries.say.say EntryTrace.endText": ["say.output"],
  "src/runtime/entries/say.ts sayEntries.say.say EntryTrace.output": ["say.output"],
  "src/runtime/entries/say.ts sayEntries.say.say EntryTrace.handed": ["say.presentation"],
  "src/runtime/entries/say.ts sayEntries.say.say EntryTrace.handed#2": ["say.preparedText"],
  "src/runtime/entries/speakers.ts speakerEntries.declareSpeaker EntryTrace.speakerDeclared": [
    "declareSpeaker.declaration",
  ],
  "src/runtime/entries/stage-images.ts stageImageEntries.hideImage EntryTrace.image": ["hideImage"],
  "src/runtime/entries/stage-images.ts stageImageEntries.showImage EntryTrace.image": ["showImage"],
  "src/runtime/entries/speakers.ts speakerEntries.contextualSpeaker EntryTrace.stateRead": [
    "contextualSpeaker",
  ],
  "src/runtime/entries/storage.ts complete EntryTrace.storageAcknowledged": [
    "session.completeAction",
  ],
  "src/runtime/entries/storage.ts storageEntries.storageDefault EntryTrace.loadDefault": [
    "storageDefault",
  ],
  "src/runtime/entries/storage.ts storageEntries.storageLoad EntryTrace.load": [
    "storageLoad.found",
  ],
  "src/runtime/entries/storage.ts storageEntries.storageLoad EntryTrace.load#2": [
    "storageLoad.missed",
  ],
  "src/runtime/entries/storage.ts storageEntries.storageLoad EntryTrace.load#3": [
    "storageLoad.probe",
  ],
  "src/runtime/entries/storage.ts storageEntries.storageLoad EntryTrace.loadOwed": [
    "storageLoad.defaulted",
  ],
  "src/runtime/entries/storage.ts storageEntries.storageWrite EntryTrace.awaitStorage": [
    "storageWrite.persistent",
  ],
  "src/runtime/entries/storage.ts storageEntries.storageWrite EntryTrace.storage": [
    "storageWrite.immediate",
  ],
  "src/runtime/entries/stores.ts IndexTargetContext.read EntryTrace.handed": [
    "storeIndex",
    "validateTarget.index",
  ],
  // The store arm's round recorder reads the draws when it draws (`RoundRecorder.of`).
  "src/runtime/entries/stores.ts storeEntries EntryTrace.draws": ["storeProperty.timerExpiry"],
  "src/runtime/entries/stores.ts storeEntries.prepareField EntryTrace.referenceRoot": [
    "prepareField",
  ],
  "src/runtime/entries/stores.ts storeEntries.prepareGlobal EntryTrace.referenceRoot": [
    "prepareGlobal",
  ],
  // A prepared reference's use and its walks (#4738): the handed read and each property step's read.
  "src/runtime/entries/stores.ts storeEntries.appendIndex EntryTrace.dropReference": [
    "appendIndex",
  ],
  "src/runtime/entries/stores.ts storeEntries.appendProperty EntryTrace.dropReference": [
    "appendProperty",
  ],
  "src/runtime/entries/stores.ts storeEntries.tracedRead EntryTrace.propertyRead": [
    "appendIndex",
    "appendProperty",
    "prepareFrom",
    "prepareProperty.step",
    "referenceValue",
    "storeIndex",
    "storeProperty.reference",
    "validateTarget.reference",
  ],
  "src/runtime/entries/stores.ts storeEntries.prepareFrom EntryTrace.handoffOf": ["prepareFrom"],
  "src/runtime/entries/stores.ts storeEntries.prepareFrom EntryTrace.takeReference": [
    "prepareFrom",
  ],
  "src/runtime/entries/stores.ts storeEntries.walked EntryTrace.handoffOf": WALKS,
  "src/runtime/entries/stores.ts storeEntries.walked EntryTrace.takeReference": WALKS,
  "src/runtime/entries/stores.ts storeEntries.walked EntryTrace.takeReference#2": WALKS,
  "src/runtime/entries/stores.ts storeEntries.start EntryTrace.referenceReached": [
    "prepareField",
    "prepareFrom",
    "prepareGlobal",
    "prepareSlot",
    "prepareValue",
  ],
  "src/runtime/entries/stores.ts storeEntries.step EntryTrace.referenceReached": [
    "prepareIndex",
    "prepareProperty.step",
  ],
  "src/runtime/entries/stores.ts storeEntries.storeIndex EntryTrace.storedThrough": ["storeIndex"],
  "src/runtime/entries/stores.ts storeEntries.storeIndex EntryTrace.storedThrough#2": [
    "storeIndex",
  ],
  // A speaker's, the camera's, a timer's and a medium's property.
  "src/runtime/entries/stores.ts storeEntries.storeProperty EntryTrace.stateWritten": [
    "storeProperty.state",
  ],
  "src/runtime/entries/stores.ts storeEntries.storeProperty EntryTrace.stateWritten#2": [
    "storeProperty.state",
  ],
  "src/runtime/entries/stores.ts storeEntries.storeProperty EntryTrace.stateWritten#3": [
    "storeProperty.state",
  ],
  "src/runtime/entries/stores.ts storeEntries.storeProperty EntryTrace.stateWritten#4": [
    "storeProperty.state",
  ],
  "src/runtime/entries/stores.ts storeEntries.storeProperty EntryTrace.storedThrough": [
    "storeProperty.variable",
    "storeProperty.speakerPath",
  ],
  // A selection's draw: a property's `.random()`, a prepared path's first `.random()` step, a shown list.
  "src/runtime/entries/support.ts draw EntryTrace.draws": [
    "prepareProperty.random",
    "property.random",
    "textPart.shownList",
  ],
  // The shared draws' context (`LibraryDraws.trace`): a builtin, a shuffle, a ranged duration, a tag query.
  "src/runtime/entries/support.ts sessionDraws EntryTrace.draws": [
    "builtin.draw",
    "method.shuffle",
    "startTimer.draw",
    "tagQuery",
    "timer",
    "wait",
  ],
  "src/runtime/entries/support.ts tracedStage EntryTrace.beginStage": [
    "declareSpeaker.stage",
    "say.stage",
  ],
  "src/runtime/entries/support.ts tracedStage EntryTrace.commitStage": [
    "declareSpeaker.stage",
    "say.stage",
  ],
  "src/runtime/entries/support.ts tracedStage EntryTrace.rollbackStage": [
    "declareSpeaker.stage",
    "say.stage",
  ],
  "src/runtime/entries/values.ts valueEntries.textPart EntryTrace.interpolation": [
    "textPart.value",
  ],
  "src/runtime/entries/values.ts valueEntries.textPart EntryTrace.placeholder": ["textPart.value"],
  "src/runtime/entries/transfers.ts destinationOf EntryTrace.draws": [
    "callFile.picked",
    "gotoFile.picked",
  ],
  "src/runtime/entries/values.ts valueEntries.property EntryTrace.propertyRead": ["property.state"],
  "src/runtime/expression-rules/draws.ts matchTagQuery DrawRecorder.readState": ["tagQuery"],
  "src/runtime/operations/observe-time.ts settleDueTimer TraceStore.at": ["driver.dueRound"],
  "src/runtime/operations/timer-lifecycle.ts drawWholeUnits RoundRecorder.control": [
    "driver.dueRound",
    "method.pauseDueTimer",
    "storeProperty.timerExpiry",
  ],
  "src/runtime/operations/timer-lifecycle.ts drawWholeUnits RoundRecorder.draws": [
    "driver.dueRound",
    "method.pauseDueTimer",
    "storeProperty.timerExpiry",
  ],
  "src/runtime/random/random-control.ts RandomControl.abortUnit TraceStore.rollback": [
    "driver.unitUndo",
  ],
  "src/runtime/random/random-control.ts RandomControl.beginUnit TraceStore.stage": [
    "driver.unitUndo",
  ],
  "src/runtime/random/random-control.ts RandomControl.discardUnit TraceStore.commit": [
    "driver.unitUndo",
  ],
  "src/runtime/random/random-control.ts RandomControl.endUnit TraceStore.commit": [
    "driver.unitUndo",
  ],
};

/**
 * Calls a path does not follow, each with the guard that keeps it off the path: the `n`-th reference named `call` in
 * the body `from` (`path owner`), to the body `to`. The checker sees the call, not the branch.
 */
const OFF_PATH: readonly {
  readonly from: string;
  readonly call: string;
  readonly n: number;
  readonly to: string;
  readonly because: string;
}[] = [
  {
    from: "src/runtime/statement-rules/timers.ts timerRequest",
    call: "expireTimerAction",
    n: 1,
    to: "src/runtime/operations/timer-lifecycle.ts expireTimerAction",
    because:
      "the round it expires at once is a zero one-shot's (a repeating zero round is refused before, `isRoundLength`), and only a repeat draws",
  },
];

/** Where each round recorder's row is made (`RoundRecorder.of`): the body of the branch the row names. */
const ROUND_SITES: Readonly<Record<string, string>> = {
  "storeProperty.timerExpiry": "src/runtime/entries/stores.ts storeEntries",
  "method.pauseDueTimer": "src/runtime/entries/methods.ts methodEntries",
  "timer.zeroRound": "src/runtime/statement-rules/timers.ts timerRequest",
  dueRound: "src/runtime/operations/observe-time.ts settleDueTimer",
};

interface Index {
  readonly checker: TypeScript.TypeChecker;
  /** Each port member's declaration, with its label (`Face.member`) and the adapter a row names for it. */
  readonly ports: ReadonlyMap<
    TypeScript.Node,
    { readonly label: string; readonly adapter: string }
  >;
  /** Each interface member's implementations: an object literal's member, or a class method. */
  readonly implementations: ReadonlyMap<TypeScript.Node, readonly TypeScript.Node[]>;
}

let built: { checker: TypeScript.TypeChecker; files: readonly TypeScript.SourceFile[] } | undefined;

/** The runtime's program from the session's module, built once for both tests. */
function program(): { checker: TypeScript.TypeChecker; files: readonly TypeScript.SourceFile[] } {
  if (built !== undefined) return built;
  const config = ts.getParsedCommandLineOfConfigFile(
    join(ROOT, "tsconfig.json"),
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic(diagnostic) {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
      },
    },
  )!;
  const created = ts.createProgram({
    rootNames: [join(ROOT, "src/runtime/chain/session.ts")],
    options: { ...config.options, noEmit: true },
  });
  built = {
    checker: created.getTypeChecker(),
    files: created
      .getSourceFiles()
      .filter((file) => !file.isDeclarationFile && pathOf(file).startsWith("src/runtime/")),
  };
  return built;
}

function pathOf(node: TypeScript.Node): string {
  return relative(ROOT, node.getSourceFile().fileName).split(sep).join("/");
}

/** The declaration of `name` in the file at `path`: an interface's, a type alias's or a class's. */
function declared(
  files: readonly TypeScript.SourceFile[],
  path: string,
  name: string,
): TypeScript.Node {
  const file = files.find((each) => pathOf(each) === path)!;
  const found = file.statements.find(
    (statement) =>
      (ts.isInterfaceDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isClassDeclaration(statement)) &&
      statement.name?.text === name,
  );
  assert.ok(found !== undefined, `${path} declares ${name}`);
  return found;
}

/** The names of the named functions, methods, classes and declared closures around `node`, outermost first. */
function ownerOf(node: TypeScript.Node): string {
  const names: string[] = [];
  for (let at: TypeScript.Node | undefined = node; at !== undefined; at = at.parent) {
    const name =
      ts.isFunctionDeclaration(at) || ts.isClassDeclaration(at)
        ? at.name?.text
        : ts.isMethodDeclaration(at) || ts.isGetAccessorDeclaration(at)
          ? at.name.getText()
          : (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) &&
              (ts.isPropertyAssignment(at.parent) || ts.isVariableDeclaration(at.parent)) &&
              ts.isIdentifier(at.parent.name)
            ? at.parent.name.text
            : undefined;
    if (name !== undefined) names.unshift(name);
  }
  return names.join(".") || "(module)";
}

const bodyKey = (body: TypeScript.Node): string => `${pathOf(body)} ${ownerOf(body)}`;

const isFunctionValue = (node: TypeScript.Node): boolean =>
  ts.isFunctionDeclaration(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isArrowFunction(node) ||
  ts.isFunctionExpression(node) ||
  ts.isGetAccessorDeclaration(node);

/** The name's node and the member a dotted access reads (`a.b`); any other access of a port value fails below. */
function accessed(
  checker: TypeScript.TypeChecker,
  node: TypeScript.Node,
):
  | { name: TypeScript.Node; member: TypeScript.Symbol | undefined; object: TypeScript.Expression }
  | undefined {
  if (ts.isPropertyAccessExpression(node))
    return {
      name: node.name,
      member: checker.getSymbolAtLocation(node.name),
      object: node.expression,
    };
  return undefined;
}

/** Whether `node` runs nothing: a type, but for a class's `extends` expression, which runs. */
const runsNothing = (node: TypeScript.Node): boolean =>
  ts.isTypeNode(node) &&
  !(
    ts.isExpressionWithTypeArguments(node) &&
    ts.isHeritageClause(node.parent) &&
    node.parent.token === ts.SyntaxKind.ExtendsKeyword &&
    ts.isClassLike(node.parent.parent)
  );

/**
 * The bodies a call of or a reference to `symbol` can run, in the runtime's source: its own, an interface member's
 * implementations, and the functions a variable's initializing call is handed (a recorder's closures).
 */
function bodiesOf(index: Index, symbol: TypeScript.Symbol | undefined): TypeScript.Node[] {
  if (symbol === undefined) return [];
  const { checker } = index;
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  const bodies: TypeScript.Node[] = [];
  for (const declaration of target.declarations ?? []) {
    if (declaration.getSourceFile().isDeclarationFile) continue;
    const path = pathOf(declaration);
    if (!path.startsWith("src/runtime/") || PORT_FILES.includes(path)) continue;
    bodies.push(...(index.implementations.get(declaration) ?? []));
    const value =
      ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)
        ? declaration.initializer
        : declaration;
    if (value === undefined) continue;
    if (isFunctionValue(value)) bodies.push(value);
    else if (ts.isCallExpression(value)) bodies.push(...value.arguments.filter(isFunctionValue));
  }
  return bodies;
}

/**
 * What a path from `starts` reaches: each port occurrence in the bodies it enters (a closure inside a body counts as
 * the body's), and each body it entered with the body it came from. It ends at another root's start (`ends`), whose
 * own path answers what lies beyond.
 */
function reachable(
  index: Index,
  starts: readonly TypeScript.Node[],
  ends: ReadonlySet<TypeScript.Node>,
  used: Set<(typeof OFF_PATH)[number]>,
): { occurrences: Set<TypeScript.Node>; from: Map<TypeScript.Node, TypeScript.Node | null> } {
  const { checker, ports } = index;
  const occurrences = new Set<TypeScript.Node>();
  const from = new Map<TypeScript.Node, TypeScript.Node | null>(starts.map((each) => [each, null]));
  const pending = [...starts];
  while (pending.length > 0) {
    const body = pending.pop()!;
    const counts = new Map<string, number>();
    const follow = (reference: TypeScript.Node, targets: readonly TypeScript.Node[]): void => {
      const name = reference.getText();
      const n = (counts.get(name) ?? 0) + 1;
      counts.set(name, n);
      for (const target of targets) {
        if (from.has(target) || ends.has(target)) continue;
        const off = OFF_PATH.find(
          (each) =>
            each.from === bodyKey(body) &&
            each.call === name &&
            each.n === n &&
            each.to === bodyKey(target),
        );
        if (off !== undefined) {
          used.add(off);
          continue;
        }
        from.set(target, body);
        pending.push(target);
      }
    };
    const visit = (node: TypeScript.Node): void => {
      if (runsNothing(node) || ends.has(node)) return;
      const access = accessed(checker, node);
      if (access !== undefined) {
        const { name, member, object } = access;
        if (member?.declarations?.some((each) => ports.has(each))) occurrences.add(node);
        follow(name, bodiesOf(index, member));
        // The object the member is read from is visited; the name is not visited again.
        visit(object);
        return;
      }
      if (ts.isIdentifier(node)) follow(node, bodiesOf(index, checker.getSymbolAtLocation(node)));
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
  }
  return { occurrences, from };
}

/** Each interface member's implementations in `files`, and each entry's bodies by entry (`entries`). */
function implementationsIn(
  checker: TypeScript.TypeChecker,
  files: readonly TypeScript.SourceFile[],
  entries: ReadonlyMap<TypeScript.Node, string>,
): {
  implementations: Map<TypeScript.Node, TypeScript.Node[]>;
  bodies: Map<string, TypeScript.Node[]>;
} {
  const implementations = new Map<TypeScript.Node, TypeScript.Node[]>();
  const bodies = new Map<string, TypeScript.Node[]>();
  const add = (member: TypeScript.Symbol | undefined, body: TypeScript.Node) => {
    for (const declaration of member?.declarations ?? [])
      if (ts.isMethodSignature(declaration) || ts.isPropertySignature(declaration))
        implementations.set(declaration, [...(implementations.get(declaration) ?? []), body]);
  };
  for (const file of files) {
    const visit = (node: TypeScript.Node): void => {
      if (
        (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) &&
        ts.isObjectLiteralExpression(node.parent) &&
        ts.isIdentifier(node.name)
      ) {
        const body = ts.isPropertyAssignment(node) ? node.initializer : node;
        const member = checker.getContextualType(node.parent)?.getProperty(node.name.text);
        // A data member's value is read, not run: only a function a member holds is a body.
        if (isFunctionValue(body)) add(member, body);
        const entry = member?.declarations?.map((each) => entries.get(each)).find(Boolean);
        if (entry !== undefined) bodies.set(entry, [...(bodies.get(entry) ?? []), body]);
      } else if (ts.isClassDeclaration(node))
        for (const clause of node.heritageClauses ?? [])
          for (const implemented of clause.types) {
            const type = checker.getTypeAtLocation(implemented);
            for (const member of node.members)
              if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name))
                add(type.getProperty(member.name.text), member);
          }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { implementations, bodies };
}

/** Each row of an entry's declaration by its ID (`entry`, `entry.variant`). */
function rowsOf(name: string, declaration: EntryDeclaration): [string, TraceOwnerRow][] {
  return "variants" in declaration
    ? Object.entries(declaration.variants).map(([variant, row]) => [`${name}.${variant}`, row])
    : [[name, declaration]];
}

/** The adapters a row names: an entry's, or a driver's or session operation's (`through \`a\`, \`b\` and \`c\``). */
function adaptersOf(row: TraceOwnerRow): readonly string[] {
  if (row.owner === "entry") return row.adapters;
  if (row.owner === "driver" || row.owner === "session")
    return [...row.where.matchAll(/through ((?:`[\w.]+`(?:, | and )?)+)/gu)].flatMap(([, list]) =>
      [...list!.matchAll(/`([\w.]+)`/gu)].map(([, adapter]) => adapter!),
    );
  return [];
}

test("each port occurrence a branch row reaches is answered by that row, each row's adapter has one, and no adapter is reached from outside an entry, the driver and the session, or named by no row", () => {
  const { checker, files } = program();
  const ports = new Map<TypeScript.Node, { label: string; adapter: string }>();
  // Every member of the five faces is a port, labeled by the first face that declares it. The generated trace's members
  // that implement `EntryTrace` count under its labels, the rest as its hooks; the draw face's are the store's own.
  const entryTrace = checker.getTypeAtLocation(
    declared(files, "src/runtime/chain/trace-hooks.ts", "EntryTrace"),
  );
  const face = (
    path: string,
    name: string,
    port: (member: string) => { label: string; adapter: string },
  ) => {
    for (const member of checker.getTypeAtLocation(declared(files, path, name)).getProperties())
      for (const declaration of member.declarations ?? [])
        // A private member is the class's own, no face's.
        if (
          !ports.has(declaration) &&
          !(ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Private) &&
          !ts.isPrivateIdentifier(ts.getNameOfDeclaration(declaration) ?? declaration)
        )
          ports.set(declaration, port(member.name));
  };
  face("src/runtime/chain/trace-hooks.ts", "EntryTrace", (member) => ({
    label: `EntryTrace.${member}`,
    adapter: member,
  }));
  face("src/runtime/chain/trace-hooks.ts", "GeneratedTrace", (member) =>
    entryTrace.getProperty(member) === undefined
      ? { label: `GeneratedTrace.${member}`, adapter: `hook.${member}` }
      : { label: `EntryTrace.${member}`, adapter: member },
  );
  face("src/runtime/debug/debug-trace.ts", "DrawRecorder", (member) => ({
    label: `DrawRecorder.${member}`,
    adapter: "draws",
  }));
  face("src/runtime/debug/debug-trace.ts", "TraceStore", (member) => ({
    label: `TraceStore.${member}`,
    adapter: `store.${member}`,
  }));
  // A round recorder's members serve its row's draw: its row, its draws and the random control that resolves it.
  face("src/runtime/operations/timer-lifecycle.ts", "RoundRecorder", (member) => ({
    label: `RoundRecorder.${member}`,
    adapter: "draws",
  }));
  const recorder = declared(files, "src/runtime/operations/timer-lifecycle.ts", "RoundRecorder");
  const session = declared(files, "src/runtime/chain/session.ts", "GeneratedRuntimeSession");
  assert.ok(ts.isClassDeclaration(recorder) && ts.isClassDeclaration(session));
  const library = checker.getTypeAtLocation(
    declared(files, "src/runtime/entries/library.ts", "GeneratedLibrary"),
  );
  const entries = new Map<TypeScript.Node, string>();
  for (const entry of library.getProperties())
    for (const declaration of entry.declarations ?? []) entries.set(declaration, entry.name);
  const { implementations, bodies } = implementationsIn(checker, files, entries);
  const index: Index = { checker, ports, implementations };

  // Every occurrence, keyed by its file, owner, port and its place among its owner's accesses of that port.
  const keys = new Map<TypeScript.Node, string>();
  const adapters = new Map<TypeScript.Node, string>();
  for (const file of files) {
    if (PORT_FILES.includes(pathOf(file))) continue;
    const counts = new Map<string, number>();
    const visit = (node: TypeScript.Node): void => {
      const access = accessed(checker, node);
      if (access !== undefined) {
        const { member } = access;
        const port = member?.declarations?.map((each) => ports.get(each)).find(Boolean);
        if (port !== undefined) {
          const key = `${pathOf(node)} ${ownerOf(node)} ${port.label}`;
          const n = (counts.get(key) ?? 0) + 1;
          counts.set(key, n);
          keys.set(node, n === 1 ? key : `${key}#${n}`);
          adapters.set(node, port.adapter);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  const nodeOf = new Map([...keys].map(([node, key]) => [key, node]));

  // A driver operation the session owns (`owner: "session"`) is the session's root's row.
  const driverRows = Object.entries(DRIVER_OWNERS).map(
    ([operation, row]): [string, TraceOwnerRow] => [`driver.${operation}`, row],
  );
  const roots: [string, [string, TraceOwnerRow][], readonly TypeScript.Node[]][] = [
    ...Object.entries(ENTRY_OWNERS).map(
      ([entry, declaration]): [string, [string, TraceOwnerRow][], TypeScript.Node[]] => [
        entry,
        rowsOf(entry, declaration),
        bodies.get(entry) ?? [],
      ],
    ),
    [
      "driver",
      driverRows.filter(([, row]) => row.owner !== "session"),
      files
        .find((file) => pathOf(file) === "src/runtime/chain/driver.ts")!
        .statements.filter(ts.isFunctionDeclaration),
    ],
    [
      "session",
      [
        ...Object.entries(SESSION_OWNERS).map(([operation, row]): [string, TraceOwnerRow] => [
          `session.${operation}`,
          row,
        ]),
        ...driverRows.filter(([, row]) => row.owner === "session"),
      ],
      // Its methods; its constructor is the graph's residual (the header).
      session.members.filter(
        (member) =>
          ts.isMethodDeclaration(member) ||
          ts.isGetAccessorDeclaration(member) ||
          ts.isSetAccessorDeclaration(member),
      ),
    ],
  ];
  const starts = new Set(roots.flatMap(([, , each]) => each));
  const differences: string[] = [];
  const used = new Set<(typeof OFF_PATH)[number]>();
  const reachedBy = new Map<string, Set<string>>();
  for (const [root, rows, own] of roots) {
    const ids = new Set(rows.map(([id]) => id));
    const ends = new Set([...starts].filter((start) => !own.includes(start)));
    const { occurrences, from } = reachable(index, own, ends, used);
    for (const occurrence of occurrences) {
      const key = keys.get(occurrence)!;
      reachedBy.set(key, new Set([...(reachedBy.get(key) ?? []), root]));
      if ((ANSWERS[key] ?? []).some((id) => ids.has(id))) continue;
      // The path, for the reader: each body from the root's to the occurrence's.
      const steps: string[] = [];
      let body: TypeScript.Node | null | undefined = occurrence.parent;
      while (body !== undefined && body !== null && !from.has(body)) body = body.parent;
      for (; body !== undefined && body !== null; body = from.get(body))
        steps.unshift(bodyKey(body));
      differences.push(`${root} reaches ${key}, which no row of it answers: ${steps.join(" -> ")}`);
    }
    for (const [id, row] of rows)
      for (const adapter of adaptersOf(row))
        if (
          !Object.entries(ANSWERS).some(
            ([key, answered]) =>
              answered.includes(id) && adapters.get(nodeOf.get(key)!) === adapter,
          )
        )
          differences.push(`${id} names ${adapter}, which no occurrence answered by it reaches`);
  }
  const rowById = new Map(
    roots.flatMap(([root, rows]) => rows.map(([id, row]) => [id, { root, row }] as const)),
  );
  for (const [key, answered] of Object.entries(ANSWERS)) {
    const node = nodeOf.get(key);
    if (node === undefined) {
      differences.push(`the answer ${key} names no occurrence`);
      continue;
    }
    for (const id of answered) {
      const found = rowById.get(id);
      if (found === undefined) differences.push(`the answer ${key} names ${id}, no row`);
      else if (!adaptersOf(found.row).includes(adapters.get(node)!))
        differences.push(`the answer ${key} names ${id}, whose row names no ${adapters.get(node)}`);
      else if (!reachedBy.get(key)?.has(found.root))
        differences.push(`the answer ${key} names ${id}, whose ${found.root} never reaches it`);
    }
  }
  for (const off of OFF_PATH)
    if (!used.has(off)) differences.push(`the call ${off.from} -> ${off.to} is on no path`);

  // Every access of an entry adapter stands on an entry's, the driver's or the session's path, and a row names every
  // adapter.
  for (const key of keys.values())
    if (key.includes(" EntryTrace.") && !reachedBy.has(key))
      differences.push(`${key} stands outside every entry, the driver and the session`);
  const named = new Set([...rowById.values()].flatMap(({ row }) => adaptersOf(row)));
  for (const { label, adapter } of ports.values())
    if (label.startsWith("EntryTrace.") && !named.has(adapter))
      differences.push(`no row names ${adapter}`);

  // Each round recorder is made in the body of the branch its row names, and each such branch makes its own; `of` stands
  // only as a call's callee, so this scan sees every recorder made.
  const of = recorder.members.find(
    (member): member is TypeScript.MethodDeclaration =>
      ts.isMethodDeclaration(member) && member.name.getText() === "of",
  )!;
  const sites = new Map<string, string[]>();
  for (const file of files) {
    const visit = (node: TypeScript.Node): void => {
      if (
        ts.isIdentifier(node) &&
        node !== of.name &&
        checker.getSymbolAtLocation(node)?.declarations?.includes(of)
      ) {
        const where = `${pathOf(node)} ${ownerOf(node)}`;
        const call = node.parent.parent;
        if (
          ts.isPropertyAccessExpression(node.parent) &&
          node.parent.name === node &&
          ts.isCallExpression(call) &&
          call.expression === node.parent
        ) {
          const row = call.arguments[0];
          const id = row !== undefined && ts.isStringLiteral(row) ? row.text : "(not a literal)";
          sites.set(id, [...(sites.get(id) ?? []), where]);
        } else differences.push(`\`RoundRecorder.of\` stands at ${where}, as no call's callee`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  for (const [row, where] of sites)
    if (where.length !== 1 || where[0] !== ROUND_SITES[row])
      differences.push(`the round recorder ${row} is made in ${where.join(", ")}`);
  for (const row of Object.keys(ROUND_SITES))
    if (!sites.has(row)) differences.push(`no body makes the round recorder ${row}`);
  assert.deepEqual(differences, []);
});

/**
 * The port faces' declarations: a value whose type, or a member of whose union, is one of them is a port value. A value
 * that holds or exposes a face otherwise is not seen (the header).
 */
const FACES: readonly (readonly [path: string, name: string])[] = [
  ["src/runtime/chain/trace-hooks.ts", "EntryTrace"],
  ["src/runtime/chain/trace-hooks.ts", "GeneratedTrace"],
  ["src/runtime/debug/debug-trace.ts", "DrawRecorder"],
  ["src/runtime/debug/debug-trace.ts", "TraceStore"],
  ["src/runtime/operations/timer-lifecycle.ts", "RoundRecorder"],
];

test("a port value is used only as the object of a dotted access, handed to a port face, or tested for presence", () => {
  const { checker, files } = program();
  const faces = new Set(FACES.map(([path, name]) => declared(files, path, name)));
  const isFace = (type: TypeScript.Type): boolean =>
    (type.isUnion() ? type.types : [type]).some(
      (each) =>
        // A class's constructor is no instance of it.
        each.getConstructSignatures().length === 0 &&
        [...(each.aliasSymbol?.declarations ?? []), ...(each.getSymbol()?.declarations ?? [])].some(
          (declaration) => faces.has(declaration),
        ),
    );
  const typed = (type: TypeScript.Type | undefined): boolean => type !== undefined && isFace(type);
  /** Whether `node`, a port value, stands where the rule admits it. */
  const admitted = (node: TypeScript.Expression): boolean => {
    const parent = node.parent;
    // A cast that gives a face, from whatever it held (`any`, `unknown`, another face).
    if (
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isTypeAssertionExpression(node)
    )
      return false;
    // The object of a dotted access, optional or not.
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return true;
    // A test of its presence reads no member: a comparison, a condition, a negation.
    if (
      ts.isBinaryExpression(parent) &&
      [
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
        ts.SyntaxKind.EqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsToken,
      ].includes(parent.operatorToken.kind)
    )
      return true;
    if (ts.isPrefixUnaryExpression(parent) && parent.operator === ts.SyntaxKind.ExclamationToken)
      return true;
    if (
      (ts.isIfStatement(parent) && parent.expression === node) ||
      (ts.isConditionalExpression(parent) && parent.condition === node)
    )
      return true;
    // The slot an assignment writes; its value is checked where it stands.
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.left === node
    )
      return true;
    // A port value cast to any type fails.
    if (
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isTypeAssertionExpression(parent)
    )
      return false;
    // A statement's value nobody takes: an assignment's, as its slot holds it.
    if (ts.isExpressionStatement(parent)) return true;
    // An expression that passes the value through (parentheses, `!`, `??`, `||`, `&&`, a choice) is checked itself.
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== node) ||
      (ts.isBinaryExpression(parent) &&
        [
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.AmpersandAmpersandToken,
        ].includes(parent.operatorToken.kind))
    )
      return typed(checker.getTypeAtLocation(parent));
    // Handed on: a binding, a class property or a parameter default whose declared type is a face.
    if (
      (ts.isVariableDeclaration(parent) ||
        ts.isPropertyDeclaration(parent) ||
        ts.isParameter(parent)) &&
      parent.initializer === node
    )
      return ts.isIdentifier(parent.name) || ts.isPrivateIdentifier(parent.name)
        ? typed(checker.getTypeAtLocation(parent.name))
        : false;
    // Handed on: a return of a function whose return type is a face.
    if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === node)) {
      const fn = ts.isArrowFunction(parent)
        ? parent
        : ts.findAncestor(parent, (each) => ts.isFunctionLike(each));
      const signature =
        fn !== undefined && ts.isFunctionLike(fn)
          ? checker.getSignatureFromDeclaration(fn)
          : undefined;
      return typed(signature?.getReturnType());
    }
    // Handed on: an argument, an assignment's value or an object's property whose target's type is a face.
    if (
      ts.isCallExpression(parent) ||
      ts.isNewExpression(parent) ||
      (ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        parent.right === node) ||
      ts.isPropertyAssignment(parent) ||
      ts.isShorthandPropertyAssignment(parent)
    )
      return typed(checker.getContextualType(node));
    return false;
  };
  const differences: string[] = [];
  // A shorthand's name is its value; every other expression's type is its own.
  const valueType = (node: TypeScript.Expression): TypeScript.Type | undefined => {
    if (!ts.isShorthandPropertyAssignment(node.parent)) return checker.getTypeAtLocation(node);
    const value = checker.getShorthandAssignmentValueSymbol(node.parent);
    return value === undefined ? undefined : checker.getTypeOfSymbolAtLocation(value, node);
  };
  for (const file of files) {
    if (PORT_FILES.includes(pathOf(file))) continue;
    const visit = (node: TypeScript.Node): void => {
      // The positions that hold no value, a closed set: a type (`runsNothing`), and a declaration's or a dotted access's
      // member name (`isName`). Every other expression is checked, an assignment and a shorthand's value included.
      if (runsNothing(node)) return;
      const named = (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) && isName(node);
      if (ts.isExpression(node) && !named && typed(valueType(node)) && !admitted(node)) {
        const { line } = node.getSourceFile().getLineAndCharacterOfPosition(node.getStart());
        differences.push(
          `${pathOf(node)}:${line + 1} ${ownerOf(node)}: \`${node.getText().slice(0, 60)}\` in ${ts.SyntaxKind[node.parent.kind]}`,
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  assert.deepEqual(differences, []);
});

/** Whether `id` names a member or a declaration, and is no value of its own. */
function isName(id: TypeScript.Identifier | TypeScript.PrivateIdentifier): boolean {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === id;
  if (ts.isQualifiedName(parent)) return parent.right === id;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === id
  );
}
