/**
 * What the Playroom needs to know of a Tease before it plays and no play reads, worked out from its plan where its build
 * is made (`playNeeds`): by a package's server, and by the Worker for a development scenario.
 */
export interface PlayNeeds {
  /** The Stage images the script names before it runs, for the Playroom to load ahead. */
  readonly stageImages: readonly string[];
  /** Whether the script locks or opens anything, and whether it encrypts. */
  readonly locks: boolean;
  readonly encrypts: boolean;
  /** Whether the plan contains a photo-capture or camera-view instruction, taken or not. */
  readonly camera: boolean;
}

/** `value`, a server's or a message's, as the needs it holds; `null` where it has another shape. */
export function playNeedsOf(value: unknown): PlayNeeds | null {
  if (typeof value !== "object" || value === null) return null;
  const { stageImages, locks, encrypts, camera }: { readonly [Key in keyof PlayNeeds]?: unknown } =
    value;
  return Array.isArray(stageImages) &&
    stageImages.every((path) => typeof path === "string") &&
    typeof locks === "boolean" &&
    typeof encrypts === "boolean" &&
    typeof camera === "boolean"
    ? { stageImages, locks, encrypts, camera }
    : null;
}
