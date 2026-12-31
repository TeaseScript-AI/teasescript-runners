import type { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { textSha256 } from "../../src/text-hash.js";
import type { PackageBuild } from "../engine-bridge/player-ops.js";
import { type FileEnding, fileName } from "./file-names.js";
import type { PublishedBuild, PublishedFile } from "./manifest.js";

/** The file with `text` of the Tease called `tease`, as a manifest names it. */
export const publishedFile = (tease: string, ending: FileEnding, text: string): PublishedFile => {
  const sha256 = textSha256(text);
  return {
    name: fileName(tease, sha256, ending),
    size: new TextEncoder().encode(text).length,
    sha256,
  };
};

/**
 * `program`, one generator run in `form`, as the build of the Tease called `tease`: its table and module, and how its
 * manifest names them beside `both`, what the two forms have in common.
 */
export function buildOf(
  tease: string,
  form: "release" | "debug",
  { table, module }: ReturnType<typeof generateJavaScript>,
  both: Pick<PublishedBuild, "needs" | "source">,
): PackageBuild {
  const { planSha256, planVersion, generator, runtimeAbi } = table;
  const tableText = JSON.stringify(table);
  const debug = form === "debug";
  return {
    named: {
      code: { plan: `sha256:${planSha256}`, planVersion, generator, runtimeAbi },
      needs: both.needs,
      table: publishedFile(tease, debug ? "debug.table.json" : "table.json", tableText),
      module: publishedFile(tease, debug ? "debug.mjs" : "mjs", module),
      source: both.source,
    },
    table: tableText,
    module,
  };
}
