// ADR 0033 §§3–5. Compare incremental solving with a fresh start each round,
// compact Flow with one feed per step, and several schedules of the same work.
import assert from "node:assert/strict";
import { parse } from "../../dist/src/parser.js";
import { reach } from "../../dist/src/type-inference/checker/reach.js";
import { Flow } from "../../dist/src/type-inference/checker/flow.js";
import { NotTaken } from "../../dist/src/type-inference/checker/forms.js";
import { brought, join, NONE, same } from "../../dist/src/type-inference/checker/values.js";
import { CallKinds } from "../../dist/src/type-inference/checker/kinds.js";
import { Walk } from "../../dist/src/type-inference/checker/walk.js";
import { judge } from "../../dist/src/type-inference/checker/judge.js";
import { bodies } from "../../dist/src/type-inference/checker/bodies.js";

function compareRounds(table) {
  // Keep the definitions, never their answers. A forward pass plus the
  // backward edges avoids rebuilding the table's sets on every round.
  const lines = [];
  const users = [];
  const append = table.append.bind(table);
  const replace = table.replace.bind(table);
  const include = table.include.bind(table);
  const solve = table.solve.bind(table);
  function put(id, line) {
    for (const input of lines[id]?.inputs ?? []) users[input].delete(id);
    lines[id] = line.aggregate ? { aggregate: true, inputs: [...line.inputs] } : line;
    for (const input of line.inputs) users[input].add(id);
  }
  table.append = (added) => {
    const base = lines.length;
    for (const _ of added) users.push(new Set());
    for (const [i, line] of added.entries()) put(base + i, line);
    return append(added);
  };
  table.replace = (id, line) => {
    put(id, line);
    replace(id, line);
  };
  table.include = (id, input) => {
    if (!users[input].has(id)) lines[id].inputs.push(input);
    users[input].add(id);
    return include(id, input);
  };
  table.solve = (changed) => {
    solve(changed);
    assert.equal(lines.length, table.size);
    const fresh = new Array(lines.length).fill(NONE);
    const read = (input) => fresh[input];
    const pending = new Set();
    function visit(id, through) {
      const line = lines[id];
      const next = line.aggregate
        ? line.inputs.reduce((all, i) => join(all, read(i)), NONE)
        : line.evaluate(read);
      if (same(fresh[id], next)) return;
      fresh[id] = next;
      for (const user of users[id]) if (user <= through) pending.add(user);
    }
    for (let i = 0; i < lines.length; i++) visit(i, i);
    for (const id of pending) {
      pending.delete(id);
      visit(id, lines.length);
    }
    for (let i = 0; i < lines.length; i++)
      if (!same(fresh[i], table.get(i)))
        assert.fail("stale answer at line " + i + " after " + table.worked + " visits");
  };
}

// Permute the actual table's initial queue within each block of reserved lines.
// Evaluators still see their original ids. Register callers in a different
// order before the first notification, without moving any source statement.
function schedule(walk, seed) {
  function shuffle(items) {
    for (let n = items.length; n > 1; n--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const i = (seed >>> 8) % n;
      [items[i], items[n - 1]] = [items[n - 1], items[i]];
    }
    return items;
  }
  const physical = [],
    logical = [],
    pending = [];
  const id = (i) => physical[i];
  const move = (line) => ({
    ...line,
    inputs: line.inputs.map(id),
    evaluate: (read) => line.evaluate((i) => read(id(i))),
  });
  const watch = walk.watch.bind(walk);
  walk.watch = (...args) => pending.push(args);
  const table = walk.table;
  const charge = table.charge;
  table.charge = (i, cost) => charge(logical[i], cost);
  walk.table = {
    get size() {
      return table.size;
    },
    get worked() {
      return table.worked;
    },
    inputs: (i) => table.inputs(id(i)).map((j) => logical[j]),
    append(lines) {
      const base = table.size;
      const order = shuffle([...lines.keys()]);
      for (const index of order) {
        physical[base + index] = logical.length;
        logical.push(base + index);
      }
      return table.append(order.map((index) => move(lines[index])));
    },
    replace: (i, line) => table.replace(id(i), move(line)),
    include: (i, input) => table.include(id(i), id(input)),
    restart: (ids) => table.restart(shuffle(ids.map(id))),
    get: (i) => table.get(id(i)),
    solve(changed) {
      for (const args of shuffle(pending.splice(0))) watch(...args);
      table.solve((i) => changed?.(logical[i]));
    },
  };
}

function solve(request, seed, type) {
  let installed = false;
  class Ordered extends Walk {
    reserve(...args) {
      if (!installed) {
        installed = true;
        if (seed === 0) compareRounds(this.table);
        else if (seed !== null) schedule(this, seed);
      }
      return super.reserve(...args);
    }
  }
  const walk = new Ordered(reach(request));
  assert.ok(installed, "order test did not reach the walk");
  let judged;
  try {
    judged = judge(walk);
  } catch (error) {
    if (!(error instanceof NotTaken)) throw error;
    // Even an excluded operation has to be identified in every order.
    return {
      diagnostics: [
        { code: "TSC014", severity: "error", message: error.message, span: error.span },
      ],
    };
  }
  const plan = bodies(walk, judged);
  return {
    diagnostics: judged.diagnostics,
    frames: walk.frames.map((frame) => [
      frame.body.source.span.start.offset,
      frame.reason,
      frame.args.map(type),
      [...frame.places.values()].map((place) => type(place.value)),
      type(frame.result.value),
      frame.body.steps.map((step) => {
        const run = frame.runs(step);
        return [run.kind, run.reason, type(frame.value(step)), frame.targets.get(step)?.rank];
      }),
    ]),
    plan: [plan.root, ...plan.functions].map((body) => [
      body.declaration?.name.name,
      body.specializationOf,
      body.checks.map(({ site, ...entry }) => [site.span.start.offset, entry]),
      new Map([...body.targets].map(([site, target]) => [site.span.start.offset, target])),
    ]),
  };
}

export function orders(source, options, count) {
  const { program, diagnostics } = parse(source);
  assert.deepEqual(diagnostics, [], source);
  const request = { files: [{ program, path: "main.tease", source }], options };
  const kinds = new CallKinds();
  const type = (value) => kinds.key(brought(value));
  const reference = solve(request, 0, type);
  const check = (seed) => {
    try {
      assert.deepEqual(solve(request, seed, type), reference);
    } catch (error) {
      error.message = (seed === null ? "step by step" : "order " + seed) + "\n" + error.message;
      throw error;
    }
  };
  const after = Flow.prototype.after;
  try {
    Flow.prototype.after = (step) => step;
    check(null);
  } finally {
    Flow.prototype.after = after;
  }
  for (let seed = 1; seed < count; seed++) check(seed);
  return reference.diagnostics;
}
