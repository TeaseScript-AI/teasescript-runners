import type { CompileOptions, ProjectDiagnostic } from "./compiler.js";
import { DiagnosticSeverity, packageFileDiagnostic } from "./diagnostics.js";
import { lastingIdTwiceMessage } from "./lasting-id.js";
import {
  type NamedPath,
  type ReadPath,
  readPackagePath,
  type UnreadablePackageFile,
} from "./project-paths.js";

// What a script calls each file of the package (V30 §29): its path without the lasting IDs that a file or folder may
// have in its name, as `rooms/corner.tease` for `rooms~h2v7d/corner~9c2ex.tease`. The compiler reads the host's paths
// here, once, and works with the names from there on.

/** A file as the host gave it, with its path read. */
export interface Named<File> {
  readonly path: ReadPath;
  readonly file: File;
}

/** A file or folder that the host could not load: `path` is what a script calls it, and `given` the host's path. */
export interface NamedUnreadable extends UnreadablePackageFile {
  readonly given: string;
}

export interface PackageNames {
  /** The files by their names, each with every path that has it: more than one is an error. */
  readonly files: ReadonlyMap<string, readonly NamedPath[]>;
  /** The files and folders that have each lasting ID: more than one is an error. */
  readonly owners: ReadonlyMap<string, readonly NamedPath[]>;
  /** The names of the folders that a file or folder of the package lies in or, where it could not be loaded, is. */
  readonly folders: ReadonlySet<string>;
  /** In the host's order. */
  readonly unreadable: readonly NamedUnreadable[];
  /** The same by their names, a folder's with a `/` behind it. */
  readonly unreadableByName: ReadonlyMap<string, readonly NamedUnreadable[]>;
}

/** The files of the package with their names, and the errors of names and lasting IDs that two of them share. */
export function readPackage<Source extends { readonly path: string }>(
  sources: readonly Source[],
  options: Pick<CompileOptions, "images" | "media" | "unreadableFiles">,
) {
  const files = new Map<string, NamedPath[]>();
  const owners = new Map<string, NamedPath[]>();
  const folders = new Set<string>();
  const read = (given: string, folder = false): ReadPath => {
    const path = readPackagePath(given, folder);
    if (folder) folders.add(path.name);
    else add(files, path.name, path);
    for (let parent = folderOf(path.name); parent !== "" && !folders.has(parent);) {
      folders.add(parent);
      parent = folderOf(parent);
    }
    for (const owner of path.ids) add(owners, owner.id, owner);
    return path;
  };
  const named = <File extends { readonly path: string }>(file: File): Named<File> => ({
    path: read(file.path),
    file,
  });
  const namedSources = sources.map(named);
  const images = (options.images ?? []).map(named);
  for (const path of options.media ?? []) read(path);
  const unreadable = (options.unreadableFiles ?? []).map(({ path, folder = false, reason }) => {
    const { given, name } = read(path, folder);
    return { path: name, given, folder, reason };
  });
  const unreadableByName = Map.groupBy(unreadable, ({ path, folder }) =>
    folder ? `${path}/` : path,
  );
  return {
    sources: namedSources,
    images,
    names: { files, owners, folders, unreadable, unreadableByName } satisfies PackageNames,
    diagnostics: [
      ...shared(files, "TSC009", sharedNameMessage),
      ...shared(owners, "TSV084", (id, one, other) =>
        lastingIdTwiceMessage(id, `'${one}'`, `'${other}'`),
      ),
    ],
  };
}

function add(all: Map<string, NamedPath[]>, key: string, path: NamedPath): void {
  const known = all.get(key);
  if (known === undefined) all.set(key, [path]);
  else if (known.every(({ given }) => given !== path.given)) known.push(path);
}

const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/**
 * What the host could not load that `path`, written out, names or may name a file in: the file itself, and each folder
 * it lies in, the package root `.` among them.
 */
export function unreadableAt(
  { unreadable, unreadableByName }: PackageNames,
  path: string,
): readonly NamedUnreadable[] {
  if (unreadable.length === 0) return [];
  const keys = [path, "./"];
  for (let folder = folderOf(path); folder !== ""; folder = folderOf(folder))
    keys.push(`${folder}/`);
  const found = new Set(keys.flatMap((key) => unreadableByName.get(key) ?? []));
  return found.size < 2 ? [...found] : unreadable.filter((each) => found.has(each));
}

/** An error at each of the paths that share a key, which names one of the others. */
function shared(
  all: ReadonlyMap<string, readonly NamedPath[]>,
  code: "TSC009" | "TSV084",
  message: (key: string, one: string, other: string) => string,
): readonly ProjectDiagnostic[] {
  return [...all].flatMap(([key, paths]) => {
    const [first, second] = paths;
    if (second === undefined) return [];
    return paths.map((path) => {
      const other = path === first ? second : first!;
      const text = message(key, path.given, other.given);
      return packageFileDiagnostic(path, DiagnosticSeverity.Error, code, text);
    });
  });
}

function sharedNameMessage(name: string, one: string, other: string): string {
  return `A script calls both '${one}' and '${other}' ${JSON.stringify(name)}: a lasting ID is no part of the name. Give one of them another name.`;
}
