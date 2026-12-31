import "./animation-frames.js";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import {
  memoryKeptRoomStore,
  type KeptRoomStore,
  type KeptSessionStore,
  type SessionImports,
} from "../../../player/persistence/kept-sessions.js";
import type {
  DebugFormUnavailable,
  PackageBuild,
} from "../../../player/engine-bridge/player-ops.js";
import type * as ClientModule from "../../../player/engine-bridge/client.js";
import type { DebugFormReply } from "../../../player/engine-bridge/ops/statement-steps.js";
import { decodeMessage } from "../../../player/engine-bridge/transport.js";
import type { ScriptStorageProvider } from "../../../player/persistence/script-storage.js";
import type { PlayerBridge } from "../../../player/runtime/player-bridge.js";
import type { PlayerRuntimeSessionOptions } from "../../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../../player/runtime/runtime-view.js";
import type { RewindSeeks } from "../../../player/vue/src/session/rewindSeeks.js";
import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { SerializableRuntimeValue } from "../../../src/index.js";
import { serializeValidatedRuntimeJson } from "../../../src/runtime/snapshot/checkpoint-json.js";
import { loadPlayerModule } from "../player-modules.js";
import type { PlanStart } from "../prepared-plan.js";
import { buildId } from "./generated-builds.js";
import { importStorage } from "./import-storage.js";
import { inProcessBackend, inProcessLoss, loadTopology } from "./worker-topology.js";

/*
 * A Playroom page of Debug's Step and Run (#3027) through the real composables, for the page tests of the Steps section
 * and of Debug's transitions while a reply is held: the page's host surface, its in-process engine host, its stores, and
 * a port gate that holds a chosen reply.
 */

