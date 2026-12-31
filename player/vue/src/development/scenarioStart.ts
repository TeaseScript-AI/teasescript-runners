import { getCurrentScope, onScopeDispose } from "vue";
import { DEMO_PLAYER_PROFILE } from "../../../demo-player-profile.js";
import type { DevelopmentScenario } from "../../../engine-bridge/player-ops.js";
import { endsQuietly } from "../../../runtime/player-bridge.js";
import type { PlayerSessionHost } from "../session/usePlayerSession";

/*
 * The development preview's Start of a fixed scenario: the engine's host builds the scenario's generated code from its
 * own copy of the source at page setup (`prepare {kind:"scenario"}`), and Start then reads its options at the click. A
 * scenario without storage keeps no session, so it prepares a Start (`player.prepare`), not a script (`prepareScript`).
 */

/**
 * Prepares Start of scenario `name` on `player`. With `storage`, the script's stored values are read first, the Start
 * reads them and the session is kept with its own, as a package's. A scenario that does not compile or generate is the Playroom's
 * error stop; a lost connection ends quietly; a page whose scope ended meanwhile prepares nothing.
 */
export function prepareScenario(
  player: PlayerSessionHost,
  name: DevelopmentScenario,
  { storage = false }: { readonly storage?: boolean } = {},
): Promise<void> {
  let disposed = false;
  if (getCurrentScope() !== undefined) onScopeDispose(() => (disposed = true));
  return (storage ? player.loadScriptStorage() : Promise.resolve())
    .then(() => player.bridge)
    .then(() => player.prepareDevelopmentScenario(name))
    .then((prepared) => {
      if (disposed) return;
      const compilation = prepared.result;
      if (compilation.kind === "notCompiled") {
        const error = compilation.diagnostics.find((each) => each.severity === "error");
        throw new Error(
          `The scenario does not compile${error === undefined ? "" : `: ${error.message}`}.`,
        );
      }
      if (compilation.kind !== "prepared")
        throw new Error("A scenario prepared as no compilation.");
      const start = {
        plan: compilation.plan,
        issuer: prepared.issuer,
        // Read at the click: the zone, presentation and clock of the Start's click (`temporalCapture`).
        options: () => ({
          ...(storage ? player.scriptStorageOptions() : {}),
          ...player.temporalCapture(),
          playerProfile: DEMO_PLAYER_PROFILE,
        }),
      };
      if (storage) return player.prepareScript(compilation.plan, start);
      player.prepare(start);
    })
    .catch((error: unknown) => {
      if (!disposed && !endsQuietly(error)) player.reportHostError(error);
    });
}
