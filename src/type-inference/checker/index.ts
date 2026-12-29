import { createDiagnostic, type Diagnostic } from "../../diagnostics.js";
import type { SourceSpan } from "../../source.js";
import {
  NO_CORE_CHECKS,
  type SolvedTypeFacts,
  type TypeAnalysisBackend,
  type TypeCheckResult,
} from "../backend.js";
import { NotTaken } from "./graph.js";
import { reach } from "./reach.js";
import { Walk, type Frame } from "./walk.js";
import { describe } from "./values.js";
import { judge } from "./judge.js";
import { bodies } from "./bodies.js";

const site = ({ span }: { span: SourceSpan }) => ({
  file: 0,
  start: span.start.offset,
  end: span.end.offset,
});

function facts(frames: Frame[]): SolvedTypeFacts {
  const ordered = <T extends { site: { start: number; end: number } }>(all: T[]) =>
    all.sort((a, b) => a.site.start - b.site.start || a.site.end - b.site.end);
  return {
    bindings: ordered(
      frames.flatMap((frame) =>
        [...frame.locals].map(([binding, place]) => ({
          site: site(binding.declaration),
          kind: binding.declaration.kind,
          name: binding.name,
          type: describe(place.type),
        })),
      ),
    ),
    values: ordered(
      frames.flatMap((frame) =>
        frame.body.steps.flatMap((step) =>
          step.expression
            ? [{ site: site(step.node), kind: step.node.kind, type: describe(frame.value(step)) }]
            : [],
        ),
      ),
    ),
    reads: ordered(
      frames.flatMap((frame) =>
        frame.body.steps.flatMap((step) =>
          step.node.kind === "identifier"
            ? [
                {
                  site: site(step.node),
                  name: step.node.name,
                  binding: step.read ? site(step.read.declaration) : null,
                },
              ]
            : [],
        ),
      ),
    ),
    functions: ordered(
      frames.flatMap((frame) => {
        const node = frame.body.source;
        if (node.kind !== "functionDeclaration") return [];
        const parameters = [...frame.locals.values()]
          .slice(0, node.parameters.length)
          .map((p) => describe(p.type));
        return [
          {
            site: site(node),
            name: node.name.name,
            parameters,
            accepted: parameters,
            result: describe(frame.result),
          },
        ];
      }),
    ),
    speakers: [],
    storage: [],
    uncheckedProperties: [],
  };
}

export const checker: TypeAnalysisBackend = {
  name: "checker",
  analyze(request) {
    request.onFile?.(0);
    const diagnostics: Diagnostic[][] = request.files.map(() => []);
    const empty: TypeCheckResult = {
      diagnostics,
      runtimeChecks: new Map(),
      formShapes: new Map(),
      storageTypes: [],
      known: () => undefined,
      speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
      ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
      unreachable: new Set(),
    };
    try {
      const graph = reach(request);
      const walk = new Walk(graph);
      const judged = judge(walk);
      diagnostics[0] = judged.diagnostics;
      const chosen = bodies(walk, judged);
      graph.work.finish();
      const checked: TypeCheckResult = {
        ...empty,
        ways: graph.ways,
        unreachable: graph.unreachable,
        known: (expr) => graph.constants.known(expr),
        coreChecks: { ...NO_CORE_CHECKS, checker: chosen },
      };
      return { checked, facts: () => facts([...judged.checks.keys()]) };
    } catch (error) {
      if (!(error instanceof NotTaken)) throw error;
      diagnostics[error.file]!.push(createDiagnostic("error", "TSC014", error.message, error.span));
      return { checked: empty, facts: () => facts([]) };
    }
  },
};
