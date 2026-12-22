import assert from "node:assert/strict";
import test from "node:test";

import { createSourceSpan, createSourcePosition } from "../../src/source.js";
import { INTEGER_TYPE, openType, type StaticType } from "../../src/static-types.js";
import { PropertyTable } from "../../src/static-types/property-tables.js";
import { typeKey } from "../../src/storage-types.js";

test("the detailed type text tells restricted values, held unknown values, and open shapes apart", () => {
  const restricted: StaticType = { kind: "scalar", name: "integer", values: [2, 1] };
  assert.equal(typeKey(restricted), "integer");
  assert.equal(typeKey(restricted, true, true), "integer{1|2}");
  assert.equal(typeKey(restricted, false, true), "integer{2|1}");
  const span = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));
  const held = openType();
  held.heldUnknown = span;
  assert.equal(typeKey(held), "?");
  assert.equal(typeKey(held, true, true), "?!");
  held.resolved = INTEGER_TYPE;
  assert.equal(typeKey(held), "integer");
  assert.equal(typeKey(held, true, true), "integer!");
  const table = new PropertyTable([["a", INTEGER_TYPE]]);
  const shape: StaticType = { kind: "object", properties: table };
  assert.equal(typeKey(shape, true, true), '{"a":integer}');
  table.open = true;
  assert.equal(typeKey(shape), '{"a":integer}');
  assert.equal(typeKey(shape, true, true), '{"a":integer,+}');
});
