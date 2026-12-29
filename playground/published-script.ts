import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { compilePlayerProject } from "../player/runtime/compile-project.js";
import type {
  PlayerCompilation,
  PlayerScriptDiagnostic,
} from "../player/runtime/runtime-adapter.js";
import { type ScriptIdentity, scriptIdentity } from "../player/runtime/script-identity.js";
import { serializeValidatedRuntimeJson } from "../src/canonical-json.js";
import { createSourceDebugSidecar } from "../src/source-debug-sidecar.js";
import {
  PUBLISHED_SCRIPT_FORMAT,
  PUBLISHED_SCRIPT_VERSION,
  type PackageCatalog,
  type PublishedScript,
} from "./package-catalog.js";
import { type GeneratedBuild, generatedBuild } from "./generated-build.js";

/*
 * The playground server's published scripts (#2708): a temporary proof of concept, which a real publication replaces,
 * in which the server compiles a development package once, so that the hosted Playroom loads its plan and compiles
 * nothing. A published script is made from the catalog of one read of the package's files and kept, compressed, until
 * those files change or the bound below pushes it out; nothing is written to the package.
 */

/**
 * How many packages' finished published scripts the server keeps, and as many generated builds: the largest converted
 * package's script is 4 MB compressed, so about 64 MB when none is larger, and a person who plays a few packages in
 * turn finds each still kept; as many debug forms again. One still being made is outside this count.
 */
const KEPT_PACKAGES = 16;

export const gzipped = promisify(gzip);

/** Why the debug form (#3027) of a package whose build a tool wrote is not there. */
export const NO_STEPPING = "The prebuilt version of this Tease has no stepping support.";

/** A package's build as it is served: the bundle a tool wrote into it, as written, or a generated one. */
export type PackageBuild = { readonly kind: "written"; readonly bytes: Buffer } | GeneratedBuild;

function projectOf(catalog: PackageCatalog) {
  return { files: catalog.sources, images: catalog.images, unreadableFiles: catalog.unreadable };
}

function publishScript(catalog: PackageCatalog, compilation: PlayerCompilation): string {
  const project = projectOf(catalog);
  const published: PublishedScript = {
    catalog,
    identity: scriptIdentity(project),
    result:
      compilation.plan === null
        ? { kind: "notCompiled", diagnostics: compilation.diagnostics }
        : {
            kind: "prepared",
            plan: serializeValidatedRuntimeJson(compilation.plan),
            sidecar: createSourceDebugSidecar(catalog.sources, compilation.plan),
          },
  };
  return JSON.stringify({
    format: PUBLISHED_SCRIPT_FORMAT,
    version: PUBLISHED_SCRIPT_VERSION,
    ...published,
  });
}

/** The published scripts and generated builds, in either form, of packages, each kept as `Kept` keeps it. */
export class PublishedScripts {
  readonly #scripts: Kept<Buffer>;
  /** By form: a request of one form never displaces the other's kept or awaited entry (`Kept`'s `#asked`). */
  readonly #builds: Readonly<Record<"release" | "debug", Kept<GeneratedBuild>>>;
  /**
   * The last compilation with its catalog's key: a Playroom package address asks for the published script and then
   * for the build. One only, since the plan of a large package is large in memory.
   */
  #last: { readonly key: string; readonly compilation: PlayerCompilation } | null = null;

  constructor(capacity = KEPT_PACKAGES) {
    this.#scripts = new Kept(capacity);
    this.#builds = { release: new Kept(capacity), debug: new Kept(capacity) };
  }

