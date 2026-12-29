// The stamp of the Playroom test bundle's sources (`dist/player-test-modules/sources.json`), which
// `tests/helpers/player-modules.ts` compares with the checkout's walk, so a compiled test cannot run against older code.
// Outside the checkout it covers only the targets of file links in it; metadata, the environment, tool versions and build
// options are not attested. The walk runs at `buildStart`: inputs must stay stable from Vite's config load to the end.

import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { Plugin, ResolvedConfig } from "vite";

/** The checkout's own bookkeeping in the root, of any kind, left out with its reasons: no build writes or reads it. */
const BOOKKEEPING = new Map([
  [".git", "the checkout's pointer to its repository, which differs between any two checkouts"],
  [
    ".sha",
    "the queue's tree marker: the commit the tree was made from, written after the tree is built",
  ],
  [".complete", "the queue's tree marker: the tree is complete, written after the tree is built"],
]);
/** The root folders, or links to folders, left out with their reasons. */
const OUTSIDE_THE_STAMP = new Map([
  [
    "node_modules",
    "the installed dependencies, for which the stamped `pnpm-lock.yaml` stands (a folder, or the link `check-changed` makes in a worktree)",
  ],
  ["dist", "the build output, this bundle and its stamp among it"],
]);
/** The platform's strict decoder: it refuses any byte sequence that is not UTF-8, and keeps a leading byte order mark. */
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** A name's or a path's bytes as text, or `undefined` when they are not valid UTF-8. */
function text(bytes: Buffer): string | undefined {
  try {
    return strict.decode(bytes);
  } catch {
    return undefined;
  }
}

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
/** A path with `/` for the host's own separator, where that is another one; nothing else is rewritten. */
const posix = (path: string) => (sep === "/" ? path : path.split(sep).join("/"));

/** One entry's outcome: an admitted stamp, or why it is refused. */
type Entry = { stamp: string } | { refused: string };

/** The outcome of one path that is not a folder: only a regular file or a link that resolves to one is admitted. */
function entry(root: string, path: string): Entry {
  try {
    const status = lstatSync(path);
    if (!status.isSymbolicLink())
      return status.isFile() ? { stamp: `file ${sha256(path)}` } : { refused: "a special file" };
    // The link's own text, in bytes: what reading the link returns.
    const own = text(readlinkSync(path, { encoding: "buffer" }));
    if (own === undefined) return { refused: "a link whose text is not valid UTF-8" };
    if (!existsSync(path)) return { refused: "a broken link" };
    // The target as the system resolves it, in bytes: a target whose path is not UTF-8 has no lossless identity.
    const target = text(realpathSync.native(path, { encoding: "buffer" }));
    if (target === undefined) return { refused: "a link whose target's path is not valid UTF-8" };
    // A target in the checkout by its path from the root, one outside it by its absolute path: both stay as they are when
    // the checkout moves.
    const inside = relative(root, target);
    const identity = posix(
      isAbsolute(inside) || inside === ".." || inside.startsWith(`..${sep}`) ? target : inside,
    );
    const resolved = statSync(path);
    if (resolved.isFile())
      return { stamp: `link ${JSON.stringify(own)} ${JSON.stringify(identity)} ${sha256(path)}` };
    return {
      refused: `a link to ${resolved.isDirectory() ? "a folder" : "a special file"}, ${identity}`,
    };
  } catch {
    return { refused: "unreadable" };
  }
}

const folderOrLinkToOne = (path: string) => existsSync(path) && statSync(path).isDirectory();

