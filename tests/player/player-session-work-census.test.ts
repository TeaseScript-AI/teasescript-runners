import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test, { before, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";
import { registerActivationWorkChecks } from "../helpers/player/activation-work-checks.js";
import { playerAnswer } from "../../player/runtime/answers.js";
import type { PlayerBridge, SessionSection } from "../../player/runtime/player-bridge.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type { SessionOp } from "../../player/engine-bridge/op-catalogue.js";
import {
  ADOPTION_ESCAPES,
  ADOPTIONS,
  CLIENT,
  CLIENT_MEMBERS,
  CLOCK,
  ENTRIES,
  ESCAPES,
  FOLLOWED,
  SESSION,
  SURFACES,
  type Adoption,
  type Policy,
  type Surface,
} from "../helpers/player/session-work-census-tables.js";

/*
 * long-comment -- States what the census proves and what it leaves unproved, which no single assertion shows.
 * The census of session work (`tools/session-work-census.mjs`). The tool derives the sending boundary from the code and
 * walks references back from it; this file checks what the walk finds against its tables
 * (`tests/helpers/player/session-work-census-tables.ts`), classified at each entry point by what the session must have
 * observed before its work (the tables' `Policy`). Forwarders stay unclassified: a forwarder reached from two entry
 * points carries each one's policy. An entry point, escape or boundary member the tables do not hold fails, and so does
 * a row nothing matches.
 *
 * What it claims: the entry points the clock's literal oracle drives (`player-clock-work.test.ts`, the five `ClockWork`
 * rows' entry points and development time's skip and auto-skip) are found and classified. Sections are not walked
 * (#1983). The type decides one thing: a sender passes a `ClockTicket` to either section API; leaving it out fails
 * type-checking in `.ts` and in an SFC. It does not decide where the ticket came from. Code outside the clock gets one
 * in two ways, both deliberately written: by a construct that switches the check off (a cast; `any`, including
 * `JSON.parse`'s; a non-null assertion; a type guard or assertion function; an overload; an ambient declaration; a
 * suppression directive), or by keeping the ticket the clock passes to a `BridgeClient` it implements or wraps (job
 * 11081923449b44). The ticket guards against a sender that forgets the clock, not against code written to bypass it.
 * The type-assertion `EVIDENCE:` rule sees only `as` and `<T>` casts (#2042).
 * Requests and signals are walked in the `.ts` files under `player/`; a `.vue` caller through a
 * session's `connection` is outside the walk (#2041).
 */

interface Found {
  readonly file: string;
  readonly path: string;
  readonly kind?: string;
  readonly origins: readonly string[];
}
interface Walk {
  readonly boundary: {
    readonly interfaces: Readonly<Record<string, readonly string[]>>;
    readonly exports: Readonly<Record<string, readonly string[]>>;
  };
  readonly forwarders: readonly Found[];
  readonly entries: readonly Found[];
  readonly escapes: readonly Found[];
}
interface Use {
  readonly target: string;
  readonly file: string;
  readonly path: string;
  readonly use: string;
  readonly op?: string | null;
}
interface Census {
  setOverrides(next: Readonly<Record<string, string>>): void;
  run(surfaces: readonly Surface[], options?: { readonly within?: string }): Walk;
  uses(
    targets: readonly { readonly file: string; readonly path: string }[],
    options?: { readonly values?: boolean },
  ): readonly Use[];
  program(): { readonly program: unknown; readonly root: string };
}

let census: Census;

// The takers of the published time as now written as a direct or aliased call (`every taker …`), and each value the
// census cannot follow (`(value)`), with why what it takes is current; the census's header names what it does not see.
const TIME_TAKERS: readonly string[] = [
  // A development-time jump observes the time that really elapsed before its steps (`useDevelopmentTime`).
  "jumped <- player/vue/src/session/usePlayerSession.ts usePlayerSession > publishJump",
  "rebase <- player/vue/src/session/usePlayerSession.ts usePlayerSession > publishJump",
  // Leaving a statement stop: the clock held at the time the stop was reached, which its observation or step published.
  "rebase <- player/vue/src/session/usePlayerSession.ts usePlayerSession > publishOwned",
  // A session shown anew (Start, Continue, an import, a state the rewind shows) continues from its own saved time: the
  // time before it showed is not its own (TIME-AND-MEDIA.md, "Timers and scene time").
  "rebase <- player/vue/src/session/usePlayerSession.ts usePlayerSession > showSession",
  // Paused at a draw the session observes no time; the draw came with the observation or input that reached it.
  "rebase <- player/vue/src/session/useRandomControl.ts useRandomControl > resolveDraw > rebase",
  "rebase (draw page) <- player/vue/src/session/activation/work/draw.ts resolveDrawFor > section:callback",
  "rebase (draw page) <- player/vue/src/session/useRandomControl.ts useRandomControl > resolveDraw > rebase",
  // The clock's own export, whose callers are these rows.
  "rebase <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > rebase",
  // The rewind's release: its first Back observed the live session before it pinned it (`rewindOwner.ts` `back`).
  "rebase <- player/vue/src/session/useSessionRewind.ts useSessionRewind > rebase",
  "rebase (rewind host) <- player/vue/src/session/rewindOwner.ts createRewindOwner > apply",
  "rebase (rewind host) <- player/vue/src/session/useSessionRewind.ts useSessionRewind > rebase",
  // The device ends its elements as a session ends, another shows or the Playroom unmounts: what they played after
  // the last observation reaches no session that goes on from it; so at a Start, a Continue and a restart.
  "reset <- player/vue/src/session/usePlayerSession.ts usePlayerSession > device > reset",
  "reset <- player/vue/src/session/usePlayerSession.ts usePlayerSession > endSession",
  "reset <- player/vue/src/session/usePlayerSession.ts usePlayerSession > showSession",
  "reset <- player/vue/src/session/usePlayerSession.ts usePlayerSession > tryOnScopeDispose:callback",
  "reset (activation host) <- player/vue/src/session/activation/useSessionActivation.ts useSessionActivation > activate",
  "reset (activation host) <- player/vue/src/session/activation/useSessionActivation.ts useSessionActivation > restartBySelf",
  "reset (activation host) <- player/vue/src/session/usePlayerSession.ts usePlayerSession > device > reset",
  // A Debug export captures the recording whole up to its last command, with the state of its last observation: a named
  // difference of #6744, which an observation would add to the recording it exports.
  "captureExport <- player/vue/src/session/activation/useExportCandidate.ts useExportCandidate > debugExportCandidate > capture",
  // The bridge's basis for a send: the host applies the send at its turn, from its own state.
  "latest <- player/runtime/player-bridge.ts PlayerBridge > captureExport > onReply",
  "latest <- player/runtime/player-bridge.ts PlayerBridge > request > #send:callback > basis",
  "latest <- player/runtime/player-bridge.ts PlayerBridge > section > section:callback > send > #send:callback",
  "latest <- player/runtime/player-bridge.ts PlayerBridge > section > section:callback > shown",
  "latest <- player/runtime/player-bridge.ts PlayerBridge > viewCalls > #send:callback > basis",
  // The clock's basis for its own observation, and its publication of what an observation applied.
  "latest <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > basisOf",
  "latest <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > function",
  // A failed medium's origin, looked up by its id: no time is read.
  "latest <- player/vue/src/session/useSessionMedia.ts useSessionMedia > reportFailedMedia",
  // A development-time jump, after its observation (above).
  "latest <- player/vue/src/debug/useDevelopmentTime.ts stepTo",
  "latest <- player/vue/src/debug/useDevelopmentTime.ts useDevelopmentTime > jump > answered",
  // A session shown anew, a lost one's last publication or a stopped one's, continues from its own saved time.
  "latest <- player/vue/src/session/activation/useSessionActivation.ts useSessionActivation > lose",
  "latest <- player/vue/src/session/activation/useSessionActivation.ts useSessionActivation > startFrom > handoff",
  "latest <- player/vue/src/session/activation/work/target.ts sessionTarget > latest",
  "latest <- player/vue/src/session/activation/work/target.ts stoppedSession > final",
  // Its revision alone, to tell whether the session changed since its last keep; the keep observes where time runs.
  "latest <- player/vue/src/session/persistence/useKeptSession.ts useKeptSession > newestOf",
  // The rewind's pin, after the first Back's observation published it (`back`), unobserved where the session ended or
  // failed and time stands; and its release's latest, which the release rebases from.
  "latest <- player/vue/src/session/rewindOwner.ts createRewindOwner > apply",
  "latest <- player/vue/src/session/rewindOwner.ts createRewindOwner > apply",
  // A statement stop, and a draw, hold the clock: their publication is the time held.
  "latest <- player/vue/src/session/usePlayerSession.ts usePlayerSession > publishOwned",
  "latest <- player/vue/src/session/useRandomControl.ts useRandomControl > settleUncontrolledDraw",
  // Kept as an identity (`object`), to tell a reply's connection from the one shown; no member is called through it.
  "PlayerBridge (value) <- player/vue/src/debug/random/useDebugRandom.ts useDebugRandom > watch:callback#2 > connection",
];
// Each call of the bridge's ops that captures (or whose op is no plain string), with why the state it captures is current.
const CAPTURES: readonly string[] = [
  // A session export observes the live session first (`observeBeforeExport`, the clock's `sessionExport`).
  "captureCheckpoint <- player/vue/src/session/persistence/useSessionTransfer.ts useSessionTransfer > exportSession",
  // `read` passes its caller's op on to `readRecorded`, whose callers are these rows.
  "? <- player/runtime/player-bridge.ts PlayerBridge > read",
  // The recording of a session a failure stopped: its time stands there.
  "captureRecording <- player/vue/src/session/activation/useFailureRecording.ts useFailureRecording > stopped",
  // A keep observes first (`keepCapture`), but after an answer, whose input observation it follows in the queue, where
  // the interval finds no time running, and at an error stop, where time stands.
  "captureKeep <- player/vue/src/session/persistence/useKeptSession.ts useKeptSession > keepIn > admit:callback",
];
before(async () => {
  const tool = await import(
    pathToFileURL(resolve(process.cwd(), "tools/session-work-census.mjs")).href
  );
  assert.equal(typeof tool.createSessionWorkCensus, "function");
  // EVIDENCE: validation: the census module's export, checked callable above; `Census` is its documented API.
  census = (tool.createSessionWorkCensus as (root: string) => Census)(process.cwd());
});
// The checks of activation work, over this census's program (`tests/helpers/player/activation-work-checks.ts`).
registerActivationWorkChecks(() => census);

const keyOf = (found: Found) => `${found.file} ${found.path}`;

function assertTable<T>(
  found: readonly Found[],
  table: Readonly<Record<string, T>>,
  value: (found: Found) => T,
  label: string,
): void {
  const keys = new Set(found.map(keyOf));
  const missing = [...keys].filter((key) => !Object.hasOwn(table, key)).sort();
  const stale = Object.keys(table)
    .filter((key) => !keys.has(key))
    .sort();
  // Every difference at once, so one run shows all a change needs.
  const differing = found
    .filter((each) => Object.hasOwn(table, keyOf(each)))
    .filter((each) => !isDeepStrictEqual(value(each), table[keyOf(each)]))
    .map((each) => ({ key: keyOf(each), found: value(each), declared: table[keyOf(each)] }));
  assert.deepEqual(
    { missing, stale, differing },
    { missing: [], stale: [], differing: [] },
    `${label}: unclassified, stale or differing`,
  );
}

/** The work census at the sources as they are, or with `overrides`. */
function work(overrides: Readonly<Record<string, string>> = {}): Walk {
  census.setOverrides(overrides);
  try {
    return census.run(SURFACES);
  } finally {
    census.setOverrides({});
  }
}

const followed = (escape: Found) => escape.kind === "property" || escape.kind === "destructured";

test("the session-work census finds exactly the classified entry points of every sending surface", (context: TestContext) => {
  const found = work();
  assert.deepEqual(
    [...(found.boundary.interfaces[`${CLIENT}#BridgeClient`] ?? [])].sort(),
    [...CLIENT_MEMBERS.sending, ...CLIENT_MEMBERS.ticketed, ...CLIENT_MEMBERS.nonSending].sort(),
    "every public BridgeClient member is sending or listed as not",
  );
  const lookup = (key: string) => ENTRIES[key]!;
  assertTable(
    found.entries,
    ENTRIES,
    (each): readonly [Policy, readonly string[]] => [lookup(keyOf(each))[0], each.origins],
    "entry points",
  );
  assertTable(
    found.escapes.filter((each) => !followed(each)),
    ESCAPES,
    (each) => ESCAPES[keyOf(each)]!,
    "escapes",
  );
  assert.deepEqual(
    found.escapes.filter(followed).map(keyOf).sort(),
    [...FOLLOWED].sort(),
    "followed escapes",
  );
  context.diagnostic(
    `surfaces ${SURFACES.length}, forwarders ${found.forwarders.length}, entry points ${found.entries.length}, escapes ${found.escapes.length} (${found.escapes.filter(followed).length} followed)`,
  );
});

test("the census fails a new caller of a forwarder, a new BridgeClient member, and a callback escape", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = (path: string) => readFile(resolve(process.cwd(), path), "utf8");
  const [session, client] = await Promise.all([source(SESSION), source(CLIENT)]);
  const anchor = "  function publishJump(next: PlayerSession) {";
  assert.ok(session.includes(anchor));
  const memberAnchor = "  onLoss(listener: (error: BridgeLostError) => void): void;";
  assert.equal(client.split(memberAnchor).length, 2, "the anchor is BridgeClient's own member");
  // Three edits in one census run, each found by its own key: a new caller of the forwarder `observeForInput` in a
  // function nothing else calls, a new public member of the client's interface, and a forwarder passed as a callback.
  const found = work({
    [SESSION]: session.replace(
      anchor,
      `  function extraInput() {\n    void observeForInput();\n  }\n` +
        `  void Promise.resolve().then(pressPermanentButton);\n${anchor}`,
    ),
    [CLIENT]: client.replace(memberAnchor, `  ping(): void;\n${memberAnchor}`),
  });
  const entry = `${SESSION} usePlayerSession > extraInput`;
  assert.ok(
    found.entries.some((each) => keyOf(each) === entry) && !Object.hasOwn(ENTRIES, entry),
    "a new caller of a forwarder is a new entry point",
  );
  assert.ok(found.boundary.interfaces[`${CLIENT}#BridgeClient`]?.includes("ping"));
  const escape = `${SESSION} usePlayerSession {pressPermanentButton}`;
  assert.ok(
    found.escapes.some((each) => keyOf(each) === escape && !followed(each)) &&
      !Object.hasOwn(ESCAPES, escape),
    "a callback escape is unclassified",
  );
});

