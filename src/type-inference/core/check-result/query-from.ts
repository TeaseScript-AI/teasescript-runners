import {
  globMatches,
  isPathGlob,
  packageGlobProblem,
  packagePathProblem,
} from "../../../project-paths.js";
import type { TypeCheckOptions } from "../../backend.js";
import { staticCode } from "../messages.js";
import type { StaticDiagnostic, StaticErrorRule } from "../result.js";
import type { SliceIndex } from "./slice-index.js";

/**
 * V30 §29, §41: each script query's `from:`, a list's or a `goto tagged` or `call tagged` pick's, that is no package
 * path or glob, or names no file of the project, or only files of declarations, which run nothing: TST006 at the
 * pattern, where the compile was given the project's files. One pattern's answer serves each query that writes it.
 */
export function queryFromProblems(
  index: SliceIndex,
  { scriptCatalog }: TypeCheckOptions,
): StaticDiagnostic[] {
  if (scriptCatalog === undefined) return [];
  let files: ProjectFiles | undefined;
  const answers = new Map<string, FromFault | null>();
  const found: StaticDiagnostic[] = [];
  for (const query of index.tagQueries) {
    const from = query.from;
    if (from === null) continue;
    const { pattern } = from;
    let fault = answers.get(pattern);
    if (fault === undefined) {
      files ??= projectFiles(scriptCatalog);
      fault = fromFault(pattern, files);
      answers.set(pattern, fault);
    }
    if (fault === null) continue;
    const rule: StaticErrorRule =
      "problem" in fault
        ? { rule: "from-path", pattern, problem: fault.problem }
        : {
            rule: query.select === "random" ? "from-transfer" : "from-list",
            pattern,
            reason: fault.reason,
          };
    found.push({
      class: "compile-error",
      kind: "static",
      code: staticCode(rule),
      site: { file: index.fileOf(query), start: from.span.start.offset, end: from.span.end.offset },
      at: query,
      rule,
    });
  }
  return found;
}

/** What is wrong with a `from:` pattern: it is no package path or glob, or no file it names runs anything. */
type FromFault =
  { readonly problem: string } | { readonly reason: "no file" | "declarations only" };

/** The project's paths by their first folder or file name, and whether each runs something (tags, not `null`). */
interface ProjectFiles {
  readonly byFirst: ReadonlyMap<string, readonly string[]>;
  readonly all: readonly string[];
  readonly runs: ReadonlyMap<string, boolean>;
}

function projectFiles(catalog: NonNullable<TypeCheckOptions["scriptCatalog"]>): ProjectFiles {
  const byFirst = new Map<string, string[]>();
  for (const { path } of catalog) {
    const first = path.split("/", 1)[0]!;
    const paths = byFirst.get(first);
    if (paths === undefined) byFirst.set(first, [path]);
    else paths.push(path);
  }
  return {
    byFirst,
    all: catalog.map((file) => file.path),
    runs: new Map(catalog.map((file) => [file.path, file.tags !== null])),
  };
}

/**
 * What is wrong with a `from:` pattern over the project's files, or `null`; a pattern whose first name holds no `*`
 * matches only paths that begin with that name, so only that folder's paths are read, every path otherwise.
 */
function fromFault(pattern: string, files: ProjectFiles): FromFault | null {
  const problem = isPathGlob(pattern) ? packageGlobProblem(pattern) : packagePathProblem(pattern);
  if (problem !== null) return { problem };
  const first = pattern.split("/", 1)[0]!;
  const matched = globMatches(
    pattern,
    isPathGlob(first) ? files.all : (files.byFirst.get(first) ?? []),
  );
  if (matched.length === 0) return { reason: "no file" };
  return matched.some((path) => files.runs.get(path) === true)
    ? null
    : { reason: "declarations only" };
}
