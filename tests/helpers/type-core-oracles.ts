/*
 * The type core's oracles, one library for the tests and for the generator corpus (`tests/families/`): their code lives
 * in the modules beside this one (`type-core-oracles-*.ts`), and this entry re-exports what the tests and the runners
 * read, since the runners load each tree's library by this path (`dist/tests/helpers/type-core-oracles.js`); a new
 * projection goes into its module and is re-exported here.
 */

export { MODES, inOrder, inMode } from "./type-core-oracles-modes.js";
export type { Mode } from "./type-core-oracles-modes.js";
export { stopIdentity, sentences, mergedIdentity, stopSet } from "./type-core-oracles-stops.js";
export type { StopSet } from "./type-core-oracles-stops.js";
export {
  publishedAnswers,
  itemText,
  QUESTION_UNITS_PER_CELL,
  QUESTION_BYTES_PER_CELL,
  questionRoomOf,
  withQuestionMemory,
  withQuestionBound,
  questionWork,
  occurrences,
  publishedUpToOrder,
  orderedNames,
  everyAnswer,
  ingressAnswers,
  orderedItems,
  replayAnswer,
  settledAnswers,
} from "./type-core-oracles-answers.js";
export type { UnansweredBy, QuestionHeap } from "./type-core-oracles-answers.js";
export {
  jsonText,
  publishedRoute,
  routeGates,
  publicationParts,
  publicationHashes,
  publication,
  typeCheckPlaces,
} from "./type-core-oracles-publication.js";
export type { PublicationParts, PublicationHashes } from "./type-core-oracles-publication.js";
export {
  /** @public (a probe over many compiles reads it from a built tree, not by an import) */
  requireRecords,
  decisionKey,
  decisionsByKey,
  decisionOf,
  /** @public (the shadow runner reads it from a built tree, not by an import) */
  decisionRecords,
} from "./type-core-oracles-decisions.js";
export type { DecisionRecords, DecisionRecordKind } from "./type-core-oracles-decisions.js";
export { partProblems } from "./type-core-oracles-part-checks.js";
export {
  analysisByLine,
  checkedByLine,
  compiledByLine,
  compiledErrors,
  markedSource,
} from "./type-core-oracles-wrap.js";
export type { CompiledByLine } from "./type-core-oracles-wrap.js";
