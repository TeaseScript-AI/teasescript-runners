import {
  debugViewOf,
  type DebugTreeState,
  type DebugView,
  type DebugViewRequest,
} from "../../debug/debug-view.js";
import { setPlayerRuntimeDebugMode } from "../../runtime/runtime-adapter.js";
import { exactly, isRecord } from "../argument-checks.js";
import { isTracingIntent, type TracingIntent } from "../connection-state.js";
import type { PlayerOpsContext } from "../player-ops.js";
import type { BridgeOp, BridgeOps } from "../worker-host.js";
import { heldSession } from "./persistence.js";
import { publishing, sessionOp } from "./session.js";

/*
 * The ops of Debug mode and the trace in the host: Debug's value trace as the connection's state (`debugTracing`,
 * `restartTrace`, `trace-ownership.ts`), the script's Debug mode (`setDebugMode`), and Debug's views made in the host
 * (`debugView`, `debug-view.ts`). None reads a basis: the trace and the mode follow the session at its latest
 * publication, and a view names the revision, trace and epoch it was made from.
 */

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
const isRecordOf = (value: unknown, item: (entry: unknown) => boolean): boolean =>
  isRecord(value) && Object.values(value).every(item);
const isTreeState = (value: unknown): value is DebugTreeState =>
  isRecord(value) &&
  exactly(value, ["choices", "pages"]) &&
  isRecordOf(value.choices, (choice) => typeof choice === "boolean") &&
  isRecordOf(value.pages, isCount);

/** The shape of a view request; what it names that the trace no longer has shows as such. */
export function isViewRequest(value: unknown): value is DebugViewRequest {
  if (!isRecord(value) || !exactly(value, ["messages", "selected", "variables", "image", "trees"]))
    return false;
  const { messages, selected, variables, image, trees } = value;
  return (
    (messages === null ||
      (isRecord(messages) &&
        exactly(messages, ["limit", "openNewest"]) &&
        isCount(messages.limit) &&
        typeof messages.openNewest === "boolean")) &&
    (selected === null ||
      (isRecord(selected) &&
        exactly(selected, ["sequence", "epoch"]) &&
        Number.isSafeInteger(selected.sequence) &&
        Number.isSafeInteger(selected.epoch))) &&
    (variables === null ||
      (isRecord(variables) &&
        exactly(variables, ["filter", "pages"]) &&
        typeof variables.filter === "string" &&
        isRecordOf(variables.pages, isCount))) &&
    typeof image === "boolean" &&
    isRecordOf(trees, isTreeState)
  );
}

export function traceOps(context: PlayerOpsContext) {
  return {
    // The Playroom's tracing intent, posted when the Playroom makes it: on, as a new trace with no history, or off,
    // dropping it with its history, unless a newer intent arrived first (`ConnectionTrace.align`). A session's next
    // traced command records; the reply names the trace now (`traceId`), `null` without one.
    debugTracing: {
      session: "none",
      checkArguments: isTracingIntent,
      run: (args) => ({ result: { traceId: context.trace.align(args) } }),
    } satisfies BridgeOp<TracingIntent, { readonly traceId: number | null }, "none">,
    // A `restore` epoch for the session a Continue bound to its run, begun by its next anchored command. Continue asks
    // once it owns the UI, so a Continue a Start replaced leaves the trace as it was. Its intent aligns first; an older
    // one arms nothing (`ConnectionTrace.restart`). A session that ended keeps its final epoch: it takes no restore.
    restartTrace: sessionOp(
      (args): args is { readonly tracing: TracingIntent } =>
        isRecord(args) && exactly(args, ["tracing"]) && isTracingIntent(args.tracing),
      (held, args) => {
        if (held.ended) context.trace.align(args.tracing);
        else context.trace.restart(held.trace, args.tracing);
        return { result: null, view: null };
      },
      false,
    ),
    // What the script's `debugMode` reads from now on, as `setPlayerRuntimeDebugMode`.
    setDebugMode: sessionOp(
      (args): args is { readonly on: boolean } =>
        isRecord(args) && exactly(args, ["on"]) && typeof args.on === "boolean",
      (held, args) => {
        const { on } = args;
        const result = setPlayerRuntimeDebugMode(held.sessionForOperation(), on);
        return publishing(held, result.session, result.outcome);
      },
      false,
    ),
    // A view of the session's latest publication: a read (`ops/persistence.ts`), which names its session and changes and
    // publishes nothing, so a session the Playroom stopped is still shown in Debug as the stop froze it. Only the session
    // that owns the trace's active epoch is viewed with it, the epoch on the wire (`OwnedTrace.offset`) in its status and
    // its selection; every other is viewed untraced, with its own live variables.
    debugView: {
      session: "none",
      checkArguments: (
        args,
      ): args is { readonly session: string; readonly request: DebugViewRequest } =>
        isRecord(args) &&
        exactly(args, ["session", "request"]) &&
        typeof args.session === "string" &&
        isViewRequest(args.request),
      run: (args, sessions) => {
        const { session, request } = args;
        const held = heldSession(sessions, session);
        const publication = held.publication;
        const owned = context.trace.ownedBy(held.trace);
        if (owned === null) return { result: debugViewOf(publication, null, 0, request) };
        const { recorder, offset, id } = owned;
        const { selected } = request;
        const view = debugViewOf(
          publication,
          recorder,
          id,
          selected === null
            ? request
            : { ...request, selected: { ...selected, epoch: selected.epoch - offset } },
        );
        return {
          result:
            view.status === null
              ? view
              : { ...view, status: { ...view.status, epoch: view.status.epoch + offset } },
        };
      },
    } satisfies BridgeOp<
      { readonly session: string; readonly request: DebugViewRequest },
      DebugView,
      "none"
    >,
  } satisfies BridgeOps;
}
