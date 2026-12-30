import { randomBytes, randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MANIFEST_NAME } from "../player/publication/file-names.js";
import { isReleaseName } from "./package-catalog.js";
import { isPackageId, PackageRoot } from "./package-folder.js";
import { PublishedTeases } from "./published-script.js";

/*
 * A package's releases (#6334): `.releases/<id>/<name>/`, each made once and never changed: its two manifests, the files
 * they name, and a copy of each image, sound and video under `files/`; and `.releases/<id>/latest`, the name of its
 * newest release (`latest.json`), its UTC second and 32 random bits (`isReleaseName`). The package's own folder stays
 * what its addresses without a release serve.
 */

/** The folder of a package root that holds its packages' releases; hidden, so no scan or package id reaches it. */
const RELEASES = ".releases";

/**
 * The compressed answer a release stored in `folder` for `route`, a manifest or a file that one names; `null` for no
 * such. A release from before the manifest gives the `published.json` it stored, whose version its reader refuses.
 */
export async function releaseAnswer(folder: string, route: string): Promise<Buffer | null> {
  if (route.includes("/")) return null;
  const stored = (name: string) =>
    readFile(join(folder, `${name}.gz`)).catch((error: unknown) => {
      if (isRecordWithCode(error) && (error.code === "ENOENT" || error.code === "ENOTDIR"))
        return null;
      throw error;
    });
  return (
    (await stored(route)) ?? (route === MANIFEST_NAME.release ? stored("published.json") : null)
  );
}

const isRecordWithCode = (error: unknown): error is { readonly code: unknown } =>
  typeof error === "object" && error !== null && "code" in error;

/** The folder of release `name` of package `id` under the package root `root`; `null` for a name or id that is none. */
export function releaseFolder(root: string, id: string, name: string): string | null {
  return isPackageId(id) && isReleaseName(name) ? join(root, RELEASES, id, name) : null;
}

/** The name of package `id`'s latest release under `root`; `null` where it has none, or the host removed it. */
export async function latestRelease(root: string, id: string): Promise<string | null> {
  if (!isPackageId(id)) return null;
  const pointer = join(root, RELEASES, id, "latest");
  if ((await lstat(pointer).catch(() => null))?.isFile() !== true) return null;
  const name = await readFile(pointer, "utf8");
  const folder = releaseFolder(root, id, name);
  if (folder === null) return null;
  return (await lstat(folder).catch(() => null))?.isDirectory() === true ? name : null;
}

/**
 * Publishes package `id`'s folder under `root` as a new release, makes it the latest and gives its name: written in a
 * hidden folder, then renamed into place, so that a release is whole or absent. Refuses a package that has no generated
 * build, such as one that does not compile: a release a session starts on must play. A package changed while it is
 * published is not captured as a snapshot.
 */
export async function publishRelease(root: string, id: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[-:]/gu, "").replace("T", "-").slice(0, 15);
  const name = `${stamp}-${randomBytes(4).toString("hex")}`;
  const target = releaseFolder(root, id, name);
  if (target === null) throw new RangeError(`'${id}' is no package's folder name.`);
  const folder = await new PackageRoot(root).package(id);
  if (folder === null) throw new Error(`The package root has no package '${id}'.`);
  const catalog = await folder.scan();
  const teases = new PublishedTeases(1);
  const release = await teases.publication(id, catalog, "release");
  if ("reason" in release.build)
    throw new Error(`Package '${id}' has no generated build: ${release.build.reason}`);
  const debug = await teases.publication(id, catalog, "debug");
  const staging = join(root, RELEASES, id, `.${name}-${randomUUID()}`);
  try {
    await mkdir(join(staging, "files"), { recursive: true });
    for (const [name, body] of [...release.files, ...debug.files])
      await writeFile(join(staging, `${name}.gz`), body);
    for (const path of [...catalog.images.map((image) => image.path), ...catalog.media]) {
      const copy = join(staging, "files", path);
      await mkdir(dirname(copy), { recursive: true });
      await copyFile(join(folder.root, path), copy);
    }
    await rename(staging, target);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  const pointer = join(root, RELEASES, id, "latest");
  const written = `${pointer}.${randomUUID()}`;
  try {
    await writeFile(written, name);
    await rename(written, pointer);
  } catch (error) {
    await rm(written, { force: true });
    throw error;
  }
  return name;
}

const invokedPath = process.argv[1];
if (invokedPath !== undefined && import.meta.url === pathToFileURL(resolve(invokedPath)).href) {
  const [root, id] = process.argv.slice(2);
  if (root === undefined || id === undefined) {
    process.stderr.write("usage: node dist/playground/package-releases.js PACKAGES_ROOT ID\n");
    process.exitCode = 2;
  } else {
    const name = await publishRelease(resolve(root), id);
    process.stdout.write(`Published '${id}' as release '${name}', now its latest.\n`);
  }
}
