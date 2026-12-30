import type { Binding, Body, Reach, Step } from "./reach.js";
import { cut, depthOf, type Value } from "./values.js";

type Point = Binding | Step | Body;
interface Edge {
  readonly from: Vertex;
  readonly gain: number;
}
interface Vertex {
  readonly point: Point;
  readonly inputs: Edge[];
  readonly outputs: Vertex[];
  depth: number;
}

// A successful store into a fully written type cannot add another level.
// A bare list can still carry any depth from its source.
function fixedDepth(type: Value | undefined): boolean {
  if (!type) return false;
  const todo = [type];
  for (const level of todo)
    for (const x of level)
      if ("item" in x) {
        if (!x.item.length) return false;
        todo.push(x.item);
      }
  return true;
}

/** One edge per movement of a value. A list adds a level, a projection
 * takes one away. Arithmetic and tests do not forward collections. */
export class Cycles {
  readonly #limits = new Map<Point, number>();
  constructor(graph: Reach) {
    const vertices = new Map<Point, Vertex>();
    const at = (point: Point) => {
      let vertex = vertices.get(point);
      if (!vertex) {
        vertex = { point, inputs: [], outputs: [], depth: 0 };
        vertices.set(point, vertex);
      }
      return vertex;
    };
    const connect = (source: Point, destination: Point, gain = 0) => {
      const from = at(source),
        to = at(destination);
      from.outputs.push(to);
      to.inputs.push({ from, gain });
    };
    for (const body of graph.bodies) {
      for (const call of body.calls) connect(body, call.call!);
    }
    const recursive = new Set<Point>();
    for (const group of components(vertices.values()))
      for (const v of group) if (group.size > 1 || v.outputs.includes(v)) recursive.add(v.point);
    vertices.clear();
    for (const body of graph.bodies) {
      for (const step of body.steps) {
        if (step.read) connect(step.read, step);
        if (step.write && !fixedDepth(step.write.type)) connect(step, step.write);
        if (step.statement?.kind === "returnStatement" && !fixedDepth(body.result))
          connect(step, body);
        if (step.call) {
          connect(step.call, step);
          for (const [i, arg] of step.inputs.entries()) {
            const param = step.call.names[i];
            if (param && !fixedDepth(param.type)) connect(arg, param);
          }
        }
        const op = step.op.give;
        if (op === "copy" && step.inputs.length) connect(step.inputs[0]!, step);
        if (op === "item") connect(step.inputs[0]!, step, -1);
        if (step.stage === "branch" && step.write) connect(step.before[0]!, step);
        if (op === "list") {
          at(step).depth = 1;
          for (const item of step.inputs) connect(item, step, 1);
        }
      }
    }
    for (const group of components(vertices.values())) {
      let largest = 0;
      const candidates = new Set<Vertex>();
      for (const v of group) {
        const p = v.point;
        const body = "body" in p ? p.body : p;
        graph.work.charge(body, 1 + v.inputs.length);
        for (const edge of v.inputs) {
          if (group.has(edge.from)) continue;
          v.depth = Math.max(v.depth, edge.from.depth + edge.gain);
          // The initial value, when given, precedes later stores in the ring.
          if ("site" in p && "node" in edge.from.point && edge.from.point.node === p.site) break;
        }
        if ("site" in p && p.type) v.depth = Math.max(v.depth, depthOf(p.type));
        if ("steps" in p && p.result) v.depth = Math.max(v.depth, depthOf(p.result));
        if (!("op" in p) && v.inputs.some((e) => !group.has(e.from))) candidates.add(v);
        if (!("op" in p)) largest = Math.max(largest, v.depth);
      }
      if (group.size === 1) continue;
      // A positive cycle still improves a longest path after |V| passes.
      // All other components retain their exact (finite) transfer depth.
      let growing = false;
      for (let pass = 0; pass < group.size; pass++) {
        growing = false;
        for (const v of group) {
          const p = v.point;
          graph.work.charge("body" in p ? p.body : p, v.inputs.length);
          for (const e of v.inputs) {
            if (!group.has(e.from) || e.from.depth + e.gain <= v.depth) continue;
            v.depth = e.from.depth + e.gain;
            growing = true;
          }
        }
        if (!growing) break;
      }
      if (!growing) continue;
      const limit = (candidates.size ? largest : 0) + 1;
      for (const v of group) {
        v.depth = limit;
        const p = v.point;
        if ("op" in p) continue;
        if ("site" in p ? p.stores.length > 1 || recursive.has(p.body) : recursive.has(p))
          this.#limits.set(p, limit);
      }
    }
  }

  limit(point: Binding | Body) {
    return this.#limits.get(point);
  }

  bound(point: Binding | Body, v: Value): Value {
    const limit = this.limit(point);
    return limit === undefined ? v : cut(v, limit);
  }
}

// Iterative Kosaraju in dependency order. A long relay of helpers uses
// the same stack space as a single call.
function components(vertices: Iterable<Vertex>): Set<Vertex>[] {
  const order: Vertex[] = [];
  const seen = new Set<Vertex>();
  for (const root of vertices) {
    if (seen.has(root)) continue;
    const stack = [{ vertex: root, next: 0 }];
    seen.add(root);
    while (stack.length) {
      const top = stack.at(-1)!;
      const next = top.vertex.outputs[top.next++];
      if (!next) {
        order.push(top.vertex);
        stack.pop();
      } else if (!seen.has(next)) {
        seen.add(next);
        stack.push({ vertex: next, next: 0 });
      }
    }
  }
  const groups = [];
  for (const root of order.reverse()) {
    if (!seen.delete(root)) continue;
    const members = new Set([root]);
    for (const v of members)
      for (const { from } of v.inputs) if (seen.delete(from)) members.add(from);
    groups.push(members);
  }
  return groups;
}
