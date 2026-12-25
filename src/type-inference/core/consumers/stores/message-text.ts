// The decisions of the stores into a handle's own property that `judgedHandleStore` judges as a written place's
// (docs/specifications/type-inference-accepted-record/admission.md#r4-524 and #r4-549).

import type { DecidedAt, Decision } from "../../admission.js";
import { handleStoreOf, judgeHandleStore } from "../../admission/message-text.js";
import type { Consumers } from "../../consumers.js";
import { labelBelow } from "../../contract/labels.js";
import { assignableName } from "../../slice-syntax/handle-positions.js";
import { ownLabel } from "../names.js";

/**
 * Each store into a handle's own property that is judged as a written place's, with its decision: a place that cannot
 * be null and has no deciding store, each store by itself, since admission decides no member of a handle. Each is
 * recorded in `walk.handleStores`: the store contracts make a message's check (`Contracts.stored`), and any other handle
 * checks its own when the script runs (`Contracts.handlePropertyStore`).
 */
export function findHandleStores(walk: Consumers): void {
  for (const _ of handleStoreDecisions(walk));
}

export function* handleStoreDecisions(walk: Consumers): Generator<readonly [DecidedAt, Decision]> {
  const { program, definitions } = walk.pass;
  for (const d of definitions.storeDefs) {
    const name = d.path.at(-1);
    if (d.kind !== "whole" || name === undefined || !assignableName(name)) continue;
    program.work.charge("indexSteps");
    const store = handleStoreOf(walk.admission, d, (node) => {
      walk.reading = node;
    });
    if (store === null) continue;
    walk.handleKinds.set(d.node, store.kind);
    const judged = judgeHandleStore(walk.admission, d, store);
    if (judged === null) continue;
    const object = judged.statement.target.object;
    const at = { file: d.node.file, start: object.span.start.offset, end: object.span.end.offset };
    const receiver = program.textAt(at);
    const handleStore = { kind: judged.kind, name, receiver, takes: judged.type };
    walk.handleStores.set(d.node, handleStore);
    yield [
      { root: d.place, path: d.path },
      {
        root: d.place,
        path: d.path,
        label: labelBelow(ownLabel(walk, at), name),
        tags: [judged.type],
        written: true,
        checksExternal: true,
        own: true,
        nullable: false,
        decider: null,
        candidates: [{ d, at: [] }],
        published: false,
        handleStore,
        ...(judged.value === undefined ? {} : { judges: judged.value }),
      },
    ];
  }
}
