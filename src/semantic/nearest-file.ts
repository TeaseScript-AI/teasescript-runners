import { NameIndex, nearestName } from "../nearest-name.js";

const EXTENSION = /\.tease$/iu;

/** The files of a project, by their paths without the extension, to find the one that a path no file has was meant as. */
export class ProjectFiles {
  readonly #files = new Set<string>();

  readonly #byLastPart = new Map<string, string[]>();

  // Two slips in all, of which `partsBeside` allows each part its own.
  readonly #index = new NameIndex([], () => 2);

  public constructor(paths: Iterable<string>) {
    for (const path of paths) {
      const file = path.replace(EXTENSION, "");
      this.#files.add(file);
      this.#index.add(file);
      const last = file.slice(file.lastIndexOf("/") + 1).toLowerCase();
      const known = this.#byLastPart.get(last);
      if (known === undefined) this.#byLastPart.set(last, [file]);
      else known.push(file);
    }
  }

  /**
   * The one file among those that `stands` accepts that `path` was meant as: the same path written another way, then for a
   * path without a folder the file of that name in one, then the path with the fewest slips in its folders and name.
   */
  public nearest(path: string, stands: (path: string) => boolean): string | null {
    const meant = path
      .replaceAll("\\", "/")
      .replace(/^(?:\.{0,2}\/)+/u, "")
      .replace(EXTENSION, "");
    const file = this.#meantAs(meant, (known) => stands(`${known}.tease`));
    return file === null ? null : `${file}.tease`;
  }

  #meantAs(meant: string, stands: (file: string) => boolean): string | null {
    if (this.#files.has(meant)) return stands(meant) ? meant : null;
    const named = meant.includes("/")
      ? []
      : (this.#byLastPart.get(meant.toLowerCase()) ?? []).filter(stands);
    if (named.length > 0) return named.length === 1 ? named[0]! : null;
    const parts = meant.split("/");
    const near = this.#index.nearest(
      meant,
      (file) => stands(file) && !partsBeside(parts, file).includes(undefined),
    );
    // A part of a series refuses the whole path: another file is a stranger.
    return typeof near === "string" && !partsBeside(parts, near).includes(null) ? near : null;
  }
}

/** For each folder and the name of a path, what `nearestName` finds beside it in the same part of `file`. */
function partsBeside(parts: readonly string[], file: string): (string | null | undefined)[] {
  const others = file.split("/");
  if (others.length !== parts.length) return [undefined];
  return parts.map((part, at) => {
    const other = others[at]!;
    if (part === other) return part;
    // `hal` may lack a letter of `hall`, but `bad` beside `bed` is another file.
    return part.length === 3 && other.length > 3
      ? nearestName(part, [other], 1)
      : nearestName(part, [other]);
  });
}
