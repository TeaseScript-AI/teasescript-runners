import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { compileProject, type ProjectSourceFile } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { createSourceDebugSidecar } from "../../src/source-debug-sidecar.js";
import { inProcessBridge } from "./bridge/in-process.js";
import { childCases, markerOf, snapshotForRetention } from "./retention-child.js";
import { packageOf } from "./player/generated-builds.js";

/*
 * The retention child of Debug's draw code (`player-bridge-draw-code.test.ts`; see `retention-witness.ts`). Each case
 * prepares a package of its own, loads its debug form, whose sidecar carries the case's marker in the source's comments
 * only (no plan or module holds a comment), and shows a draw's code. `open` keeps its connection as it is, the control
 * the witness must find; `teardown` tears it down; `closed` ends it. Every connection is kept until the snapshot.
 */

const kept: PlayerBridge[] = [];
const shown: string[] = [];

/** Both forms of a package whose comments carry `marker`. */
function formsWith(marker: string): Record<"release" | "debug", PackageBuild> {
  const files: ProjectSourceFile[] = [
    {
      path: "main.tease",
      source: [
        `// ${marker}`,
        `let hit = chance(50) // ${marker}`,
        'say "${hit}", instant',
        "exit",
      ].join("\n"),
    },
  ];
  const plan = compileProject(files).plan!;
  const sidecar = createSourceDebugSidecar(files, plan);
  return {
    release: packageOf(plan, generateJavaScript(plan)),
    debug: { ...packageOf(plan, generateJavaScript(plan, { form: "debug" }), "debug"), sidecar },
  };
}

/**
 * The package `formsWith` gives, whose debug form the server hands out once. Its closure is not made in `formsWith`,
 * whose sources it would hold.
 */
function servedOnce(marker: string) {
  const forms = formsWith(marker);
  const { release } = forms;
  let debug: PackageBuild | null = forms.debug;
  return {
    release,
    takeDebug: () => {
      const given = debug!;
      debug = null;
      return given;
    },
  };
}

async function runCase(name: string, marker: string): Promise<void> {
  const served = servedOnce(marker);
  const bridge = await inProcessBridge(undefined, async (_id, form) =>
    form === "debug" ? served.takeDebug() : served.release,
  );
  kept.push(bridge);
  const reply = await bridge.client.request("prepare", { source: { kind: "package", id: "case" } });
  if (reply.result.kind !== "prepared") throw new Error(`${name}: not prepared`);
  const { plan } = reply.result;
  const site = reply.result.metadata.randomSites[0]!;
  await bridge.client.request("loadDebugForm", { plan });
  if ((await bridge.client.request("drawCode", { plan, path: site.path, site })).result !== null)
    shown.push(name);
  if (name === "teardown") await bridge.client.request("teardown", null);
  if (name === "closed") bridge.client.terminate();
}

async function runCases(): Promise<void> {
  for (const { name, seed } of childCases()) await runCase(name, markerOf(seed));
  // The compiler and the sidecar's maker read a source of no marker last, so no cache of theirs holds a case's.
  const files = [{ path: "main.tease", source: "let hit = chance(50)\nexit" }];
  createSourceDebugSidecar(files, compileProject(files).plan!);
}

await runCases();
const snapshot = await snapshotForRetention();
process.stdout.write(JSON.stringify({ report: { shown }, snapshot }));
