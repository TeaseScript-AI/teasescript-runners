import { NO_MARKS } from "../../../player/debug/debug-history-marks.js";
import type { DebugView, DebugViewRequest } from "../../../player/debug/debug-view.js";
import type { KeepCapture } from "../../../player/engine-bridge/ops/persistence.js";
import type { IssuedDebugView, PlayerBridge } from "../../../player/runtime/player-bridge.js";
import type { PlayerEvent } from "../../../player/runtime/runtime-adapter.js";
import type { PlayerSession } from "../../../player/runtime/runtime-view.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../../src/temporal.js";

import {
  type VariablesCase,
  type VariablesRead,
  type VariablesStep,
} from "./generated-variables-cases.js";
import { answeringBridge } from "./untyped.js";

/*
 * The projection a row of Debug's Variables view states an answer in, and the driver that plays a case of
 * `generated-variables-cases.ts` on a connection its caller prepares: the test on generated code, against rows
 * recorded once where the interpreter answered alike under the case's declaration.
 */

/** The first variables of a group a page shows, as the Variables view pages them (`PLAYER_DEBUG_TRACE_PAGE`). */
export const VARIABLES_PAGE = 20;

/** A variable as a row states it: its scope, numbered from 0 in its group (`"global"` for a global), name, preview. */
type ProjectedVariable = readonly [
  scope: number | "global",
  name: string,
  value: string,
  truncated: boolean,
];

/** A group as a row states it, its key by its name in the play (`KeyNames`). */
export interface ProjectedGroup {
  readonly key: string;
  readonly label: string;
  readonly total: number;
  readonly variables: readonly ProjectedVariable[];
}

/**
 * The names a play gives the group keys of one connection, in the order they first appear: `root#1`, `call#1`,
 * `kept#1`, and so on per kind, `globals` as it is. A key that stays from stop to stop keeps its name, one that changes
 * gets a new one; the engine's own numbers are left out.
 */
export class KeyNames {
  readonly #names = new Map<string, string>();
  readonly #raw = new Map<string, string>();
  readonly #counts = new Map<string, number>();

