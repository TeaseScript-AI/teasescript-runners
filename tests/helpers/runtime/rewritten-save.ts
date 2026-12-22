import { type SaveCodeIdentity, writeSave } from "../../../src/runtime/snapshot/save-envelope.js";

/**
 * `save` with `edit` applied to its state, written again with `writeSave`, so its checksum is right: for a state play
 * reaches only at a size no test can play (`docs/RESOURCE-LIMITS.md`), such as an identity counter at its end, or only
 * on a page the test's harness does not build (ruling 91977 on #6034), or for a file a player edited and checksummed
 * again whose state its build cannot decode.
 */
export function rewrittenSave(
  save: string,
  edit: (state: Record<string, unknown>) => void,
): string {
  // EVIDENCE: test fixture: a save is the envelope `writeSave` wrote, its state a record.
  const { code, state } = JSON.parse(save) as {
    code: SaveCodeIdentity;
    state: Record<string, unknown>;
  };
  edit(state);
  return writeSave(code, state);
}
