import { shallowRef, type ShallowRef } from "vue";
import type { ReleaseName } from "../../../playground/package-catalog.js";
import type { PlayerScriptDiagnostic } from "../../runtime/runtime-adapter.js";
import type { RuntimePlayerProfileInput } from "../../../src/playback.js";
import type { Problem } from "./start-and-end/ProblemCard.vue";
import type { ScriptFailure } from "./start-and-end/ScriptProblems.vue";
// The composable's own type, though this type-only import closes a cycle: the text check and the session-work census
// follow `player.<member>` through it to the code behind (#7477; docs/agents/BUILDER.md, "What reads the source").
import type { PlayerSessionHost } from "./session/usePlayerSession";
import type { PlayerSessionStart, PreparedRelease } from "./session/sessionStart";
import { endsQuietly, type PlayerBridge } from "../../runtime/player-bridge.js";
import { BridgeRequestError, BridgeStartupError } from "../../engine-bridge/client.js";
import type { ScriptIdentity } from "../../runtime/script-identity.js";

export type { ScriptIdentity };

/** The code of a package file the host could not load (`docs/DIAGNOSTICS.md`). */
const UNREADABLE_FILE_CODE = "TSC011";

// The card of a Tease that cannot be opened (owner, #4301): the player's words, with why under Technical details.
const UNOPENED_TITLE = "This Tease can't be opened";
const LOADING_FAILED =
  "Something went wrong while loading this Tease. Please reload the page to try again.";
const NOT_FOUND = "This Tease could not be found. It doesn't exist or has been removed.";
const PLAYROOM_ERROR_TITLE = "The Playroom ran into an error";
const PLAYROOM_ERROR = "This Tease did not cause this. You can reload the page to try again.";

/**
 * A package whose published script (#2708) does not compile: its diagnostics, with the title and author of its header.
 */
export interface PublishedHostScript {
  readonly identity: ScriptIdentity;
  readonly result: {
    readonly kind: "notCompiled";
    readonly diagnostics: readonly PlayerScriptDiagnostic[];
  };
}

/**
 * A development package played by its generated build (#2831, #1695, the package address `?package=<id>`): the
 * package's id, by which the engine's host loads the build from the development server itself, with the
 * title and author of its header and its `.tease` files.
 */
export interface GeneratedHostScript {
  readonly identity: ScriptIdentity;
  readonly files: readonly { readonly path: string; readonly source: string }[];
  readonly packageId: string;
  /** The hash of the plan the server published with these files, which the build's must be. */
  readonly plan: string;
  /** In a hosted frame, the kept identity of the build its parent bound, which the build's must be. */
  readonly build?: string;
}

/** A published script its host refuses before the Playroom loads it, such as a malformed one; the message says why. */
export class RefusedPublishedScript extends Error {
  override readonly name = "RefusedPublishedScript";
}

/** A Tease its host does not have, such as one the server has no package of; a message that is not empty says why. */
export class MissingTease extends Error {
  override readonly name = "MissingTease";
}

/** An error of the Playroom itself while it loads a Tease, such as its storage read failing; the message says why. */
class PlayroomLoadError extends Error {
  override readonly name = "PlayroomLoadError";
}

interface OpenedRelease {
  readonly loaded: Awaited<ReturnType<ScriptHost["load"]>>;
  readonly adopt: () => void;
}

/** The trusted host of one script: its storage scope, how its references resolve, and how the script loads. */
export interface ScriptHost {
  readonly storageScope: string;
  /** The package's name, such as its folder, which the random draw picker's breadcrumb starts with, if known. */
  readonly name?: string;
  /** The person fields of the player's profile that the session starts with (V30 §37), if the host has them. */
  readonly playerProfile?: RuntimePlayerProfileInput;
  resolveAsset(path: string): string | null;
  /** The release of its Tease the host opened, which a kept session names (#6334); absent or `null` for none. */
  release?(): ReleaseName | null;
  /** Opens without adopting. Missing gives null, malformed throws `RefusedPublishedScript`, other failures allow retry. */
  openRelease?(name: ReleaseName): Promise<OpenedRelease | null>;
  /**
   * The package's published script, which the Playroom loads without compiling: the diagnostics of one that does not
   * compile, or its generated build. A published script the host refuses rejects with `RefusedPublishedScript`, a Tease
   * it does not have with `MissingTease`.
   */
  load(): Promise<
    { readonly published: PublishedHostScript } | { readonly generated: GeneratedHostScript }
  >;
  /**
   * The latest script, read when a Start is pressed, where it is another than the host's own, else `null` (#6334): its
   * `adopt` makes it the host's own once the Playroom prepared it. With `keptOnly`, only where the host's own is the
   * kept session's release; else `null`, read nothing.
   */
  latest?(keptOnly?: boolean): Promise<OpenedRelease | null>;
}

