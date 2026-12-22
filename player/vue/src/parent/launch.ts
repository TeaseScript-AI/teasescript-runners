import type { Room, Scope } from "../../../persistence/player-data/database.js";

/** What the parent page frames, and for whom: from its host's configuration, the package from the address alone. */
export interface ParentLaunch {
  readonly packageId: string;
  /** The Playroom's scope; the Debug room's is the same with its room. */
  readonly scope: Scope;
  readonly frameOrigin: string;
  /** Whether the host offers Debug, and with it the Debug room (DEBUGGER.md "Debug room"). */
  readonly debug: boolean;
  /** The address of `room`'s frame. */
  frameUrl(room: Room): string;
  /** The frame's permissions: the devices the host grants, and none else. */
  readonly allow: string;
}

/** Permissions every hosted Playroom gets: its screen wake lock, fullscreen and its own media's autoplay. */
const ALWAYS = ["screen-wake-lock", "fullscreen", "autoplay"];
/** The devices a host may grant, each a Permissions Policy feature. */
const DEVICES = new Set(["camera", "microphone"]);

/**
 * The launch of the package `query` names, from the host's `/launch.json` on this page's origin: the Playroom's
 * origin, the player, the devices granted, and whether it offers Debug (absent: no). A URL asks for a package; the
 * profile, the origin and the grants are the host's. Rejects when the address names no package or the host's answer is
 * malformed.
 */
export async function parentLaunch(query: URLSearchParams): Promise<ParentLaunch> {
  const packageId = query.get("package");
  if (packageId === null || packageId === "") throw new Error("The address names no package.");
  const response = await fetch("/launch.json", { cache: "no-store", redirect: "error" });
  if (!response.ok)
    throw new Error(`The host's launch request failed with HTTP ${response.status}.`);
  const value: unknown = await response.json();
  const fields = new Map(typeof value === "object" && value !== null ? Object.entries(value) : []);
  const field = (name: string) => fields.get(name);
  const frameOrigin = field("frameOrigin");
  const player = field("player");
  const devices = field("devices");
  const debug = fields.has("debug") ? field("debug") : false;
  if (
    typeof frameOrigin !== "string" ||
    new URL(frameOrigin).origin !== frameOrigin ||
    frameOrigin === window.location.origin ||
    typeof player !== "string" ||
    player === "" ||
    !Array.isArray(devices) ||
    !devices.every((device) => typeof device === "string" && DEVICES.has(device)) ||
    typeof debug !== "boolean"
  )
    throw new Error("The host's launch is malformed.");
  const page = `${frameOrigin}/player/?package=${encodeURIComponent(packageId)}`;
  return {
    packageId,
    scope: { player, tease: `development-package:${packageId}`, room: "normal" },
    frameOrigin,
    debug,
    frameUrl: (room) => (room === "normal" ? page : `${page}&room=debug`),
    allow: [...ALWAYS, ...devices].join("; "),
  };
}
