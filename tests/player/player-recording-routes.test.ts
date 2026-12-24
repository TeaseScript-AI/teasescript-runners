import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test, { before } from "node:test";
import { pathToFileURL } from "node:url";
import ts from "typescript";

/*
 * The debug export's static censuses, over the Playroom's code with the session-work census's reference walk
 * (`tools/session-work-census.mjs`'s `uses`): each test below claims wiring only. That a retired activation's capture
 * reply shows nothing is `player-rewind-activations.test.ts`'s and `player-export-candidate.test.ts`'s.
 */

interface Use {
  readonly target: string;
  readonly file: string;
  readonly path: string;
  readonly use: string;
}
interface Census {
  uses(targets: readonly { readonly file: string; readonly path: string }[]): readonly Use[];
}

let census: Census;
before(async () => {
  const tool = await import(
    pathToFileURL(resolve(process.cwd(), "tools/session-work-census.mjs")).href
  );
  // EVIDENCE: validation: the census module's documented API; its tests check `createSessionWorkCensus`.
  census = (tool.createSessionWorkCensus as (root: string) => Census)(process.cwd());
});

/** What reaches each target, as `target <- caller [use]`. */
function callers(targets: readonly { readonly file: string; readonly path: string }[]): string[] {
  return [
    ...new Set(census.uses(targets).map((each) => `${each.target} <- ${each.file} ${each.path}`)),
  ].sort();
}

test("the failure capture's and the export capture's replies each reach one settle function only", () => {
  assert.deepEqual(
    callers([
      {
        file: "player/vue/src/session/activation/useFailureRecording.ts",
        path: "useFailureRecording > settle",
      },
      { file: "player/runtime/player-bridge.ts", path: "PlayerBridge > captureExport" },
      {
        file: "player/vue/src/session/activation/useExportCandidate.ts",
        path: "useExportCandidate > deliver",
      },
    ]),
    [
      "player/runtime/player-bridge.ts PlayerBridge > captureExport <- player/vue/src/session/activation/useExportCandidate.ts useExportCandidate > debugExportCandidate > capture",
      "player/vue/src/session/activation/useExportCandidate.ts useExportCandidate > deliver <- player/vue/src/session/activation/useExportCandidate.ts useExportCandidate > debugExportCandidate > capture > captureExport:callback",
      "player/vue/src/session/activation/useFailureRecording.ts useFailureRecording > settle <- player/vue/src/session/activation/useFailureRecording.ts useFailureRecording > stopped > then:callback.1",
      "player/vue/src/session/activation/useFailureRecording.ts useFailureRecording > settle <- player/vue/src/session/activation/useFailureRecording.ts useFailureRecording > stopped > then:callback.2",
    ],
  );
  // Nothing is chained after the capture's settlement: its handlers only settle.
  const failure = readFileSync(
    resolve(process.cwd(), "player/vue/src/session/activation/useFailureRecording.ts"),
    "utf8",
  );
  assert.match(
    failure,
    /\.read\(stopped, "captureRecording"\)\.then\(\s*\(reply\) => settle\(bridge, reply\),\s*\(\) => settle\(bridge, null\),\s*\);/u,
  );
});

