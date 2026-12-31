import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deserialize, serialize } from "node:v8";
import type { Form, Publication } from "./published-script.js";

const DIGEST_BYTES = 32;

/** The name of the code this process runs, asked at each use: it can be lost while the process runs (`launch.ts`). */
export type RunningBuild = () => { readonly name: string } | { readonly reason: string };

/**
 * Publications made before a server needs them (#9544), in a folder the host names: each form of a package in a file
 * `<build>/<publication>`, called after the build that made it and what it is made of. Each file's digest holds both
 * names too, so that one laid in another's place counts as damaged.
 */
export class PublicationStore {
  readonly #folder: string;
  readonly #build: RunningBuild;

  constructor(folder: string, build: RunningBuild) {
    this.#folder = folder;
    this.#build = build;
  }

  /** Why this process reads nothing here; `null` where the folder has a place for its build. */
  get unused(): string | null {
    const build = this.#build();
    if ("reason" in build) return build.reason;
    return existsSync(join(this.#folder, build.name)) ? null : "this build prepared none there";
  }

  /** Package `id`'s publication with the catalog of `key`; `null` where there is none, or only a damaged one. */
  async read(id: string, key: string, form: Form): Promise<Publication | null> {
    const build = this.#build();
    if ("reason" in build) return null;
    const file = fileName(id, key, form);
    const path = join(this.#folder, build.name, file);
    let stored: Buffer;
    try {
      stored = await readFile(path);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
        process.stderr.write(
          `Package '${id}': its prepared publication cannot be read: ${error}\n`,
        );
      return null;
    }
    const body = stored.subarray(DIGEST_BYTES);
    if (!digest(build.name, file, body).equals(stored.subarray(0, DIGEST_BYTES))) {
      process.stderr.write(`Package '${id}': its prepared publication is damaged: '${path}'\n`);
      return null;
    }
    // A module may have loaded while the file was read.
    return "reason" in this.#build() ? null : deserialize(body);
  }

  /**
   * Written beside its place and renamed into it, so that a reader finds it whole or not at all. Throws where the build
   * has no name.
   */
  async write(id: string, key: string, form: Form, publication: Publication): Promise<void> {
    const build = this.#build();
    if ("reason" in build) throw new Error(build.reason);
    const file = fileName(id, key, form);
    const part = join(this.#folder, build.name);
    const path = join(part, file);
    const written = `${path}.${randomUUID()}`;
    const body = serialize(publication);
    await mkdir(part, { recursive: true });
    await writeFile(written, Buffer.concat([digest(build.name, file, body), body]));
    await rename(written, path);
  }
}

const fileName = (id: string, key: string, form: Form): string =>
  createHash("sha256")
    .update(JSON.stringify([id, key, form]))
    .digest("hex");

const digest = (build: string, file: string, body: Buffer): Buffer =>
  createHash("sha256").update(`${build}/${file}\n`).update(body).digest();
