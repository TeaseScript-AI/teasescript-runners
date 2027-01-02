import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import type { PackageBuild } from "../player/engine-bridge/player-ops.js";
import { fileEnding, MANIFEST_NAME } from "../player/publication/file-names.js";
import {
  type DebugManifest,
  type Manifest,
  MANIFEST_FORMAT,
  MANIFEST_VERSION,
  type PublishedBuild,
} from "../player/publication/manifest.js";
import { buildOf, publishedFile } from "../player/publication/publish-build.js";
import { compilePlayerProject } from "../player/runtime/compile-project.js";
import { playNeeds } from "../player/runtime/plan-metadata.js";
import type { PlayerCompilation } from "../player/runtime/runtime-adapter.js";
import { scriptIdentity } from "../player/runtime/script-identity.js";
import { generateJavaScript } from "../src/compiler/javascript/generate.js";
import { GenerationRefused } from "../src/compiler/javascript/refusal.js";
import type { InstructionPlan } from "../src/plan/model.js";
import { readPackagePath } from "../src/project-paths.js";
import { createSourceDebugSidecar } from "../src/source-debug-sidecar.js";
import type { PackageCatalog } from "./package-catalog.js";
import type { PublicationStore } from "./publication-store.js";

/*
 * The playground server's published Teases (#2708): a temporary proof of concept, which a real publication replaces, in
 * which the server compiles a development package, so that the Playroom compiles nothing. A publication is made from the
 * catalog of one read of the package's files, or found in the store of those made before (`publication-store.ts`), and
 * kept, compressed, until those files change or the bound below pushes it out; nothing is written to the package.
 */

/**
 * How many packages' publications the server keeps, and as many debug forms again: the largest converted package's is
 * some MB compressed, and a person who plays a few packages in turn finds each still kept. One still being made is
 * outside this count.
 */
const KEPT_PACKAGES = 16;

export const gzipped = promisify(gzip);

export type Form = "release" | "debug";

/** Why a package has no build in a form. */
interface Unbuilt {
  readonly reason: string;
}

/** A form of a package as it is served. */
export interface Publication {
  /** The build its manifest names. */
  readonly build: PublishedBuild | Unbuilt;
  /** Its manifest and the files made for it, by their names, each gzip-compressed: the source file with the release. */
  readonly files: ReadonlyMap<string, Buffer>;
}

/** The form whose publication holds the file called `route`; `null` for a route that names no file of a publication. */
export function publishedForm(route: string): Form | null {
  if (route === MANIFEST_NAME.release) return "release";
  if (route === MANIFEST_NAME.debug) return "debug";
  const ending = fileEnding(route);
  return ending === null ? null : ending.startsWith("debug.") ? "debug" : "release";
}

/** The publications of packages, by form, each kept as `Kept` keeps it. */
export class PublishedTeases {
  /** A cache for each form; making a debug form also looks up, or makes, the release beside it. */
  readonly #kept: Readonly<Record<Form, Kept<Publication>>>;
  /**
   * The last compilation with its catalog's key: a page asks for the manifest, and for the debug form after it. One
   * only, since the plan of a large package is large in memory.
   */
  #last: { readonly key: string; readonly compilation: PlayerCompilation } | null = null;
  readonly #store: PublicationStore | null;

  constructor(capacity = KEPT_PACKAGES, store: PublicationStore | null = null) {
    this.#kept = { release: new Kept(capacity), debug: new Kept(capacity) };
    this.#store = store;
  }

  /**
   * The publications of package `id` with `catalog`, by form, each as `Kept.get` gives it; where one has no build, the
   * reason is written to the server's standard error, as it is made or found. The files are called after `id`.
   */
  of(id: string, catalog: PackageCatalog): (form: Form) => Promise<Publication> {
    const key = catalogKey(catalog);
    const tease = id === "" ? "tease" : id;
    const compiled = () => this.#compilation(key, catalog);
    const get = (form: Form): Promise<Publication> =>
      this.#kept[form].get(id, key, async () => {
        const made =
          (await this.#store?.read(id, key, form)) ??
          (form === "release"
            ? await releasePublication(tease, catalog, compiled())
            : await debugPublication(tease, (await get("release")).build, compiled));
        if ("reason" in made.build) process.stderr.write(`Package '${id}': ${made.build.reason}\n`);
        return made;
      });
    return get;
  }

  #compilation(key: string, catalog: PackageCatalog): PlayerCompilation {
    if (this.#last?.key === key) return this.#last.compilation;
    const compilation = compilePlayerProject(projectOf(catalog));
    this.#last = { key, compilation };
    return compilation;
  }
}

