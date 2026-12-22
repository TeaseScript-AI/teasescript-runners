import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import type { ProjectSourceFile } from "../src/compiler.js";
import type { ProjectImageFile } from "../src/image-catalog.js";
import { packageAssetPathProblem, type UnreadablePackageFile } from "../src/project-paths.js";
import {
  readImageXmpKeywords,
  readXmpPacketKeywords,
  type XmpKeywordsResult,
} from "../src/xmp-keywords.js";
import type { PackageCatalog } from "./package-catalog.js";

/**
 * The images a development package holds, by lowercase extension, with the type each is served with: every image type
 * that a current browser shows, also one that not every browser does, such as HEIC (Safari 17's release notes) and
 * TIFF (MDN's guide to image types).
 */
export const PACKAGE_IMAGE_TYPES: ReadonlyMap<string, string> = new Map([
  [".apng", "image/apng"],
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".gif", "image/gif"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
  [".ico", "image/x-icon"],
  [".jfif", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".jxl", "image/jxl"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".tif", "image/tiff"],
  [".tiff", "image/tiff"],
  [".webp", "image/webp"],
]);

/**
 * The audio and video files a development package holds, by lowercase extension, with the type each is served with.
 */
export const PACKAGE_MEDIA_TYPES: ReadonlyMap<string, string> = new Map([
  [".mp3", "audio/mpeg"],
  [".mp4", "video/mp4"],
  [".ogg", "audio/ogg"],
  [".wav", "audio/wav"],
  [".webm", "video/webm"],
]);

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/** An SVG image's tags come from its sidecar only. */
const SIDECAR_ONLY: XmpKeywordsResult = { kind: "none" };

/**
 * The temporary development package folder of #572: the package root on the server (ADR 0022), whose `.tease` files a
 * session runs and whose images it may show and pick by tag, until Laravel stores uploaded packages, images, and their
 * tags. Each scan reads the folder again; the keywords of a file whose identity, size, and change time are unchanged
 * are reused.
 */
export class PackageFolder {
  readonly #cache = new Map<
    string,
    { readonly version: string; readonly result: XmpKeywordsResult }
  >();

  public constructor(readonly root: string) {}

  /**
   * An image has the keywords of its sidecar named after the whole file (`room.jpg.xmp`) when it has one, and otherwise
   * of its embedded XMP, or none with a `tagsProblem` when they cannot be read. What cannot be read is listed in
   * `unreadable` instead, each with a reason that names it and says what to do.
   */
  public async scan(): Promise<PackageCatalog> {
    const unreadable: UnreadablePackageFile[] = [];
    const files = await listFiles(this.root, unreadable);
    const present = new Set(files);
    for (const path of this.#cache.keys()) if (!present.has(path)) this.#cache.delete(path);
    const images: ProjectImageFile[] = [];
    const media: string[] = [];
    const sources: ProjectSourceFile[] = [];
    for (const path of files) {
      const extension = extname(path).toLowerCase();
      if (extension === ".tease") {
        // A path that is not a package path stays listed: compiling the project reports it.
        try {
          sources.push({ path, source: UTF8.decode(await readFile(join(this.root, path))) });
        } catch (error) {
          unreadable.push({
            path,
            reason:
              error instanceof TypeError
                ? `The text of '${path}' uses a character encoding the Playroom cannot read. Save the file as UTF-8 in your text editor.`
                : cannotOpen(path, error),
          });
        }
        continue;
      }
      const isMedia = PACKAGE_MEDIA_TYPES.has(extension);
      if (!isMedia && !PACKAGE_IMAGE_TYPES.has(extension)) continue;
      const problem = packageAssetPathProblem(path);
      if (problem !== null) {
        unreadable.push({
          path,
          reason: `The name of '${path}' cannot be used in a package: ${problem}. Rename the file.`,
        });
        continue;
      }
      if (isMedia) {
        media.push(path);
        continue;
      }
      const sidecar = `${path}.xmp`;
      const tagsFile = present.has(sidecar) ? sidecar : path;
      let result: XmpKeywordsResult;
      try {
        result =
          tagsFile === sidecar
            ? await this.#read(sidecar, readXmpPacketKeywords)
            : extension === ".svg"
              ? SIDECAR_ONLY
              : await this.#read(path, readImageXmpKeywords);
      } catch (error) {
        // An image whose sidecar cannot be opened still loads, without tags.
        if (tagsFile === sidecar)
          images.push({ path, keywords: [], tagsProblem: cannotOpen(sidecar, error) });
        else unreadable.push({ path, reason: cannotOpen(path, error) });
        continue;
      }
      if (result.kind === "keywords" || result.kind === "none") {
        images.push({ path, keywords: result.kind === "keywords" ? result.keywords : [] });
        continue;
      }
      // A malformed file says what is wrong only; saving it again from a photo tool repairs it.
      const repair =
        result.kind === "unsupported"
          ? ""
          : tagsFile === sidecar
            ? ` Save '${sidecar}' again with your photo tool.`
            : ` Save the tags of '${path}' again with your photo tool.`;
      images.push({ path, keywords: [], tagsProblem: `${result.reason}${repair}` });
    }
    return { images, media, sources, unreadable };
  }

  async #read(
    path: string,
    reader: (bytes: Uint8Array) => XmpKeywordsResult,
  ): Promise<XmpKeywordsResult> {
    const file = join(this.root, path);
    const information = await stat(file);
    // An editor may keep the modification time and size; the change time and inode still change. The mode is part of
    // the key too: a permission change can fall in the same change-time tick as the last write, and the file must then
    // be read again, so that a file the server may no longer read is reported instead of served from the cache.
    const version = `${information.ino}:${information.size}:${information.mtimeMs}:${information.ctimeMs}:${information.mode}`;
    const cached = this.#cache.get(path);
    if (cached?.version === version) return cached.result;
    const result = reader(await readFile(file));
    this.#cache.set(path, { version, result });
    return result;
  }
}

