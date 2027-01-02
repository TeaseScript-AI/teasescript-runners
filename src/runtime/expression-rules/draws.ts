import type { TagListOption } from "../../ast.js";
import { fault } from "../errors.js";
import {
  ARGUMENT_KIND_RULES,
  argumentKindFits,
  argumentKindMessage,
} from "../../argument-kind-rules.js";
import { sampleDraw, type DrawRecorder } from "../debug/debug-trace.js";
import { argumentShapeProblem, positionalShape } from "../../argument-rules.js";
import { startValueMessage } from "../../start-value-rules.js";
import type { TagQueryExpressionPlan, TagQueryStepPlan } from "../../plan/model.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import {
  candidateTags,
  compareTagValue,
  evaluateTagSteps,
  listedNumberRule,
  passesTagList,
} from "../../tag-query.js";
import {
  type NamedTag,
  notATagReason,
  readTagName,
  readTagText,
  type Tag,
  tagNumberIn,
} from "../../tags.js";
import { globMatches, isPathGlob } from "../../project-paths.js";
import { domainFailure } from "../../numeric-functions.js";
import { RANDOM_CONTRACTS, type RandomFunction } from "../../random-functions.js";
import { weightedChoices, weightedIndex } from "../values/list-statistics.js";
import type { RandomFunctionName } from "../../language-facts.js";
import { nextXorShift32 } from "../random/random.js";
import {
  sampleIndex,
  sampleOrder,
  sampleRangeInteger,
  type PrimitiveDraw,
} from "../random/random-draws.js";
import {
  ForcedMark,
  naturalOf,
  type RandomControl,
  type RandomNatural,
  type RandomSupport,
} from "../random/random-control.js";
import { callNumbers } from "../values/pure-operations.js";
import { scriptFiles } from "../values/script-files.js";
import { emptyRangeProblem, rangeLength } from "../../range-checks.js";
import { cloneCapturedSerializableValue } from "../values/serializable-values.js";
import type {
  SerializableRuntimeRange,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import { isList, isRange, isSet } from "../../values/value-predicates.js";
import { describeShownValue } from "../values/value-types.js";
import { stateKey, type RuntimeDebugRandomOperation } from "../debug/debug-trace.js";
import { describeValue, valueKindOf } from "../../values/value-kinds.js";
import type { RuntimeCapturedImageSnapshot, RuntimeSnapshot } from "../snapshot/state.js";
import type { StartValueOwner } from "../../start-value-rules.js";
import { type SourceSpan, assertIntegerRange } from "./support.js";

/**
 * What a draw of the runtime library's entries reads of the code that draws: no trace and no host source of
 * randomness; the session's generator, the start value that runs, if one does, and the operation's random control, if
 * the host gave one, with the plan instruction the draw belongs to (`drawInstruction`) and its ID once sampled.
 */
export interface LibraryDraws {
  /** A debug trace of a session of generated code (#3027 step 7), which records each draw. */
  readonly trace: DrawRecorder | null;
  readonly control: RandomControl | null;
  readonly startValue: StartValueOwner | null;
  readonly snapshot: Pick<RuntimeSnapshot, "rng">;
  readonly drawInstruction: number;
  drawId: number;
}

/** Who draws: a draw of the runtime library's entries. */
type DrawContext = LibraryDraws;

/** What a tag query reads of its plan: its fields, its span, and its operands' spans. */
export type TagQueryShape = Pick<
  TagQueryExpressionPlan,
  "catalog" | "from" | "select" | "steps"
> & { readonly span: SourceSpan; readonly operands: readonly { readonly span: SourceSpan }[] };

/**
 * `tagQuery`'s rule for any session: the plan's `catalogs` and the session's tagged `photos` are the candidates, and
 * `context` draws: a draw of the runtime library's entries (`LibraryDraws`).
 */
export function matchTagQuery(
  context: DrawContext,
  catalogs: Pick<ProgramFacts, "images" | "files">,
  photos: readonly RuntimeCapturedImageSnapshot[],
  query: TagQueryShape,
  operands: readonly SerializableRuntimeValue[],
): SerializableRuntimeValue {
  const bounds = new Map<TagQueryStepPlan, number>();
  const lists = new Map<TagQueryStepPlan, readonly NamedTag[]>();
  let next = 0;
  for (const step of query.steps) {
    if (step.kind !== "tagCompare" && step.kind !== "tagList") continue;
    const value = operands[next]!;
    const span = query.operands[next++]!.span;
    if (step.kind === "tagCompare") bounds.set(step, tagBound(value, span));
    else lists.set(step, tagNames(value, query, step.option, span));
  }
  const matches = (list: readonly Tag[] | null) => {
    const tags = candidateTags(list);
    return evaluateTagSteps(query.steps, (step) => {
      if (step.kind === "tag") return tags.find(step) !== undefined;
      if (step.kind === "tagCompare")
        return compareTagValue(tags.find(step)?.value, step.operator, bounds.get(step)!);
      if (step.kind === "tagList") return passesTagList(step.option, lists.get(step)!, tags);
      return null;
    });
  };
  const found: SerializableRuntimeValue[] = [];
  if (query.catalog === "scripts") {
    // The files that run something, those `from:` names, in path order, each as a reference to its top.
    const named =
      query.from === null
        ? null
        : new Set(
            isPathGlob(query.from)
              ? globMatches(
                  query.from,
                  catalogs.files.map((file) => file.path),
                )
              : [query.from],
          );
    const paths: string[] = [];
    for (const file of catalogs.files) {
      if (file.tags !== null && (named === null || named.has(file.path)) && matches(file.tags))
        paths.push(file.path);
    }
    // Plan files start with main.tease; picks and lists see path order, as for images.
    paths.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    const { known } = scriptFiles(catalogs.files);
    for (const path of paths) found.push(known({ kind: "script", path }));
  } else {
    // The package images in path order, then the photos taken with tags in capture order.
    for (const image of catalogs.images) if (matches(image.tags)) found.push(image.path);
    for (const image of photos) {
      if (matches(image.tags)) found.push(image.reference);
    }
    // Tagged photos come from accepted captures.
    context.trace?.readState(stateKey("photos"), null, null, null, false);
  }
  if (query.select === "list") return { kind: "list", items: found };
  if (found.length === 0) {
    // V30 "Tagged selection": without an image the script goes on; without a file it has nowhere to go on.
    if (query.catalog === "images") return null;
    throw fault("TSR082", "No file has these tags.", query.span);
  }
  return found[drawIndex(context, query.span, "tagQuery", found, (index) => found[index]!)]!;
}

function tagBound(value: SerializableRuntimeValue, span: SourceSpan): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw fault(
      "TSR080",
      `A tag's number is compared with a number, but this is ${describeValue(value)}.`,
      span,
    );
  }
  return value;
}

