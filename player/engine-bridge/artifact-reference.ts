import { textSha256 } from "../../src/text-hash.js";

/** Where a held plan's build came from: a development package by its ID, or a development scenario by its name. */
export type ArtifactOrigin =
  | { readonly kind: "package"; readonly id: string }
  | { readonly kind: "scenario"; readonly name: string };

/** The texts one load of a generated build gave its trusted loader, in their frame's order (`artifactDigest`). */
type ArtifactTexts = readonly [
  form: "release" | "debug",
  plan: string,
  table: string,
  module: string,
  sidecar: string | null,
];

/**
 * The content reference of one load of a generated build (#3040 design round 10): SHA-256 of its form, its plan's text,
 * its table's text, its module's text and its debug sidecar's text or none, as one JSON array, so that loads of other
 * bytes never share it.
 */
export function artifactDigest(...texts: ArtifactTexts): string {
  return textSha256(JSON.stringify(["teasescript-artifact", 1, ...texts]));
}

/**
 * One load of a generated build at the trusted loader, as Debug's recording names it (`artifactDigest`): hashed the
 * first time it is read, at a save or a recorded load rather than on the load's own path, then without its texts.
 */
export class ArtifactReference {
  readonly form: "release" | "debug";
  /** Whether a debug sidecar came with the load. */
  readonly sidecar: boolean;
  #texts: ArtifactTexts | null;
  #digest: string | null = null;

  constructor(
    readonly origin: ArtifactOrigin,
    ...texts: ArtifactTexts
  ) {
    this.form = texts[0];
    this.sidecar = texts[4] !== null;
    this.#texts = texts;
  }

  get digest(): string {
    if (this.#digest === null) {
      this.#digest = artifactDigest(...this.#texts!);
      this.#texts = null;
    }
    return this.#digest;
  }
}