const ACTIVATION = "player/vue/src/session/activation/useSessionActivation.ts";
const REWIND_OWNER = "player/vue/src/session/rewindOwner.ts";
/**
 * Who writes the rewind owner's lifecycle state, a `let` of `createRewindOwner`: each write, found by symbol (a shadowing
 * binding of the same name is another symbol), is the admitted one or an escape. It is assigned once, `state =
 * outcome.state` in the factory's one top-level `function dispatch`; a read cannot change it, `LifecycleState` being
 * `readonly` at every level (`player/debug/rewind-lifecycle.ts`). A cast that defeats `readonly` is outside this claim.
 */
function ownerEscapes(overrides: Readonly<Record<string, string>> = {}): string[] {
  census.setOverrides(overrides);
  try {
    const { program, root } = census.program();
    // EVIDENCE: validation: the census's program is the TypeScript program it builds (`createSessionWorkCensus`).
    const typed = program as ts.Program;
    const file = typed.getSourceFile(resolve(root, REWIND_OWNER));
    assert.ok(file, REWIND_OWNER);
    const checker = typed.getTypeChecker();
    // A declaration found by name must be its symbol's whole declaration set: TypeScript merges each same-named
    // declaration of the scope into that symbol, so any other one there, or no symbol, fails.
    const sole = (declaration: ts.Declaration, name: ts.Identifier) => {
      const declarations = checker.getSymbolAtLocation(name)?.declarations ?? [];
      return declarations.length === 1 && declarations[0] === declaration;
    };
    const factories = file.statements.filter(
      (each): each is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(each) && each.name?.text === "createRewindOwner",
    );
    assert.ok(
      factories.length === 1 && sole(factories[0]!, factories[0]!.name!),
      "one createRewindOwner declaration",
    );
    const factory = factories[0]!;
    let binding: ts.Symbol | undefined;
    for (const statement of factory.body!.statements)
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name) && declaration.name.text === "state") {
            assert.ok(sole(declaration, declaration.name), "one state declaration");
            binding = checker.getSymbolAtLocation(declaration.name);
          }
    assert.ok(binding, "the state binding");
    // The nearest named function a node is in: a declaration, or the variable or property that holds it.
    const enclosing = (node: ts.Node): string => {
      for (let at = node.parent; at !== undefined; at = at.parent) {
        if (ts.isFunctionDeclaration(at) && at.name) return at.name.text;
        if (ts.isMethodDeclaration(at) || ts.isGetAccessorDeclaration(at))
          return at.name.getText(file);
        const holder = at.parent;
        if (
          (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) &&
          (ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder))
        )
          return holder.name.getText(file);
      }
      return "(module)";
    };
    const text = (node: ts.Node) => node.getText(file);
    const escapes: string[] = [];
    // The writer, by node: a function declaration `dispatch` of the factory's body, its symbol's one declaration.
    const named = factory.body!.statements.find(
      (each): each is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(each) && each.name?.text === "dispatch",
    );
    const dispatch = named && sole(named, named.name!) ? named : undefined;
    if (dispatch === undefined) {
      const declarations = (named && checker.getSymbolAtLocation(named.name!)?.declarations) || [];
      escapes.push(`owner: one of ${declarations.length} dispatch declarations`);
    }
    // The write a use is: an assignment to it, also through a parenthesis, a non-null or type assertion or a
    // destructuring target, an increment or decrement, or a for-of or for-in target; else `null`.
    const writeOf = (use: ts.Identifier): ts.Node | null => {
      // A property's value is written with its pattern; its default (`{ read = state }`) is only read.
      let at: ts.Node = use;
      while (
        ts.isParenthesizedExpression(at.parent) ||
        ts.isNonNullExpression(at.parent) ||
        ts.isAsExpression(at.parent) ||
        ts.isSatisfiesExpression(at.parent) ||
        ts.isTypeAssertionExpression(at.parent) ||
        ts.isArrayLiteralExpression(at.parent) ||
        ts.isObjectLiteralExpression(at.parent) ||
        (ts.isPropertyAssignment(at.parent) && at.parent.initializer === at) ||
        (ts.isShorthandPropertyAssignment(at.parent) && at.parent.name === at) ||
        ts.isSpreadElement(at.parent) ||
        ts.isSpreadAssignment(at.parent)
      )
        at = at.parent;
      const parent = at.parent;
      if (
        ts.isBinaryExpression(parent) &&
        parent.left === at &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      )
        return parent;
      if (
        (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken ||
          parent.operator === ts.SyntaxKind.MinusMinusToken)
      )
        return parent;
      if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === at)
        return parent;
      return null;
    };
    const admitted = (use: ts.Identifier): boolean => {
      const write = writeOf(use);
      return (
        write === null ||
        (ts.isBinaryExpression(write) &&
          write.left === use &&
          write.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          text(write.right) === "outcome.state" &&
          ts.isExpressionStatement(write.parent) &&
          ts.findAncestor(write, ts.isFunctionLike) === dispatch)
      );
    };
    file.forEachChild(function visit(node): void {
      // A shorthand property's name is the property's symbol; its value is the binding (`({ state } = …)`).
      const symbol =
        ts.isIdentifier(node) &&
        ts.isShorthandPropertyAssignment(node.parent) &&
        node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : ts.isIdentifier(node)
            ? checker.getSymbolAtLocation(node)
            : undefined;
      if (ts.isIdentifier(node) && symbol === binding && !admitted(node)) {
        const shown = text(node.parent).replace(/\s+/g, " ");
        escapes.push(`state \`${shown.slice(0, 80)}\` in ${enclosing(node)}`);
      }
      node.forEachChild(visit);
    });
    return escapes;
  } finally {
    census.setOverrides({});
  }
}