  /** The compressed published script of package `id` with `catalog`, as `Kept.get` gives it. */
  gzipped(id: string, catalog: PackageCatalog): Promise<Buffer> {
    const key = catalogKey(catalog);
    return this.#scripts.get(id, key, () =>
      gzipped(publishScript(catalog, this.#compilation(key, catalog))),
    );
  }

  /**
   * The build package `id` in folder `root` serves in `form`, and its release stores (#6334): the bundle a tool wrote
   * (`tools/generated-build/write-package.mjs`), which has no debug form, else the generated build of its `catalog`.
   */
  async packageBuild(
    id: string,
    root: string,
    catalog: () => Promise<PackageCatalog>,
    form: "release" | "debug",
  ): Promise<PackageBuild> {
    const written = resolve(root, "generated-build.json");
    if ((await lstat(written).catch(() => null))?.isFile() !== true)
      return this.generatedBuild(id, await catalog(), form);
    if (form === "debug") return { kind: "none", reason: NO_STEPPING };
    return { kind: "written", bytes: await readFile(written) };
  }

  /**
   * The generated build of package `id` with `catalog` in `form`, as `Kept.get` gives it; when it has none, the reason
   * is written to the server's standard error once, as it is made.
   */
  generatedBuild(
    id: string,
    catalog: PackageCatalog,
    form: "release" | "debug" = "release",
  ): Promise<GeneratedBuild> {
    const key = catalogKey(catalog);
    return this.#builds[form].get(id, key, async () => {
      const build = await generatedBuild(this.#compilation(key, catalog), form, (plan) =>
        createSourceDebugSidecar(catalog.sources, plan),
      );
      if (build.kind === "none") process.stderr.write(`Package '${id}': ${build.reason}\n`);
      return build;
    });
  }

  #compilation(key: string, catalog: PackageCatalog): PlayerCompilation {
    if (this.#last?.key === key) return this.#last.compilation;
    const compilation = compilePlayerProject(projectOf(catalog));
    this.#last = { key, compilation };
    return compilation;
  }

  /**
   * What a host's parent page shows in its hallway of a package with `catalog` (#5853): the title and author of its
   * header, and the errors that keep it from starting, none where it compiles.
   */
  hallway(catalog: PackageCatalog): HallwayIdentity {
    const { diagnostics } = this.#compilation(catalogKey(catalog), catalog);
    return {
      identity: scriptIdentity(projectOf(catalog)),
      errors: diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    };
  }
}

/** A package's identity and the errors that keep it from starting (`PublishedScripts.hallway`). */
export interface HallwayIdentity {
  readonly identity: ScriptIdentity;
  readonly errors: readonly PlayerScriptDiagnostic[];
}

function catalogKey(catalog: PackageCatalog): string {
  return createHash("sha256").update(JSON.stringify(catalog)).digest("hex");
}

/**
 * What is made from a package's catalog, kept by package with the catalog's key. A value enters as the most recent
 * when its work completes, if its key is then the package's `#asked`; a request that finds the kept value of its key
 * makes it the most recent and clears `#asked`. Beyond the bound, the least recent goes.
 */
export class Kept<T> {
  /** The kept ones, by package, from the least to the most recent; at most `#capacity`. */
  readonly #kept = new Map<string, Entry<T>>();
  /**
   * The ones being made, by package and key: outside the bound, so that a request meanwhile always finds its own, also
   * after another catalog of the package was asked.
   */
  readonly #making = new Map<string, Entry<T>>();
  /**
   * The key of a package's pending miss that may enter when made: set by each miss, cleared by a hit, its entry or its
   * failure.
   */
  readonly #asked = new Map<string, string>();
  readonly #capacity: number;

  constructor(capacity: number) {
    this.#capacity = capacity;
  }

  /**
   * Package `id`'s value for the catalog of `key`: the kept one, or the one being made for that key, which the requests
   * meanwhile share, else made now. A make that rejects is not kept; a value made, a build's refusal too, is.
   */
  get(id: string, key: string, make: () => Promise<T>): Promise<T> {
    const kept = this.#kept.get(id);
    if (kept?.key === key) {
      this.#asked.delete(id);
      // Found now, so the most recent.
      this.#kept.delete(id);
      this.#kept.set(id, kept);
      return kept.body;
    }
    this.#asked.set(id, key);
    const making = this.#making.get(`${id}\n${key}`);
    if (making !== undefined) return making.body;
    // Made once the entry is found, which a request that comes meanwhile waits for too; a throw rejects the body.
    const body = Promise.resolve().then(make);
    const entry = { key, body };
    this.#making.set(`${id}\n${key}`, entry);
    body.then(
      () => {
        this.#making.delete(`${id}\n${key}`);
        if (this.#asked.get(id) !== key) return;
        this.#asked.delete(id);
        this.#kept.delete(id);
        this.#kept.set(id, entry);
        for (const oldest of this.#kept.keys()) {
          if (this.#kept.size <= this.#capacity) break;
          this.#kept.delete(oldest);
        }
      },
      () => {
        this.#making.delete(`${id}\n${key}`);
        if (this.#asked.get(id) === key) this.#asked.delete(id);
      },
    );
    return body;
  }
}

interface Entry<T> {
  readonly key: string;
  readonly body: Promise<T>;
}
