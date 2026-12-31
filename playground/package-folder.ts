import { lstat, open, readdir, readFile, stat } from "node:fs/promises";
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

/** How many files a scan reads at a time: each one under way holds its bytes and a file handle. */
const READ_TOGETHER = 16;

/** How much of an image is read first: in most photos the image data begins before it ends. */
const IMAGE_START_BYTES = 4 * 1024;

/** How long after its last change a malformed file may still be on its way: copied, or saved in place. */
const SAVING_MS = 2_000;

/** What a scan found in one file: what the catalog lists of it, or why it cannot be read. */
type Found =
  | { readonly source: ProjectSourceFile }
  | { readonly image: ProjectImageFile }
  | { readonly media: string }
  | { readonly unreadable: UnreadablePackageFile };

/** An SVG image's tags come from its sidecar only. */
const SIDECAR_ONLY: XmpKeywordsResult = { kind: "none" };

/** What a file's tags are, or that it is malformed and changed too short ago to call it damaged. */
type TagsRead = XmpKeywordsResult | { readonly kind: "changing" };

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
    // The files are read together, and listed in their own order.
    const found: (Found | null)[] = Array.from(files, () => null);
    const waiting = files.entries();
    const readOn = async () => {
      for (const [index, path] of waiting) found[index] = await this.#file(path, present);
    };
    await Promise.all(Array.from({ length: READ_TOGETHER }, readOn));
    for (const each of found) {
      if (each === null) continue;
      if ("source" in each) sources.push(each.source);
      else if ("image" in each) images.push(each.image);
      else if ("media" in each) media.push(each.media);
      else unreadable.push(each.unreadable);
    }
    return { images, media, sources, unreadable };
  }

  /** The file at `path`, `null` for one no package holds; `present` are the folder's files, a sidecar among them. */
  async #file(path: string, present: ReadonlySet<string>): Promise<Found | null> {
    const extension = extname(path).toLowerCase();
    if (extension === ".tease") {
      // A path that is not a package path stays listed: compiling the project reports it.
      try {
        return { source: { path, source: UTF8.decode(await readFile(join(this.root, path))) } };
      } catch (error) {
        return {
          unreadable: {
            path,
            reason:
              error instanceof TypeError
                ? `The text of '${path}' uses a character encoding the Playroom cannot read. Save the file as UTF-8 in your text editor.`
                : cannotOpen(path, error),
          },
        };
      }
    }
    const isMedia = PACKAGE_MEDIA_TYPES.has(extension);
    if (!isMedia && !PACKAGE_IMAGE_TYPES.has(extension)) return null;
    const problem = packageAssetPathProblem(path);
    if (problem !== null)
      return {
        unreadable: {
          path,
          reason: `The name of '${path}' cannot be used in a package: ${problem}. Rename the file.`,
        },
      };
    if (isMedia) return { media: path };
    const sidecar = `${path}.xmp`;
    const tagsFile = present.has(sidecar) ? sidecar : path;
    let result: TagsRead;
    try {
      result =
        tagsFile === sidecar
          ? await this.#read(sidecar, async (file) => readXmpPacketKeywords(await readFile(file)))
          : extension === ".svg"
            ? SIDECAR_ONLY
            : await this.#read(path, imageKeywords);
    } catch (error) {
      // An image whose sidecar cannot be opened still loads, without tags.
      return tagsFile === sidecar
        ? { image: { path, keywords: [], tagsProblem: cannotOpen(sidecar, error) } }
        : { unreadable: { path, reason: cannotOpen(path, error) } };
    }
    if (result.kind === "keywords" || result.kind === "none")
      return { image: { path, keywords: result.kind === "keywords" ? result.keywords : [] } };
    const tagsProblem =
      result.kind === "changing"
        ? `'${tagsFile}' changed a moment ago and may not be complete yet. When it is, open the package in a new tab to keep your edits here.`
        : result.kind === "unsupported"
          ? result.reason
          : tagsFile === sidecar
            ? `${result.reason} Save '${sidecar}' again with your photo tool.`
            : `${result.reason} Save the tags of '${path}' again with your photo tool.`;
    return { image: { path, keywords: [], tagsProblem } };
  }

  async #read(
    path: string,
    reader: (file: string, size: number) => Promise<XmpKeywordsResult>,
  ): Promise<TagsRead> {
    const file = join(this.root, path);
    const information = await stat(file);
    // An editor may keep the modification time and size; the change time and inode still change. The mode is part of
    // the key too: a permission change can fall in the same change-time tick as the last write, and the file must then
    // be read again, so that a file the server may no longer read is reported instead of served from the cache.
    const version = `${information.ino}:${information.size}:${information.mtimeMs}:${information.ctimeMs}:${information.mode}`;
    const cached = this.#cache.get(path);
    if (cached?.version === version) return cached.result;
    const result = await reader(file, information.size);
    if (result.kind === "invalid") {
      const { ctimeMs } = await stat(file);
      // Not kept, so that a file that stays malformed is called so later. (A file server's clock may run ahead.)
      if (Math.abs(Date.now() - ctimeMs) < SAVING_MS) return { kind: "changing" };
    }
    this.#cache.set(path, { version, result });
    return result;
  }
}

/**
 * The keywords embedded in an image, from its start alone where the answer is there. The reader walks an image from its
 * start and calls one that ends after its signature (12 bytes at most) but too early `invalid`, so any other answer is
 * that of the whole image. `size` only says which starts to try: the file may have been replaced since.
 */
async function imageKeywords(path: string, size: number): Promise<XmpKeywordsResult> {
  const file = await open(path);
  try {
    for (let length = IMAGE_START_BYTES; length < size; length *= 8) {
      const start = Buffer.allocUnsafe(length);
      const { bytesRead } = await file.read(start, 0, length, 0);
      if (bytesRead < length) break;
      const result = readImageXmpKeywords(start);
      if (result.kind !== "invalid") return result;
    }
    return readImageXmpKeywords(await file.readFile());
  } finally {
    await file.close();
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
