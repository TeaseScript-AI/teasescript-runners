import type { CallExpression } from "../../ast.js";
import type { BodyChecks, CheckerPlan, PlannedCheck } from "../backend.js";
import type { TypePlan } from "../../plan/model.js";
import type { Judgment } from "./judge.js";
import type { Frame, Walk } from "./walk.js";
import { verify } from "./plan-check.js";
import { checkType, join, NONE } from "./values.js";

// DEPTH: compiler.core-value-depth. Only item types and unions of them occur here.
function equalType(a: TypePlan, b: TypePlan): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "union")
    return (
      b.kind === "union" &&
      a.members.length === b.members.length &&
      a.members.every((m, i) => equalType(m, b.members[i]!))
    );
  if (a.kind === "list")
    return (
      b.kind === "list" &&
      (a.element === b.element || (!!a.element && !!b.element && equalType(a.element, b.element)))
    );
  return true;
}

interface Region {
  frame: Frame;
  checks: PlannedCheck[];
  calls: Map<CallExpression, Frame>;
  hash: number;
}

// DEPTH: compiler.core-value-depth. Only a bucket index, a match still compares exact types.
function mix(hash: number, type: TypePlan): number {
  hash = Math.imul(hash, 31) + type.kind.charCodeAt(0) + type.kind.length;
  if (type.kind === "list" && type.element) return mix(hash, type.element);
  if (type.kind === "union") for (const member of type.members) hash = mix(hash, member);
  return hash;
}

function region(frame: Frame, judged: Judgment): Region {
  const checks: PlannedCheck[] = [];
  const calls = new Map<CallExpression, Frame>();
  const blocks = [frame];
  for (const block of blocks) {
    for (const entry of judged.checks.get(block)!) checks.push(entry);
    for (const [step, target] of block.calls)
      if (step.node.kind === "callExpression") calls.set(step.node, target);
    for (const child of block.handlers.values()) blocks.push(child);
  }
  let hash = 0;
  for (const entry of checks) hash = mix(hash + Number(!!entry.check.proved), entry.check.type);
  return { frame, checks, calls, hash };
}

function equivalent(a: Region, b: Region, ids: Map<Frame, number>): boolean {
  a.frame.walk.graph.work.charge(a.frame.body, 1 + a.calls.size + a.checks.length);
  if (a.frame.body !== b.frame.body || a.checks.length !== b.checks.length) return false;
  for (const [site, target] of a.calls)
    if (ids.get(target) !== ids.get(b.calls.get(site)!)) return false;
  return a.checks.every((entry, index) => {
    const other = b.checks[index]!;
    return (
      entry.site === other.site &&
      entry.on === other.on &&
      entry.check.proved === other.check.proved &&
      equalType(entry.check.type, other.check.type)
    );
  });
}

// Split a class only when its checks differ or it now calls different classes. This also handles a ring of callers.
export function bodies(walk: Walk, judged: Judgment): CheckerPlan {
  const roots = [...judged.checks.keys()].filter((frame) => !frame.parent && frame !== walk.main);
  const byBody = Map.groupBy(roots, (frame) => frame.body);
  let groups = walk.graph.bodies
    .filter((b) => byBody.has(b))
    .map((b) => byBody.get(b)!.map((frame) => region(frame, judged)));
  const ids = new Map<Frame, number>();
  for (;;) {
    for (const [index, group] of groups.entries())
      for (const item of group) ids.set(item.frame, index + 1);
    const next: Region[][] = [];
    for (const group of groups) {
      if (group.length === 1) {
        next.push(group);
        continue;
      }
      const split = new Map<number, Region[][]>();
      for (const item of group) {
        walk.graph.work.charge(item.frame.body, 1 + item.calls.size + item.checks.length);
        let hash = item.hash;
        for (const target of item.calls.values()) hash = Math.imul(hash, 31) + ids.get(target)!;
        let buckets = split.get(hash);
        if (!buckets) split.set(hash, (buckets = []));
        const found = buckets.find((bucket) => equivalent(item, bucket[0]!, ids));
        if (found) found.push(item);
        else {
          const bucket = [item];
          buckets.push(bucket);
          next.push(bucket);
        }
      }
    }
    if (next.length === groups.length) break;
    groups = next;
  }
  const compile = ({ checks, calls }: Region): BodyChecks => ({
    checks,
    targets: new Map([...calls].map(([site, target]) => [site, ids.get(target)!])),
  });
  const separate = new Set(
    [...Map.groupBy(groups, (g) => g[0]!.frame.body)]
      .filter(([, gs]) => gs.length > 1)
      .map(([body]) => body),
  );
  const result: CheckerPlan = {
    root: compile(region(walk.main, judged)),
    functions: groups.map((group) => {
      const first = group[0]!;
      const declaration = first.frame.body.source;
      if (declaration.kind !== "functionDeclaration")
        throw new Error("Expected an author function.");
      // After defaults run, an entry can check the values the selected body accepts.
      if (separate.has(first.frame.body))
        for (const step of first.frame.body.steps) {
          if (step.action !== "parameter" || step.node.kind !== "functionParameter") continue;
          const type = checkType(
            group.reduce((sum, item) => join(sum, item.frame.saved(step)), NONE),
          );
          if (type)
            first.checks.push({
              on: "entry",
              site: step.node,
              check: { type, place: "Parameter '" + step.node.name.name + "'", proved: true },
            });
        }
      return { ...compile(first), declaration };
    }),
    verify: (plan) => verify(plan, result, walk.graph.bodies),
  };
  return result;
}