/**
 * What preparing a loaded script in the engine's host gave: a plan it holds, the diagnostics of a script that does not
 * compile, or why the host refused a generated build.
 */
type Preparation =
  | {
      readonly kind: "prepared";
      readonly plan: string;
      /** The host that gave `plan`. */
      readonly issuer: PlayerBridge;
      /** Whether the plan contains a photo-capture or camera-view instruction (`PlanMetadata`, the host's). */
      readonly camera: boolean;
      readonly identity: ScriptIdentity;
      readonly files: readonly { readonly path: string; readonly source: string }[];
      /** Makes a candidate's preparation the source a replacement prepares again (#6334); the page's own is already. */
      readonly remember: () => void;
    }
  | {
      readonly kind: "notCompiled";
      readonly diagnostics: readonly PlayerScriptDiagnostic[];
      readonly identity: ScriptIdentity;
    }
  | {
      readonly kind: "refused";
      readonly problems: readonly Problem[];
      /**
       * Whether this Playroom refuses the build for good because its plan is invalid, its engine interface differs or its
       * table version differs.
       */
      readonly definitive: boolean;
    };

/**
 * Prepares the host's script in the engine's host (`prepare`), without running it: loads its generated build. Then
 * prepares Start, or Continue for the session the script keeps; a script that does not compile, a build the Playroom
 * refuses, or a Tease that cannot be opened, yields the failure the Playroom shows instead. Stored values are read
 * ahead too, for the start page; Start reads them again.
 */
export function prepareHostedScript(
  player: PlayerSessionHost,
  host: ScriptHost,
): {
  readonly failure: ShallowRef<ScriptFailure | null>;
  readonly identity: ShallowRef<ScriptIdentity>;
} {
  const failure = shallowRef<ScriptFailure | null>(null);
  const identity = shallowRef<ScriptIdentity>({ title: null, author: null });
  const { latest, openRelease } = host;
  const storage = player.loadScriptStorage().catch((error: unknown) => {
    throw new PlayroomLoadError(error instanceof Error ? error.message : String(error));
  });
  void Promise.all([host.load(), storage, player.bridge])
    .then(async ([loaded]) => {
      let prepared = await prepareLoaded(player, loaded);
      // A kept release this Playroom refuses for good, as an older one after a Playroom update (#6334), gives the
      // latest instead: its Start shows why the kept session cannot go on, which stays kept.
      let refused: { readonly release: string | null; readonly problem: Problem } | undefined;
      if (prepared.kind === "refused" && prepared.definitive && latest !== undefined) {
        const found = await latest(true).catch(() => null);
        const next = found === null ? null : await prepareLoaded(player, found.loaded);
        if (found !== null && next !== null && next.kind !== "refused") {
          refused = {
            release: host.release?.() ?? null,
            problem: prepared.problems[0] ?? { message: "" },
          };
          found.adopt();
          prepared = next;
        }
      }
      if (prepared.kind === "refused") {
        failure.value = unopened(LOADING_FAILED, prepared.problems);
        return;
      }
      identity.value = prepared.identity;
      // The title names the script where saved data of several scripts is listed.
      if (identity.value.title !== null) player.rememberScriptName(identity.value.title);
      if (prepared.kind === "notCompiled") {
        // Warnings are for the creator's tools, not the start page
        // (docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md "Session start and user activation").
        const errors = prepared.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
        failure.value = {
          title: "This Tease can't start",
          summary: errors.some((error) => error.code === UNREADABLE_FILE_CODE)
            ? "A file of this Tease can't be read, so the Tease can't start. The creator of this Tease needs to fix the file."
            : "This Tease contains an error, so the Tease can't start. The creator of this Tease needs to fix the error.",
          problems: errors,
        };
        return;
      }
      const candidate = async (
        found: OpenedRelease,
      ): Promise<PreparedRelease | "refused" | "unanswered"> => {
        const next = await prepareLoaded(player, found.loaded, true);
        switch (next.kind) {
          case "notCompiled":
            return "refused";
          case "refused":
            return next.definitive ? "refused" : "unanswered";
          case "prepared":
            return {
              start: startOf(next),
              sources: sourcesOf(next),
              remember: () => {
                found.adopt();
                identity.value = next.identity;
                if (next.identity.title !== null) player.rememberScriptName(next.identity.title);
                next.remember();
              },
            };
        }
      };
      const startOf = (held: Extract<Preparation, { kind: "prepared" }>): PlayerSessionStart => ({
        plan: held.plan,
        issuer: held.issuer,
        camera: held.camera,
        options: () => ({
          ...player.scriptStorageOptions(),
          // Captured at Start: the session keeps this zone, presentation, and clock until a Continue.
          ...player.temporalCapture(),
          ...(host.playerProfile === undefined ? {} : { playerProfile: host.playerProfile }),
        }),
        ...(openRelease === undefined
          ? {}
          : {
              openRelease: async (name: ReleaseName) => {
                try {
                  const found = await openRelease(name);
                  return found === null ? "gone" : await candidate(found);
                } catch (error) {
                  return error instanceof RefusedPublishedScript ? "refused" : "unanswered";
                }
              },
            }),
        ...(latest === undefined
          ? {}
          : {
              fresh: () => {
                // Read at the press; prepared as a candidate (`remember`) once the Start goes on.
                const reading = latest();
                void reading.catch(() => {});
                return async (owns) => {
                  const found = await reading;
                  if (found === null || !owns()) return null;
                  const next = await candidate(found);
                  if (!owns()) return null;
                  if (typeof next === "string")
                    throw new PlayroomLoadError("The latest release of this Tease can't start.");
                  return next;
                };
              },
            }),
      });
      player
        .prepareScript(prepared.plan, startOf(prepared), sourcesOf(prepared), refused)
        .catch((error: unknown) => {
          // Preparing the start page is the Playroom's own work: its exception is the Playroom error stop, once.
          if (!endsQuietly(error)) player.reportHostError(error);
        });
    })
    // A Worker lost meanwhile is the Playroom's error stop instead, which `bridgeLost` reports.
    .catch((error: unknown) => {
      if (endsQuietly(error)) return;
      failure.value = openingFailure(error);
    });
  return { failure, identity };
}