test("the rewind owner writes its lifecycle state only with the deciding function's outcome", async () => {
  const check = (overrides?: Readonly<Record<string, string>>) => {
    const escapes = ownerEscapes(overrides);
    assert.deepEqual(escapes, [], `the owner's escapes: ${escapes.join("; ")}`);
  };
  check();
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(resolve(process.cwd(), REWIND_OWNER), "utf8");
  const edited = (...edits: readonly (readonly [string, string])[]) =>
    edits.reduce((at, [from, to]) => {
      assert.equal(at.split(from).length, 2, `the control's anchor: ${from}`);
      return at.replace(from, to);
    }, source);
  const back = "  async function back(index: number): Promise<void> {\n";
  const ownerReturn = "  return {\n";
  const dispatch = "  function dispatch(event: LifecycleEvent): void {\n";
  // Controls: each write but the admitted one fails, with its form and the function it is in.
  const controls = [
    [
      edited([
        back,
        `${back}    state = INITIAL_LIFECYCLE;\n    state! = INITIAL_LIFECYCLE;\n    ({ state } = { state: INITIAL_LIFECYCLE });\n`,
      ]),
      [
        "state `state = INITIAL_LIFECYCLE` in back",
        "state `state!` in back",
        "state `state` in back",
      ],
    ],
    // The writer is the factory's own `dispatch`: a decoy one elsewhere, or a second declaration, fails.
    [
      edited(
        ["    state = outcome.state;\n", ""],
        [
          ownerReturn,
          `  const unused = {\n    dispatch: (outcome: { readonly state: LifecycleState }) => {\n      state = outcome.state;\n    },\n  };\n  void unused;\n${ownerReturn}`,
        ],
      ),
      ["state `state = outcome.state` in dispatch"],
    ],
    [
      edited([dispatch, `  function dispatch(event: LifecycleEvent): void;\n${dispatch}`]),
      ["owner: one of 2 dispatch declarations"],
    ],
  ] as const;
  for (const [patched, named] of controls)
    assert.throws(
      () => check({ [REWIND_OWNER]: patched }),
      (error: unknown) =>
        error instanceof assert.AssertionError &&
        named.every((each) => error.message.includes(each)),
      named.join("; "),
    );
  // A binding of the same name in another closure is another symbol, written freely; a pattern's default only reads.
  check({
    [REWIND_OWNER]: edited([
      back,
      `${back}    void ((state: number) => state++);\n    let read: unknown;\n    ({ read = state } = {} as { read?: unknown });\n    void read;\n`,
    ]),
  });
});

