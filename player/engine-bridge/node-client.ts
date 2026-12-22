import { Worker } from "node:worker_threads";
import type { ClientPort } from "./client.js";
import type { DebugFormUnavailable, PackageBuild } from "./player-ops.js";
import type { BuildIdentity } from "./protocol.js";

/**
 * A client port to a bridge host started in a Node worker thread from `entry`, as tests run the engine Worker; its
 * host loads the generated builds `packageBuilds` gives by package id, as a browser's loads them from its server: a
 * build, or `{ release, debug }` with the debug form or why there is none (#3027).
 */
export function nodeWorkerPort(
  entry: URL,
  build: BuildIdentity,
  packageBuilds: Readonly<
    Record<
      string,
      | PackageBuild
      | { readonly release: PackageBuild; readonly debug: PackageBuild | DebugFormUnavailable }
    >
  > = {},
): ClientPort {
  const worker = new Worker(entry, { workerData: { build, packageBuilds } });
  return {
    post: (message) => worker.postMessage(message),
    listen: (listener) => worker.on("message", listener),
    onFailure: (listener) => {
      worker.on("error", listener);
      worker.on("messageerror", listener);
      worker.on("exit", (code) => listener(new Error(`The worker exited with code ${code}.`)));
    },
    terminate: () => void worker.terminate(),
  };
}
