import type { BridgeLostError, BridgeResult } from "../../../engine-bridge/client.js";
import type { OpResult } from "../../../engine-bridge/op-catalogue.js";
import type { DevelopmentScenario, PrepareSource } from "../../../engine-bridge/player-ops.js";
import type { PublishedBuild } from "../../../publication/manifest.js";
import type { PlayerBridge } from "../../../runtime/player-bridge.js";

/*
 * The Playroom's connection to the engine's host: the bridge, its readiness, this Playroom's claim on it, the listener of its
 * loss, the script's preparation in it (`prepare`), and, after a loss, its replacement by a fresh connection from the
 * player's click (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session end and failure").
 */

/** What the connection tells the Playroom's session composable, in the order the steps below give. */
interface EngineConnectionHost {
  /** The engine's host the Playroom is given (`PlayerSessionOptions.bridge`), ready once the promise resolves. */
  readonly bridge: Promise<PlayerBridge>;
  /**
   * How a lost connection is replaced: the host's factory (`PlayerSessionOptions.nextConnection`); `null` for a bridge
   * given without one, whose loss stays the Playroom's error stop.
   */
  readonly nextConnection: (() => Promise<PlayerBridge>) | null;
  readonly isDisposed: () => boolean;
  /** A fresh connection replaces a lost one: what the Playroom issued to the lost host is issued again on it. */
  readonly replaced: () => void;
  /** The Playroom's claim on the ready bridge was taken, with its generation (`PlayerBridge.claim`). */
  readonly claimed: (generation: number) => void;
  /** The bridge was lost after it was ready; an intentional `terminate()` is no loss. */
  readonly lost: (error: BridgeLostError) => void;
  /** The bridge is ready and this Playroom holds it: what waited for it is sent now. */
  readonly ready: (bridge: PlayerBridge) => void;
  /** The host never became reachable, or another Playroom holds it. */
  readonly unreachable: () => void;
}

/** A plan token with the host that issued it: another host numbers its plans from `p1` too. */
export interface IssuedPlan {
  readonly plan: string;
  readonly issuer: PlayerBridge;
}

/** `prepare`'s reply, with the host that gave it. */
type Prepared = BridgeResult<OpResult<"prepare">> & { readonly issuer: PlayerBridge };

/**
 * The script a replacement prepares again, a package's generated build or a development scenario: the page's own
 * preparation or the release a Start or import adopted last (`candidateIn`), with the plan token the host gave it.
 */
interface PreparedSource {
  readonly asked: PrepareSource;
  readonly issued: IssuedPlan | null;
}

/**
 * Whether two preparations ask for the same script: the same package with the same table, or with none named, or the same
 * development scenario, so that the remembered token and the request a recovery replays name one publication.
 */
function sameScript(a: PrepareSource, b: PrepareSource): boolean {
  if (a.kind === "package")
    return b.kind === "package" && a.id === b.id && a.named?.table.sha256 === b.named?.table.sha256;
  return b.kind === "scenario" && a.name === b.name;
}

/** A replacement that cannot go on: the Playroom was unmounted, or it offers no fresh connection. */
class NoReplacement extends Error {
  override readonly name = "NoReplacement";
}

/** A fresh connection a replacement took, which prepares nothing until asked (`prepareAgain`, #6334). */
interface Replacement {
  readonly host: PlayerBridge;
}