// Retirement at the page: every place the page sends an activation's diagnostic work (its error halt's and its
// incident's stop arguments, its incident, its failure capture) checks that activation's admission there itself, and
// only an activation's begin and the Playroom's disposal begin or retire a record. Wiring only: that a retired
// activation sends nothing is the completion-lifetime family's runtime claim (`player-rewind-activations.test.ts`).
test("the page's diagnostic senders each check their activation's admission, and only Start and disposal change it", () => {
  const SESSION = "player/vue/src/session/usePlayerSession.ts usePlayerSession";
  const ACTIVATION =
    "player/vue/src/session/activation/useSessionActivation.ts useSessionActivation";
  const OWNER = "player/vue/src/session/activation/useActivationRun.ts";
  const senders = callers([
    { file: "player/runtime/player-bridge.ts", path: "PlayerBridge > commitIncident" },
    { file: OWNER, path: "stopArguments" },
    {
      file: "player/vue/src/session/activation/useFailureRecording.ts",
      path: "useFailureRecording > stopped",
    },
  ]);
  // The error stop's work reaches them only through its targets (`work/target.ts`).
  const TARGET = "player/vue/src/session/activation/work/target.ts";
  assert.deepEqual(senders, [
    `player/runtime/player-bridge.ts PlayerBridge > commitIncident <- ${TARGET} commitIncident`,
    `${OWNER} stopArguments <- ${TARGET} commitIncident`,
    `${OWNER} stopArguments <- ${TARGET} stopTarget > halt`,
    `player/vue/src/session/activation/useFailureRecording.ts useFailureRecording > stopped <- ${TARGET} stopTarget > captureFailure`,
  ]);
  const admitting = new Set(
    callers([{ file: OWNER, path: "useActivationRun > admits" }]).map(
      (each) => each.split(" <- ")[1],
    ),
  );
  for (const sender of senders) {
    const caller = sender.split(" <- ")[1]!;
    assert.ok(admitting.has(caller), `${caller} checks its activation's admission`);
  }
  assert.deepEqual(
    callers([
      { file: OWNER, path: "useActivationRun > begin" },
      { file: OWNER, path: "useActivationRun > retire" },
    ]),
    [
      `${OWNER} useActivationRun > begin <- ${ACTIVATION} > startFrom`,
      `${OWNER} useActivationRun > retire <- ${SESSION} > tryOnScopeDispose:callback`,
    ],
  );
});

const HELD = "player/engine-bridge/ops/session.ts";

/**
 * Routes that supply export facts: every publication passes `publish`, every Playroom error stop the host's halt, and
 * every session binds its run as it is made or handed over. An unclassified or stale route fails.
 */
const OBSERVATION_ROUTES: Readonly<Record<string, string>> = {
  [`${HELD} HeldSession > publish <- ${HELD} HeldSession > introduce`]:
    "an introduction's first publication",
  [`${HELD} HeldSession > publish <- ${HELD} HeldSession > adoptResult > view`]:
    "an op's new revision (`adoptResult`)",
  [`${HELD} HeldSession > publish <- ${HELD} catchUpOps > adoptCatchUp > sessionOp:callback#3.2`]:
    "a catch-up's adoption",
  [`${HELD} HeldSession > stopRequested <- player/engine-bridge/worker-host.ts startBridgeHost > halt`]:
    "a halt with stop arguments, on receipt",
  [`${HELD} HeldSession > atStop <- player/engine-bridge/worker-host.ts startBridgeHost > stopPayload`]:
    "the halt's acknowledgement, once the work running at the stop settled",
  [`${HELD} HeldSession > bindRun <- ${HELD} HeldSession > constructor`]:
    "every route that makes a session, before it publishes",
  [`${HELD} HeldSession > bindRun <- ${HELD} sessionRunOps > beginRecording > sessionOp:callback#3.2`]:
    "Continue's handoff of a session the Playroom held already",
};

