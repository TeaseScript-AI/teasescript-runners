import { createHash } from "node:crypto";
import nodeModule from "node:module";
import type { RunningBuild } from "./publication-store.js";

/*
 * Starts the server with prepared publications, or prepares them (#9544; `docs/runtime/HOST-INTEGRATION.md`). Both name
 * the build by the imports Node makes for it. So this program loads nothing of the build before it observes them, and all
 * that makes a publication is in the graph of `server.ts`.
 */

/** What a name is made of; another way of making it takes another word here. */
const NAMED_BY = "imports-1";

/** The folder that `dist/` and `node_modules/` are in: a build may be moved as a whole. */
const ROOT = new URL("../..", import.meta.url).href;
const inBuild = (url: string) => (url.startsWith(ROOT) ? `./${url.slice(ROOT.length)}` : url);
const SERVER = new URL("./server.js", import.meta.url).href;

const sha256 = (data: string | NodeJS.ArrayBufferView) =>
  createHash("sha256").update(data).digest("hex");

/** The visible way of starting that can load modules before this one, unseen; `null` where Node's options show none. */
function startedWithMore(): string | null {
  if (!import.meta.main) return "another program imported it";
  if (process.execArgv.length > 0) return `Node was started with ${process.execArgv.join(" ")}`;
  const options = process.env.NODE_OPTIONS ?? "";
  // (what the queue's jobs set, which loads nothing)
  if (/^(?:--max-old-space-size=\d+)?$/u.test(options)) return null;
  return `NODE_OPTIONS is '${options}'`;
}

interface Graph {
  readonly imports: string[];
  readonly files: string[];
  readonly imported: Set<string>;
  readonly loaded: Set<string>;
}

/**
 * Observes what Node resolves and loads from now on. `seal` ends the graph and names the build by it: Node's version,
 * what each import resolved to, and the text that Node returned for each file. The build has no name where one of these
 * failed or could not be recorded, and none any more once a module is resolved or loaded later.
 */
function observeImports(): { readonly build: RunningBuild; readonly seal: () => void } {
  let nameless = startedWithMore();
  let name: string | null = null;
  let graph: Graph | null = { imports: [], files: [], imported: new Set(), loaded: new Set() };
  const lose = (reason: string) => {
    if (nameless !== null) return;
    nameless = reason;
    if (graph === null) process.stderr.write(`Publications are no longer used: ${reason}.\n`);
  };
  // Node's own answer or error goes on unchanged, whatever `note` makes of it.
  const passedOn = <T>(what: string, asked: () => T, note: (graph: Graph, found: T) => void): T => {
    if (graph === null) lose(`'${what}' was imported after the start`);
    let found: T;
    try {
      found = asked();
    } catch (error) {
      lose(`'${what}' was not found or could not be read`);
      throw error;
    }
    try {
      if (graph !== null) note(graph, found);
    } catch {
      lose(`'${what}' was loaded in a way that is not observed`);
    }
    return found;
  };
  try {
    nodeModule.registerHooks({
      resolve: (specifier, context, next) =>
        passedOn(
          specifier,
          () => next(specifier, context),
          ({ imports, imported }, { url }) => {
            if (url.startsWith("node:")) return;
            const from = inBuild(context.parentURL ?? "");
            // (`require` gives none, and its modules are not observed whole: this throws)
            const how = Object.entries(context.importAttributes);
            imports.push(JSON.stringify([from, specifier, how, inBuild(url)]));
            imported.add(url);
          },
        ),
      load: (url, context, next) =>
        passedOn(
          inBuild(url),
          () => next(url, context),
          ({ files, loaded }, { format, source }) => {
            if (url.startsWith("node:")) return;
            const known = url.startsWith("file:") && (format === "module" || format === "json");
            if (known && (typeof source === "string" || ArrayBuffer.isView(source))) {
              files.push(JSON.stringify([inBuild(url), format, sha256(source)]));
              loaded.add(url);
            } else lose(`'${inBuild(url)}' is neither an ES module nor JSON`);
          },
        ),
    });
  } catch (error) {
    lose(`Node does not let its imports be observed (${String(error)})`);
  }
  return {
    build: () =>
      nameless === null && name !== null ? { name } : { reason: nameless ?? "it is starting" },
    seal() {
      if (graph === null) return;
      const { imports, files, imported, loaded } = graph;
      if (!imported.has(SERVER)) lose("the server's own import was not observed");
      for (const url of imported.symmetricDifference(loaded))
        lose(`'${inBuild(url)}' was not observed both to be imported and to load`);
      name = sha256(JSON.stringify([NAMED_BY, process.version, imports.sort(), files.sort()]));
      graph = null;
    },
  };
}

const [mode, root, folder, ...ids] = process.argv.slice(2);
const preparing = mode === "--prepare";
const observed =
  preparing || (process.env.PLAYGROUND_PUBLICATIONS ?? "") !== "" ? observeImports() : null;
const server = await import("./server.js");
observed?.seal();
if (!preparing)
  await server.startPlaygroundServer(observed === null ? {} : { build: observed.build });
else if (observed !== null && root !== undefined && folder !== undefined)
  await server.preparePublications(root, folder, ids, observed.build);
else {
  process.stderr.write(
    "usage: node dist/playground/launch.js --prepare PACKAGES_ROOT FOLDER [ID…]\n",
  );
  process.exitCode = 2;
}
