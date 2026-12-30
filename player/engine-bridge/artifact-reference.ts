import { textSha256 } from "../../src/text-hash.js";
import type { PublishedBuild } from "../publication/manifest.js";
import type { PackageBuild } from "./player-ops.js";

/** Where a held plan's build came from: a development package by its ID, or a development scenario by its name. */
export type ArtifactOrigin =
  | { readonly kind: "package"; readonly id: string }
  | { readonly kind: "scenario"; readonly name: string };

/**
 * The content reference of a generated build (#3040 design round 10): SHA-256 of its form, its code, its needs and the
 * hash of each of its files, as one JSON array, so that other builds never share it.
 */
export function artifactDigest(
  form: "release" | "debug",
  { code, needs, table, module, source }: PublishedBuild,
): string {
  const { plan, planVersion, generator, runtimeAbi } = code;
  return textSha256(
    JSON.stringify([
      "teasescript-artifact",
      3,
      form,
      [plan, planVersion, generator, runtimeAbi],
      needs,
      [table.sha256, module.sha256, source.sha256],
    ]),
  );
}

/** One load of a generated build at the trusted loader, as Debug's recording names it (`artifactDigest`). */
export interface ArtifactReference {
  readonly origin: ArtifactOrigin;
  readonly form: "release" | "debug";
  readonly digest: string;
  /** Whether a debug sidecar came with the load. */
  readonly sidecar: boolean;
}

export const artifactReference = (
  origin: ArtifactOrigin,
  form: "release" | "debug",
  { named, sidecar }: PackageBuild,
): ArtifactReference => ({
  origin,
  form,
  digest: artifactDigest(form, named),
  sidecar: sidecar !== undefined,
});
