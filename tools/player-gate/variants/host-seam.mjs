// The gate variants' host seam (`vite.config.mjs`): `main.ts` and the development preview get `observed-host.mjs` for
// `hostedScript.ts`, which gives the driver the Playroom's host object. A build where either swap did not happen fails.
import { fileURLToPath } from "node:url";

// Each importer of the hosted script with the specifier it uses; a `.vue` file's script block may carry a query.
const IMPORTERS = [
  { importer: /\/player\/vue\/src\/main\.ts$/u, source: "./hostedScript" },
  {
    importer: /\/player\/vue\/src\/development\/DevelopmentPreview\.vue(\?.*)?$/u,
    source: "../hostedScript",
  },
];

/** The plugin that swaps the Playroom entry's and the development preview's import of the hosted script. */
export function hostSeam() {
  const swapped = new Set();
  return {
    name: "player-gate-host",
    enforce: "pre",
    resolveId(source, importer) {
      if (importer === undefined) return null;
      const index = IMPORTERS.findIndex(
        (entry) => entry.source === source && entry.importer.test(importer),
      );
      if (index === -1) return null;
      swapped.add(index);
      return fileURLToPath(new URL("observed-host.mjs", import.meta.url));
    },
    buildEnd() {
      if (swapped.size !== IMPORTERS.length)
        throw new Error("the gate's host seam did not swap every importer's hosted script import");
    },
  };
}
