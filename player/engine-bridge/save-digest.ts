import { textSha256 } from "../../src/text-hash.js";

/**
 * The digest of a save's bytes and bindings (design report, #3040 comment 64190): the SHA-256 of the JSON of its
 * cursor, the request `id` its reply settled and its `session`, then its revision, the events it goes with, its context
 * and its text, in that order. The Worker sends it; the page records it in the save's descriptor, at that reply's
 * receipt and its accounted prefix, apart from the payload, which a reader checks against it.
 */
export function saveDigest(save: {
  readonly id: number;
  readonly session: string;
  readonly revision: number;
  readonly delivered: number;
  readonly context: unknown;
  readonly save: string;
}): string {
  const { id, session, revision, delivered, context } = save;
  return textSha256(JSON.stringify({ id, session, revision, delivered, context, save: save.save }));
}