test("every host path that adopts an op's result is classified (item 15)", () => {
  const found = census.run(
    ["publish", "keep"].map((member) => ({
      file: "player/engine-bridge/ops/session.ts",
      name: "HeldSession",
      member,
    })),
    { within: "player/engine-bridge/" },
  );
  const lookup = (key: string) => ADOPTIONS[key]!;
  assertTable(
    found.entries,
    ADOPTIONS,
    (each): readonly [Adoption, readonly string[]] => [lookup(keyOf(each))[0], each.origins],
    "adoption entry points",
  );
  assert.deepEqual(
    found.escapes.map(keyOf).sort(),
    [...ADOPTION_ESCAPES].sort(),
    "adoption escapes",
  );
  // `publishing` and `answered` decide through `adoptResult`, the one decision.
  const forwarders = found.forwarders.map(keyOf);
  for (const caller of [
    "player/engine-bridge/ops/session.ts publishing",
    "player/engine-bridge/ops/input.ts answered",
  ])
    assert.ok(forwarders.includes(caller), caller);
  assert.ok(forwarders.includes("player/engine-bridge/ops/session.ts HeldSession > adoptResult"));
});

// Every use of the clock's and the host's observation API. A promise is awaited, returned, handled at once, or
// exposed under another name (followed); `before` and `requestObservation` return nothing.
const OBSERVATION_USES: readonly string[] = [
  "before <- player/vue/src/session/persistence/useKeptSession.ts useKeptSession > startKeeping > keep [unawaited]",
  "observe <- player/vue/src/session/usePlayerSession.ts usePlayerSession > observeForInput [awaited]",
  "observe <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > observe [exposed]",
  "observing <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > observe [returned]",
  "observing <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > requestObservation [voided]",
  "observeForInput <- player/vue/src/debug/useDevelopmentTime.ts useDevelopmentTime > autoSkipTask [awaited]",
  "observeForInput <- player/vue/src/debug/useDevelopmentTime.ts useDevelopmentTime > jump [awaited]",
  "observeForInput <- player/vue/src/session/usePlayerSession.ts usePlayerSession > observe [exposed]",
  "requestObservation <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > before [unawaited]",
  "requestObservation <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > catchUp [returned]",
  "requestObservation <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > end [unawaited]",
  "before <- player/vue/src/session/useSessionMedia.ts useSessionMedia > requestObservation [returned]",
  "before <- player/vue/src/session/useDebugModeAndTrace.ts useDebugModeAndTrace > setDebugMode [unawaited]",
  "before <- player/vue/src/session/useRandomControl.ts useRandomControl > issueRandom [unawaited]",
  "before <- player/vue/src/session/persistence/useKeptSession.ts useKeptSession > startKeeping > useEventListener:callback.2 [unawaited]",
  "before <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > before [exposed]",
  "before <- player/vue/src/session/useRuntimeSceneClock.ts useRuntimeSceneClock > useEventListener:callback#2 [returned]",
  // A source's end and a range's end the device measures ask for an observation only where it did not start the next
  // pass itself, and a stall's start and end ask for one (#6744).
  "requestObservation (device) <- player/media/media-device.ts MediaDevice > #ended [unawaited]",
  "requestObservation (device) <- player/media/media-device.ts MediaDevice > #steadiness [unawaited]",
  "requestObservation (device) <- player/media/media-device.ts MediaDevice > #armPassEnd > startDeadline:callback [unawaited]",
  // A session export, and a rewind's first Back, observe the live session first (#6744).
  "before <- player/vue/src/session/usePlayerSession.ts usePlayerSession > observeBeforeExport [returned]",
  // The last keep as the player leaves the room goes behind it in the queue; the session ends without waiting for it.
  "before <- player/vue/src/session/usePlayerSession.ts usePlayerSession > leaveRoom [unawaited]",
  "observe <- player/vue/src/session/useSessionRewind.ts useSessionRewind > observe [returned]",
];

