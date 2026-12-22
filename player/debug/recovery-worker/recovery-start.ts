import { loadGeneratedBuild } from "../../../playground/package-catalog.js";
import { playerBuildIdentity } from "../../build-identity.js";
import { readCommitted } from "../../persistence/debug-recording/recording-database.js";
import { startRecoveryHost } from "./recovery-host.js";

// The recovery Worker's host in a browser, which `recovery.worker.ts` loads: it reads the lent recording from this
// origin's IndexedDB, and the artifacts the recording names from the server, as the engine Worker's host loads them.

/** The parts of a dedicated Worker's global scope the host uses. */
interface WorkerScope {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  readonly indexedDB: IDBFactory;
}

function isWorkerScope(value: unknown): value is WorkerScope {
  return (
    typeof value === "object" &&
    value !== null &&
    "postMessage" in value &&
    typeof value.postMessage === "function" &&
    "addEventListener" in value &&
    typeof value.addEventListener === "function" &&
    "indexedDB" in value
  );
}

const scope: unknown = globalThis;
if (!isWorkerScope(scope))
  throw new Error("The recovery Worker entry runs only as a dedicated Worker with IndexedDB.");
startRecoveryHost(
  {
    post: (message) => scope.postMessage(message),
    listen: (listener) => scope.addEventListener("message", (event) => listener(event.data)),
  },
  {
    read: (name, through, signal) => readCommitted(scope.indexedDB, name, through, signal),
    build: playerBuildIdentity,
    artifacts: loadGeneratedBuild,
  },
);
