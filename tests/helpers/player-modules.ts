import { fileURLToPath } from "node:url";
import { staleBundle } from "../../player/vue/test-modules-sources.js";

const bundle = new URL("../../player-test-modules/", import.meta.url);
const root = fileURLToPath(new URL("../../../", import.meta.url));
let checked: Error | null | undefined;

/**
 * Loads a Playroom browser-source module, named by its source path such as `player/vue/src/session/usePlayerSession.ts`, from the
 * server-side bundle that `npm run build` writes (`player/vue/vite.test-modules.config.ts` lists the modules). All
 * modules loaded in one test process share that bundle's module graph, so their classes and state are the same. The
 * first call in a process compares the bundle's stamp with the checkout's files, and every call in that process refuses
 * a bundle built before one of them changed, as one is after any edit that only `npm run build:typescript` followed.
 */
export async function loadPlayerModule(source: string): Promise<Record<string, unknown>> {
  if (checked === undefined) checked = staleBundle(root, fileURLToPath(bundle));
  if (checked !== null) throw checked;
  const module: Record<string, unknown> = await import(
    new URL(source.replace(/\.ts$/u, ".js"), bundle).href
  );
  return module;
}