test("every use of the observation API is awaited, returned, handled or exposed", () => {
  const targets = [
    { file: CLOCK, path: "useRuntimeSceneClock > observe", name: "observe" },
    { file: CLOCK, path: "useRuntimeSceneClock > observing", name: "observing" },
    { file: CLOCK, path: "useRuntimeSceneClock > requestObservation", name: "requestObservation" },
    { file: CLOCK, path: "useRuntimeSceneClock > before", name: "before" },
    { file: SESSION, path: "usePlayerSession > observeForInput", name: "observeForInput" },
    {
      file: "player/vue/src/session/useSessionMedia.ts",
      path: "useSessionMedia > requestObservation",
      name: "requestObservation (device)",
    },
  ];
  const named = new Map(targets.map((each) => [`${each.file} ${each.path}`, each.name]));
  const found = census
    .uses(targets)
    .map((each) => `${named.get(each.target)} <- ${each.file} ${each.path} [${each.use}]`);
  assert.deepEqual([...new Set(found)].sort(), [...OBSERVATION_USES].sort());
  // What returns a promise is never left unawaited; `observing` is voided only where a recovery is passed in, which it
  // decides every failure with, so it does not reject.
  for (const use of found.filter((each) => /^observ(e|eForInput|ing) </u.test(each)))
    assert.match(
      use,
      /\[(awaited|returned|handled|exposed)\]$|^observing <- .* requestObservation \[voided\]$/u,
      use,
    );
});

