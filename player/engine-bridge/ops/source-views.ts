import {
  loadSourceDebugSidecar,
  type SourceDebugFile,
  type SourceDebugSidecar,
} from "../../../src/playback.js";
import type { CodeLine, DrawCode } from "../../debug/draw-code.js";
import type { FileCode } from "../../debug/random-draw-code.js";
import type { HeldBuild } from "../../runtime/generated-runner.js";
import { exactly, isRecord, isStringArray } from "../argument-checks.js";
import type { PlayerOpsContext } from "../player-ops.js";
import type { BridgeOp, BridgeOps } from "../worker-host.js";
import { loadWorkerPart } from "../worker-part.js";

/*
 * The ops that render a script's code, here in the Worker, so that the Playroom's page holds no parser. `drawCode`
 * renders a draw's file for Debug from the source debug sidecar served with its plan's debug form, `codeLines` earlier
 * outcomes as code, and `sourceLine` the line a session stopped at, for the stop dialog, from the source the page has.
 */

/**
 * The source debug sidecar served with a plan's debug form, made once with the form's load: its text until a draw
 * first asks, then the sidecar the loader accepted for the held build's plan, if any, and the file of the latest draw,
 * as a file's draws often follow each other.
 */
export class DrawCodeSource {
  readonly #build: Pick<HeldBuild, "plan" | "facts">;
  #text: string | null;
  #sidecar: SourceDebugSidecar | null = null;
  #latest: FileCode | null = null;

  constructor(text: string, build: Pick<HeldBuild, "plan" | "facts">) {
    this.#text = text;
    this.#build = build;
  }

  /** The file `path` of the sidecar, if the loader accepts it for the plan. */
  file(path: string): SourceDebugFile | undefined {
    if (this.#text !== null) {
      const { plan, facts } = this.#build;
      const load = loadSourceDebugSidecar(
        this.#text,
        plan,
        facts.files.map((each) => each.path),
      );
      this.#text = null;
      this.#sidecar = load.kind === "valid" ? load.sidecar : null;
    }
    return this.#sidecar?.files.find((each) => each.path === path);
  }

  /** `file`'s lines, kept for the next draw of the same file. */
  code(file: SourceDebugFile, make: (file: SourceDebugFile) => FileCode): FileCode {
    if (this.#latest?.file !== file) this.#latest = make(file);
    return this.#latest;
  }
}

/** What `drawCode`'s check admits: the plan, the file's path, and the site's place in it. */
export interface DrawCodeArguments {
  readonly plan: string;
  readonly path: string;
  readonly site: {
    readonly line: number;
    readonly column: number;
    readonly endLine: number;
    readonly endColumn: number;
  };
}

export function sourceViewOps(context: PlayerOpsContext) {
  return {
    drawCode: {
      session: "none",
      checkArguments: (args): args is DrawCodeArguments =>
        isRecord(args) &&
        exactly(args, ["plan", "path", "site"]) &&
        typeof args.plan === "string" &&
        typeof args.path === "string" &&
        isSite(args.site),
      run: async (args) => {
        const { plan, path, site } = args;
        const held = context.plans.get(plan);
        // Its code comes with the plan's debug form, which the page loads before it offers Random draws.
        const source = held?.debugForm.drawCode ?? null;
        const file = source?.file(path);
        if (source === null || file === undefined) return { result: null };
        const { drawCode, fileCode } = await loadWorkerPart(
          "random-draw-code",
          () => import("../../debug/random-draw-code.js"),
          "drawCode",
          "fileCode",
        );
        // A teardown during the import leaves nothing to show.
        if (context.plans.get(plan) !== held) return { result: null };
        return { result: drawCode(source.code(file, fileCode), site) };
      },
    } satisfies BridgeOp<DrawCodeArguments, DrawCode | null, "none">,
    codeLines: {
      session: "none",
      checkArguments: (
        args,
      ): args is { readonly texts: readonly string[]; readonly first: number } =>
        isRecord(args) &&
        exactly(args, ["texts", "first"]) &&
        isStringArray(args.texts) &&
        typeof args.first === "number" &&
        Number.isSafeInteger(args.first),
      run: async (args) => {
        const { texts, first } = args;
        // Nothing to classify loads no tooling.
        if (texts.length === 0) return { result: [] };
        const { outcomeLines } = await loadWorkerPart(
          "random-draw-code",
          () => import("../../debug/random-draw-code.js"),
          "outcomeLines",
        );
        return { result: outcomeLines(texts, first) };
      },
    } satisfies BridgeOp<
      { readonly texts: readonly string[]; readonly first: number },
      readonly CodeLine[],
      "none"
    >,
    sourceLine: {
      session: "none",
      checkArguments: (args): args is { readonly source: string; readonly line: number } =>
        isRecord(args) &&
        exactly(args, ["source", "line"]) &&
        typeof args.source === "string" &&
        isPosition(args.line),
      run: async ({ source, line }) => {
        const { sourceLine } = await loadWorkerPart(
          "random-draw-code",
          () => import("../../debug/random-draw-code.js"),
          "sourceLine",
        );
        return { result: sourceLine(source, line) };
      },
    } satisfies BridgeOp<
      { readonly source: string; readonly line: number },
      CodeLine | null,
      "none"
    >,
  } satisfies BridgeOps;
}

const isPosition = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
/** A random site's place in its file, as `PlanMetadata.randomSites` gives it: the fields the code reads. */
const isSite = (value: unknown): boolean =>
  isRecord(value) &&
  ["line", "column", "endLine", "endColumn"].every((key) => isPosition(value[key]));