const projectOf = (catalog: PackageCatalog) => ({
  files: catalog.sources,
  images: catalog.images,
  media: catalog.media,
  unreadableFiles: catalog.unreadable,
});

/** The entry of the manifest for the file of the package at `file`. */
function storedFile(file: string) {
  const { name } = readPackagePath(file);
  return name === file ? { path: name } : { path: name, file };
}

async function releasePublication(
  tease: string,
  catalog: PackageCatalog,
  { plan, diagnostics }: PlayerCompilation,
): Promise<Publication> {
  const identity = scriptIdentity(projectOf(catalog));
  if (plan === null) {
    const errors = diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    const reason = `No generated build: the package does not compile (${errors[0]?.code ?? "no code"}).`;
    return published("release", { identity, errors }, { reason });
  }
  const program = generated(plan, "release");
  if ("reason" in program) return published("release", { identity, ...program }, program);
  const source = createSourceDebugSidecar(catalog.sources, plan);
  const build = buildOf(tease, "release", program, {
    needs: playNeeds(plan),
    source: publishedFile(tease, "source.json", source),
  });
  const listed = {
    // As the source file has them.
    scripts: plan.files.map(({ path }) => ({ path })),
    images: catalog.images.map(({ path }) => storedFile(path)),
    media: catalog.media.map(storedFile),
  };
  return published("release", { identity, build: build.named, ...listed }, build, source);
}

/** The debug form beside `release`, whose needs and source file are its own; without a release, none. */
async function debugPublication(
  tease: string,
  release: Publication["build"],
  compiled: () => PlayerCompilation,
): Promise<Publication> {
  if ("reason" in release) return published("debug", release, release);
  const program = generated(compiled().plan!, "debug");
  if ("reason" in program) return published("debug", program, program);
  const build = buildOf(tease, "debug", program, release);
  return published("debug", { build: build.named }, build);
}

/** One generator run of `plan` in `form`, or why the generator does not admit it yet. */
function generated(
  plan: InstructionPlan,
  form: Form,
): ReturnType<typeof generateJavaScript> | Unbuilt {
  try {
    return generateJavaScript(plan, form === "debug" ? { form } : {});
  } catch (error) {
    if (!(error instanceof GenerationRefused)) throw error;
    return {
      reason: `No generated ${form === "debug" ? "debug form" : "build"}: ${error.message}.`,
    };
  }
}

/** A manifest's fields as they are written: which kind it is, its fields say. */
type Unkinded<Each> = Each extends { readonly kind: string } ? Omit<Each, "kind"> : never;

/** The publication whose manifest says `said`, with the files of `build` and the text of its `source` file, if any. */
async function published(
  form: Form,
  said: Unkinded<Manifest> | Unkinded<DebugManifest>,
  build: PackageBuild | Unbuilt,
  source?: string,
): Promise<Publication> {
  const manifest = { format: MANIFEST_FORMAT, version: MANIFEST_VERSION, ...said };
  const texts = new Map<string, string>([[MANIFEST_NAME[form], JSON.stringify(manifest)]]);
  if ("named" in build) {
    texts.set(build.named.table.name, build.table).set(build.named.module.name, build.module);
    if (source !== undefined) texts.set(build.named.source.name, source);
  }
  const files = await Promise.all(
    [...texts].map(async ([name, text]) => [name, await gzipped(text)] as const),
  );
  return { build: "named" in build ? build.named : build, files: new Map(files) };
}

/** What a publication is made of besides the package's name, and the build that makes it. */
export function catalogKey(catalog: PackageCatalog): string {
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
