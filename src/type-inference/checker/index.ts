/** The type checker of ADR 0044 as the compiler asks it. */
import type { Diagnostic } from "../../diagnostics.js";
import type { TypeAnalysisBackend, TypeAnalysisRequest, TypeCheckResult } from "../backend.js";
import { beforeOf } from "./before/before.js";
import { Found } from "./faults/fault.js";
import { Faults } from "./faults/faults.js";
import { KindTable } from "./kinds.js";
import { told } from "./messages/verdicts.js";
import { Places } from "./places/pass.js";
import { Reader } from "./reader.js";
import { Standing } from "./standing/standing.js";

export interface CheckerOptions {
  /** `warnings`: an error is told as a warning, so that a wrong script has a plan to play. */
  readonly errors: "errors" | "warnings";
  /** A number from 0 up to 1 wherever the order of the work is free; left out, the checker's own order. */
  readonly order?: () => number;
}

export function checker({ errors, order = undefined }: CheckerOptions): TypeAnalysisBackend {
  return {
    name: "checker",
    analyze: (request) => {
      const own = diagnosticsOf(request, order ?? null);
      const diagnostics = own.map((each) =>
        errors === "errors" ? each : each.map((one) => ({ ...one, severity: "warning" as const })),
      );
      return {
        checked: resultOf(diagnostics),
        facts: () => {
          throw new TypeError("The checker has no facts to compare with those of another one.");
        },
      };
    },
  };
}

function diagnosticsOf(
  { files, options }: TypeAnalysisRequest,
  order: (() => number) | null,
): readonly (readonly Diagnostic[])[] {
  const table = new KindTable();
  const names = new Set([...(options.globals ?? []), ...(options.builtins ?? [])]);
  const reader = new Reader(table, files, names);
  const script = reader.read();
  const before = beforeOf(script);
  const places = new Places(script, before, table, reader.fixed, order);
  const standing = new Standing(before, places, table, [places.main], order);
  const spare = new Standing(before, places, table, places.uncalled, order);
  const found = new Found();
  const started = new Faults(standing, found, table, false);
  started.in(places.started);
  const uncalled = new Faults(spare, found, table, true);
  const read = new Set([...places.started].map(({ body }) => body));
  uncalled.in([...places.live].filter(({ body }) => !read.has(body)));
  const all = told(found.all, [...started.broken, ...uncalled.broken], new Map());
  return files.map((_, file) =>
    all.filter((each) => each.file === file).map(({ diagnostic }) => diagnostic),
  );
}

/** What the lowering and the checks behind the plan ask beside the messages. */
const resultOf = (diagnostics: TypeCheckResult["diagnostics"]): TypeCheckResult => ({
  diagnostics,
  runtimeChecks: new Map(),
  formShapes: new Map(),
  ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
  unreachable: new Set(),
  speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
  storageTypes: [],
  known: () => undefined,
  untoldWays: null,
});