/**
 * What a draw's sampler settles on: its result, and what its record previews of it (`null` for nothing).
 */
interface Settled<R> {
  readonly result: R;
  readonly shown: (() => SerializableRuntimeValue) | null;
}

/**
 * One semantic draw, its own sampler (#3027 step 7): `sample` turns its primitive draws into the natural outcome, and
 * `settle` gives the result, resolved under random control with `mark` (`null` without), which a chosen or replayed
 * outcome sets. A trace records the draws as one record, which alone takes the mark and the preview (`sampleDraw`).
 * Every random operation of an expression draws through here.
 */
function semanticDraw<T, R>(
  evaluator: DrawContext,
  span: SourceSpan,
  operation: RuntimeDebugRandomOperation,
  choices: number | null,
  range: SerializableRuntimeRange | null,
  sample: (draw: PrimitiveDraw) => T,
  settle: (natural: T, mark: ForcedMark | null) => Settled<R>,
): R {
  const trace = evaluator.trace;
  // A start value's draw fails as its own fault first (`drawRandom`).
  if ("drawInstruction" in evaluator && evaluator.control !== null && evaluator.startValue === null)
    evaluator.control.checkOrigin(evaluator.drawInstruction, span, operation);
  const before = trace === null && evaluator.control === null ? null : randomState(evaluator);
  // A controlled run has no injected source, so the state before is the draw's ID.
  if (evaluator.control !== null) evaluator.drawId = before!;
  let draws = 0;
  const natural = sample(() => {
    draws += 1;
    return drawRandom(evaluator, span, operation);
  });
  const facts =
    trace === null || draws === 0
      ? null
      : {
          operation,
          span,
          choices,
          range,
          stateBefore: before,
          stateAfter: randomState(evaluator),
          draws,
        };
  return sampleDraw(trace, facts, () => {
    const mark = evaluator.control === null ? null : new ForcedMark();
    const { result, shown } = settle(natural, mark);
    return { result, forced: mark?.forced === true, shown };
  });
}

/**
 * The outcome a controlled draw takes after its natural sampling: the natural one, one the host chose, or none, when
 * the draw pauses; a chosen or replayed one sets `mark`, its sampler's.
 */
