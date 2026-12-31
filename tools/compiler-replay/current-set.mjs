// The package folders a replay is given (`--packages`), and whether the current set of the converted Teases is among them
// (#9671). A set from before a change of the language holds packages that compile on neither tree, so a replay of it
// passes while it sees less.
//
// The current set is the one the catalog serves, which its file `converted-set` names in one line; a take-in changes that
// file, and `sx-ask --teases` asks the same one (`SX_ASK_SET` names another). `~/work/importer-corpus/README.md` names
// the set in prose, by hand, and is not read.
//
// `--packages current` takes that set. Another folder is taken as it is given, and the line says so: a run on an older
// base can want an older set, and a set made for a change of the language can wait to be served, so neither is refused.
// A folder goes on, to the queue and into a record, as its real path: the queue takes no link as data.
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { packagesOf } from "../../tests/families/packages.mjs";
import { usage } from "./common.mjs";

const SERVED = "/opt/apps/sexscript-catalog/data/converted-set";

/** `{ folder, file }`, the current set's folder and the file that names it, or `{ why }` it is not known. */
export function currentSet(env) {
  const file = env.SX_ASK_SET || SERVED;
  try {
    const named = readFileSync(file, "utf8").trim();
    return statSync(named, { throwIfNoEntry: false })?.isDirectory()
      ? { folder: realpathSync(named), file }
      : { why: `${file} names ${named === "" ? "nothing" : `${named}, which is no folder`}` };
  } catch (error) {
    return { why: error.message };
  }
}

/** The folders `given` to `step` as `--packages`, each real path; one that holds no package is a usage error. */
export function packageFolders(step, given = [], env = process.env) {
  return given.map((name) => {
    const { folder: current, why: unknown } = currentSet(env);
    const refused = (why) => usage(step, `--packages ${name}: ${why}`);
    if (name === "current" && current === undefined)
      throw refused(`the current set is not known: ${unknown}`);
    let folder = current;
    let holds;
    try {
      if (name !== "current") folder = realpathSync(name);
      holds = packagesOf([folder]).length;
    } catch (error) {
      throw refused(error.code === "ENOENT" ? "no such folder" : error.message);
    }
    if (holds === 0) throw refused("no package in it");
    return folder;
  });
}

/** Whether two folders are one, by a mount too. */
function same(a, b) {
  const [one, other] = [a, b].map((folder) => statSync(folder));
  return one.dev === other.dev && one.ino === other.ino;
}

/** The line that names the package `folders`, with `counted` behind them, and says whether the current set is among them. */
export function packagesLine(folders, env = process.env, counted = "") {
  if (folders.length === 0) return "packages: none, so no converted Tease is compiled";
  const { folder, file, why } = currentSet(env);
  const is =
    folder === undefined
      ? `whether that is the current set of the converted Teases is not known: ${why}`
      : folders.some((each) => same(each, folder))
        ? `${path.basename(folder)} is the current set of the converted Teases`
        : `NOT THE CURRENT SET of the converted Teases, which is ${folder} (${file}): --packages current takes it`;
  return `packages: ${folders.join(", ")}${counted}; ${is}`;
}

/**
 * What a submission's record of its package `folders`, the line it `said` of them, and the folder of the `current` set
 * then or null, says at a reading. The line stands as it was, dated, since a name can hold another folder by now; where
 * the current set is another one today, or not known, that follows.
 */
export function packagesSaid({ folders, said, current }, env) {
  if (folders.length === 0) return said;
  const { folder, why } = currentSet(env);
  const now =
    folder === undefined
      ? `; the current set is not known now: ${why}`
      : folder === current
        ? ""
        : `; the current set is ${folder} now`;
  return `${said.replace("packages:", "packages at the submission:")}${now}`;
}
