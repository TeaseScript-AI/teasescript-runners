import { isRelease } from "../../release.js";

/** Before every version a Tease can have (`isOwnRelease`): what a save counts as that no record names. */
const BEFORE_EVERY_VERSION = "0";

/**
 * What `lastVersion` reads for a session (ADR 0043 decision 3): the version of the host's `record`. Without a record, a
 * player with nothing `saved` is new and has the Tease's `own` version; one with saved values played before it had any.
 */
export function lastVersionAtStart(record: unknown, saved: boolean, own: string | null): string {
  if (record === undefined) return saved ? BEFORE_EVERY_VERSION : (own ?? BEFORE_EVERY_VERSION);
  if (typeof record !== "string" || !isRelease(record))
    throw new TypeError(
      "lastVersion must be a version: whole numbers with a dot between them, such as 2.0.0.",
    );
  return record;
}