// Who shows a session. A route that shows a run for the first time sets first which saved values its keeps compare with:
// a Start's those it read (`startAnew`), a Continue's its kept session's (`installRestored`). Else a keep stores a value
// the run did not change, or leaves one it changed (#7789).
const SHOWS: readonly string[] = [
  // For the first time: a begin's end, and an error stop's commit, of a session that began meanwhile too.
  "showSession (activation host) <- player/vue/src/session/activation/useSessionActivation.ts useSessionActivation > started",
  "showStopped <- player/vue/src/session/activation/useSessionActivation.ts useSessionActivation > commit",
  // The run already shown: a lost engine's last publication, and Debug's rewind, its states and its return.
  "showStopped <- player/vue/src/session/activation/useSessionActivation.ts useSessionActivation > lose",
  "showSession <- player/vue/src/session/useSessionRewind.ts useSessionRewind",
  "showSession <- player/vue/src/session/useSessionRewind.ts useSessionRewind > showRewound",
  // The page's own API, which nothing in production calls: only its own property holds it.
  "showSession (page API) <- player/vue/src/session/usePlayerSession.ts usePlayerSession > showSession",
  // How the activation and that API get it.
  "showSession <- player/vue/src/session/usePlayerSession.ts usePlayerSession > showSession",
  "showSession (activation host) <- player/vue/src/session/usePlayerSession.ts usePlayerSession > showGivenSession",
  "showSession (activation host) <- player/vue/src/session/usePlayerSession.ts usePlayerSession > showSession",
  "showSession (activation host) <- player/vue/src/session/activation/useSessionActivation.ts useSessionActivation",
];

