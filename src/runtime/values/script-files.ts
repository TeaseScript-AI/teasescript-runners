import type { FileFacts } from "../../plan/program-facts.js";
import type { SerializableScriptReference } from "../../values/value-shapes.js";

// How a release finds the file of a script reference (ADR 0040): by its lasting ID and, where a reference has none, by
// its path. A reference gets its file's ID where it is made or comes into a session, so that inside one every reference
// to a file with an ID has it: `==`, a set and a transfer go by the ID alone.

export interface ScriptFiles {
  /**
   * `reference` as this release has it: with the present path of the file that has its ID or, where it has none, with
   * the ID of the file at its path. One whose file the release lacks is given back as it is.
   */
  known(reference: SerializableScriptReference): SerializableScriptReference;
  /**
   * The index of the file of `reference`, or `undefined`. One whose ID no file has is not looked for by its path, where
   * another file may stand by now.
   */
  indexOf(reference: SerializableScriptReference): number | undefined;
}

type File = Pick<FileFacts, "path" | "lastingId">;

const found = new WeakMap<readonly File[], ScriptFiles>();

/** The files of a loaded build, by what a script reference names: looked up in maps that are made once for a build. */
export function scriptFiles(files: readonly File[]): ScriptFiles {
  const before = found.get(files);
  if (before !== undefined) return before;
  const byPath = new Map<string, number>();
  const byId = new Map<string, number>();
  for (const [index, { path, lastingId }] of files.entries()) {
    byPath.set(path, index);
    if (lastingId !== undefined) byId.set(lastingId, index);
  }
  const indexOf = ({ path, lastingId }: SerializableScriptReference) =>
    lastingId === undefined ? byPath.get(path) : byId.get(lastingId);
  const made: ScriptFiles = {
    indexOf,
    known: (reference) => {
      const index = indexOf(reference);
      if (index === undefined) return reference;
      const { path, lastingId } = files[index]!;
      return lastingId === undefined ? reference : { kind: "script", path, lastingId };
    },
  };
  found.set(files, made);
  return made;
}
