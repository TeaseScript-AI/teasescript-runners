import type { Statement } from "../../ast.js";
import { createDiagnostic, type Diagnostic } from "../../diagnostics.js";
import { placeKey } from "../../way-facts.js";
import type { SourceSpan } from "../../source.js";
import {
  NO_CORE_CHECKS,
  type SolvedTypeFacts,
  type TypeAnalysisBackend,
  type TypeCheckResult,
} from "../backend.js";
import { bodies } from "./bodies.js";
import { describe } from "./contracts.js";
import { NotTaken } from "./forms.js";
import type { Frame } from "./frame.js";
import { judge } from "./judge.js";
import { reach } from "./reach.js";
import { Walk } from "./walk.js";

function location(node: { span: SourceSpan }) {
  return { file: 0, start: node.span.start.offset, end: node.span.end.offset };
}

function solved(frames: readonly Frame[]): SolvedTypeFacts {
  const bindings = [],
    values = [],
    reads = [],
    functions = [];
  for (const frame of frames) {
    for (const [binding, place] of frame.places) {
      const node = binding.site;
      bindings.push({
        site: location(node),
        kind: node.kind,
        name: binding.name,
        type: describe(place.value),
      });
    }
    const fn = frame.body.source;
    if (fn.kind === "functionDeclaration") {
      const parameters = fn.parameters.map((_, i) =>
        describe(frame.place(frame.body.names[i]!).value),
      );
      functions.push({
        site: location(fn),
        name: fn.name.name,
        parameters,
        accepted: parameters,
        result: describe(frame.result.written ?? frame.walk.table.get(frame.returns)),
      });
    }
    for (const step of frame.body.steps) {
      if (!step.expression) continue;
      const { node, read } = step;
      const site = location(node);
      values.push({ site, kind: node.kind, type: describe(frame.value(step)) });
      if (node.kind === "identifier")
        reads.push({ site, name: node.name, binding: read ? location(read.site) : null });
    }
  }
  return { bindings, values, reads, functions, speakers: [], storage: [], uncheckedProperties: [] };
}

export const checkerBackend: TypeAnalysisBackend = {
  name: "checker",
  analyze(request) {
    request.onFile?.(0);
    const messages: Diagnostic[][] = request.files.map(() => []);
    const cannotRun = new Set<string>(),
      unreachable = new Set<Statement>();
    const common: TypeCheckResult = {
      diagnostics: messages,
      formShapes: new Map(),
      runtimeChecks: new Map(),
      storageTypes: [],
      unreachable,
      known: () => undefined,
      speakerFlow: { defaults: new Map(), stores: new Map(), reads: new Map() },
      ways: { paths: new Map(), operands: new Map(), cannotRun },
    };
    try {
      const graph = reach(request);
      const walk = new Walk(graph);
      const judgment = judge(walk);
      messages[0] = judgment.diagnostics;
      const plan = bodies(walk, judgment);
      // A fact about the source must hold in every copy of that source.
      for (const frame of walk.frames)
        for (const step of frame.body.steps) {
          if (!step.statement || walk.reached.has(step)) continue;
          const run = frame.runs(step);
          if (run.kind === "nobody" && (run.reason === "path" || run.reason === "kind"))
            unreachable.add(step.statement);
        }
      for (const node of unreachable) cannotRun.add(placeKey(0, node.span));
      const checked: TypeCheckResult = {
        ...common,
        ways: { ...common.ways, paths: graph.paths },
        known: (e) => graph.known.known(e),
        coreChecks: { ...NO_CORE_CHECKS, checker: plan },
      };
      return { checked, facts: () => solved(walk.frames) };
    } catch (error) {
      if (!(error instanceof NotTaken)) throw error;
      messages[error.file]!.push(createDiagnostic("error", "TSC014", error.message, error.span));
      return { checked: common, facts: () => solved([]) };
    }
  },
};
