// The type core's wrap oracle (#2493): a source's analysis and finished compile by line, so a source whose expressions
// pass through an identity helper compares with its twin, which declares the helper and calls it nowhere.
import { compileProjectWithBackend } from "../../src/compiler.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import { coreOutcome } from "../../src/type-inference/core/backend.js";
import { checkedResult } from "../../src/type-inference/core/check-result/check-result.js";
import { planCheckList } from "./plan-checks.js";
import { coreRequest, type SourceFile } from "./type-core-analysis.js";
import { inMode, type Mode } from "./type-core-oracles-modes.js";
import { firstStop } from "./type-core/emitted-build.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";

/** The identity helper a marked source's expressions pass through. */
const HELPER = "global function pass(given) {\n  return given\n}\n";

/**
 * `marked` after the helper's declaration, each `⟦expression⟧` written as it is (`plain`, the twin), as
 * `pass(expression)` or as `(expression)`: the lines of the three match.
 */
export function markedSource(marked: string, form: "plain" | "pass" | "parentheses"): string {
  const [open, close] = form === "plain" ? ["", ""] : [form === "pass" ? "pass(" : "(", ")"];
  return HELPER + marked.replaceAll("⟦", open).replaceAll("⟧", close);
}

/** A site's start as its file's path and one-based line. */
function lineAt(files: readonly SourceFile[], file: number, offset: number): string {
  const text = files[file]!.source;
  return `${files[file]!.path}:${text.slice(0, offset).split("\n").length}`;
}

/**
 * A source's analysis (`checkedResult`) in `mode`, serialized with every site (`file`, `start`, `end`) as its file's
 * path and line, so offsets the helper's calls move do not differ, a fault without the code it is about (`at`), which
 * holds its parentheses, and a diagnostic's `provenance` as its context word alone: the rest words its message's fix, and
 * a value in parentheses is worded as not read directly (#2493). `null` when the files do not parse or resolve.
 */
export function analysisByLine(
  files: readonly SourceFile[],
  mode: Mode,
  globals?: readonly string[],
): string | null {
  const request = coreRequest(files, globals);
  if (request === null) return null;
  const result = inMode(mode, () => checkedResult(analyseCore(request), request));
  return JSON.stringify(result, (key, value: unknown) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const site = Object.fromEntries(Object.entries(value));
    if (key === "provenance") return site["context"];
    if (key === "at" && "span" in site) return undefined;
    return typeof site["file"] === "number" && typeof site["start"] === "number"
      ? lineAt(files, site["file"], site["start"])
      : value;
  });
}

/**
 * A source's analysis (`checkedResult`) in `mode` by line: each diagnostic's class and code, and each run-time check,
 * a warning's or a boundary check's; `null` when the files do not parse or resolve.
 */
export function checkedByLine(
  files: readonly SourceFile[],
  mode: Mode,
): { readonly errors: readonly string[]; readonly checks: readonly string[] } | null {
  const request = coreRequest(files);
  if (request === null) return null;
  const result = inMode(mode, () => checkedResult(analyseCore(request), request));
  const at = (site: { readonly file: number; readonly start: number }): string =>
    lineAt(files, site.file, site.start);
  return {
    errors: result.diagnostics
      .filter((diagnostic) => diagnostic.class === "compile-error")
      .map((diagnostic) => `${at(diagnostic.site)} ${diagnostic.code}`),
    checks: [
      ...result.diagnostics
        .filter((diagnostic) => diagnostic.class === "warning-runtime-check")
        .map((diagnostic) => `${at(diagnostic.site)} ${diagnostic.code}`),
      ...result.checks.map((check) => `${at(check.site)} ${check.kind}`),
    ],
  };
}

/** What a finished compile gives by line: its diagnostics, its plan's checks and its run's events. */
export interface CompiledByLine {
  readonly diagnostics: readonly string[];
  readonly checks: readonly string[];
  /** The run's said texts and its end, or `null` without a plan. */
  readonly run: readonly string[] | null;
}

/** A source compiled to its end in `mode` with the core past the slice's syntax check (`compiledByLine`). */
function compiled(
  files: readonly SourceFile[],
  mode: Mode,
  globals: readonly string[],
  answers: "refused" | "past",
): ReturnType<typeof compileProjectWithBackend> {
  return inMode(mode, () =>
    compileProjectWithBackend(
      files,
      { globals },
      { name: "core", analyze: (request) => coreOutcome(request, answers) },
    ),
  );
}

/**
 * `files` compiled in `mode`, the core past `coreOutcome`'s syntax check (which refuses a function), and its plan run
 * at zero reading time: diagnostics by path, line, severity and code (a message quotes the expression), checks by line
 * and kind. A waiting run gets the clock a minute later, at most 8 times, so a timer's handler runs. `answers: "past"`
 * also passes the answers' refusals (an author function's list argument, outside the slice yet).
 */
export function compiledByLine(
  files: readonly SourceFile[],
  mode: Mode,
  globals: readonly string[] = ["hostValue"],
  answers: "refused" | "past" = "refused",
  /** The globals' values the run starts with. */
  values: Readonly<Record<string, SerializableRuntimeValue>> = {},
): CompiledByLine {
  const result = compiled(files, mode, globals, answers);
  const diagnostics = result.diagnostics.map(
    (diagnostic) =>
      `${diagnostic.path}:${diagnostic.span.start.line + 1} ${diagnostic.severity} ${diagnostic.code}`,
  );
  if (result.plan === null) return { diagnostics, checks: [], run: null };
  const checks = planCheckList(result.plan).map(({ offset: _offset, end: _end, ...check }) =>
    JSON.stringify(check),
  );
  const plan = result.plan;
  const given = Object.keys(values).length === 0 ? {} : { globals: values };
  const ran = firstStop(plan, given);
  const { session } = ran;
  const events = [...ran.events];
  for (let minute = 1; session.view().status === "waiting" && minute <= 8; minute += 1) {
    events.push(...session.observeTime(minute * 60_000).events);
    events.push(...session.run().events);
  }
  return {
    diagnostics,
    checks,
    run: [
      ...events.flatMap((event) =>
        event.kind === "say"
          ? [`say ${event.text}`]
          : event.kind === "runtimeFailure"
            ? [`${event.code} at line ${event.span.start.line + 1}`]
            : [],
      ),
      session.view().status,
    ],
  };
}

/** `compiledByLine`'s compile, its errors exactly: each by path, span (line and column, from 1), code and message. */
export function compiledErrors(
  files: readonly SourceFile[],
  mode: Mode,
  globals: readonly string[] = ["hostValue"],
  answers: "refused" | "past" = "refused",
): string[] {
  const at = (where: { readonly line: number; readonly column: number }): string =>
    `${where.line + 1}:${where.column + 1}`;
  return compiled(files, mode, globals, answers)
    .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
    .map(
      (diagnostic) =>
        `${diagnostic.path}:${at(diagnostic.span.start)}-${at(diagnostic.span.end)} ${diagnostic.code} ${diagnostic.message}`,
    );
}