test("every caller of what shows a session is listed, so that a new one sets the values its keeps compare with", () => {
  const targets = [
    { file: SESSION, path: "usePlayerSession > showSession", name: "showSession" },
    { file: SESSION, path: "usePlayerSession > showGivenSession", name: "showSession (page API)" },
    {
      file: ACTIVATION,
      path: "SessionActivationHost > showSession",
      name: "showSession (activation host)",
    },
    { file: ACTIVATION, path: "useSessionActivation > showStopped", name: "showStopped" },
  ];
  const named = new Map(targets.map((each) => [`${each.file} ${each.path}`, each.name]));
  const found = census
    .uses(targets, { values: true })
    .map((each) => `${named.get(each.target)} <- ${each.file} ${each.path}`);
  assert.deepEqual([...new Set(found)].sort(), [...SHOWS].sort());
});

/*
 * Whoever takes the published time or media progress as now, in a direct or aliased call, observes first or its row says
 * why not (#6744). Each such use of the targets below is a row, and so is a retyped value or an op not a plain string; a
 * row the list does not hold fails, the controls plant each form. The forms the census does not see are its header's.
 */
test("every taker of the published time as now written as a direct or aliased call observes first or says why it needs none", () => {
  const bridge = "player/runtime/player-bridge.ts";
  const ops = ["read", "readRecorded", "request"].map((op) => ({
    file: bridge,
    path: `PlayerBridge > ${op}`,
  }));
  const targets = [
    { file: CLOCK, path: "useRuntimeSceneClock > rebase", name: "rebase" },
    { file: "player/media/media-device.ts", path: "MediaDevice > reset", name: "reset" },
    { file: "player/media/media-device.ts", path: "MediaDevice > jumped", name: "jumped" },
    { file: REWIND_OWNER, path: "RewindOwnerHost > rebase", name: "rebase (rewind host)" },
    {
      file: "player/vue/src/session/activation/useSessionActivation.ts",
      path: "SessionActivationHost > device > reset",
      name: "reset (activation host)",
    },
    {
      file: "player/vue/src/session/activation/work/draw.ts",
      path: "DrawPage > rebase",
      name: "rebase (draw page)",
    },
    {
      file: "player/runtime/player-bridge.ts",
      path: "PlayerBridge > captureExport",
      name: "captureExport",
    },
    { file: "player/runtime/player-bridge.ts", path: "PlayerBridge > latest", name: "latest" },
  ];
  const named = new Map(targets.map((each) => [`${each.file} ${each.path}`, each.name]));
  const captured = new Set(ops.map((each) => `${each.file} ${each.path}`));
  // Each use is a row, a second one in a function already listed too; a bridge op's only where it captures or is no
  // plain string (`?`).
  const rows = (overrides: Readonly<Record<string, string>> = {}) => {
    census.setOverrides(overrides);
    try {
      const uses = census.uses([...targets, ...ops], { values: true });
      return {
        takers: uses
          .filter((each) => !captured.has(each.target))
          .map(
            (each) =>
              `${named.get(each.target) ?? each.target.split(" ").slice(1).join(" ")} <- ${each.file} ${each.path}`,
          )
          .sort(),
        captures: uses
          .filter(
            (each) =>
              captured.has(each.target) &&
              (each.op === null || (each.op ?? "").startsWith("capture")),
          )
          .map((each) => `${each.op ?? "?"} <- ${each.file} ${each.path}`)
          .sort(),
      };
    } finally {
      census.setOverrides({});
    }
  };
  const clean = rows();
  assert.deepEqual(clean.takers, [...TIME_TAKERS].sort());
  assert.deepEqual(clean.captures, [...CAPTURES].sort());
  // Controls: each form below adds the row named, a call through the activation's host, an alias of the rewind's host
  // by assignment, by another type, by parameter and by destructuring, and a capture by template and by variable.
  const planted = (file: string, anchor: string, lines: string) => {
    const text = readFileSync(resolve(process.cwd(), file), "utf8");
    assert.equal(text.split(anchor).length, 2, `the control's anchor in ${file}`);
    const after = rows({ [file]: text.replace(anchor, `${anchor}${lines}`) });
    // The rows added: each clean row taken away once, as a row may stand twice.
    const left = [...clean.takers, ...clean.captures];
    return [...after.takers, ...after.captures].filter((row) => {
      const at = left.indexOf(row);
      if (at >= 0) left.splice(at, 1);
      return at < 0;
    });
  };
  const activation = "player/vue/src/session/activation/useSessionActivation.ts";
  const back = "    if (observing) return;\n";
  const transfer = "player/vue/src/session/persistence/useSessionTransfer.ts";
  const release = "const release = heldRelease();\n";
  const asValue = `RewindOwnerHost (value) <- ${REWIND_OWNER} createRewindOwner > back`;
  const controls: readonly (readonly [string, string, string, string])[] = [
    [
      activation,
      "    primeAudio();\n",
      "    device.reset();\n",
      `reset (activation host) <- ${activation} useSessionActivation > activate`,
    ],
    [
      REWIND_OWNER,
      back,
      "    const alias = host;\n    alias.rebase();\n",
      `rebase (rewind host) <- ${REWIND_OWNER} createRewindOwner > back`,
    ],
    [
      REWIND_OWNER,
      back,
      "    const clockHost: { rebase(): void } = host;\n    clockHost.rebase();\n",
      asValue,
    ],
    [REWIND_OWNER, back, "    ((h: { rebase(): void }) => h.rebase())(host);\n", asValue],
    [REWIND_OWNER, back, "    const { rebase } = host;\n    rebase();\n", asValue],
    [
      transfer,
      release,
      "    await bridgeOf(found.session).read(found.session, `captureCheckpoint`);\n",
      `captureCheckpoint <- ${transfer} useSessionTransfer > exportSession`,
    ],
    [
      transfer,
      release,
      '    const op = "captureCheckpoint";\n    await bridgeOf(found.session).read(found.session, op);\n',
      `? <- ${transfer} useSessionTransfer > exportSession`,
    ],
  ];
  for (const [file, anchor, lines, row] of controls)
    assert.ok(planted(file, anchor, lines).includes(row), `${lines} adds ${row}`);
});