  name(key: string): string {
    if (key === "globals") return key;
    let name = this.#names.get(key);
    if (name === undefined) {
      const kind = key.slice(0, key.indexOf(":"));
      const count = (this.#counts.get(kind) ?? 0) + 1;
      this.#counts.set(kind, count);
      name = `${kind}#${count}`;
      this.#names.set(key, name);
      this.#raw.set(name, key);
    }
    return name;
  }

  /** The key a name stands for on this connection (`globals` itself); one never seen names no group. */
  raw(name: string): string {
    if (name === "globals") return name;
    return this.#raw.get(name) ?? `unseen:${name}`;
  }
}

/** `groups` as rows state them, their keys named by `names`. */
export function projected(
  groups: NonNullable<DebugView["variables"]>,
  names: KeyNames,
): ProjectedGroup[] {
  return groups.map((group) => {
    const scopes = new Map<number, number>();
    return {
      key: names.name(group.key),
      label: group.label,
      total: group.total,
      variables: group.variables.map((variable): ProjectedVariable => {
        const scope = variable.scope;
        if (scope !== "global" && !scopes.has(scope)) scopes.set(scope, scopes.size);
        return [
          scope === "global" ? "global" : scopes.get(scope)!,
          variable.name,
          variable.value,
          variable.truncated,
        ];
      }),
    };
  });
}

/** A connection a side prepared for a case, with the case's plan held. */
interface VariablesConnection {
  readonly bridge: PlayerBridge;
  readonly plan: string;
  close(): void;
}

/** How a side opens a connection and makes a case's settlement keep. */
export interface VariablesSide {
  open(source: VariablesCase): Promise<VariablesConnection>;
  /** The case's session observed at `atMs` and not run on, as a keep of the side's engine. */
  settled(source: VariablesCase, atMs: number): Promise<string>;
}

/** Whether a group of that label is kept for blocks: a retained scope or a left file's activation, whatever its key. */
export const keptLabel = (label: string) =>
  label.startsWith("Kept for ") || label.endsWith(" (left, kept for blocks)");

/**
 * One stop of a play: its label, its read (`null` where the case reads nothing), the issuer its read named its page
 * counts by (the earlier reply's), and its keep.
 */
export interface VariablesStop {
  readonly label: string;
  readonly view: IssuedDebugView | null;
  readonly issuer: object | null;
  readonly session: PlayerSession;
  readonly keep: KeepCapture;
}

/** The Start every case shares: the scene's start at wall-clock time 0. */
export const VARIABLES_START = { wallClockMs: 0, temporalContext: DEFAULT_TEMPORAL_CONTEXT };

/** The request a stop sends: every variable, its groups to their pages; nothing of the trace. */
export function variablesRequest(read: VariablesRead, names: KeyNames): DebugViewRequest {
  const pages: Record<string, number> = {};
  for (const [name, count] of Object.entries(read.pages ?? {})) pages[names.raw(name)] = count;
  return {
    messages: null,
    selected: null,
    variables: { filter: "", pages },
    image: false,
    trees: {},
  };
}

/** A step's label, which names its stop in the rows. */
function stepLabel(step: VariablesStep): string {
  if ("observe" in step) return `observe ${step.observe}`;
  if ("press" in step) return `press ${step.press}`;
  if ("load" in step) return `load ${step.load}`;
  if ("catchUp" in step) return `catch-up ${step.catchUp}`;
  return "adopt";
}

/**
 * Plays `source` on a connection `side` opened: Start (or a settlement keep restored), then each step, reading the
 * Variables view at each stop as the case asks and keeping the session there. `names` names the connection's keys.
 */
export async function playVariables(
  side: VariablesSide,
  source: VariablesCase,
  names: KeyNames,
): Promise<{ readonly stops: readonly VariablesStop[]; readonly connection: VariablesConnection }> {
  const connection = await side.open(source);
  const { bridge, plan } = connection;
  let session: PlayerSession;
  if (source.settledAt === undefined) session = await bridge.start(plan, VARIABLES_START, false);
  else {
    const planJson = (await bridge.client.request("planText", { plan })).result;
    const restored = await bridge.restoreKept(
      plan,
      // EVIDENCE: validation: `planText` replies with the held plan's text.
      planJson as string,
      await side.settled(source, source.settledAt),
      [],
      NO_MARKS,
    );
    if (typeof restored === "string")
      throw new Error(`The settlement keep restored as ${restored}.`);
    session = restored;
  }
  const stops: VariablesStop[] = [];
  // The issuer of the last reply, whose keys the next read's page counts name.
  let issuer: object | null = null;
  const stop = async (label: string) => {
    const at = bridge.latest(session) ?? session;
    const read = source.reads?.[stops.length] ?? {};
    const asked = issuer;
    const view =
      read === false ? null : await bridge.debugView(at, variablesRequest(read, names), asked);
    if (view !== null) issuer = view.issuer;
    // Names the keys in the order the play meets them, whoever reads the answer later.
    if (view?.variables != null) projected(view.variables, names);
    const keep = await bridge.read(at, "captureKeep", { plan });
    stops.push({ label, view, issuer: asked, session: at, keep });
  };
  await stop(source.settledAt === undefined ? "start" : `settled ${source.settledAt}`);
  for (const step of source.steps) {
    const at = bridge.latest(session) ?? session;
    if ("observe" in step)
      await bridge.request(at, "observeTime", {
        atMs: step.observe,
        media: (step.media ?? []).map(([mediaId, segment, progressMs]) => ({
          mediaId,
          segment,
          progressMs,
        })),
      });
    else if ("press" in step)
      await answeringBridge(bridge).request(at, "pressPermanentButton", { buttonId: step.press });
    else if ("load" in step)
      await bridge.request(at, "reportMediaLoad", {
        mediaId: step.load,
        report: { kind: "loaded", durationMs: step.durationMs },
      });
    else if ("catchUp" in step)
      await bridge.request(at, "beginCatchUp", { targetMs: step.catchUp });
    else {
      await bridge.request(at, "stepCatchUp", { budgetMs: 60_000 });
      await bridge.request(at, "adoptCatchUp", null);
    }
    await stop(stepLabel(step));
  }
  return { stops, connection };
}

/** The events a keep goes with: the session's, up to the capture. */
export function keptEvents(stop: VariablesStop): readonly PlayerEvent[] {
  return stop.keep.kind === "captured" ? stop.session.events.slice(0, stop.keep.eventsThrough) : [];
}
