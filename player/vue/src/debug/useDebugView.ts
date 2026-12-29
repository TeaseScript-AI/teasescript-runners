import { reactive, shallowRef, watch, type ShallowRef } from "vue";
import type { DebugViewRequest } from "../../../debug/debug-view.js";
import { admittedDebugView, type IssuedDebugView } from "../../../runtime/player-bridge.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";
import type { PlayerSessionHost } from "../session/usePlayerSession";

/**
 * The host's Debug view of the shown session (`debugView`): `request` is what it shows (`null` keeps the last view),
 * `issuer` the session whose keys its page counts name. While `request` is set, a change of publication, trace, `request`,
 * `issuer` or `debugRecovery` asks again, but for a lost session whose view it holds; only the latest reply of the shown
 * publication, lineage and trace (`null` without one) shows, and none for a trace asked before the host named it.
 */
export function useDebugView(
  player: Pick<
    PlayerSessionHost,
    "session" | "debugTracing" | "traceId" | "debugView" | "debugRecovery"
  >,
  request: () => DebugViewRequest | null,
  issuer: () => PlayerSession["lineage"] | null = () => null,
): ShallowRef<IssuedDebugView | null> {
  const view = shallowRef<IssuedDebugView | null>(null);
  let latest = 0;
  let shownFor: {
    readonly lineage: object | null;
    readonly traceId: number | null;
    /** The request as a live session's host admits it, with the issuer asked: the key the loss's gate compares. */
    readonly admitted: string;
  } | null = null;
  // What the latest request was for, so that the same publication, trace, request, issuer and recovery are asked once.
  let askedFor: {
    readonly session: unknown;
    readonly traceId: number | null;
    readonly key: string;
    readonly issuer: PlayerSession["lineage"] | null;
    readonly recovery: string | null;
  } | null = null;
  watch(
    () => {
      const asked = request();
      return {
        session: player.session.value,
        tracing: player.debugTracing.value,
        traceId: player.traceId.value,
        key: asked === null ? null : JSON.stringify(asked),
        asked,
        issuer: issuer(),
        recovery: player.debugRecovery.value,
      };
    },
    ({ session, tracing, traceId, key, asked, issuer: by, recovery }) => {
      const lineage = session?.lineage ?? null;
      if (shownFor !== null && (shownFor.lineage !== lineage || shownFor.traceId !== traceId)) {
        view.value = null;
        shownFor = null;
      }
      if (session === null || (tracing && traceId === null)) {
        latest += 1;
        askedFor = null;
        view.value = null;
        return;
      }
      if (asked === null || key === null) return;
      // A shown view is of the shown publication only: a newer one shows nothing until its own view arrives.
      if (view.value !== null && view.value.revision !== session.revision) view.value = null;
      // A plain copy: the view's state may be reactive, which the bridge does not carry.
      // EVIDENCE: invariant: `key` is `JSON.stringify` of a `DebugViewRequest`, which is plain JSON data.
      const plain = JSON.parse(key) as DebugViewRequest;
      // The session a loss stopped at, whose view of its publication for this request, as admitted, is held: recovery
      // could find only that view (docs/DEBUGGER.md "Recording", #3040 comment 82372), so it is kept and none starts.
      if (
        recovery !== null &&
        view.value?.revision === session.revision &&
        shownFor?.admitted === JSON.stringify(admittedDebugView(session, plain, by))
      )
        return;
      if (
        askedFor?.session === session &&
        askedFor.traceId === traceId &&
        askedFor.key === key &&
        askedFor.issuer === by &&
        askedFor.recovery === recovery
      )
        return;
      askedFor = { session, traceId, key, issuer: by, recovery };
      const serial = ++latest;
      void player.debugView(plain, by).then((made) => {
        const shown = player.session.value;
        // Checked again here: the host's check ran in an earlier step, before another session may have come to show.
        if (
          serial !== latest ||
          made === null ||
          shown === null ||
          made.issuer !== shown.lineage ||
          made.revision !== shown.revision ||
          made.traceId !== player.traceId.value
        )
          return;
        view.value = made;
        shownFor = {
          lineage: shown.lineage,
          traceId: made.traceId,
          admitted: JSON.stringify(admittedDebugView(shown, plain, by)),
        };
      });
    },
    { immediate: true },
  );
  return view;
}

/**
 * The Variables view's page counts by group key, held with the issuer of the reply that gave the keys: a reply of
 * another issuer drops them, but `globals`', a key no session or restore renames.
 */
export function variablesPaging() {
  const counts = reactive(new Map<string, number>());
  const by = shallowRef<PlayerSession["lineage"] | null>(null);
  const count = (key: string) => counts.get(key) ?? 1;
  return {
    /** The issuer the counts are held with. */
    issuer: () => by.value,
    /** The counts as a request names them. */
    pages: (): Record<string, number> => Object.fromEntries(counts),
    count,
    /** Shows one more page of `key`'s group. */
    more: (key: string) => void counts.set(key, count(key) + 1),
    /** Takes `view`'s issuer, dropping the counts another one gave. */
    receive(view: IssuedDebugView): void {
      if (view.issuer === by.value) return;
      for (const key of counts.keys()) if (key !== "globals") counts.delete(key);
      by.value = view.issuer;
    },
  };
}