interface StepsHost {
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly hostError: Readonly<Ref<string | null>>;
  readonly stopped: Readonly<Ref<boolean>>;
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly notices: Readonly<Ref<readonly { readonly key: string; readonly message: string }[]>>;
  dismissNotice(key: string): void;
  stopUnanswered(): void;
  /** Whether the stop dialog is open, as the shell reports it (`PlayerSessionHost.stopDialogOpened`). */
  stopDialogOpened(open: boolean): void;
  clearScriptStorage(): Promise<boolean>;
  readonly permanentButtons: Readonly<Ref<readonly { readonly busy: boolean }[]>>;
  pressPermanentButton(buttonId: number): Promise<void>;
  /** The recovery the page offers after a loss (`PlayerSessionHost.recovery`). */
  readonly recovery: Readonly<
    Ref<{ readonly offer: "start" | "continue"; readonly where: "session" | "page" } | null>
  >;
  /** What the stop dialog's loss came after (`PlayerSessionHost.lossAfter`). */
  readonly lossAfter: Readonly<Ref<"restart" | "failedRestart" | null>>;
  /** The stop dialog's Exit over the session a loss stopped (`PlayerSessionHost.recoveryToStartPage`). */
  recoveryToStartPage(): void;
  /** Each loss and failed restart while the page is open, which Details list (`PlayerSessionHost.restartLog`). */
  readonly restartLog: Readonly<Ref<readonly { readonly outcome: string }[]>>;
  /** What the stop dialog's Technical details name (`PlayerSessionHost.lossError`). */
  readonly lossError: Readonly<Ref<{ readonly name: string; readonly message: string } | null>>;
  /** Why the prepared Start shows instead of Continue (`PlayerSessionHost.outdatedSession`). */
  readonly outdatedSession: Readonly<
    Ref<{ readonly summary?: string; readonly message: string } | null>
  >;
  readonly statementSteps: {
    readonly arrivals: Readonly<Ref<number>>;
    form(held: {
      readonly plan: string;
      readonly issuer: PlayerBridge;
    }): Promise<DebugFormReply | null>;
    formOf(held: { readonly plan: string; readonly issuer: PlayerBridge }): DebugFormReply | null;
  };
  /** The random draw the session waits at, or `null` (`PlayerSessionHost.randomDraw`). */
  readonly randomDraw: Readonly<Ref<{ readonly drawId: number } | null>>;
  /** Debug's rewind (`PlayerSessionHost.rewind`), as far as a Back reads it. */
  readonly rewind: {
    readonly owner: { back(point: number): void; readonly holds: Readonly<Ref<boolean>> };
  };
  resolveRandomDraw(drawId: number, outcome: "natural"): Promise<{ readonly kind: string } | null>;
  readonly rooms: {
    readonly current: Readonly<Ref<"normal" | "debug">>;
    reloadDebug(): Promise<void>;
  };
  loadScriptStorage(): Promise<void>;
  prepareGeneratedPackage(
    id: string,
    plan: string,
  ): Promise<{ readonly result: { readonly kind: string; readonly plan?: string } }>;
  prepareScript(plan: string, create: PlanStart): Promise<void>;
  prepare(create: PlanStart): void;
  scriptStorageOptions(): PlayerRuntimeSessionOptions;
  editSavedData(edit: {
    readonly key: string;
    readonly value: SerializableRuntimeValue;
    readonly expected: SerializableRuntimeValue | undefined;
  }): Promise<{ readonly kind: string; readonly live?: boolean }>;
  observe(): Promise<PlayerSession | null>;
  reportHostError(error: unknown): void;
  activate(): Promise<void>;
  readTransfer(input: {
    readonly bytes: Uint8Array<ArrayBuffer>;
  }): Promise<{ readonly kind: string }>;
  reviewSessionImport(read: unknown): Promise<{ readonly transfer: unknown }>;
  importSession(review: unknown): Promise<void>;
  discardSessionReview(transfer: unknown): void;
  reviewSavedDataImport(bundle: {
    readonly scripts: readonly {
      readonly scope: string;
      readonly name: null;
      readonly photos: readonly never[];
      readonly entries: readonly {
        readonly key: string;
        readonly value: SerializableRuntimeValue;
      }[];
    }[];
    readonly images: readonly never[];
  }): Promise<SavedDataReview>;
  importSavedData(review: SavedDataReview, chosen: ReadonlySet<string>): Promise<void>;
}
/** A reviewed saved-data import, as the page's import dialog holds it. */
interface SavedDataReview {
  readonly scripts: readonly { readonly shown: boolean }[];
}
/** The Steps section's view (`useDebugSteps`). */
interface StepsView {
  readonly line: string;
  readonly place: string | null;
  readonly reason: string | null;
  readonly step: "offered" | "waiting" | null;
  readonly run: boolean;
}
interface StepsDebug {
  readonly active: Ref<boolean>;
  readonly menu: Ref<boolean>;
  readonly log: Readonly<
    Ref<{ readonly lines: Readonly<Ref<readonly { readonly text: string }[]>> } | null>
  >;
  readonly time: Readonly<
    Ref<{
      readonly autoSkip: Ref<boolean>;
      readonly canSkip: Ref<boolean>;
      readonly canAdvance: Ref<boolean>;
      advanceBy(milliseconds: number): Promise<void>;
      skip(): Promise<void>;
    } | null>
  >;
  readonly steps: Readonly<
    Ref<{ readonly view: Ref<StepsView | null>; step(): void; run(): void } | null>
  >;
  /** Random draws' section (`useDebugRandom`): Choose outcomes and whether it is offered. */
  readonly random: Readonly<
    Ref<{ readonly available: Readonly<Ref<boolean>>; readonly enabled: Ref<boolean> } | null>
  >;
}
type PlayerSessionComposable = (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly scriptStorage?: ScriptStorageProvider;
  readonly keptSessions?: KeptSessionStore;
  readonly sessionImports?: SessionImports;
  readonly debugRooms?: KeptRoomStore;
  readonly room?: "normal" | "debug";
  readonly nextConnection?: () => Promise<PlayerBridge>;
  readonly rewindSeeks?: RewindSeeks;
}) => StepsHost;
type PlayerDebugComposable = (
  player: StepsHost,
  initial: { readonly menu: boolean; readonly autoSkip: boolean },
) => StepsDebug;

