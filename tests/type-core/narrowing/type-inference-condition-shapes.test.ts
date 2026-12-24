import assert from "node:assert/strict";
import test from "node:test";

import { conditionShape } from "../../../src/type-inference/narrowing-shapes.js";
import { generateConditionTable } from "../../helpers/type-core/condition-shapes.js";

// The condition-shape rows: the recognizer against the shape each row's template declares.

const generated = generateConditionTable();

test("the recognizer gives every row's condition its declared shape", () => {
  for (const { row, node } of generated) {
    if (row.condition === null || node === null) {
      assert.equal(row.shape, null, `${row.id}: the switch has no condition`);
      continue;
    }
    assert.ok(row.shape !== null, `${row.id}: a shape`);
    const shape = conditionShape(node);
    assert.equal(shape.kind, row.shape.kind, `${row.id}: ${row.source}`);
    switch (shape.kind) {
      case "literal":
        assert.ok(row.shape.kind === "literal");
        assert.equal(shape.node.value, row.shape.value, row.id);
        break;
      case "null":
      case "type": {
        assert.ok(row.shape.kind === "null" || row.shape.kind === "type");
        assert.equal(shape.negated, row.shape.negated, row.id);
        assert.deepEqual(
          { start: shape.tested.span.start.offset, end: shape.tested.span.end.offset },
          row.shape.tested,
          `${row.id}: the tested expression`,
        );
        if (shape.kind === "type" && row.shape.kind === "type")
          assert.equal(
            row.source.slice(shape.node.type.span.start.offset, shape.node.type.span.end.offset),
            row.shape.type,
            `${row.id}: the type term`,
          );
        break;
      }
      case "not":
      case "and":
      case "or":
      case "other":
        break;
    }
  }
});
