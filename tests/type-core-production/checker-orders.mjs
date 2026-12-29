// Contrast the kept walk with fresh tables and with tracing every step back, without straight stretches.
import assert from "node:assert/strict";
import { parse } from "../../dist/src/parser.js";
import { reach } from "../../dist/src/type-inference/checker/reach.js";
import { Known } from "../../dist/src/type-inference/checker/known.js";
import { same, describe } from "../../dist/src/type-inference/checker/values.js";
import { Walk } from "../../dist/src/type-inference/checker/walk.js";
import { judge } from "../../dist/src/type-inference/checker/judge.js";
import { bodies } from "../../dist/src/type-inference/checker/bodies.js";

function slow(graph, step, name) {
  const sources = new Set();
  const work = new Set(step.before);
  for (const point of work) {
    if (
      point.write === name ||
      (point.filter && point.read === name) ||
      point.action === "entry" ||
      point.call?.writes.has(name) ||
      ((point.waits || point.call?.waits) && graph.shared.has(name))
    )
      sources.add(point.id);
    else for (const previous of point.before) work.add(previous);
  }
  return sources;
}

function checkLinks(graph) {
  const fast = graph.sources.bind(graph);
  graph.sources = (step, name) => {
    const found = fast(step, name);
    assert.deepEqual(
      new Set(found.map((s) => s.id)),
      slow(graph, step, name),
      name.name + " at " + step.id,
    );
    return found;
  };
}

function checkRefresh(frame) {
  const run = frame.run.bind(frame);
  frame.run = () => {
    if (frame.table) return run();
    const publish = run();
    const table = frame.table;
    const refresh = table.refresh.bind(table);
    table.refresh = (ids) => {
      const changes = refresh(ids);
      const fresh = new Known(table.lines);
      for (const id of table.lines.keys())
        if (!same(fresh.get(id), table.get(id))) {
          assert.fail(
            "stale answer at step " +
              id +
              ": " +
              describe(table.get(id)) +
              " instead of " +
              describe(fresh.get(id)),
          );
        }
      return changes;
    };
    return publish;
  };
}

function shuffle(items, random) {
  items[Symbol.iterator] = function () {
    const order = Array.from(this.values());
    for (let n = order.length; n > 1; n--) {
      const i = random(n);
      [order[i], order[n - 1]] = [order[n - 1], order[i]];
    }
    return order.values();
  };
}

function solve(request, seed) {
  const graph = reach(request);
  if (seed === 0) checkLinks(graph);
  const random = (n) => ((seed = Math.imul(seed, 1664525) + 1013904223) >>> 8) % n;
  class Ordered extends Walk {
    create(...args) {
      if (!this.frames.length && seed) {
        shuffle(this.pending, random);
        shuffle(this.offered, random);
      }
      const frame = super.create(...args);
      if (!seed) checkRefresh(frame);
      return frame;
    }
  }
  const walk = new Ordered(graph);
  const judged = judge(walk);
  const plan = bodies(walk, judged);
  return {
    diagnostics: judged.diagnostics,
    plan: [plan.root, ...plan.functions].map((body) => [
      body.declaration?.name.name,
      body.checks.map((entry) => [entry.on, entry.site.span.start.offset, entry.check]),
      [...body.targets].map(([site, target]) => [site.span.start.offset, target]),
    ]),
  };
}

export function orders(source, options, count) {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, []);
  const request = { files: [{ program, path: "main.tease", source }], options };
  const reference = solve(request, 0);
  for (let seed = 1; seed < count; seed++) {
    const actual = solve(request, seed);
    assert.deepEqual(actual, reference, "order " + seed);
  }
  return reference.diagnostics;
}