function resolve(
  evaluator: DrawContext,
  span: SourceSpan,
  operation: RuntimeDebugRandomOperation,
  natural: RandomNatural,
  support: () => RandomSupport,
  mark: ForcedMark,
): RandomNatural {
  return evaluator.control!.resolve(
    evaluator.drawInstruction,
    span,
    operation,
    evaluator.drawId,
    natural,
    support,
    mark,
  );
}

/**
 * The index of one of the equally likely `candidates`, its record previewing what `shown` gives of it.
 */
function drawIndex(
  context: DrawContext,
  span: SourceSpan,
  operation: RuntimeDebugRandomOperation,
  candidates: readonly SerializableRuntimeValue[],
  shown: (index: number) => SerializableRuntimeValue,
): number {
  const count = candidates.length;
  return semanticDraw(
    context,
    span,
    operation,
    count,
    null,
    (draw) => sampleIndex(draw, count),
    (index, mark) => {
      const chosen =
        mark === null
          ? index
          : outcomeIndex(
              resolve(
                context,
                span,
                operation,
                { kind: "index", index },
                () => ({ kind: "candidates", candidates }),
                mark,
              ),
            );
      return { result: chosen, shown: () => shown(chosen) };
    },
  );
}

/** The session generator's state. */
function randomState(evaluator: DrawContext): number {
  return evaluator.snapshot.rng.state;
}

function drawRandom(
  evaluator: DrawContext,
  span: SourceSpan,
  operation: RuntimeDebugRandomOperation,
): number {
  // The compiler reports '.random()' and a list in '${...}' where it knows the value's type, and every other random
  // operation of a start value as a call.
  if (evaluator.startValue !== null)
    throw fault(
      "TSR067",
      startValueMessage(evaluator.startValue, {
        kind:
          operation === "collectionRandom"
            ? "random"
            : operation === "interpolation"
              ? "shownList"
              : "call",
      }),
      span,
    );
  return nextXorShift32(evaluator.snapshot.rng);
}

/**
 * A call of a random function (see `RANDOM_CONTRACTS`), whose arguments are checked before it draws. A debug trace
 * records its draws as one record under its name, and under random control a host may choose the outcome.
 */
export function randomFunction(
  evaluator: DrawContext,
  name: RandomFunctionName,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): SerializableRuntimeValue {
  const random: RandomFunction = RANDOM_CONTRACTS[name];
  if (random.takes === "choices") return randomWeighted(evaluator, positional, named, span);
  if (random.takes === "range") {
    const problem = argumentShapeProblem(
      name,
      positionalShape(random.parameters),
      positional.length,
      Object.keys(named),
    );
    if (problem !== undefined) throw fault("TSR028", problem.message, span);
    const range = positional[0]!;
    if (!isRange(range))
      throw fault(
        "TSR040",
        `${name}(range) needs a range such as '1..=6', but this is ${describeShownValue(range)}.`,
        span,
      );
    return randomIntegerInRange(evaluator, range, span, `${name}(range)`, name);
  }
  const { numbers, options } = callNumbers(name, random, positional, named, span);
  const invalid = domainFailure(random, numbers, options);
  if (invalid !== undefined) throw fault(invalid.code, invalid.failure, span);
  const result = semanticDraw(
    evaluator,
    span,
    name,
    null,
    null,
    (draw) => random.sample(numbers, draw),
    (natural, mark) => {
      let settled = natural;
      if (mark !== null) {
        const resolved = resolve(
          evaluator,
          span,
          name,
          naturalOf(natural),
          () => random.support(numbers),
          mark,
        );
        // A natural failure stays the draw's failure; a chosen outcome replaces it.
        if (resolved.kind !== "failure")
          settled =
            random.result === "boolean" ? outcomeBoolean(resolved) : outcomeNumber(resolved);
      }
      // A failure previews nothing: it fails after its draw.
      const value = settled;
      return { result: value, shown: typeof value === "object" ? null : () => value };
    },
  );
  if (typeof result === "object") throw fault(result.code, result.failure, span);
  return result;
}

/** Draws one whole number from a non-empty integer range. */
export function randomIntegerInRange(
  evaluator: DrawContext,
  range: SerializableRuntimeRange,
  span: SourceSpan,
  subject: string,
  operation: RuntimeDebugRandomOperation,
): number {
  assertIntegerRange(range, subject, span);
  const empty = emptyRangeProblem(subject, range);
  if (empty !== null) throw fault("TSR041", empty, span);
  const length = rangeLength(range);
  return semanticDraw(
    evaluator,
    span,
    operation,
    length,
    range,
    (draw) => sampleRangeInteger(draw, range, length),
    (natural, mark) => {
      const drawn =
        mark === null
          ? natural
          : outcomeNumber(
              resolve(
                evaluator,
                span,
                operation,
                { kind: "number", value: natural },
                () => ({ kind: "integer", min: range.start, max: range.start + length - 1 }),
                mark,
              ),
            );
      return { result: drawn, shown: () => drawn };
    },
  );
}