let usePlayerSession: PlayerSessionComposable;
let usePlayerDebug: PlayerDebugComposable;
let BridgeLostError: typeof ClientModule.BridgeLostError;

/** Loads the real source modules the page runs; a test file's `before` calls it. */
export async function loadDebugStepsPage(): Promise<void> {
  const module = await loadPlayerModule("player/vue/src/session/usePlayerSession.ts");
  assert.equal(typeof module.usePlayerSession, "function");
  // EVIDENCE: validation: Vite loaded the real module and the export is callable.
  usePlayerSession = module.usePlayerSession as PlayerSessionComposable;
  const debug = await loadPlayerModule("player/vue/src/debug/usePlayerDebug.ts");
  assert.equal(typeof debug.usePlayerDebug, "function");
  // EVIDENCE: validation: as above; the Playroom's Debug feature, whose switches the tests turn.
  usePlayerDebug = debug.usePlayerDebug as PlayerDebugComposable;
  const client = await loadPlayerModule("player/engine-bridge/client.ts");
  // EVIDENCE: validation: the bundle's client module, whose loss class the composable's bridge reports.
  BridgeLostError = client.BridgeLostError as typeof BridgeLostError;
  await loadTopology();
}

export function formsOf(source: string) {
  const plan = compileProject([{ path: "main.tease", source }]).plan!;
  const of = (debug: boolean): PackageBuild => {
    const { table, module } = generateJavaScript(plan, debug ? { form: "debug" } : {});
    return { plan: serializeValidatedRuntimeJson(plan), table: JSON.stringify(table), module };
  };
  return { release: of(false), debug: of(true) };
}
export type Forms = ReturnType<typeof formsOf>;
const SOURCE = [
  'showPermanentButton "Later" { say "pressed", instant }',
  'say "start ${debugMode}", instant',
  'say "a ${debugMode}", instant',
  "wait 60 s",
  "exit",
].join("\n");
export const FORMS = formsOf(SOURCE);
export const UNAVAILABLE: DebugFormUnavailable = {
  kind: "unavailable",
  reason: "No debug form here.",
};

