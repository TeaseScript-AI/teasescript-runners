import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { isPackageId, PackageRoot } from "./package-folder.js";
import { PublicationStore, type RunningBuild } from "./publication-store.js";
import { catalogKey, PublishedTeases } from "./published-script.js";

/**
 * Publishes the packages `ids` of `root`, or all, into `folder`, in both forms, for the servers of this build that are
 * given it (#9544). One that fails is named on standard error, and the exit status is then 1; without a name for the
 * build, or once that is lost, no more is published. Several processes may fill one folder at once.
 */
export async function preparePublications(
  root: string,
  folder: string,
  ids: readonly string[],
  build: RunningBuild,
): Promise<void> {
  const refuses = (from: string) => {
    const named = build();
    if ("name" in named) return false;
    process.stderr.write(`Nothing is prepared${from}: ${named.reason}.\n`);
    process.exitCode = 1;
    return true;
  };
  if (refuses("")) return;
  const store = new PublicationStore(resolve(folder), build);
  const packages = new PackageRoot(resolve(root));
  const teases = new PublishedTeases(1);
  let prepared = 0;
  for (const id of ids.length > 0 ? ids : (await readdir(root)).filter(isPackageId)) {
    if (refuses(` from '${id}' on`)) break;
    try {
      const found = await packages.package(id);
      if (found === null) {
        if (ids.length > 0) throw new Error("the package root has no such package.");
        continue;
      }
      const catalog = await found.scan();
      const key = catalogKey(catalog);
      const publication = teases.of(id, catalog);
      for (const form of ["release", "debug"] as const)
        await store.write(id, key, form, await publication(form));
      prepared += 1;
    } catch (error) {
      process.stderr.write(`Package '${id}' is not prepared: ${error}\n`);
      process.exitCode = 1;
    }
  }
  process.stdout.write(`Prepared ${prepared} package(s) in ${resolve(folder)}\n`);
}
