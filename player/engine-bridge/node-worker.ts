import { workerData } from "node:worker_threads";
import { keptBuildIdentityText } from "../persistence/kept-build-identity.js";
import { publishedBuildOf } from "../publication/manifest.js";
import { isBuildIdentity } from "./protocol.js";
import { parentHostPort } from "./node-port.js";
import {
  type DebugFormUnavailable,
  type PackageBuild,
  playerBridgeOps,
  playerOpsContext,
} from "./player-ops.js";
import { startBridgeHost } from "./worker-host.js";

// The engine Worker in a Node worker thread, as tests run it; its build identity, and the development packages'
// generated builds it loads (`PlayerOpsContext.packageBuild`), come from the parent where it constructs the thread. A
// package's entry is its build, or `{ release, debug }` with its debug form or why it has none (#3027).
const unknownBuild = { commit: null, dirty: null, mode: null, appVersion: null };
const packageBuilds: unknown = workerData?.packageBuilds;
// The ops' context and the host share the connection's deliveries (`delivery.ts`).
const context = playerOpsContext({
  packageBuild: async (id, form, named) => {
    const entry: unknown =
      typeof packageBuilds === "object" &&
      packageBuilds !== null &&
      Object.hasOwn(packageBuilds, id)
        ? Object.getOwnPropertyDescriptor(packageBuilds, id)?.value
        : undefined;
    const forms = isRecord(entry) && "release" in entry ? entry : { release: entry };
    const build = form === "debug" ? forms.debug : forms.release;
    if (form === "debug" && isUnavailable(build)) return build;
    if (!isPackageBuild(build))
      throw new Error(`The server has no generated build of package '${id}'.`);
    // As a server whose files are gone once it has another build, told here by the build's code alone.
    if (
      named !== undefined &&
      keptBuildIdentityText(named.code) !== keptBuildIdentityText(build.named.code)
    )
      throw new Error(`The server's generated build of package '${id}' is another one.`);
    return build;
  },
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isUnavailable(value: unknown): value is DebugFormUnavailable {
  return isRecord(value) && value.kind === "unavailable" && typeof value.reason === "string";
}

function isPackageBuild(value: unknown): value is PackageBuild {
  return (
    typeof value === "object" &&
    value !== null &&
    "named" in value &&
    publishedBuildOf(value.named) !== null &&
    "table" in value &&
    typeof value.table === "string" &&
    "module" in value &&
    typeof value.module === "string" &&
    (!("sidecar" in value) || typeof value.sidecar === "string")
  );
}
startBridgeHost(
  parentHostPort(),
  playerBridgeOps(context),
  isBuildIdentity(workerData?.build) ? workerData.build : unknownBuild,
  context.delivery,
);
