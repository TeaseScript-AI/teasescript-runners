import { loadGeneratedBuild } from "../../playground/package-catalog.js";
import { playerBuildIdentity } from "../build-identity.js";
import { sweepDebugHistories } from "../debug/debug-history-indexeddb.js";
import { playerBridgeOps, playerOpsContext } from "./player-ops.js";
import { SaveSpacing } from "./save-spacing.js";
import { startBridgeHost } from "./worker-host.js";

// The engine Worker's host in a browser, which `engine.worker.ts` loads. Its static imports are the playback entry's:
// the compiler loads only when a source or a development scenario is prepared, the generator only for a scenario.

/** The parts of a dedicated Worker's global scope the host uses. */
interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
}

function isWorkerScope(value: unknown): value is WorkerScope {
  return (
    typeof value === "object" &&
    value !== null &&
    "postMessage" in value &&
    typeof value.postMessage === "function" &&
    "addEventListener" in value &&
    typeof value.addEventListener === "function"
  );
}

const scope: unknown = globalThis;
if (!isWorkerScope(scope))
  throw new Error("The engine Worker entry runs only as a dedicated Worker.");
// The ops' context and the host share the connection's deliveries (`delivery.ts`). A development package's generated
// build is loaded only from the development server's endpoint for that package on this page's origin
// (`loadGeneratedBuild`): a host that serves none refuses the play. No message gives this host a build.
const context = playerOpsContext({ packageBuild: loadGeneratedBuild });
startBridgeHost(
  {
    post: (message) => scope.postMessage(message),
    listen: (listener) => scope.addEventListener("message", (event) => listener(event.data)),
  },
  playerBridgeOps(context),
  playerBuildIdentity,
  context.delivery,
  // The sessions' saves for Debug's recording (#3040, pull request 3).
  new SaveSpacing(),
  // The debug form loads each recorded reply names (#3040 design round 10).
  context.loads,
);
// The rewind history databases pages left behind go now (`debug-history-indexeddb.ts`).
void sweepDebugHistories();
