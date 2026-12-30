import type { AssignmentStatement, CallExpression } from "../../ast.js";
import type { BodyChecks, CheckerPlan, PlannedCheck } from "../backend.js";
import type { Caller, Frame } from "./frame.js";
import type { Judgment } from "./judge.js";
import { verify } from "./plan-check.js";
import type { Binding, Body, Step } from "./reach.js";
import type { Walk } from "./walk.js";

// Every written call, even in a skipped default, needs a target. A frame built
// only to judge a declaration needs no code where a call already supplies it.
function emitted(walk: Walk) {
  const frames = new Set<Frame>();
  const covered = new Set<Body>();
  function include(root: Frame) {
    let choice: Frame | undefined;
    const pending = [root];
    while (pending.length) {
      const frame = pending.at(-1)!;
      if (frames.has(frame)) {
        pending.pop();
        // Prefer a recursive call's copy to a separate declaration frame.
        if (frame.body === root.body) choice ??= frame;
        continue;
      }
      frames.add(frame);
      covered.add(frame.body);
      walk.graph.work.charge(frame.body, frame.body.steps.length);
      for (const step of frame.body.steps) {
        const target = frame.targets.get(step);
        if (target && !frames.has(target)) pending.push(target);
      }
    }
    return choice!;
  }
  include(walk.main);
  const fallback: Frame[] = [];
  for (const frame of walk.frames)
    if (!frame.parent && !covered.has(frame.body)) fallback.push(include(frame));
  // An uncalled function may call one we already included on its own. Visit
  // these roots in reverse, so the caller supplies the body in that case too.
  if (fallback.length) {
    frames.clear();
    covered.clear();
    include(walk.main);
    for (const frame of fallback.reverse()) if (!covered.has(frame.body)) include(frame);
  }
  return frames;
}

const arrayKey = Symbol(),
  objectKey = Symbol();
type Key = Map<unknown, Key>;
function part(key: Key, value: unknown): Key {
  let next = key.get(value);
  if (!next) key.set(value, (next = new Map()));
  return next;
}

// Index exact checks by their fields. Site identity distinguishes two uses
// starting at the same offset. A check list's order has no significance.
function keyOf(index: Key, item: PlannedCheck) {
  let key = part(part(index, item.site), item.on === "edge" ? item.side : item.on);
  const pending: unknown[] = [item.check];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      key = part(part(key, arrayKey), value.length);
      for (const child of value) pending.push(child);
    } else if (value !== null && typeof value === "object") {
      const fields = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      key = part(part(key, objectKey), fields.length);
      for (const [name, child] of fields) {
        key = part(key, name);
        pending.push(child);
      }
    } else key = part(key, value);
  }
  return key;
}

type Group = Set<Frame>;

// Hopcroft refinement. Distinguish frames first by their own checks, then
// by which groups a call or button at the same step reaches. A split of an
// already processed group only has to send its smaller half back to callers.
function partition(frames: Set<Frame>, judgment: Judgment) {
  const groupOf = new Map<Frame, Group>();
  const todo = new Set<Group>();
  const incoming = new Map<Frame, Caller[]>();
  for (const siblings of Map.groupBy(frames, (f) => f.body).values()) {
    const group = new Set(siblings);
    todo.add(group);
    for (const frame of siblings) groupOf.set(frame, group);
  }
  const split = (sources: Frame[]) => {
    for (const [group, members] of Map.groupBy(sources, (f) => groupOf.get(f)!)) {
      if (members.length === group.size) continue;
      const other = new Set(members);
      for (const frame of members) {
        group.delete(frame);
        groupOf.set(frame, other);
      }
      todo.add(todo.has(group) || other.size <= group.size ? other : group);
    }
  };

  const index: Key = new Map();
  const checks = new Map<Key, Frame[]>();
  for (const frame of frames) {
    const own = judgment.checks.get(frame)!;
    frame.walk.graph.work.charge(frame.body, 1 + own.length + frame.targets.size);
    if (groupOf.get(frame)!.size === 1) continue;
    for (const item of own) {
      const key = keyOf(index, item);
      let list = checks.get(key);
      if (!list) checks.set(key, (list = []));
      list.push(frame);
    }
    for (const [step, target] of frame.targets) {
      let callers = incoming.get(target);
      if (!callers) incoming.set(target, (callers = []));
      callers.push({ frame, step });
    }
  }
  for (const members of checks.values()) split(members);
  for (const group of todo) {
    todo.delete(group);
    const at = new Map<Step, Frame[]>();
    for (const target of group)
      for (const { frame, step } of incoming.get(target) ?? []) {
        frame.walk.graph.work.charge(frame.body);
        let list = at.get(step);
        if (!list) at.set(step, (list = []));
        list.push(frame);
      }
    for (const members of at.values()) split(members);
  }
  return groupOf;
}

export function bodies(walk: Walk, judgment: Judgment): CheckerPlan {
  const program = walk.main.body.source;
  if (program.kind !== "program") throw new Error("Missing root program");
  if (!judgment.diagnostics.some((d) => d.severity === "error")) walk.verify();
  const groups = partition(emitted(walk), judgment);
  const primary = [walk.main];
  const extra: Frame[] = [];
  const seen = new Set<Group>();
  const byBody = Map.groupBy(walk.frames, (frame) => frame.body);
  for (const body of walk.graph.functions.values()) {
    let first = true;
    for (const frame of byBody.get(body) ?? []) {
      const group = groups.get(frame);
      if (!group || seen.has(group)) continue;
      seen.add(group);
      (first ? primary : extra).push(frame);
      first = false;
    }
    if (first) throw new Error("Function has no emitted body");
  }
  const frames = primary.concat(extra);
  const ids = new Map(frames.map((frame, id) => [groups.get(frame)!, id]));
  const assignments = new Map<AssignmentStatement, Binding["site"]>();
  const open: Set<object>[] = [];
  for (const body of walk.graph.bodies)
    for (const step of body.steps)
      if (step.statement?.kind === "assignmentStatement" && step.write)
        assignments.set(step.statement, step.write.site);
  function publish(frame: Frame): BodyChecks {
    const permitted = new Set<object>();
    open.push(permitted);
    const checks: PlannedCheck[] = [];
    const targets = new Map<CallExpression, number>();
    const blocks = [frame];
    for (const block of blocks) {
      for (const site of judgment.open.get(block)!) permitted.add(site);
      for (const item of judgment.checks.get(block)!) checks.push(item);
      for (const [step, target] of block.targets) {
        if (step.button) blocks.push(target);
        else if (step.node.kind === "callExpression")
          targets.set(step.node, ids.get(groups.get(target)!)!);
        else throw new Error("Unexpected body target");
      }
    }
    return { checks, targets };
  }
  const root = publish(walk.main);
  const functions = frames.slice(1).map((frame) => {
    const declaration = frame.body.source;
    if (declaration.kind !== "functionDeclaration") throw new Error("Missing function declaration");
    return { ...publish(frame), declaration };
  });
  walk.graph.work.finish();
  return {
    root,
    functions,
    verify: (plan) =>
      verify(
        plan,
        root,
        functions,
        program,
        (id, site, actual) => {
          if (!actual && site.on !== "stop" && site.on !== "edge" && !open[id]!.has(site.site))
            throw new Error("Missing " + site.on + " check at " + site.site.span.start.offset);
        },
        assignments,
      ),
  };
}
