import { textSha256 } from "../../src/text-hash.js";
import type { PackageBuild } from "./player-ops.js";

/** Where a held plan's build came from: a development package by its ID, or a development scenario by its name. */
export type ArtifactOrigin =
  | { readonly kind: "package"; readonly id: string }
  | { readonly kind: "scenario"; readonly name: string };

/**
 * The content reference of one load of a generated build (#3040 design round 10): SHA-256 of its form and all that the
 * trusted loader gave, as one JSON array, so that loads of other builds never share it.
 */
export function artifactDigest(form: "release" | "debug", source: PackageBuild): string {
  const { needs, table, module, sidecar = null } = source;
  return textSha256(
    JSON.stringify(["teasescript-artifact", 2, form, needs, table, module, sidecar]),
  );
}

/**
 * One load of a generated build at the trusted loader, as Debug's recording names it (`artifactDigest`): hashed the
 * first time it is read, at a save or a recorded load rather than on the load's own path, then without its source.
 */
export class ArtifactReference {
  /** Whether a debug sidecar came with the load. */
  readonly sidecar: boolean;
  #source: PackageBuild | null;
  #digest: string | null = null;

  constructor(
    readonly origin: ArtifactOrigin,
    readonly form: "release" | "debug",
    source: PackageBuild,
  ) {
    this.sidecar = source.sidecar !== undefined;
    this.#source = source;
  }

  get digest(): string {
    if (this.#digest === null) {
      this.#digest = artifactDigest(this.form, this.#source!);
      this.#source = null;
    }
    return this.#digest;
  }
}