export interface RangeDraw {
  randomIntegerInRange(
    range: SerializableRuntimeRange,
    span: SourceSpan,
    subject: string,
    operation: RuntimeDebugRandomOperation,
  ): number;
}

/** One key of a dict, or element of a list, chosen with one draw, with the chance of its share of the weight. */
function randomWeighted(
  evaluator: DrawContext,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): SerializableRuntimeValue {
  const { choices, weights } = weightedChoices(positional, named, span);
  return semanticDraw(
    evaluator,
    span,
    "randomWeighted",
    choices.length,
    null,
    (draw) => weightedIndex(weights, draw()),
    (natural, mark) => {
      const index =
        mark === null
          ? natural
          : outcomeIndex(
              resolve(
                evaluator,
                span,
                "randomWeighted",
                { kind: "index", index: natural },
                () => ({ kind: "weighted", candidates: choices, weights }),
                mark,
              ),
            );
      // The choices are parts of the captured arguments, so the result is a trusted copy of one.
      const chosen = cloneCapturedSerializableValue(choices[index]!);
      return { result: chosen, shown: () => chosen };
    },
  );
}

/**
 * A uniform random order of a list of `length` items, as their old indexes; a trace records it as one record of its
 * draws, which previews nothing. `items` gives the list's items as canonical values, read only where control asks
 * the draw's support while this call runs.
 */
export function shuffleOrder(
  evaluator: DrawContext,
  length: number,
  items: () => readonly SerializableRuntimeValue[],
  span: SourceSpan,
): readonly number[] {
  return semanticDraw(
    evaluator,
    span,
    "shuffle",
    length,
    null,
    (draw) => sampleOrder(draw, length),
    (order, mark) => ({
      // Fewer than two items draw nothing, so nothing pauses.
      result:
        mark === null || length < 2
          ? order
          : outcomeOrder(
              resolve(
                evaluator,
                span,
                "shuffle",
                { kind: "order", order },
                () => ({ kind: "order", items: items() }),
                mark,
              ),
            ),
      shown: null,
    }),
  );
}

/*
 * A resolved draw has the kind of outcome its support admits: control checks every chosen outcome against the support
 * before it is used, and a natural one has its sampler's kind.
 */
function outcomeIndex(outcome: RandomNatural): number {
  if (outcome.kind !== "index")
    throw new Error("A random draw resolved to another kind of outcome.");
  return outcome.index;
}

function outcomeNumber(outcome: RandomNatural): number {
  if (outcome.kind !== "number")
    throw new Error("A random draw resolved to another kind of outcome.");
  return outcome.value;
}

function outcomeBoolean(outcome: RandomNatural): boolean {
  if (outcome.kind !== "boolean")
    throw new Error("A random draw resolved to another kind of outcome.");
  return outcome.value;
}

function outcomeOrder(outcome: RandomNatural): readonly number[] {
  if (outcome.kind !== "order")
    throw new Error("A random draw resolved to another kind of outcome.");
  return outcome.order;
}

/** The tags of an `all:`, `none:`, or `any:` list or set (V30 §41), normalized as authors write them. */
function tagNames(
  value: SerializableRuntimeValue,
  query: Pick<TagQueryShape, "select">,
  option: TagListOption,
  span: SourceSpan,
): readonly NamedTag[] {
  const rule = ARGUMENT_KIND_RULES["tagQuery.list"];
  if (!argumentKindFits(rule, valueKindOf(value)) || (!isList(value) && !isSet(value)))
    throw fault("TSR081", argumentKindMessage(rule, [valueKindOf(value)], "this", option), span);
  return value.items.map((item) => {
    if (!argumentKindFits(rule, valueKindOf(item), "element") || typeof item !== "string")
      throw fault(
        "TSR081",
        argumentKindMessage(rule, [valueKindOf(item)], "element", option),
        span,
      );
    const tag = readTagName(item);
    if (tag === null) {
      const reason =
        readTagText(item) === null
          ? notATagReason(
              item,
              `'${option}:' takes tag names, which use lowercase letters a–z, digits, and hyphens, but it holds '${item}'.`,
            )
          : `'${option}:' holds '${item}'.`;
      const message =
        tagNumberIn(item) === null ? reason : `${reason} ${listedNumberRule(query, option)}`;
      throw fault("TSR081", message, span);
    }
    return tag;
  });
}