export function useEngineConnection({
  bridge: given,
  nextConnection,
  isDisposed,
  replaced,
  claimed,
  lost,
  ready,
  unreachable,
}: EngineConnectionHost) {
  // The engine's host, which owns the plans and the sessions: the bridge the Playroom is given, once it is ready.
  let bridge: PlayerBridge | null = null;
  // This Playroom's hold on its bridge (`PlayerBridge.claim`): one live Playroom per bridge.
  const claim = Symbol("Playroom");
  // The current connection's bridge once its source promise yields it, before the claim and the readiness hook, either
  // of which can still reject `connected`; kept also for a Playroom disposed meanwhile, which does not take it. `null`
  // before, while a replacement opens, and once this Playroom gave its connection up for good (`end`).
  let settled: PlayerBridge | null = null;
  // The source a replacement prepares again (`PreparedSource`).
  let source: PreparedSource | null = null;
  // Whether the bridge is one this Playroom's factory opened, which it ends at its disposal; a given one stays the host's.
  let opened = false;
  /** Gives the bridge up for good: unclaimed, terminated (no loss), and no connection until a replacement. */
  function end() {
    bridge?.unclaim(claim);
    bridge?.client.terminate();
    bridge = null;
    settled = null;
  }
  /** Takes `reached`, now ready, as this Playroom's connection; its loss counts only while it is the current one. */
  function take(reached: PlayerBridge) {
    claimed(reached.claim(claim));
    bridge = reached;
    reached.client.onLoss((error) => {
      if (bridge === reached) lost(error);
    });
    ready(reached);
  }
  // Once the host is reachable, and only while this Playroom lives: it takes the bridge, observes its loss, and sends what
  // waited for it before any Start that waits for it. A host that never became reachable, or one another Playroom holds,
  // is the `bridge` promise's failure, which its own callers handle.
  let connected = given.then((reached) => {
    settled = reached;
    if (isDisposed()) return reached;
    take(reached);
    return reached;
  });
  connected.catch(() => unreachable());

  /**
   * Sends `asked`'s `prepare` to `host`, and remembers it with the plan the reply names. Until the reply, the same
   * script keeps the plan it had, so a connection lost while a replacement prepares it can still be replaced.
   */
  function prepareIn(host: PlayerBridge, asked: PrepareSource): Promise<Prepared> {
    const remembered: PreparedSource = {
      asked,
      issued: source !== null && sameScript(source.asked, asked) ? source.issued : null,
    };
    source = remembered;
    const reply = host.client
      .request("prepare", { source: asked })
      .then((prepared) => ({ ...prepared, issuer: host }));
    void reply.then(
      (prepared) => {
        if (source === remembered && prepared.result.kind === "prepared")
          source = { asked, issued: { plan: prepared.result.plan, issuer: host } };
      },
      () => {},
    );
    return reply;
  }
  /**
   * Sends `asked`'s `prepare` to `host` as a candidate (#6334): it is remembered only by the reply's `remember`, which
   * the activation calls once it adopts the plan the reply names.
   */
  function candidateIn(
    host: PlayerBridge,
    asked: PrepareSource,
  ): Promise<Prepared & { readonly remember: () => void }> {
    return host.client.request("prepare", { source: asked }).then((prepared) => ({
      ...prepared,
      issuer: host,
      remember: () => {
        if (prepared.result.kind === "prepared")
          source = { asked, issued: { plan: prepared.result.plan, issuer: host } };
      },
    }));
  }
  /** Prepares `asked` at once when the connection is ready, else as soon as it is. */
  function prepare(asked: PrepareSource): Promise<Prepared> {
    return settled !== null
      ? prepareIn(settled, asked)
      : connected.then((host) => prepareIn(host, asked));
  }

  return {
    /** This Playroom's claim, with which it holds the bridge and its random control there. */
    claim,
    /** The engine's host now, or `null` before it is ready. */
    now: (): PlayerBridge | null => bridge,
    /** The engine's host, which is ready before any Start (`currentConnection`). */
    require(): PlayerBridge {
      if (bridge === null) throw new Error("The engine's host is not ready.");
      return bridge;
    },
    /** The current connection once it is ready: the one this Playroom was given, or the one that last replaced it. */
    currentConnection: (): Promise<PlayerBridge> => connected,
    /**
     * Has the engine's host load the generated build of development package `id` without running it (`prepare`), for its
     * package address (`?package=<id>`): the host loads the files that `named`, from the page's manifest, names, and
     * refuses, in a hosted frame, a build whose kept identity is not `build`, the parent's. Remembered, so that a
     * replacement prepares it again.
     */
    prepareGeneratedPackage: (id: string, named: PublishedBuild, build?: string) =>
      prepare({ kind: "package", id, named, ...(build === undefined ? {} : { build }) }),
    /** A Start or import prepares a candidate. Only its reply's `remember` adopts it (`candidateIn`). */
    prepareCandidatePackage: (id: string, named: PublishedBuild, build?: string) => {
      const asked: PrepareSource = {
        kind: "package",
        id,
        named,
        ...(build === undefined ? {} : { build }),
      };
      return settled !== null
        ? candidateIn(settled, asked)
        : connected.then((host) => candidateIn(host, asked));
    },
    /**
     * Has the engine's host build the development preview's scenario `name` from its own copy of the source, without
     * running it (`prepare`). Remembered like a package.
     */
    prepareDevelopmentScenario: (name: DevelopmentScenario) => prepare({ kind: "scenario", name }),
    /**
     * The plan token of the source a replacement prepares again (`PreparedSource`: the page's own preparation or the
     * release adopted last), with its host, when a lost connection can be replaced; else `null`. While a
     * replacement prepares it, the earlier pair stays.
     */
    replaceablePlan: (): IssuedPlan | null =>
      nextConnection === null ? null : (source?.issued ?? null),
    /**
     * Replaces the lost connection with a fresh one, for the Playroom's own restart or the player's click: the lost one,
     * or the one an earlier attempt took, is given up, and the fresh one is taken once ready, with nothing prepared in
     * it. Resolves with the fresh connection; rejects when the fresh connection cannot be opened or the Playroom was
     * unmounted meanwhile (`NoReplacement`).
     */
    async replace(): Promise<Replacement> {
      if (nextConnection === null || source === null) throw new NoReplacement();
      end();
      const opening = nextConnection();
      connected = opening;
      const fresh = await opening;
      // Only the candidate still current is taken: not one a later replacement superseded, nor one an unmounted Playroom
      // opened.
      if (isDisposed() || connected !== opening) {
        fresh.client.terminate();
        throw new NoReplacement();
      }
      settled = fresh;
      opened = true;
      replaced();
      take(fresh);
      return { host: fresh };
    },
    /** Prepares the remembered source again in `host`, a replacement's (`replace`). */
    prepareAgain(host: PlayerBridge): Promise<Prepared> {
      if (source === null) return Promise.reject(new NoReplacement());
      return prepareIn(host, source.asked);
    },
    /**
     * Gives up `candidate`, the fresh connection of a click whose recovery failed or the one the player's Stop ends, if
     * it is still this Playroom's connection: once, and never one a later replacement took.
     */
    giveUp(candidate: PlayerBridge): void {
      if (bridge === candidate) end();
    },
    /**
     * At the Playroom's disposal: a bridge the host gave is given up for a later Playroom to claim; one this Playroom's factory
     * opened ends with it.
     */
    release(): void {
      if (opened) end();
      else bridge?.unclaim(claim);
    },
  };
}
