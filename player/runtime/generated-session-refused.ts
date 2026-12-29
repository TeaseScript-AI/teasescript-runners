/**
 * An operation a session of generated code does not admit in the Playroom yet, refused by name before it has any
 * effect: the session stays as it was.
 */
export class GeneratedSessionRefused extends Error {
  override readonly name = "GeneratedSessionRefused";
}
