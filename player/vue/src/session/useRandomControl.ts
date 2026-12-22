import { ref, type Ref } from "vue";
import type { RandomIntent, RandomNext } from "../../../engine-bridge/player-ops.js";
import type {
  DrawResolution,
  RandomTriedView,
  ResolveDrawResult,
} from "../../../engine-bridge/ops/random.js";
import {
  bridgeOf,
  endsQuietly,
  refusalCode,
  type PlayerBridge,
  type SessionSection,
} from "../../../runtime/player-bridge.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";
import type { SectionWork, useRuntimeSceneClock } from "./useRuntimeSceneClock";
import type { Origin, useActivationRun } from "./activation/useActivationRun.js";
import type { IssuedPlan } from "./useEngineConnection.js";
import { adopt } from "./activation/work/adopt.js";
import { resolveDrawFor } from "./activation/work/draw.js";
import { sessionTarget } from "./activation/work/target.js";

/*
 * Debug's random control as the host holds it for this Playroom: the intents it sends, the adoption of a session, and
 * the resolution of the draw a session is paused at.
 */

/** What the random control needs from the Playroom's session composable. */
interface RandomControlHost {
  /** The engine's host now, or `null` before it is ready. */
  readonly bridgeNow: () => PlayerBridge | null;
  readonly claim: symbol;
  readonly isDisposed: () => boolean;
  readonly activationRun: ReturnType<typeof useActivationRun>;
  /** The activation error-stop sink, for an origin's failure. */
  readonly reportActivationError: (origin: Origin, error: unknown) => void;
  /** The page's error reporter, for a page-wide setting's failure. */
  readonly reportPageError: (error: unknown) => void;
  /** The scene clock, read when used. */
  readonly clock: () => ReturnType<typeof useRuntimeSceneClock>;
  readonly session: Readonly<Ref<PlayerSession | null>>;
  readonly inspecting: Readonly<Ref<boolean>>;
  readonly ownedSection: <T>(
    current: PlayerSession | null,
    work: SectionWork,
    body: (
      section: SessionSection,
      owned: () => boolean,
      observed: PlayerSession | null,
    ) => Promise<T>,
  ) => Promise<T | null>;
  readonly publishOwned: (next: PlayerSession) => PlayerSession | null;
  /**
   * The plan this Playroom's session runs now, with the host that gave its token: the click's Start's or Continue's
   * while it begins, else the shown session's, else the prepared activation's; `null` for none.
   */
  readonly planNow: () => IssuedPlan | null;
  /** Whether `held`'s host has loaded its debug form, as that host's `loadDebugForm` reply said. */
  readonly formLoaded: (held: IssuedPlan) => boolean;
  /** Asks `held`'s host for its debug form (`loadDebugForm`); whether it is loaded. */
  readonly loadForm: (held: IssuedPlan) => Promise<boolean>;
}

/** A request sent again after a draw, in the resolving section with its liveness check: whether the host took it. */
type Resend = (section: SessionSection, owned: () => boolean) => Promise<boolean>;
/** An owed request, and what its taking leaves to do once every owed request was taken, such as Debug off's Run. */
interface Owed {
  readonly resend: Resend;
  readonly finish?: Resend;
}