// The player's answers count only where an input or a service section sends them with their origin (#5955, 89765). A
// bridge's section and session request take no answering op (`sectionSendsNoAnswer`); only those two sections widen
// theirs (`AnsweringSection`). The client's `request` takes any op, so this lists each send and request by its form; a
// new one, or one moved to another form, fails here.
function answerSends(name: string, text: string): string[] {
  const found: string[] = [];
  // A section's or client's op first, or a session's op after the session (`PlayerBridge.request`), with or without a
  // type argument.
  for (const [, method, session, op] of text.matchAll(
    /\.(send|request)(?:<[^>()]*>)?\(\s*([\w.()!]+,\s*)?"(\w+)"/gu,
  )) {
    // EVIDENCE: validation: any name read from the source; `playerAnswer` gives one without a row none.
    if (op !== undefined && playerAnswer(op as SessionOp, "player"))
      found.push(`${name}: ${method}${session === undefined ? "" : "(session, …)"} ${op}`);
  }
  return found;
}

test("every literal send or request of an answering op under player/ goes through a section that counts it", () => {
  const found: string[] = [];
  const widened: string[] = [];
  let session = "";
  for (const name of readdirSync(resolve(process.cwd(), "player"), { recursive: true }).map(
    String,
  )) {
    if (!name.endsWith(".ts") || name.endsWith(".d.ts") || name.includes("node_modules")) continue;
    const text = readFileSync(resolve(process.cwd(), "player", name), "utf8");
    if (name === "vue/src/session/usePlayerSession.ts") session = text;
    found.push(...answerSends(name, text));
    const widenings = [...text.matchAll(/as AnsweringSection\b/gu)].length;
    for (let index = 0; index < widenings; index++) widened.push(name);
  }
  assert.deepEqual(found.sort(), [
    // `LockService.#deliver`: the dialog's answer, with its origin, and the step's failure, the lock's own.
    "encryption/lock-service.ts: send answerLock",
    "encryption/lock-service.ts: send answerLock",
    // `pressPermanentButton`, in an input section.
    "vue/src/session/usePlayerSession.ts: send pressPermanentButton",
  ]);
  // `inputSection` and `serviceSection`, each in the send it hands the answer ledger (`trackAnswer`); `heardSection`,
  // which forwards every op of a Playroom section, answers included, as it is; the clock's `carrying`, which forwards
  // an input section's ops, the first with the observation it carries.
  assert.deepEqual(widened, [
    "vue/src/session/usePlayerSession.ts",
    "vue/src/session/usePlayerSession.ts",
    "vue/src/session/usePlayerSession.ts",
    "vue/src/session/useRuntimeSceneClock.ts",
  ]);
  // The press moved, in its own file, to a direct request of the bridge, which counts nothing, is another row.
  const moved = session.replace(
    'section.send("pressPermanentButton", { buttonId }, "player")',
    'bridgeOf(current).request<"pressPermanentButton">(current, "pressPermanentButton", { buttonId })',
  );
  assert.notEqual(moved, session, "the press's send is where this control moves it from");
  assert.deepEqual(answerSends("vue/src/session/usePlayerSession.ts", moved), [
    "vue/src/session/usePlayerSession.ts: request(session, …) pressPermanentButton",
  ]);
});

/**
 * Never called: it fails the build once a bridge's section or its session request can send an answering op, as a press
 * moved there would.
 */
export function sectionSendsNoAnswer(
  section: SessionSection,
  bridge: PlayerBridge,
  session: PlayerSession,
): void {
  // @ts-expect-error -- an answering op
  void section.send("pressPermanentButton", { buttonId: 1 });
  void section.send("observeInput", { atMs: 0, media: [] });
  // @ts-expect-error -- an answering op
  void bridge.request(session, "pressPermanentButton", { buttonId: 1 });
  void bridge.request(session, "observeInput", { atMs: 0, media: [] });
}
