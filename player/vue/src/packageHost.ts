import {
  developmentPackageFileUrl,
  isReleaseName,
  loadLatestRelease,
  loadManifest,
  loadPublishedFile,
  MissingPackage,
  releasePackagePath,
  type ReleaseName,
} from "../../../playground/package-catalog.js";
import type { Entry } from "../../persistence/player-data/contract.js";
import type { PlayableManifest } from "../../publication/manifest.js";
import { loadSourceDebugSidecar } from "../../../src/source-sidecar.js";
import { DEMO_PLAYER_PROFILE } from "../../demo-player-profile.js";
import { type HostScript, MissingTease, RefusedPublishedScript } from "./hostedScript";

/**
 * The release `entry` plays (#6334): Continue the one its kept session names (`null`, a package without releases); Start
 * and Restart the latest, which the host resolves at the press.
 */
export function entryRelease(
  entry: Entry,
  kept: ReleaseName | null,
): { readonly release: ReleaseName | null } | "latest" {
  switch (entry) {
    case "continue":
      return { release: kept };
    case "start":
    case "restart":
      return "latest";
  }
}

/** A file without a release is judged on the page's build, including on a Tease with releases. */
export function importRelease(
  file: ReleaseName | null,
  held: ReleaseName | null,
): ReleaseName | null {
  return file ?? held;
}

type Opened = { readonly loaded: HostScript; readonly adopt: () => void };

/**
 * The text of the script's file at `path`, from the source file that package `id`'s manifest names, read as Debug reads
 * it; `null` where there is none, or it is another plan's.
 */
async function sourceText(
  id: string,
  { build, scripts }: PlayableManifest,
  path: string,
): Promise<string | null> {
  const text = await loadPublishedFile(id, build.source).catch(() => null);
  const loaded = loadSourceDebugSidecar(
    text,
    build.code.plan,
    scripts.map((file) => file.path),
  );
  return loaded.kind === "valid"
    ? (loaded.sidecar.files.find((file) => file.path === path)?.source ?? null)
    : null;
}

// The trusted host for a package of the playground server's development package root (#570), opened with
// `?package=<id>`: it loads the package as the server published it, with its files, and resolves the script's references
// to them only. Of a package with releases (#6334) it opens the one `entryRelease` gives for the page's `kept` session,
// else the latest; without `kept`, as in a frame its parent binds, the package itself.
export function developmentPackageHost(
  id: string,
  kept: (() => Promise<{ readonly release: string | null } | null>) | null = null,
) {
  // The path each file is stored under, by what the script calls it.
  const files = new Map<string, string>();
  // The release the host adopted last, whose files the script's references resolve to; `null` for the package itself.
  let release: ReleaseName | null = null;
  // Whether that is the one the page's kept session names, which the Playroom may refuse for good (`latest`).
  let keptAdopted = false;
  const open = async (
    name: ReleaseName | null,
    opening: "start" | "continue" | "import" = "start",
  ): Promise<Opened> => {
    // An id with a `/` names no package of the server, and so no release of one.
    if (id.includes("/")) throw new MissingTease("");
    const path = releasePackagePath(id, name);
    const manifest = await loadManifest(path, opening).catch((error: unknown) => {
      throw error instanceof MissingPackage ? new MissingTease(error.message) : error;
    });
    if (manifest === null)
      throw new RefusedPublishedScript("The server's published Tease is malformed.");
    const adopt = () => {
      files.clear();
      if ("kind" in manifest && manifest.kind === "playable")
        for (const { path, file = path } of [...manifest.images, ...manifest.media])
          files.set(path, file);
      release = name;
      keptAdopted = false;
    };
    if ("incompatible" in manifest) return { loaded: manifest, adopt };
    const { identity } = manifest;
    if (manifest.kind === "unavailable") throw new Error(`Package '${path}': ${manifest.reason}`);
    if (manifest.kind === "errors")
      return { loaded: { published: { identity, errors: manifest.errors } }, adopt };
    return {
      loaded: {
        generated: {
          identity,
          source: (file) => sourceText(path, manifest, file),
          packageId: path,
          named: manifest.build,
        },
      },
      adopt,
    };
  };
  const adopted = ({ loaded, adopt }: Opened): HostScript => {
    adopt();
    return loaded;
  };
  const releaseFor = async (entry: Entry, keptName: ReleaseName | null) => {
    const chosen = entryRelease(entry, keptName);
    return chosen === "latest" ? loadLatestRelease(id) : chosen.release;
  };
  return {
    // A stable, opaque script-storage scope per package.
    storageScope: `development-package:${id}`,
    name: id,
    playerProfile: DEMO_PLAYER_PROFILE,
    resolveAsset(path: string): string | null {
      const file = files.get(path);
      return file === undefined ? null : developmentPackageFileUrl(id, release, file);
    },
    /** The release the host adopted last, which a session started now plays; `null` for the package itself. */
    release: (): ReleaseName | null => release,
    async openRelease(name: ReleaseName): Promise<Opened | null> {
      return open(name, "import").catch((error: unknown) => {
        if (error instanceof MissingTease) return null;
        throw error;
      });
    },
    /**
     * The package as the server compiled it (#2708): its files' diagnostics, else its generated build (#3155), which the
     * engine's host loads itself by the package's id. Rejects with `MissingTease` where the server has no such package.
     * A kept release answered as gone gives the latest instead. An unanswered one can open from cache. An id with
     * a `/` names no package of the server: it rejects before any request.
     */
    async load(): Promise<HostScript> {
      if (id.includes("/")) throw new MissingTease("");
      if (kept === null) return adopted(await open(null));
      const keep = await kept();
      // A stored release that is no name the host makes is no keep (`keptSession` refuses it too).
      if (keep !== null && (keep.release === null || isReleaseName(keep.release))) {
        const name = await releaseFor("continue", keep.release);
        const opened = await open(name, "continue").catch((error: unknown) => {
          if (error instanceof MissingTease && name !== null) return null;
          throw error;
        });
        if (opened !== null) {
          const loaded = adopted(opened);
          keptAdopted = true;
          return loaded;
        }
      }
      // At an open only the pointer's answer tells a Tease without releases (404) from one whose pointer failed: no
      // answer opens nothing. A press differs: the page knows what it prepared (`latest`).
      return adopted(await open(await releaseFor("start", null)));
    },
    /**
     * The latest release, read when a Start is pressed, where it is another than the one adopted, else `null`; its
     * `adopt` makes it the one a session started now plays, once the Playroom prepared it. With `keptOnly`, only where
     * the adopted one is the kept session's: else `null`, read nothing.
     */
    async latest(keptOnly = false): Promise<Opened | null> {
      if (kept === null || (keptOnly && !keptAdopted)) return null;
      // Where the page holds the package itself, a pointer that gives no answer leaves the Start on what it prepared.
      const name = await releaseFor("start", null).catch((error: unknown) => {
        if (release === null) return null;
        throw error;
      });
      return name === release ? null : open(name);
    },
  };
}
