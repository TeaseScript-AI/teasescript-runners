import { fileURLToPath } from "node:url";
import { staleBundle } from "../../player/vue/test-modules-sources.js";

const bundle = new URL("../../player-test-modules/", import.meta.url);
// (its real path, ending in `/`: Node resolves the links in a module's own)
const root = fileURLToPath(new URL("../../../", import.meta.url));
let checked: Error | null | undefined;

/**
 * Loads a Playroom browser-source module by its source path from the bundle `player/vue/vite.test-modules.config.ts`
 * describes. A test process has one graph of its modules, so their classes and state are the same. It refuses a bundle
 * older than a file of the checkout, which the first call compares, unless the test runner has (`PLAYER_BUNDLE_CHECKED`).
 */
export async function loadPlayerModule(source: string): Promise<Record<string, unknown>> {
  if (checked === undefined)
    checked =
      `${process.env.PLAYER_BUNDLE_CHECKED}/` === root
        ? null
        : staleBundle(root, fileURLToPath(bundle));
  if (checked !== null) throw checked;
  const module: Record<string, unknown> = await import(
    new URL(source.replace(/\.ts$/u, ".js"), bundle).href
  );
  return module;
}
