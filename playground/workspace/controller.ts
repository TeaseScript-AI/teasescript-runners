import {
  compileProject,
  type ProjectDiagnostic,
  type ProjectSourceFile,
} from "../../src/compiler.js";
import type { ProjectImageFile } from "../../src/image-catalog.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { MAIN_FILE_PATH, type UnreadablePackageFile } from "../../src/project-paths.js";

export interface WorkspaceDiagnostic {
  /** The server's path of the project file, or the image, the diagnostic belongs to, and what a script calls it. */
  readonly path: string;
  readonly name: string;
  readonly code: string;
  readonly message: string;
  readonly line: number;
  readonly column: number;
  readonly length: number;
}

/** A compilation: its diagnostics, and its plan, or `null` when the source has errors. */
export interface WorkspaceResult {
  readonly diagnostics: readonly WorkspaceDiagnostic[];
  readonly plan: InstructionPlan | null;
}

export interface WorkspaceCompileOptions {
  /** The package images that tag queries search. */
  readonly images?: readonly ProjectImageFile[];
  /** The paths of the package's sounds and videos. */
  readonly media?: readonly string[];
  /** The package files and folders that the server could not read, which compiling reports. */
  readonly unreadableFiles?: readonly UnreadablePackageFile[];
}

/** Compiles one source as the `main.tease` of a one-file project. */
export function compileWorkspaceSource(
  source: string,
  options: WorkspaceCompileOptions = {},
): WorkspaceResult {
  assertWorkspaceSource(source);
  return compileWorkspaceProject([{ path: MAIN_FILE_PATH, source }], options);
}

/** Compiles the files of a project into one plan, which starts at the top of `main.tease`. */
export function compileWorkspaceProject(
  files: readonly ProjectSourceFile[],
  options: WorkspaceCompileOptions = {},
): WorkspaceResult {
  const { images, media, unreadableFiles } = options;
  const compilation = compileProject(files, {
    ...(images === undefined ? {} : { images }),
    ...(media === undefined ? {} : { media }),
    ...(unreadableFiles === undefined ? {} : { unreadableFiles }),
  });
  return Object.freeze({
    diagnostics: diagnostics(compilation.diagnostics),
    plan: compilation.plan,
  });
}

function assertWorkspaceSource(source: unknown): asserts source is string {
  if (typeof source !== "string") throw new TypeError("Workspace source must be UTF-8 text.");
}

/** Decodes locally imported source without silently replacing malformed UTF-8 bytes. */
export function decodeWorkspaceSourceBytes(bytes: ArrayBuffer): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function diagnostics(values: readonly ProjectDiagnostic[]): readonly WorkspaceDiagnostic[] {
  return values.map((value) =>
    Object.freeze({
      path: value.path,
      name: value.name,
      code: value.code,
      message: value.message,
      line: value.span.start.line + 1,
      column: value.span.start.column + 1,
      length: value.span.end.offset - value.span.start.offset,
    }),
  );
}