export function useRandomControl({
  bridgeNow,
  claim,
  isDisposed,
  activationRun,
  reportActivationError,
  reportPageError,
  clock,
  session,
  inspecting,
  ownedSection,
  publishOwned,
  planNow,
  formLoaded,
  loadForm,
}: RandomControlHost) {
  // Debug's random control (DEBUGGER.md "Random draws"), as the host holds it for this Playroom (`randomOwner`, from its claim
  // of the bridge): which sites go on by themselves while Choose outcomes is on, or `null` while it is off. As tracing,
  // a change before the host is reachable waits as the Playroom's (`pendingRandom`), and only its latest goes, while the
  // Playroom lives; every intent carries the serial of the newest reset of the history it asked for (`resetAt`).
  // A private bridge is this Playroom's from the start: a Start may begin before the readiness callback ran.
  let randomOwner: number | null = bridgeNow()?.claim(claim) ?? null;
  let desiredRandom: { readonly sites: readonly (readonly [string, RandomNext])[] } | null = null;
  let resetRequested = false;
  let pendingRandom = false;
  let lastRandom: RandomIntent | undefined;
  // The plan, with its host, the newest intent's control was given for (`effectiveRandom`'s), or `null` without one.
  let lastFor: IssuedPlan | null = null;
  // The session this Playroom's control was last given to (`adoptRandom`), by its ID, while that control stands.
  let adoptedSession: string | null = null;
  /**
   * By session, the requests its host refused while it was paused at a random draw (`randomDrawPending`), such as Debug
   * mode or a Continue's capture: each is sent again in the section that resolves the draw, right after a resolution the
   * host made and before any other request of the session, and stays owed while the next draw refuses it too. Each
   * resolves whether the host took it.
   */
  const owed = new Map<string, Owed[]>();
  // The draws a natural resolution was asked for, queued or sent, and not yet answered, by session and draw: one each.
  const settling = new Set<string>();
  // The host's history's revision, from its latest reply: what `randomTried` reads again for.
  const randomRevision = ref(0);
  /**
   * The control this Playroom gives its sessions: the one asked for (`desiredRandom`), but only once the host loaded the
   * debug form of the plan they run. A pause at an author's draw needs that form; without it, the host runs the release
   * form and the draw ends the session (`RandomSuspendUnsupported`), so no control is given before the load's reply, and
   * none where the plan has no debug form. The control goes to the current host, so only a plan that host gave counts.
   */
  function effectiveRandom() {
    const held = planNow();
    return desiredRandom !== null &&
      held !== null &&
      held.issuer === bridgeNow() &&
      formLoaded(held)
      ? desiredRandom
      : null;
  }
  /**
   * Sends the pending random intent, while this Playroom lives, after the earlier requests of `ahead` (the shown session),
   * so that session's next op runs with it. It gives no session this Playroom's control: only `adoptRandom` does.
   */
  function flushRandom(host: PlayerBridge, ahead: PlayerSession | null) {
    if (!pendingRandom || isDisposed() || randomOwner === null) return;
    pendingRandom = false;
    const intent = host.nextRandomIntent();
    const control = effectiveRandom();
    const sent = Object.freeze({
      owner: randomOwner,
      control,
      resetAt: resetRequested ? intent : (lastRandom?.resetAt ?? 0),
      intent,
    });
    lastRandom = sent;
    lastFor = control === null ? null : planNow();
    resetRequested = false;
    // A page-wide setting: it lives as long as the Playroom, whichever activation runs.
    host.client
      .request("randomControl", { intent: lastRandom }, ahead === null ? {} : { after: ahead.id })
      .then(
        (reply) => {
          if (isDisposed()) return;
          adoptRevision(reply);
          // The withdrawal's barrier: the shown session's earlier work is in its store, published or not.
          if (sent === lastRandom && control === null)
            settleUncontrolledDraw(activationRun.current());
        },
        (error: unknown) => {
          if (!endsQuietly(error) && !isDisposed()) reportPageError(error);
        },
      );
  }
  /** Takes the history's revision from a random op's reply. */
  function adoptRevision(reply: { readonly result: unknown }) {
    // EVIDENCE: validation: the random ops reply from the same build with the history's revision.
    const { revision } = reply.result as { readonly revision: number };
    randomRevision.value = revision;
  }
  /**
   * Adopts `next` with the newest intent, issued for the plan and Worker the Playroom runs (`followPlan`), from its next
   * op on. Callers: `showSession` without inspection, input adopting an inspected state, Continue (before its kept draw
   * where it gets a control, else after), and `issueRandom` for a shown session without one. A Start's session is
   * already its Playroom's from its `start`.
   */
  function adoptRandom(next: PlayerSession, origin: Origin) {
    if (lastRandom === undefined || isDisposed()) return;
    adoptedSession = next.id;
    // The adoption acts for the activation that shows `next`, and only while that lives: once it retired, its reply
    // writes nothing and its failure stops nothing (`work/adopt.ts`).
    void adopt(sessionTarget(next, origin, activationRun), lastRandom, origin, {
      admits: (each) => activationRun.admits(each),
      settle: (each, outcome, handlers) => activationRun.settle(each, outcome, handlers),
      adopted: (reply) => {
        if (!isDisposed()) adoptRevision(reply);
      },
      quiet: (error) => endsQuietly(error) || isDisposed(),
      report: (each, error) => reportActivationError(each, error),
    });
  }
  /** What a Start carries: this Playroom, whose session it is, and its newest random intent. */
  const startRandom = () =>
    randomOwner === null
      ? undefined
      : { owner: randomOwner, ...(lastRandom === undefined ? {} : { intent: lastRandom }) };
  /**
   * Gives this Playroom's sessions Debug's random control from their next op on: the sites set to go on by themselves,
   * or `null` for none. Without one, a draw the session is paused at goes on naturally.
   */
  function setRandomControl(
    control: { readonly sites: readonly (readonly [string, RandomNext])[] } | null,
  ) {
    if (isDisposed()) return;
    // Off while nothing is on and no reset is asked: the host has nothing to change.
    const changed = control !== null || desiredRandom !== null || resetRequested;
    desiredRandom = control;
    if (changed) issueRandom();
  }
  /**
   * Sends the control this Playroom gives now (`effectiveRandom`) after the shown session's queue, and gives that
   * session the control if it holds none yet (a session restored while nothing was issued); without a control, a draw
   * it is paused at goes on naturally once the host acknowledged the change (`flushRandom`).
   */
  function issueRandom() {
    // A catch-up under way finishes first, as one observation, with the draws it started with. The change follows the
    // shown session's queue whether or not that observation succeeds.
    clock().before("randomControl");
    const current = session.value;
    pendingRandom = true;
    if (bridgeNow() !== null) flushRandom(bridgeNow()!, current);
    if (
      lastRandom?.control != null &&
      current !== null &&
      adoptedSession !== current.id &&
      !inspecting.value
    )
      adoptRandom(current, activationRun.current());
  }
  /**
   * The plan or its debug form changed: the control given follows `effectiveRandom` when it is no longer the one issued,
   * or was issued for another plan or Worker. Called by the session composable as the plan it runs or a debug form's
   * reply changes, and before a Start or Continue (`prepareControl`).
   */
  function followPlan() {
    if (isDisposed() || desiredRandom === null) return;
    const control = effectiveRandom();
    if ((lastRandom?.control ?? null) !== control || (control !== null && !issuedFor(planNow())))
      issueRandom();
  }
  /** Whether the newest intent carries a control, issued for `held`'s plan and Worker. */
  function issuedFor(held: IssuedPlan | null) {
    return (
      lastRandom?.control != null &&
      held !== null &&
      lastFor?.plan === held.plan &&
      lastFor.issuer === held.issuer
    );
  }
  /**
   * Before a Start or Continue of `held` while a control is asked for: where `held`'s debug form is not loaded yet, asks
   * for it and awaits it, so the control the Start carries, or the adoption Continue sends, is given to a session whose
   * form is loaded. Whether that session gets a control; at once where nothing needs awaiting.
   */
  function prepareControl(held: IssuedPlan): boolean | Promise<boolean> {
    if (desiredRandom === null) return false;
    const given = () => {
      followPlan();
      return issuedFor(held);
    };
    return formLoaded(held) ? given() : loadForm(held).then(given);
  }
  /** Ends Debug's random control and forgets what each site took, as when the Debug features end. */
  function forgetRandomHistory() {
    // A history needs forgetting only once the host may hold one.
    if (lastRandom !== undefined || pendingRandom) resetRequested = true;
    setRandomControl(null);
  }
  /** Whether the control issued is the one this Playroom gives now, for the plan it runs, so a draw asks. */
  function controlled() {
    const control = effectiveRandom();
    return control !== null && lastRandom?.control === control && issuedFor(planNow());
  }
  /**
   * The live session's draw, read from its store's latest state, one no caller published included: with the control
   * given, the picker asks; else it goes on naturally, once per session and draw. Nothing for an inspected session or
   * one `origin` no longer shows. Called where the session's queue gives a boundary: an activation's handover, an
   * inspection adopted, a withdrawal acknowledged, and a resolution's result.
   */
  function settleUncontrolledDraw(origin: Origin) {
    const shown = session.value;
    if (shown === null || inspecting.value || isDisposed() || !activationRun.admits(origin)) return;
    const latest = bridgeOf(shown).latest(shown) ?? shown;
    const draw = latest.state.randomDraw;
    if (draw == null) return;
    if (controlled()) {
      if (latest !== shown) publishOwned(latest);
      return;
    }
    const key = `${shown.id}#${draw.drawId}`;
    if (settling.has(key)) return;
    settling.add(key);
    void resolveDraw(draw.drawId, "natural", false, origin, true).finally(() =>
      settling.delete(key),
    );
  }
  /**
   * Resolves the random draw the session is paused at, naturally, with a chosen outcome, or with its site's least-tried
   * one, in the host; with `record`, the outcome goes into the site's history. The session's clock goes on from the
   * time it paused at. `null` when the session is not paused at that draw or no longer owns the UI. It acts for the
   * activation that shows the session, live at this call: once that retired, its reply writes nothing and its failure
   * stops nothing.
   */
  function resolveRandomDraw(
    drawId: number,
    outcome: DrawResolution,
    record = false,
  ): Promise<ResolveDrawResult["outcome"] | null> {
    return resolveDraw(drawId, outcome, record, activationRun.current());
  }
  /**
   * `resolveRandomDraw` for `origin`, which its caller captured at its synchronous entry; `automatic`, a natural one
   * nobody asked for, which a control given by its turn cancels. A resolution the host made settles what follows it.
   */
  function resolveDraw(
    drawId: number,
    outcome: DrawResolution,
    record: boolean,
    origin: Origin,
    automatic = false,
  ): Promise<ResolveDrawResult["outcome"] | null> {
    if (inspecting.value) return Promise.resolve(null);
    // Which reset the record belongs to, as it was asked: one asked for since enters nothing.
    const recorded = record ? { resetAt: lastRandom?.resetAt ?? 0 } : null;
    // In one section of the shown session (`work/draw.ts`): its facade admits the origin as the body begins, which sends
    // in the same turn; after the send, the work admits it again before the revision and the publication.
    return resolveDrawFor(drawId, outcome, recorded, origin, {
      admits: (each) => activationRun.admits(each),
      section: (body) =>
        // An automatic resolution observes no time: a waiting draw takes none.
        ownedSection(
          session.value,
          automatic ? "drawSettle" : "drawResolve",
          async (section, owned, current) => {
            if (!activationRun.admits(origin) || (automatic && controlled())) return null;
            return body({
              drawId: current?.state.randomDraw?.drawId ?? null,
              send: async (resolution) => {
                const result = await section.send("resolveDraw", resolution);
                if (result.outcome.kind === "resolved") await sendOwed(section, owned);
                return result;
              },
              owned,
              publish: () => publishOwned(section.session) !== null,
            });
          },
        ),
      inspecting: () => inspecting.value,
      disposed: isDisposed,
      revision: (revision) => (randomRevision.value = revision),
      rebase: () => clock().rebase(),
      quiet: (error) => endsQuietly(error) || refusalCode(error) !== null || isDisposed(),
      report: (each, error) => reportActivationError(each, error),
    }).then((result) => {
      if (result?.kind === "resolved") settleUncontrolledDraw(origin);
      return result;
    });
  }
  /**
   * Sends again, in `section`, what the host refused its session at a draw (`owed`), in order; only once each was taken
   * does what their taking leaves run, as a Run past a statement stop, which runs script.
   */
  async function sendOwed(section: SessionSection, owned: () => boolean) {
    const id = section.session.id;
    const each = owed.get(id);
    if (each === undefined) return;
    owed.delete(id);
    const refused: Owed[] = [];
    const after: Resend[] = [];
    for (const one of each)
      if (!(await one.resend(section, owned))) refused.push(one);
      else if (one.finish !== undefined) after.push(one.finish);
    if (refused.length === 0) for (const finish of after) await finish(section, owned);
    else
      owed.set(id, [
        ...refused,
        ...after.map((finish) => ({ resend: finish })),
        ...(owed.get(id) ?? []),
      ]);
  }
  /** What `site` took, for the picker, from the host's history of the shown session's Playroom; `null` without one. */
  function randomTried(site: string): Promise<RandomTriedView> {
    const shown = session.value;
    if (shown === null) return Promise.resolve(null);
    return bridgeOf(shown)
      .read(shown, "randomTried", { site })
      .catch(() => null);
  }

  return {
    flushRandom,
    adoptRandom,
    startRandom,
    followPlan,
    prepareControl,
    setRandomControl,
    forgetRandomHistory,
    settleUncontrolledDraw,
    resolveRandomDraw,
    randomTried,
    randomRevision,
    /**
     * Owes `session` a request its host refused while it was paused at a draw: `resend` runs in the section that resolves
     * that draw, with its liveness check, and resolves whether the host took it; `finish`, once every owed one was taken.
     */
    oweAfterDraw(session: string, resend: Resend, finish?: Resend) {
      const each = owed.get(session) ?? [];
      owed.set(session, [...each, finish === undefined ? { resend } : { resend, finish }]);
    },
    /** Takes the Playroom's random ownership from its claim of a bridge that became ready. */
    claimed(owner: number) {
      randomOwner = owner;
    },
    /** Drops the random intent waiting to be sent: the host is unreachable or lost. */
    dropPending() {
      pendingRandom = false;
    },
    /**
     * A fresh connection replaced the lost one: its history went with the lost host, and the random control goes to the
     * fresh one once it is ready, under the claim taken there.
     */
    reconnected() {
      lastRandom = undefined;
      lastFor = null;
      adoptedSession = null;
      owed.clear();
      settling.clear();
      resetRequested = false;
      randomOwner = null;
      pendingRandom = desiredRandom !== null;
    },
    /** This Playroom's newest random intent sent, or `undefined` before any. */
    issuedRandom: () => lastRandom,
    /** Whether Debug's random control is off for every site. */
    randomControlOff: () => effectiveRandom() === null,
    /** Ends this Playroom's random control with its history, at the Playroom's disposal, on `bridge`. */
    dispose(bridge: PlayerBridge | null) {
      pendingRandom = false;
      if (
        lastRandom !== undefined &&
        bridge !== null &&
        (lastRandom.control !== null || lastRandom.resetAt !== lastRandom.intent)
      ) {
        const intent = bridge.nextRandomIntent();
        const shown = session.value;
        bridge.client
          .request(
            "randomControl",
            { intent: { owner: lastRandom.owner, control: null, resetAt: intent, intent } },
            shown === null ? {} : { after: shown.id },
          )
          .catch(() => {});
      }
      lastRandom = undefined;
    },
  };
}
