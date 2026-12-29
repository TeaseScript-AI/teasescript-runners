// A demand asked one step along a chain of like demands (`Demand.growth`, #5305): its test, asked only where the demand
// is neither answered nor running, sees its class's steps on its asker's contiguous frames; a growth answer keeps
// nothing for the demand, no step outlives a run or a stop, and a growth answer stays one through a component's run.

import assert from "node:assert/strict";
import test from "node:test";
import { CapReached } from "../../../src/type-inference/core/budget.js";
import { GROWING, severalAnswer } from "../../../src/type-inference/core/contract/key-contract.js";
import { HELD_REFERENCE } from "../../../src/type-inference/core/contract/kinds.js";
import { itemsSignature, makeItem, type Item } from "../../../src/type-inference/core/items.js";
import {
  Solver,
  type Demand,
  type EarlierStep,
  type Work,
} from "../../../src/type-inference/core/solver.js";
import { itemScope } from "../../helpers/type-core-items.js";

const GROWN: readonly Item[] = [makeItem("string")];
/** A step that no other matches. */
const ALONE = { of: [null, null], rank: 0 } as const;

/**
 * A chain `prefix0 → prefix1 → …` of `length` demands, each but the first asked as a step: its index its provenance,
 * its parity its class, `2 × index mod 5` its rank. Each test records the steps it saw with their least rank above
 * (`EarlierStep.least`), and the last throws `stop` where given, its askers suspended.
 */
function chain(
  prefix: string,
  length: number,
  seen: (readonly (readonly [unknown, number])[])[],
  stop?: () => never,
): Demand {
  const at = (index: number): Demand => ({
    key: `${prefix}${index}`,
    kind: "contract",
    file: 0,
    offset: index,
    *make(): Work<readonly Item[]> {
      if (index === length - 1) {
        if (stop !== undefined) stop();
        return [makeItem("integer")];
      }
      return yield at(index + 1);
    },
    ...(index === 0
      ? {}
      : {
          growth: {
            edge: index,
            of: [index % 2, null],
            rank: (2 * index) % 5,
            answer: (earlier: Iterable<EarlierStep>) => {
              seen.push([...earlier].map((step) => [step.edge, step.least(10)] as const));
              return null;
            },
          },
        }),
  });
  return at(0);
}

test("a growth test sees its class's steps on its asker's contiguous frames, and none survives a run or a cap (#5305)", () => {
  const solver = new Solver(itemScope());
  const seen: (readonly (readonly [unknown, number])[])[] = [];
  solver.run(
    (function* (): Work<readonly Item[]> {
      return yield chain("a", 6, seen);
    })(),
  );
  assert.deepEqual(seen, [
    [],
    [],
    [[1, 4]],
    [[2, 1]],
    [
      [3, 3],
      [1, 1],
    ],
  ]);
  // (a cap thrown from the innermost demand, its askers suspended: the next run starts bare)
  assert.throws(() =>
    solver.run(
      (function* (): Work<readonly Item[]> {
        return yield chain("b", 4, [], () => {
          throw new CapReached();
        });
      })(),
    ),
  );
  const after: (readonly (readonly [unknown, number])[])[] = [];
  solver.run(
    (function* (): Work<readonly Item[]> {
      return yield chain("c", 4, after);
    })(),
  );
  assert.deepEqual(after, [[], [], [[1, 4]]]);
});

test("a growth test is not asked where its demand is answered or running (#5305)", () => {
  const solver = new Solver(itemScope());
  const asked: string[] = [];
  const growth = (label: string): Demand["growth"] => ({
    edge: label,
    ...ALONE,
    answer: () => {
      asked.push(label);
      return null;
    },
  });
  // (one that reads itself while it runs: a component)
  const self: Demand = {
    key: "self",
    kind: "contract",
    file: 0,
    offset: 0,
    *make(): Work<readonly Item[]> {
      yield { ...self, growth: growth("running")! };
      return [makeItem("integer")];
    },
  };
  for (const read of [self, { ...self, growth: growth("answered")! }])
    solver.run(
      (function* (): Work<readonly Item[]> {
        return yield read;
      })(),
    );
  assert.deepEqual(asked, []);
});

test("a growth answer answers the read and keeps nothing for its demand (#5305)", () => {
  const solver = new Solver(itemScope());
  const grown: Demand = {
    key: "grown",
    kind: "contract",
    file: 0,
    offset: 1,
    *make(): Work<readonly Item[]> {
      throw new Error("a growth answer runs nothing");
    },
    growth: { edge: "g", ...ALONE, answer: () => ({ items: GROWN, witness: "witness" }) },
  };
  const asker: Demand = {
    key: "asker",
    kind: "contract",
    file: 0,
    offset: 0,
    *make(): Work<readonly Item[]> {
      return yield grown;
    },
  };
  const answer = solver.run(
    (function* (): Work<readonly Item[]> {
      return yield asker;
    })(),
  );
  assert.deepEqual(answer, GROWN);
  assert.equal(solver.answer("grown"), undefined);
  assert.deepEqual(solver.answer("asker"), GROWN);
});

test("a several count's growth answer stays one through a component's run again, its signature not several's (#5305)", () => {
  const solver = new Solver(itemScope());
  const member: Demand = {
    key: "member",
    kind: "contract",
    file: 0,
    offset: 0,
    *make(): Work<readonly Item[]> {
      yield member;
      return GROWING;
    },
  };
  solver.run(
    (function* (): Work<readonly Item[]> {
      return yield member;
    })(),
  );
  assert.equal(severalAnswer([...solver.answer("member")!]), "growing");
  const scope = itemScope();
  assert.notEqual(itemsSignature(GROWING, scope), itemsSignature([HELD_REFERENCE], scope));
});