/** The checkout at `checkout`: its stamp, key to admitted entry in key order, and every refused entry with its reason. */
export function walkSources(checkout: string): {
  stamp: Map<string, string>;
  refused: (readonly [string, string])[];
} {
  const stamp = new Map<string, string>();
  const refused: (readonly [string, string])[] = [];
  // Link targets are named from the root's real path, as whichever path reached the checkout.
  let root;
  try {
    root = text(realpathSync.native(checkout, { encoding: "buffer" }));
  } catch {
    return { stamp, refused: [[".", "unreadable"]] };
  }
  if (root === undefined)
    return { stamp, refused: [[".", "the checkout's path is not valid UTF-8"]] };
  const walk = (folder: string, key: string) => {
    let items;
    try {
      items = readdirSync(folder, { withFileTypes: true, encoding: "buffer" });
    } catch {
      refused.push([key, "unreadable"]);
      return;
    }
    for (const item of items) {
      const name = text(item.name);
      // A name that is not UTF-8 is shown decoded, which loses bytes; its bytes are in the reason.
      const itemKey = `${key === "" ? "" : `${key}/`}${name ?? item.name.toString()}`;
      if (name === undefined) {
        refused.push([
          itemKey,
          `a name that is not valid UTF-8, bytes ${item.name.toString("hex")}`,
        ]);
        continue;
      }
      const path = join(folder, name);
      if (
        key === "" &&
        (BOOKKEEPING.has(name) || (OUTSIDE_THE_STAMP.has(name) && folderOrLinkToOne(path)))
      )
        continue;
      if (item.isDirectory()) walk(path, itemKey);
      else {
        const outcome = entry(root, path);
        if ("stamp" in outcome) stamp.set(itemKey, outcome.stamp);
        else refused.push([itemKey, outcome.refused]);
      }
    }
  };
  walk(root, "");
  return { stamp: new Map([...stamp].sort(([a], [b]) => (a < b ? -1 : 1))), refused };
}

/**
 * An error naming the paths whose entry in the `sources.json` of the bundle folder `bundle` differs from the walk of
 * `checkout`, a path one of them lacks and a path the walk refuses included, or naming why the bundle cannot be checked;
 * `null` when the checkout matches.
 */
export function staleBundle(checkout: string, bundle: string): Error | null {
  const rebuild = "run `pnpm run build:focused` to rebuild it";
  let sources: unknown;
  try {
    sources = JSON.parse(readFileSync(join(bundle, "sources.json"), "utf8"));
  } catch (error) {
    return new Error(
      `${bundle} has no readable sources.json (${error instanceof Error ? error.message : String(error)}): ${rebuild}.`,
      { cause: error },
    );
  }
  if (typeof sources !== "object" || sources === null || Array.isArray(sources))
    return new Error(`${join(bundle, "sources.json")} is not an object of entries: ${rebuild}.`);
  const stamped = new Map<string, unknown>(Object.entries(sources));
  // An entry the walk refuses is a change too: no bundle is built while one exists.
  const { stamp: current, refused } = walkSources(checkout);
  const refusedKeys = new Set(refused.map(([key]) => key));
  const changed = [...new Set([...stamped.keys(), ...current.keys(), ...refusedKeys])]
    .filter((path) => refusedKeys.has(path) || stamped.get(path) !== current.get(path))
    .sort();
  if (changed.length === 0) return null;
  const named = changed.slice(0, 5);
  return new Error(
    `The Playroom test bundle was built before a file of this checkout changed (${named.join(", ")}${changed.length > 5 ? `, and ${changed.length - 5} more` : ""}): ${rebuild}.`,
  );
}

/** The Vite plugin that stamps the checkout at the start of the build and writes `sources.json` with the bundle. */
export function testModulesSources(): Plugin {
  let config: ResolvedConfig;
  let stamp = new Map<string, string>();
  return {
    name: "test-modules-sources",
    configResolved(resolved) {
      config = resolved;
    },
    buildStart() {
      const walked = walkSources(config.root);
      if (walked.refused.length > 0)
        this.error(
          `test-modules-sources: ${walked.refused.map(([key, reason]) => `${key} cannot be stamped (${reason})`).join("; ")}`,
        );
      stamp = walked.stamp;
    },
    // Written by hand, as Vite emits no assets from a server-side build, and last, after any other stamping plugin.
    writeBundle: {
      order: "post",
      sequential: true,
      handler(options) {
        if (options.dir === undefined)
          this.error("test-modules-sources: the build has no output folder");
        writeFileSync(
          join(options.dir, "sources.json"),
          `${JSON.stringify(Object.fromEntries(stamp), null, 1)}\n`,
        );
      },
    },
  };
}