/** The browser surface the composables use: a page that can be hidden, and audio that never loads. */
export function browser(context: TestContext) {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const surface = {
    document,
    window: new EventTarget(),
    Audio: class extends EventTarget {
      play = async () => {};
      pause() {}
      load() {}
      removeAttribute() {}
    },
  };
  for (const [name, value] of Object.entries(surface)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    context.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return {
    hideAndShow() {
      document.visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      document.visibilityState = "visible";
    },
    /** Shows the page again, an observation opportunity. */
    show() {
      document.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

/** `performance.now()` from now on, moved only by the returned `advance`. */
export function sceneClock(context: TestContext) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "performance");
  let now = 10_000;
  Object.defineProperty(globalThis, "performance", {
    configurable: true,
    value: { now: () => now },
  });
  context.after(() => Object.defineProperty(globalThis, "performance", descriptor!));
  return {
    advance(milliseconds: number) {
      now += milliseconds;
    },
  };
}

/**
 * A script's own storage and its debug room's and kept sessions' stores, in memory; `loading` runs before each read of
 * the debug room's saved values, and `holdLoad` holds the next such read.
 */
export function stores(loading: () => Promise<void> = async () => {}) {
  const debugRooms = memoryKeptRoomStore();
  const own = importStorage(SCOPE);
  let held: { readonly reached: () => void; readonly released: Promise<void> } | null = null;
  return {
    /** Holds the next read of the debug room's saved values: resolves, with its release, once the read is reached. */
    holdLoad(): Promise<() => void> {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      held = { reached: reached.resolve, released: released.promise };
      return reached.promise.then(() => released.resolve);
    },
    // The script's own values, in a browser's local storage, its kept sessions, and the session imports over both.
    scriptStorage: own.provider,
    keptSessions: own.kept,
    sessionImports: own.sessionImports,
    debugRooms: {
      ...debugRooms,
      values: (scope: string): ScriptStorageProvider => {
        const values = debugRooms.values(scope);
        return {
          ...values,
          load: async () => {
            await loading();
            const hold = held;
            held = null;
            if (hold !== null) {
              hold.reached();
              await hold.released;
            }
            return values.load();
          },
        };
      },
    },
  };
}
export type Stores = ReturnType<typeof stores>;
export const SCOPE = "test";

/** The ops of the port gate's log, in the order the page posted them. */
interface Posted {
  readonly op: string;
  readonly args: unknown;
}
/**
 * A port gate (`inProcessBackend`'s `wrapPort`): it logs what the page posts, and `hold(op)` withholds the reply to the
 * next `op` posted until the returned `release` runs; the request still reaches the host at once.
 */
export function replies() {
  const posts: (Posted & { readonly id: number })[] = [];
  const gates = new Map<string, { id: number | null; held: (release: () => void) => void }>();
  type Port = NonNullable<NonNullable<Parameters<typeof inProcessBackend>[0]>["wrapPort"]>;
  const wrapPort: Port = (port) => ({
    ...port,
    post(message) {
      // EVIDENCE: fixture: the client posts requests, which carry an id, an op and its arguments.
      const request = decodeMessage(structuredClone(message)) as {
        readonly id: number;
        readonly op: string;
        readonly args?: unknown;
      };
      posts.push({ id: request.id, op: request.op, args: request.args ?? null });
      const gate = gates.get(request.op);
      if (gate !== undefined && gate.id === null) gate.id = request.id;
      port.post(message);
    },
    listen(listener) {
      port.listen((message) => {
        // EVIDENCE: fixture: a reply carries the id of its request.
        const { id } = decodeMessage(structuredClone(message)) as { readonly id?: number };
        const op = posts.find((post) => post.id === id)?.op;
        const gate = op === undefined ? undefined : gates.get(op);
        if (gate === undefined || gate.id !== id) return listener(message);
        gates.delete(op!);
        gate.held(() => listener(message));
      });
    },
  });
  return {
    posts,
    wrapPort,
    /** Holds the reply to the next `op` posted; resolves, once it arrived, with what lets it go. */
    hold(op: string): Promise<() => void> {
      return new Promise((held) => gates.set(op, { id: null, held }));
    },
    /** The ops posted from `from` on. */
    ops: (from = 0) => posts.slice(from).map((post) => post.op),
  };
}
export type Gate = ReturnType<typeof replies>;

/**
 * What else a page takes: its port gate, its room, its host's reply delay, and whether a lost connection is replaced;
 * `next`, the hosts that replace it in turn, each with its own debug form (the page's by default) and gate.
 */
export interface PageOptions {
  readonly wire?: Gate;
  readonly room?: "normal" | "debug";
  readonly delayMs?: number;
  readonly recovers?: boolean;
  /** The builds the host serves for a package other than the page's own, by its id. */
  readonly builds?: (id: string, form?: "release" | "debug") => PackageBuild | undefined;
  /** Runs on the page's host before the page prepares the script there. */
  readonly beforePrepare?: (bridge: PlayerBridge) => void;
  /** Debug's rewind's seeks, for a page whose Back is read. */
  readonly rewindSeeks?: RewindSeeks;
  readonly next?: readonly {
    readonly debug?:
      PackageBuild | DebugFormUnavailable | PromiseLike<PackageBuild | DebugFormUnavailable>;
    readonly wire?: Gate;
    /** Runs on that replacement's host before the page prepares the script there again. */
    readonly beforePrepare?: (bridge: PlayerBridge) => void;
  }[];
}

/**
 * A page of the debug room (or `room`) on its own in-process host, which serves `release` and `debug` as the script's
 * forms, with the script prepared and its Start or Continue on the start page; the Debug features run unless `active`
 * is false. Its host replies after `delayMs`; `lose()` loses its connection, which with `recovers` a click replaces with a
 * new host.
 */
export async function page(
  context: TestContext,
  repositories: Omit<Stores, "scriptStorage" | "holdLoad" | "sessionImports" | "keptSessions"> &
    Partial<Pick<Stores, "scriptStorage" | "holdLoad" | "sessionImports" | "keptSessions">>,
  debug: PackageBuild | DebugFormUnavailable | Promise<PackageBuild> = FORMS.debug,
  active = true,
  release = FORMS.release,
  {
    wire,
    room = "debug",
    delayMs,
    recovers = false,
    next,
    beforePrepare,
    builds,
    rewindSeeks,
  }: PageOptions = {},
) {
  const packageBuild = async (id: string, form?: "release" | "debug") =>
    builds?.(id, form) ?? (form === "debug" ? await debug : release);
  const bridge = await inProcessBackend({
    ...(delayMs === undefined ? {} : { delayMs }),
    ...(wire === undefined ? {} : { wrapPort: wire.wrapPort }),
    packageBuild,
  });
  const lose = inProcessLoss(bridge, BridgeLostError);
  beforePrepare?.(bridge);
  context.after(() => bridge.client.terminate());
  // The hosts that replaced this one, in order, each with how to lose it.
  const replacements: { readonly bridge: PlayerBridge; readonly lose: () => void }[] = [];
  const scope = effectScope();
  context.after(() => scope.stop());
  const player = scope.run(() =>
    usePlayerSession({
      bridge: Promise.resolve(bridge),
      ...repositories,
      room,
      ...(rewindSeeks === undefined ? {} : { rewindSeeks }),
      ...(recovers || next !== undefined
        ? {
            nextConnection: async () => {
              const {
                debug: form = debug,
                wire: gate,
                beforePrepare: onFresh,
              } = next?.[replacements.length] ?? {};
              const fresh = await inProcessBackend({
                ...(gate === undefined ? {} : { wrapPort: gate.wrapPort }),
                packageBuild: async (_id: string, asked?: "release" | "debug") =>
                  asked === "debug" ? await form : release,
              });
              replacements.push({ bridge: fresh, lose: inProcessLoss(fresh, BridgeLostError) });
              context.after(() => fresh.client.terminate());
              onFresh?.(fresh);
              return fresh;
            },
          }
        : {}),
    }),
  )!;
  const shown = scope.run(() => usePlayerDebug(player, { menu: true, autoSkip: false }))!;
  shown.active.value = active;
  // Prepared as the page prepares a package, which a replacement connection prepares again.
  const id = buildId(release);
  const prepared = await player.prepareGeneratedPackage(id, id);
  assert.equal(prepared.result.kind, "prepared");
  const plan = prepared.result.plan!;
  await player.loadScriptStorage();
  const preparation: PlanStart = {
    plan,
    issuer: bridge,
    options: () => ({ ...player.scriptStorageOptions(), wallClockMs: 0 }),
  };
  const prepare = () => player.prepareScript(plan, preparation);
  await prepare();
  const view = () => shown.steps.value?.view.value ?? null;
  return {
    player,
    debug: shown,
    view,
    scope,
    prepare,
    preparation,
    lose,
    bridge,
    replacements,
    repositories,
  };
}
export type Page = Awaited<ReturnType<typeof page>>;

export const says = (player: StepsHost) =>
  player.session.value?.transcriptEntries.flatMap((entry) =>
    entry.kind === "message" ? [entry.text] : [],
  ) ?? [];
export const line = (view: StepsView | null) => view?.line ?? null;
export const place = (view: StepsView | null) => view?.place ?? null;
export const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