function sourcesOf(held: {
  readonly files: readonly { readonly path: string; readonly source: string }[];
}): ReadonlyMap<string, string> {
  return new Map(held.files.map((file) => [file.path, file.source]));
}

/**
 * Loads the loaded generated build in the engine's host, or gives the published script's diagnostics; a `candidate`'s
 * preparation is remembered for a replacement only by its `remember`.
 */
async function prepareLoaded(
  player: PlayerSessionHost,
  loaded: Awaited<ReturnType<ScriptHost["load"]>>,
  candidate = false,
): Promise<Preparation> {
  if ("generated" in loaded) {
    const { identity, files, packageId, plan, build } = loaded.generated;
    const prepared = candidate
      ? await player.prepareCandidatePackage(packageId, plan, build)
      : { ...(await player.prepareGeneratedPackage(packageId, plan, build)), remember: () => {} };
    const reply = prepared.result;
    switch (reply.kind) {
      case "prepared":
        return preparation(reply, prepared.issuer, identity, files, prepared.remember);
      case "invalid":
        return { kind: "refused", problems: reply.errors, definitive: true };
      case "incompatible":
      case "unreadable":
        return {
          kind: "refused",
          problems: [{ message: reply.message }],
          definitive: reply.kind === "incompatible",
        };
      case "notCompiled":
        throw new PlayroomLoadError("A generated build prepared as a compilation.");
    }
  }
  const { identity, result } = loaded.published;
  return { kind: "notCompiled", diagnostics: result.diagnostics, identity };
}

/**
 * A prepared plan with what Start needs of `prepare`'s reply: its token, the host that gave it, and its camera fact
 * (`PlanMetadata`).
 */
function preparation(
  reply: { readonly plan: string; readonly metadata: { readonly camera: boolean } },
  issuer: PlayerBridge,
  identity: ScriptIdentity,
  files: readonly { readonly path: string; readonly source: string }[],
  remember: () => void,
): Preparation {
  return {
    kind: "prepared",
    plan: reply.plan,
    issuer,
    camera: reply.metadata.camera,
    identity,
    files,
    remember,
  };
}

/**
 * The card of a Tease whose loading failed with `error`, its message, where it has one, under Technical details
 * (#4301): not found for a `MissingTease`, the Playroom's error for a form `isPlayroomError` admits, else the loading
 * failure's sentence.
 */
function openingFailure(error: unknown): ScriptFailure {
  const message = error instanceof Error ? error.message : String(error);
  const problems = message === "" ? [] : [{ message }];
  if (error instanceof MissingTease) return unopened(NOT_FOUND, problems);
  if (isPlayroomError(error))
    return { title: PLAYROOM_ERROR_TITLE, summary: PLAYROOM_ERROR, problems };
  return unopened(LOADING_FAILED, problems);
}

/**
 * The Playroom's own errors: its storage read or a reply it cannot use, an engine Worker that did not start, a request
 * the Worker's host refused (`kind: "bridge"`) and a part of the Worker that failed to load (`kind: "worker"`), which no
 * op's error can give. An error's name is no such form.
 */
function isPlayroomError(error: unknown): boolean {
  return (
    error instanceof PlayroomLoadError ||
    error instanceof BridgeStartupError ||
    (error instanceof BridgeRequestError && (error.kind === "bridge" || error.kind === "worker"))
  );
}

function unopened(summary: string, problems: readonly Problem[]): ScriptFailure {
  return { title: UNOPENED_TITLE, summary, problems };
}