test("every publication, stop and binding route of the export observation is classified", () => {
  const found = callers([
    { file: HELD, path: "HeldSession > publish" },
    { file: HELD, path: "HeldSession > stopRequested" },
    { file: HELD, path: "HeldSession > atStop" },
    { file: HELD, path: "HeldSession > bindRun" },
  ]);
  assert.deepEqual(found, Object.keys(OBSERVATION_ROUTES).sort(), "an unclassified or stale route");
  // The routes that make a session, each binding inside the constructor: Start and a kept restore.
  const made = ["ops/persistence.ts", "ops/session.ts"].map((file) => {
    const text = readFileSync(resolve(process.cwd(), "player/engine-bridge", file), "utf8");
    return [file, text.match(/new HeldSession\(/gu)?.length ?? 0] as const;
  });
  assert.deepEqual(made, [
    ["ops/persistence.ts", 1],
    ["ops/session.ts", 1],
  ]);
});

/*
 * Compare the `await`, `.then`, `.catch` and `.finally` keys in `ACTIVATION_FILES` with `ACTIVATION_WAITS`, using
 * `SESSION_ACTIVATION` and direct-name reachability in `SESSION_FILES`, and `CLOCK_SECTION` in the clock. For
 * `READMITS` rows, an `ADMITS` call must precede the next `ACTS` call or `await` in source order. Runtime families
 * check that retired work only cleans up.
 */
/** The Playroom's session composable and the owner modules it is composed of, which `reachable` follows as one. */
const SESSION_FILES: readonly string[] = [
  "player/vue/src/session/usePlayerSession.ts",
  "player/vue/src/session/useRandomControl.ts",
  "player/vue/src/session/useDebugModeAndTrace.ts",
  "player/vue/src/session/useSessionMedia.ts",
  "player/vue/src/session/useSessionRewind.ts",
  "player/vue/src/session/persistence/useStorageRoute.ts",
  "player/vue/src/session/persistence/useSavedValues.ts",
  "player/vue/src/session/persistence/useKeptSession.ts",
  "player/vue/src/session/persistence/useSavedDataTransfer.ts",
  "player/vue/src/session/persistence/useSessionTransfer.ts",
  "player/vue/src/session/activation/useSessionActivation.ts",
];
const ACTIVATION_FILES = [
  ...SESSION_FILES,
  // The activation's work modules: activation work throughout, so every wait in them is in scope.
  "player/vue/src/session/activation/work/adopt.ts",
  "player/vue/src/session/activation/work/continue.ts",
  "player/vue/src/session/activation/work/draw.ts",
  "player/vue/src/session/activation/work/stop.ts",
  "player/vue/src/session/activation/work/target.ts",
  "player/vue/src/session/activation/useExportCandidate.ts",
  // The Debug setting's transition, which the activation's handoff runs (`settleBeginningDebugMode`).
  "player/vue/src/session/debugModeTransition.ts",
  "player/vue/src/session/activation/useFailureRecording.ts",
  "player/vue/src/session/activation/useActivationRun.ts",
  "player/vue/src/debug/history/useDebugExport.ts",
  // `ownedSection`'s member call `clock.section`, followed into the clock's section and its observation (#1983).
  "player/vue/src/session/useRuntimeSceneClock.ts",
] as const;
/**
 * In the clock, the section that `ownedSection` opens, its observation and that one's sending; the clock's own
 * scheduling acts for none.
 */
const CLOCK_SECTION = [
  "useRuntimeSceneClock > section",
  "useRuntimeSceneClock > observeIn",
  "useRuntimeSceneClock > sendObservation",
];
/**
 * In the session composable's files, the functions that act for an activation: its begin, its completions and its error
 * stop, and every function of those files they call, transitively (`reachable`).
 */
const SESSION_ACTIVATION = [
  "activate",
  "startFrom",
  "startedSession",
  "prepareStart",
  "prepareRestore",
  "reportActivationError",
  "stopAt",
];
const READMITS = "re-admits before its next request or further work";
const KEPT_SESSION =
  "the kept session's persistence, under its own operation ownership (`persistenceOwnership`), which retires on a change of room, store or preparation; it sends no activation's diagnostic work";
const SAVED_DATA =
  "reads the page's saved data, before an activation's record begins or for the page; it acts for no activation";
const ACTIVATION_WAITS: Readonly<Record<string, string>> = {
  "useExportCandidate.ts: useExportCandidate > debugExportCandidate: await origin.failure.selection":
    READMITS,
  "useExportCandidate.ts: useExportCandidate > debugExportCandidate: await capture":
    "what follows acts only through a capture, which admits before it is sent, the stop's wait, which admits its own, or `goesOn`, which admits before the candidate goes on",
  "useExportCandidate.ts: useExportCandidate > debugExportCandidate: await stopShown":
    "what follows is the capture again, which admits its activation and the dialog's wish before it is sent",
  "useExportCandidate.ts: useExportCandidate > debugExportCandidate: await options.readPhoto":
    READMITS,
  "useExportCandidate.ts: useExportCandidate > debugExportCandidate > read: await record.data.arrayBuffer":
    "a photo's bytes, read by the dialog's candidate once handed over: a handed-over export stays valid",
  "useFailureRecording.ts: useFailureRecording > stopped: then bridge.read":
    "the capture's settlement, which releases what lands after retirement (`settle`) and acts for nothing else",
  "useFailureRecording.ts: useFailureRecording > selection: await state.settled":
    "reads the settled outcome only; its caller re-admits after it (`debugExportCandidate`)",
  "useDebugExport.ts: useDebugExport > watch:callback: await player.debugExportCandidate":
    "the dialog's: what it gets is handed over, or `null`; a later opening releases it",
  "useDebugExport.ts: useDebugExport > watch:callback: await assembleDebugExport":
    "assembles a handed-over candidate, which stays valid",
  "useDebugExport.ts: useDebugExport > watch:callback: await measuredDebugExportFile": "as above",
  "useSessionActivation.ts: useSessionActivation > activate: await begunInFlight":
    "before the activation's record begins (`startFrom`); the click's token decides",
  "useSessionActivation.ts: useSessionActivation > activate: await beginClicked":
    "the activation itself, or its recovery after a loss",
  "useSessionActivation.ts: useSessionActivation > recover: await startFrom":
    "the activation itself",
  // The Playroom's own restart after a loss (#5955): its token is the activation's, as a click's is.
  "useSessionActivation.ts: useSessionActivation > restartBySelf: await keptOwner.keptPointFound.catch":
    "before `startFrom` begins the restart's activation record; the loss's token decides",
  "useSessionActivation.ts: useSessionActivation > restartBySelf: catch keptOwner.keptPointFound":
    "a read that fails finds no save; the wait above decides",
  "useSessionActivation.ts: useSessionActivation > restartBySelf: await camera.open":
    "before `startFrom` begins the restart's activation record; the loss's token decides",
  "useSessionActivation.ts: useSessionActivation > restartBySelf: await begunInFlight":
    "before `startFrom` begins the restart's activation record; the loss's token decides",
  "useSessionActivation.ts: useSessionActivation > restartBySelf: await recover":
    "the restart itself",
  // A recovery's refused begin reaches the loss's stop (`beginFailed`), whose offer reads the store once.
  "useSessionActivation.ts: useSessionActivation > lose: then keptOwner.keptPointFound":
    "sets the offer only while the loss it was read for is still the one shown (`recoveryShown === asked`)",
  "useSessionActivation.ts: useSessionActivation > recover: await keptOwner.settleKeepWork":
    "before the activation's record begins; the click's token decides (`owns`)",
  "useSessionActivation.ts: useSessionActivation > recover: await connection.replace":
    "before the activation's record begins; the click's token decides (`owns`)",
  "useSessionActivation.ts: useSessionActivation > recover: await connection.prepareAgain":
    "before the activation's record begins; the click's token decides (`owns`)",
  "useSessionActivation.ts: useSessionActivation > recover: await chosen":
    "before the activation's record begins; the click's token decides (`owns`)",
  "useSessionActivation.ts: useSessionActivation > recover: await keptOwner.restoreForRecovery":
    "before the activation's record begins; the click's token decides (`owns`)",
  "useSessionActivation.ts: useSessionActivation > recover: await recheck":
    "before the activation's record begins; the click's token decides (`owns`)",
  "useSessionActivation.ts: useSessionActivation > beginClicked: then pending.recheck":
    "before the activation's record begins; the click's token decides (`activationToken`)",
  "useSessionActivation.ts: useSessionActivation > activate: await camera.open":
    "before the activation's record begins; the click's token decides",
  "useSessionActivation.ts: useSessionActivation > activate: await loadScriptStorage":
    "before the activation's record begins; the click's token decides",
  "useSessionActivation.ts: useSessionActivation > startFrom: then currentConnection":
    "before the activation's record begins; the click's token decides",
  "useSessionActivation.ts: useSessionActivation > startedSession > run: then controlled": READMITS,
  "useSessionActivation.ts: useSessionActivation > startedSession: then choice": READMITS,
  "continue.ts: continueRestored: await controlled": READMITS,
  "continue.ts: continueRestored: await restored.beginRecording": READMITS,
  "continue.ts: continueRestored: await continued.resolveDrawNaturally": READMITS,
  "continue.ts: continueRestored: await continued.setDebugMode": READMITS,
  "continue.ts: continueRestored: await continued.continueWith": READMITS,
  // Requests the host refused at a draw, sent again in the section that resolves it, which the resolution's body
  // re-admits after (`resolveDrawFor`).
  "useRandomControl.ts: useRandomControl > resolveDraw > section > ownedSection:callback > send: await section.send":
    "the draw's resolution in its section; `resolveDrawFor` re-admits its origin after the send",
  "useRandomControl.ts: useRandomControl > resolveDraw > section > ownedSection:callback > send: await sendOwed":
    "the refused requests sent again in the draw's section; `resolveDrawFor` re-admits its origin after the send",
  "useRandomControl.ts: useRandomControl > sendOwed: await one.resend":
    "each refused request in the draw's section, one after another; nothing else acts for an activation",
  "useRandomControl.ts: useRandomControl > sendOwed: await finish":
    "what the taken requests leave, once each was taken, in the draw's section; nothing else acts for an activation",
  "usePlayerSession.ts: usePlayerSession > oweDebugMode > random.oweAfterDraw:callback: await section.send":
    "Debug mode sent again in the draw's section, under its liveness check; the session's state says whether it is still owed",
  "usePlayerSession.ts: usePlayerSession > oweDebugMode > random.oweAfterDraw:callback: await runPastStop":
    "Debug off's Run once every owed request was taken; `runPastStop` checks the liveness first",
  "useRandomControl.ts: useRandomControl > resolveDraw: then resolveDrawFor":
    "a resolution's result settles the next draw through `settleUncontrolledDraw`, which admits its origin",
  "useRandomControl.ts: useRandomControl > settleUncontrolledDraw: finally resolveDraw":
    "forgets the draw's natural resolution as in flight; nothing acts for an activation",
  "continue.ts: continueRestored: catch restored.restartTrace":
    "the trace restart's rejection, which reports with the Continue's own activation, admitted there (`reportActivationError`)",
  "target.ts: sessionTarget > releaseRandom: catch host.client.request":
    "drops the random release's refusal; nothing follows",
  "target.ts: commitIncident: catch origin.bridge.commitIncident":
    "drops the incident's refusal; nothing follows",
  "useActivationRun.ts: useActivationRun > retire: catch ended.bridge.retireRun":
    "drops the retirement's refusal: the record retired already, and nothing follows",
  "useExportCandidate.ts: useExportCandidate > deliver > release: catch host.releaseRecording":
    "drops a release's refusal; nothing follows",
  "useFailureRecording.ts: useFailureRecording > retire: catch state.bridge.releaseRecording":
    "drops a release's refusal; nothing follows",
  "useFailureRecording.ts: useFailureRecording > settle: catch bridge.releaseRecording":
    "drops a release's refusal; nothing follows",
  "stop.ts: stopLateStart: then starting":
    "its session goes to `stopAt`, which admits the origin and the stop token before its halt, and only stops it otherwise; its failure ends the halting, then admits both before the incident",
  "stop.ts: stopAt: then acknowledged": READMITS,
  // Reached from the activation bodies through the functions they call.
  // Each entry's own reaction settles through the record's `settle`: its handlers act on the origin's behalf only while
  // that lives, and their errors go to that origin's error stop.
  "useSessionActivation.ts: useSessionActivation > startFrom: then begun":
    "the begin's reaction settles through the record's `settle`, which admits the origin before either handler",
  "useSessionActivation.ts: useSessionActivation > startFrom > handoff: await settleBeginningDebugMode":
    READMITS,
  "useSessionActivation.ts: useSessionActivation > startFrom: catch begun.then":
    "the begin's failure settles through the record's `settle`, which admits the origin before its handler",
  "useDebugModeAndTrace.ts: useDebugModeAndTrace > applyDebugMode: then clock.section":
    "its success keeps only while the transition is owned (`owned`); its failure reports only then",
  "debugModeTransition.ts: debugModeTransition: await section.send":
    "the mode's acknowledgement re-admits (`owned`) before the Run; after the Run's reply it only returns, and its callers re-admit before they act",
  "debugModeTransition.ts: debugModeTransition: await runPastStop":
    "the Run's reply; the transition only returns, and its callers re-admit before they act",
  "debugModeTransition.ts: runPastStop: await section.send":
    "the Run's reply; it only returns, and its callers re-admit before they act",
  "adopt.ts: adopt: then target.adoptRandom":
    "the adoption's reaction settles through the record's `settle`, which admits the origin before either handler",
  // The clock's section (#1983): its observation, then the caller's body, which re-admits first (checked below).
  "useRuntimeSceneClock.ts: useRuntimeSceneClock > section > bridgeOf(current).section:callback: await observeIn":
    "the section's observation, before the caller's body: the activation work's body re-admits as it begins (`resolveDraw`, checked below)",
  "useRuntimeSceneClock.ts: useRuntimeSceneClock > section > bridgeOf(current).section:callback: await body":
    "a carried section's body, the answer's (`runInput`), which no activation's work runs; after it the clock only plans its wake",
  "useRuntimeSceneClock.ts: useRuntimeSceneClock > observeIn: await sendObservation":
    "the section's observation, which shows only its own session's publication (`owned`); the body that acts for an activation re-admits first (`resolveDraw`)",
  "useRuntimeSceneClock.ts: useRuntimeSceneClock > sendObservation: await section.send":
    "after it the clock only notes, for the session it observed, the sleep the engine recorded",
  "draw.ts: resolveDrawFor > page.section:callback: await section.send": READMITS,
  "draw.ts: resolveDrawFor: catch resolved":
    "its failure goes only to the activation sink, which admits the origin itself",
  "useSessionActivation.ts: useSessionActivation > startFrom: finally settled":
    "clears the in-flight markers it set, only while they are still its own",
  "useSessionMedia.ts: useSessionMedia > primeAudio: catch element.play":
    "drops a blocked play; nothing follows",
  "useSavedValues.ts: useSavedValues > loadScriptStorage: await readScriptStorage": SAVED_DATA,
  "useSavedValues.ts: useSavedValues > readScriptStorage: await values.load": SAVED_DATA,
  "useSavedValues.ts: useSavedValues > readScriptStorage: await capturedMedia.knownReferences.catch":
    SAVED_DATA,
  "useSavedValues.ts: useSavedValues > readScriptStorage: catch capturedMedia.knownReferences":
    SAVED_DATA,
  "useKeptSession.ts: useKeptSession > keepSessionLater: await Promise.resolve": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepSessionLater: await keepOnce": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepOnce: await owned": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > owned: await operation": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: await ctx.admit": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: await discardKeptSession": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: await forgetKeptSession": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: await route.storageRouteNow": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: await settlingWrite": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: await write": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn > write: await capturedMedia.promote": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn > write: await insertOrAcceptExisting": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn > write: await store.publish": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: await ctx.imports.finish": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: await held.discardTarget.catch": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > keepIn: catch held.discardTarget": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > forgetKeptSession: await discard.then": KEPT_SESSION,
  "useKeptSession.ts: useKeptSession > forgetKeptSession: then discard": KEPT_SESSION,
};
/** Calls that re-admit an activation, and calls that request or act for one. */
const ADMITS = /^(?:goesOn|lives|owned|work\.owned|page\.admits|activationRun\.admits)$/u;
const ACTS =
  /^(?:capture|options\.readPhoto|host\.request|host\.halt|stopAt|started|startedSession|reportActivationError|origin\.bridge\.commitIncident|origin\.failure\.stopped|host\.captureExport|incident)$/u;

/** Each wait of `file`'s functions within `scope`, with what follows it there. */
function waitsOf(file: string, scope: (path: string) => boolean) {
  const source = ts.createSourceFile(
    file,
    readFileSync(resolve(process.cwd(), file), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const named = (node: ts.Node): string | null => {
    if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node))
      return node.name?.getText(source) ?? null;
    if (
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      (ts.isVariableDeclaration(node.parent) || ts.isPropertyAssignment(node.parent))
    )
      return node.parent.name.getText(source);
    if (
      (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
      ts.isCallExpression(node.parent)
    )
      return `${node.parent.expression.getText(source)}:callback`;
    return null;
  };
  const waits: { key: string; at: number; after: ts.Node; continuations?: readonly ts.Node[] }[] =
    [];
  // The file's functions held by a name, as `const commit = () => …`.
  const declared = new Map<string, ts.Node>();
  source.forEachChild(function collect(node): void {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    )
      declared.set(node.name.getText(source), node.initializer);
    node.forEachChild(collect);
  });
  /** A call chain's names without its arguments, as `bridgeOf.request.finally`. */
  const chain = (node: ts.Node): string =>
    ts.isCallExpression(node)
      ? chain(node.expression)
      : ts.isPropertyAccessExpression(node)
        ? `${chain(node.expression)}.${node.name.text}`
        : ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword
          ? node.getText(source)
          : ts.SyntaxKind[node.kind];
  const visit = (node: ts.Node, path: string[], fn: ts.Node | null): void => {
    const name = named(node);
    const inner = name === null ? path : [...path, name];
    const owner = name === null ? fn : node;
    const where = inner.join(" > ");
    if (scope(where) && owner !== null) {
      const base = `${file.split("/").at(-1)}: ${where}`;
      if (ts.isAwaitExpression(node)) {
        waits.push({ key: `${base}: await ${chain(node.expression)}`, at: node.end, after: owner });
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ["then", "catch", "finally"].includes(node.expression.name.text)
      ) {
        waits.push({
          key: `${base}: ${node.expression.name.text} ${chain(node.expression.expression)}`,
          at: node.expression.end,
          // A continuation named by its function is checked in that function's body.
          after: node,
          continuations: node.arguments.map((argument) =>
            ts.isIdentifier(argument) ? (declared.get(argument.text) ?? argument) : argument,
          ),
        });
      }
    }
    node.forEachChild((child) => visit(child, inner, owner));
  };
  visit(source, [], null);
  /** Whether a re-admission follows `at` in `within` before the next request, further work or wait. */
  const readmits = (at: number, within: ts.Node): boolean => {
    let admission = Infinity;
    let next = Infinity;
    within.forEachChild(function walk(node): void {
      if (node.pos >= at) {
        if (ts.isCallExpression(node)) {
          const callee = node.expression.getText(source);
          if (ADMITS.test(callee)) admission = Math.min(admission, node.pos);
          else if (ACTS.test(callee)) next = Math.min(next, node.pos);
        }
        if (ts.isAwaitExpression(node)) next = Math.min(next, node.pos);
      }
      node.forEachChild(walk);
    });
    return admission < next;
  };
  return waits.map(({ key, at, after, continuations }) => ({
    key,
    readmits:
      continuations === undefined
        ? readmits(at, after)
        : continuations.every((each) => readmits(each.pos, each)),
  }));
}

/** The names of the functions of `files` that `roots` call by name, transitively, the roots included. */
function reachable(files: readonly string[], roots: readonly string[]): ReadonlySet<string> {
  const functions = new Map<string, ts.Node[]>();
  for (const file of files) {
    const source = ts.createSourceFile(
      file,
      readFileSync(resolve(process.cwd(), file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    source.forEachChild(function collect(node): void {
      const add = (name: string, body: ts.Node) =>
        functions.set(name, [...(functions.get(name) ?? []), body]);
      if (ts.isFunctionDeclaration(node) && node.name !== undefined) add(node.name.text, node);
      if (
        ts.isVariableDeclaration(node) &&
        node.initializer !== undefined &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      )
        add(node.name.getText(source), node.initializer);
      node.forEachChild(collect);
    });
  }
  const seen = new Set(roots);
  const queue = [...roots];
  for (let name = queue.shift(); name !== undefined; name = queue.shift())
    for (const body of functions.get(name) ?? [])
      body.forEachChild(function walk(node): void {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
          const callee = node.expression.text;
          if (functions.has(callee) && !seen.has(callee)) {
            seen.add(callee);
            queue.push(callee);
          }
        }
        node.forEachChild(walk);
      });
  return seen;
}

test("every wait of the page's activation work re-admits its activation, or is listed with why it needs none", () => {
  const session = reachable(SESSION_FILES, SESSION_ACTIVATION);
  const found = ACTIVATION_FILES.flatMap((file) =>
    waitsOf(
      file,
      SESSION_FILES.includes(file)
        ? (path) =>
            path
              .split(" > ")
              .slice(1)
              .some((each) => session.has(each))
        : file.endsWith("useRuntimeSceneClock.ts")
          ? (path) => CLOCK_SECTION.some((each) => path === each || path.startsWith(`${each} >`))
          : () => true,
    ),
  );
  assert.deepEqual(
    [...new Set(found.map((each) => each.key))].sort(),
    Object.keys(ACTIVATION_WAITS).sort(),
    "an unlisted or stale wait",
  );
  for (const { key, readmits } of found)
    if (ACTIVATION_WAITS[key] === READMITS) assert.ok(readmits, `${key} re-admits first`);
  // The clock runs a section's observation before its body: a body of the activation work re-admits as it begins.
  // Each `ownedSection` call counts under its innermost named function, in the forms `reachable` follows: a
  // declaration, or an arrow or function expression a variable holds. A body that is not an inline block cannot
  // re-admit first, so it counts as one that does not.
  const bodies: string[] = [];
  for (const file of SESSION_FILES) {
    const source = ts.createSourceFile(
      file,
      readFileSync(resolve(process.cwd(), file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    source.forEachChild(function visit(node: ts.Node, owner?: string): void {
      if (ts.isFunctionDeclaration(node) && node.name !== undefined) owner = node.name.text;
      if (
        ts.isVariableDeclaration(node) &&
        node.initializer !== undefined &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      )
        owner = node.name.getText(source);
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(source) === "ownedSection" &&
        owner !== undefined &&
        owner !== "ownedSection" &&
        session.has(owner)
      ) {
        const body = node.arguments[2];
        const first =
          body !== undefined &&
          (ts.isArrowFunction(body) || ts.isFunctionExpression(body)) &&
          ts.isBlock(body.body)
            ? (body.body.statements[0]?.getText(source) ?? "")
            : "";
        bodies.push(`${owner}: ${/activationRun\.admits\(/u.test(first)}`);
      }
      node.forEachChild((child) => visit(child, owner));
    });
  }
  assert.deepEqual(bodies, ["resolveDraw: true"], "each section body re-admits first");
});
