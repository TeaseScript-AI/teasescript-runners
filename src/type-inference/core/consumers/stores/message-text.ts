// The decisions of the stores into a message's `text` that `judgedTextStore` judges as a written `string` place's
// (docs/specifications/type-inference-accepted-record/admission.md#r4-524).

import type { DecidedAt, Decision } from "../../admission.js";
import { judgedTextStore } from "../../admission/message-text.js";
import type { Consumers } from "../../consumers.js";
import { labelBelow } from "../../contract/labels.js";
import { ownLabel } from "../names.js";

/**
 * Each store into a message's `text` that is judged as a written `string` place's, with its decision: a place that
 * cannot be null and has no deciding store, each store by itself, since admission decides no member of a handle. A
 * statement makes one whole definition whose path ends in `text`, its own store. Each is recorded in `walk.textStores`
 * by its node with its receiver as written, which its sentences and the store contracts name (`Contracts.stored`).
 */
export function* textStoreDecisions(walk: Consumers): Generator<readonly [DecidedAt, Decision]> {
  const { program, definitions } = walk.pass;
  for (const d of definitions.storeDefs) {
    if (d.kind !== "whole" || d.path.at(-1) !== "text") continue;
    program.work.charge("indexSteps");
    const statement = judgedTextStore(walk.admission, d, (node) => {
      walk.reading = node;
    });
    if (statement === null) continue;
    const object = statement.target.object;
    const at = { file: d.node.file, start: object.span.start.offset, end: object.span.end.offset };
    const receiver = program.textAt(at);
    walk.textStores.set(d.node, receiver);
    yield [
      { root: d.place, path: d.path },
      {
        root: d.place,
        path: d.path,
        label: labelBelow(ownLabel(walk, at), "text"),
        tags: ["string"],
        written: true,
        checksExternal: true,
        own: true,
        nullable: false,
        decider: null,
        candidates: [{ d, at: [] }],
        published: false,
        messageText: { receiver },
      },
    ];
  }
}
