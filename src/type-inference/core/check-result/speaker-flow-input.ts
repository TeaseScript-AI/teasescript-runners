import type { Expression, Statement } from "../../../ast.js";
import type { SpeakerFlowInput, SpeakerFlowRead, SpeakerFlowStore } from "../../../speaker-flow.js";
import { fieldSources, SPEAKER_FIELD_DOMAINS } from "../../../speaker-terms.js";
import { placeKey } from "../../../way-facts.js";
import type { Answers } from "../answers.js";
import { flowNodeAt, type SliceIndex } from "./slice-index.js";

/**
 * Whether `receiver` may hold a speaker: one with no answer, or an opaque one such as a value from outside the script,
 * counts as possibly any speaker.
 */
export function mayBeSpeaker(answers: Answers, index: SliceIndex, receiver: Expression): boolean {
  const node = flowNodeAt(answers, index, receiver);
  const items = node === undefined ? [] : (answers.at(node)?.items ?? []);
  return items.length === 0 || items.some(({ tag }) => tag === "speaker" || tag === "unknown");
}

/**
 * What the flow check of speaker properties (`speaker-flow.ts`, V30 §37) follows (#5735): each read through a speaker's
 * name, or `speaker` where `as` names it, but of a field that reads a default where nothing gave it one (`alias`); each
 * store through a speaker's name; and each store into a property through any other receiver treated as possibly any
 * speaker, a value from outside the script included.
 */
export function speakerFlowInput(answers: Answers, index: SliceIndex): SpeakerFlowInput {
  const program = answers.program();
  const named = new Set<Statement>();
  const stores = new Map<string, SpeakerFlowStore>();
  const reads = new Map<string, SpeakerFlowRead>();
  for (const c of program.constraints) {
    program.work.charge("checks");
    if (c.kind === "speakerStore" && c.role !== "start value") {
      const store = index.storeAt(c.site);
      if (store?.kind !== "assignmentStatement" || store.target.kind !== "propertyAccessExpression")
        continue;
      named.add(store);
      stores.set(placeKey(index.fileOf(store), store.target.span), {
        speaker: c.speaker,
        name: c.property,
      });
    } else if (c.kind === "speakerRead" && c.speaker !== null) {
      const read = index.findExpressionAt(c.site);
      if (read?.kind !== "propertyAccessExpression") continue;
      const field = SPEAKER_FIELD_DOMAINS.has(c.property);
      const sources = field ? fieldSources(c.property) : [c.property];
      if (sources.length > 0)
        reads.set(placeKey(c.site.file, read.span), {
          speaker: c.speaker,
          name: c.property,
          field,
          sources,
          span: read.property.span,
        });
    }
  }
  for (const statement of index.statements) {
    program.work.charge("checks");
    if (
      statement.kind !== "assignmentStatement" ||
      statement.target.kind !== "propertyAccessExpression" ||
      named.has(statement)
    )
      continue;
    if (mayBeSpeaker(answers, index, statement.target.object))
      stores.set(placeKey(index.fileOf(statement), statement.target.span), {
        speaker: null,
        name: statement.target.property.name,
      });
  }
  return { reads, stores };
}