/** Each package has its own `PackageFolder`, so its keyword cache follows its own scans. */
export class PackageRoot {
  readonly #packages = new Map<string, PackageFolder>();

  public constructor(readonly root: string) {}

  public async package(id: string): Promise<PackageFolder | null> {
    if (!isPackageId(id)) return null;
    const path = join(this.root, id);
    // lstat does not follow a link, so a link is no folder here.
    const information = await lstat(path).catch(() => null);
    if (information?.isDirectory() !== true) {
      this.#packages.delete(id);
      return null;
    }
    let folder = this.#packages.get(id);
    if (folder === undefined) {
      folder = new PackageFolder(path);
      this.#packages.set(id, folder);
    }
    return folder;
  }
}

/** Whether `id` can name a package of a root: one folder name that is not hidden. */
export function isPackageId(id: string): boolean {
  return id !== "" && !id.startsWith(".") && !/[/\\\0]/u.test(id);
}

/**
 * The regular files below `root`, by `/`-separated relative path, in UTF-16 order; hidden entries and links are left
 * out. A folder that cannot be read is reported in `unreadable`; `.` stands for the root.
 */
async function listFiles(root: string, unreadable: UnreadablePackageFile[]): Promise<string[]> {
  const files: string[] = [];
  const folders = [""];
  while (folders.length > 0) {
    const folder = folders.pop()!;
    let entries;
    try {
      entries = await readdir(join(root, folder), { withFileTypes: true });
    } catch (error) {
      unreadable.push(
        folder === ""
          ? {
              path: ".",
              folder: true,
              reason: `The package folder cannot be opened${errorCode(error)}. Check that the package folder exists and that its permissions allow reading the folder.`,
            }
          : {
              path: folder,
              folder: true,
              reason: `The folder '${folder}' cannot be opened${errorCode(error)}. Check that the permissions of '${folder}' allow reading the folder.`,
            },
      );
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) folders.push(path);
      else if (entry.isFile()) files.push(path);
    }
  }
  return files.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function cannotOpen(path: string, error: unknown): string {
  return `'${path}' cannot be opened${errorCode(error)}. Check that the permissions of '${path}' allow reading the file.`;
}

function errorCode(error: unknown): string {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? ` (${error.code})`
    : "";
}
