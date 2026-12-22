import type { SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import { siteKey } from "../program.js";
import type { CoreDiagnostic } from "../result.js";

/** The analysis's diagnostics, then the warnings its stop deferred, by site: the one place a statement asks about them. */
export interface DiagnosticSites {
  /** The diagnostics at exactly a site, in that order. */
  at(site: SourceSite): readonly CoreDiagnostic[];
  /** Whether a compile error lies inside a site, its ends included. */
  erredWithin(site: SourceSite): boolean;
  /**
   * Whether a compile error starts inside a site, before its end, wherever the error ends: also one of an expression
   * that begins with the site, as `5 seconds` begins with `5`.
   */
  erredStartingWithin(site: SourceSite): boolean;
}

const SITES = new WeakMap<Answers, DiagnosticSites>();

/** A file's compile errors by start, and the least end of those from each on. */
interface FileErrors {
  readonly starts: number[];
  readonly least: number[];
}

/**
 * Built once per analysis. Work (`messageWork`): a unit per diagnostic, and a file's compile errors sorted by start
 * with the least end from each on; `at` a unit and one per diagnostic it gives, either `erred` question one per search
 * step.
 */
export function diagnosticSites(answers: Answers): DiagnosticSites {
  const built = SITES.get(answers);
  if (built !== undefined) return built;
  const all = answers.diagnostics;
  answers.messageWork(all.length);
  const bySite = new Map<string, CoreDiagnostic[]>();
  const errors = new Map<number, { readonly start: number; readonly end: number }[]>();
  for (const diagnostic of all) {
    const key = siteKey(diagnostic.site);
    const at = bySite.get(key);
    if (at === undefined) bySite.set(key, [diagnostic]);
    else at.push(diagnostic);
    if (diagnostic.class !== "compile-error") continue;
    const file = errors.get(diagnostic.site.file);
    const span = { start: diagnostic.site.start, end: diagnostic.site.end };
    if (file === undefined) errors.set(diagnostic.site.file, [span]);
    else file.push(span);
  }
  const files = new Map<number, FileErrors>();
  for (const [file, spans] of errors) {
    answers.messageWork(spans.length * Math.ceil(Math.log2(spans.length + 2)));
    spans.sort((a, b) => a.start - b.start);
    const least: number[] = new Array<number>(spans.length);
    for (let i = spans.length - 1, end = Infinity; i >= 0; i -= 1)
      least[i] = end = Math.min(end, spans[i]!.end);
    files.set(file, { starts: spans.map((span) => span.start), least });
  }
  const firstErrorAtOrAfter = (
    site: SourceSite,
  ): { readonly file: FileErrors | undefined; readonly index: number } => {
    const file = files.get(site.file);
    let steps = 1;
    let low = 0;
    for (let high = file?.starts.length ?? 0; low < high; steps += 1) {
      const middle = (low + high) >> 1;
      if (file!.starts[middle]! < site.start) low = middle + 1;
      else high = middle;
    }
    answers.messageWork(steps);
    return { file, index: low };
  };
  const sites: DiagnosticSites = {
    at(site) {
      const found = bySite.get(siteKey(site)) ?? [];
      answers.messageWork(1 + found.length);
      return found;
    },
    erredWithin(site) {
      const { file, index } = firstErrorAtOrAfter(site);
      // (the least end of the errors that start at or after the site's start)
      return file !== undefined && index < file.least.length && file.least[index]! <= site.end;
    },
    erredStartingWithin(site) {
      const { file, index } = firstErrorAtOrAfter(site);
      return file !== undefined && index < file.starts.length && file.starts[index]! < site.end;
    },
  };
  SITES.set(answers, sites);
  return sites;
}
