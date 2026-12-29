import { connectParentPort } from "../../persistence/player-data/frame-port.js";
import {
  hostedStores,
  type HostedStores,
  type OwedRecordings,
} from "../../persistence/player-data/frame-stores.js";

/**
 * The origin of the parent page this Playroom's own server names for it (`/player/hosting.json`), or `null` where the
 * server names none: then a framed Playroom keeps its data itself, as a direct one does. The origin comes from the
 * server, never from the address, so that only that parent's page can hold this frame's data.
 */
async function hostingParent(): Promise<string | null> {
  const response = await fetch("/player/hosting.json", { cache: "no-store", redirect: "error" });
  if (response.status === 404) return null;
  if (!response.ok)
    throw new Error(`The Playroom's hosting request failed with HTTP ${response.status}.`);
  const value: unknown = await response.json();
  const origin =
    typeof value === "object" && value !== null && "parentOrigin" in value
      ? value.parentOrigin
      : null;
  if (typeof origin !== "string" || new URL(origin).origin !== origin)
    throw new Error("The Playroom's hosting answer is malformed.");
  return origin;
}

/**
 * The stores of `scope` in the parent's database when this Playroom is framed by its host's parent page; `null` when it
 * is not; the error when the parent could not be reached, which the Playroom shows instead of falling back to storage
 * of its own (docs/DATA-AND-API.md "The parent's port").
 */
export async function parentStores(
  scope: string,
  recordings: OwedRecordings,
): Promise<HostedStores | Error | null> {
  if (window.parent === window) return null;
  try {
    const parent = await hostingParent();
    if (parent === null) return null;
    return hostedStores(await connectParentPort(parent, scope), scope, recordings);
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}
