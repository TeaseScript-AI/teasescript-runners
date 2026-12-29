import type { Expression, Statement } from "../../../ast.js";
import type { SpeakerFlowInput, SpeakerFlowRead, SpeakerFlowStore } from "../../../speaker-flow.js";
import type { SourceSpan } from "../../../source.js";
import { fieldSources, SPEAKER_FIELD_DOMAINS } from "../../../speaker-terms.js";
import { storageKeyReads } from "../../../storage-key-reads.js";
import { placeKey } from "../../../way-facts.js";
import type { Answers } from "../answers.js";
import { givenFields, type GivesField } from "./given-fields.js";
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
 * What the flow check of speaker properties (`speaker-flow.ts`, V30 §37) follows (#5735): the reads of a built-in field
 * without a default whose speakers the analysis names, and of an own field through a speaker's name; the stores that
 * name or may reach a speaker; and each `speaker` that is a message's default. A tested read has no `access` to warn
 * at: its test answers where the field is missing (ADR 0021 rule 4.6).
 */
export function speakerFlowInput(
  answers: Answers,
  index: SliceIndex,
): { readonly input: SpeakerFlowInput; readonly gives: GivesField } {
  const program = answers.program();
  const named = new Set<Statement>();
  const stores = new Map<string, SpeakerFlowStore>();
  const reads = new Map<string, SpeakerFlowRead>();
  const defaults = new Map<string, SourceSpan>();
  for (const c of program.constraints) {
    program.work.charge("checks");
    if (c.kind === "read" && c.message !== undefined) {
      const read = index.findExpressionAt(c.site);
      if (read !== undefined) defaults.set(placeKey(c.site.file, read.span), read.span);
      continue;
    }
    // (a property no speaker it may reach declares, which the analysis reports)
    if (c.kind === "speakerRead" && c.reached?.fields.length === 0) continue;
    if (c.kind === "speakerStore" && c.role !== "start value") {
      const store = index.storeAt(c.site);
      if (store?.kind !== "assignmentStatement" || store.target.kind !== "propertyAccessExpression")
        continue;
      named.add(store);
      stores.set(placeKey(index.fileOf(store), store.target.span), {
        speakers: c.speaker === null ? (c.reached?.speakers ?? []) : [c.speaker],
        name: c.property,
      });
    } else if (c.kind === "speakerRead") {
      const read = index.findExpressionAt(c.site);
      if (read?.kind !== "propertyAccessExpression") continue;
      const field = SPEAKER_FIELD_DOMAINS.has(c.property);
      // (an own field of speakers the analysis names stands from the session's start, or the analysis reports it)
      const speakers =
        c.speaker === null ? (field ? (c.reached?.speakers ?? []) : []) : [c.speaker];
      const sources = field ? fieldSources(c.property) : [c.property];
      if (sources.length > 0 && speakers.length > 0)
        reads.set(placeKey(c.site.file, read.span), {
          speakers,
          receiver: program.textAt(index.site(read.object)),
          name: c.property,
          field,
          sources,
          unquotedKey: false,
          span: read.property.span,
          access:
            field && c.reached !== undefined && !program.onTestedPath(c.site) ? read.span : null,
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
        speakers: [],
        name: statement.target.property.name,
      });
  }
  const gives = givenFields(index, stores.values());
  for (const list of [index.statements, index.loads])
    for (const node of list)
      for (const { span } of storageKeyReads(node)) {
        const place = placeKey(index.fileOf(node), span);
        const read = reads.get(place);
        if (read !== undefined && !gives(read.speakers, read.name))
          reads.set(place, { ...read, unquotedKey: true });
      }
  return { input: { reads, stores, defaults }, gives };
}
