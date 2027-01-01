import { ASK_NAMES } from "../../../../language-facts.js";
import type { PlaceId, SourceSite } from "../../../graph.js";
import { Admission } from "../../admission.js";
import { joinParts, joinSteps, keepText, keptArray } from "../../budget.js";
import type { Consumers } from "../../consumers.js";
import { choiceAskOf, termAt, writtenOf } from "../../contract.js";
import type { ChoiceAsk } from "../../../../ask-options.js";
import { kindsInOrder, type ItemTag } from "../../items.js";
import { propertyStep, type ValueConstraint } from "../../program.js";
import type { DiagnosticRule } from "../../result.js";
import { error } from "../reports/diagnostics.js";
import { answerRead, oneType, passedOperands, recordAnswer } from "../kinds.js";
import type { Landing, LandingQuestion } from "../model.js";
import { copiesOnly, firstDirect, valueReach } from "./reach.js";
import { placeText, storeRoot, storeSteps } from "../reports/warnings.js";

// Values of more than one type (ADR 0021 1.3): a literal's elements where it lands, a join's (#1272), and a choice
// ask's answer where its type would be inferred (V30 §19, #1352).

/**
 * The landings' memos: where each literal lands (`landingOf`), `null` where nothing stores it; the landings' ids, in
 * the order made; and each landing's question per path below it (`landingQuestion`), keyed by its id.
 */
interface LandingMemos {
  readonly landings: Map<PlaceId, Landing | null>;
  count: number;
  readonly questions: Map<string, LandingQuestion | null>;
}

/** Each walk's memos, kept as long as the walk. */
const memos = new WeakMap<Consumers, LandingMemos>();

function landingMemosOf(walk: Consumers): LandingMemos {
  let known = memos.get(walk);
  if (known === undefined)
    memos.set(walk, (known = { landings: new Map(), count: 0, questions: new Map() }));
  return known;
}

/**
 * Where a literal lands: the place and the key path that a whole store, an add (an added list as the collection
 * itself, an added element one step below), or the literals around it (a collection's cell as `element`, an object's
 * property by name) put it at; `null` where nothing stores it.
 */
function landingOf(walk: Consumers, literal: PlaceId): Landing | null {
  const { program, definitions } = walk.pass;
  const memo = landingMemosOf(walk);
  const { landings } = memo;
  const known = landings.get(literal);
  if (known !== undefined) return known;
  const chain: { readonly literal: PlaceId; readonly step: string }[] = [];
  let node: Landing | null = null;
  for (let at = literal; ;) {
    const placed = landings.get(at);
    if (placed !== undefined) {
      node = placed;
      break;
    }
    program.work.charge("checks");
    const d = (definitions.byValue.get(at) ?? []).find(
      (each) => each.kind === "whole" || each.kind === "add",
    );
    if (d === undefined) {
      landings.set(at, null);
      break;
    }
    const owner = d.kind === "whole" ? program.cellOwner.get(d.place) : undefined;
    if (owner === undefined) {
      // (an added element's path made here is kept with the node; a definition's is its own)
      const path =
        d.kind === "add" && d.how !== "elements"
          ? keptArray(program.work, joinSteps(d.path, ["element"]))
          : d.path;
      node = { id: memo.count++, place: d.place, above: null, step: "", path, below: new Map() };
      landings.set(at, node);
      break;
    }
    const kind = program.place(d.place).kind;
    chain.push({
      literal: at,
      step: kind.kind === "property" ? propertyStep(kind.name) : "element",
    });
    at = owner.owner;
  }
  for (let at = chain.length - 1; at >= 0; at -= 1) {
    const { literal: link, step } = chain[at]!;
    if (node !== null) {
      let next: Landing | undefined = node.below.get(step);
      if (next === undefined) {
        next = {
          id: memo.count++,
          place: node.place,
          above: node,
          step,
          path: null,
          below: new Map(),
        };
        node.below.set(step, next);
      }
      node = next;
    }
    landings.set(link, node);
  }
  return node;
}

/** A mixed literal's question at its landing and a path below it: the key path and whether only copies bring it. */
function landingQuestion(
  walk: Consumers,
  node: Landing,
  below: readonly string[],
): LandingQuestion | null {
  const memoKey = joinParts(node.id, below);
  const { questions } = landingMemosOf(walk);
  let question = questions.get(memoKey);
  if (question === undefined) {
    keepText(walk.pass.program.work, memoKey.length);
    const path = joinSteps(landingPath(walk, node), ["element"], below);
    const last = path.at(-1);
    // (only a question kept keeps its path)
    question =
      last === undefined || last === "element" || last === "entry"
        ? null
        : {
            path: keptArray(walk.pass.program.work, path),
            copiesOnly: copiesOnly(walk, node.place, path),
            first: undefined,
            into: null,
          };
    questions.set(memoKey, question);
  }
  return question;
}

/** A landing's key path, made once: its steps up to the nearest landing that has its path, below that path. */
function landingPath(walk: Consumers, node: Landing): readonly string[] {
  if (node.path !== null) return node.path;
  const steps: string[] = [];
  let at: Landing = node;
  while (at.path === null) {
    steps.push(at.step);
    at = at.above!;
  }
  node.path = keptArray(walk.pass.program.work, joinSteps(at.path, steps.reverse()));
  return node.path;
}

/**
 * Which options of an `askForm` field written in place a list literal is (V30 §20): a field written as the list, or its
 * descriptor's `options:`; `undefined` for any other literal. Each step out of a literal is a look-up.
 */
function fieldOptions(walk: Consumers, literal: PlaceId): "field" | "descriptor" | undefined {
  const { program, definitions } = walk.pass;
  const cellOf = (value: PlaceId): PlaceId | undefined =>
    definitions.byValue
      .get(value)
      ?.find((d) => d.kind === "whole" && program.cellOwner.has(d.place))?.place;
  const isFields = (value: PlaceId): boolean =>
    program.consumersOf.get(value)?.some((use) => {
      const ask = use.kind === "part" ? program.opOf.get(use.result) : undefined;
      return (
        ask?.kind === "operation" &&
        ask.evidence?.kind === "form" &&
        ask.named.some((argument) => argument.name === "fields" && argument.value === value)
      );
    }) === true;
  const cell = cellOf(literal);
  if (cell === undefined) return undefined;
  const { owner } = program.cellOwner.get(cell)!;
  if (isFields(owner)) return "field";
  const { kind } = program.place(cell);
  const field = kind.kind === "property" && kind.name === "options" ? cellOf(owner) : undefined;
  return field !== undefined && isFields(program.cellOwner.get(field)!.owner)
    ? "descriptor"
    : undefined;
}

/** The enum in whose data the expression at `site` stands (`bindEnums`). */
function enumAt(walk: Consumers, site: SourceSite): string | undefined {
  const statement = walk.pass.program.flow.expressionAt(site)?.enclosing?.statement;
  return statement?.kind === "letStatement" || statement?.kind === "globalStatement"
    ? statement.ofEnum?.name
    : undefined;
}

/**
 * ADR 0021 1.3: a literal's element of another type than the earliest one's: an error at the element, also where copies
 * brought it into a property and meet there; where they were not found to meet (a cycle of copies that adds or takes
 * steps, docs/specifications/type-inference-accepted-record/admission.md#r4-154), at the property's first direct read or
 * store.
 */
export function mixed(
  walk: Consumers,
  site: SourceSite,
  found: Parameters<Parameters<Admission["literalElements"]>[1]>[1],
): void {
  const { program } = walk.pass;
  const owner = program.cellOwner.get(found.cell);
  const literal = owner?.kind === "cell" ? owner.owner : undefined;
  const cell = program.place(found.cell).kind;
  const step = cell.kind === "cell" ? cell.step : "element";
  // the place the literal lands in, through which a later read reaches the property
  const store =
    literal === undefined || found.path.length === 0 || found.atCopy
      ? null
      : landingOf(walk, literal);
  if (store !== null) {
    // (a key's steps: a dict value is an `element`, as `targetRoot` makes it)
    const below = found.path.map((at) => (at === "entry" ? "element" : at));
    const reach = found.d.value === undefined ? null : valueReach(walk, found.d.value, below);
    // (the offending element and every other contribution through whole copies; each landing's question once)
    const question = reach !== null && reach.brought ? landingQuestion(walk, store, below) : null;
    if (question !== null && question.copiesOnly) {
      if (question.first === undefined)
        question.first = firstDirect(walk, store.place, question.path);
      const copy = reach!.copy === null ? null : (program.ownPlaces[reach!.copy]?.site ?? null);
      if (question.first !== null) {
        question.into ??= placeText(walk, store.place, question.path);
        mixedError(
          walk,
          question.first,
          {
            rule: "store",
            into: question.into,
            type: found.decided,
            written: false,
            decider: null,
            brought: copy ?? site,
            root: storeRoot(walk, store.place),
            steps: storeSteps(walk, store.place, question.path),
          },
          found.kinds,
        );
        return;
      }
    }
  }
  const node = literal === undefined ? null : program.place(literal).kind;
  const collection =
    node?.kind === "value" && node.node === "setLiteral"
      ? "set"
      : step === "entry"
        ? "dict"
        : "list";
  const options =
    literal === undefined || collection !== "list" ? undefined : fieldOptions(walk, literal);
  const inEnum = enumAt(walk, site);
  mixedError(
    walk,
    site,
    {
      rule: "mixed",
      collection,
      ...(inEnum === undefined ? {} : { inEnum: true }),
      // (only the entries of an enum are compared as properties, `entriesOfEnums`)
      ...(inEnum === undefined || owner?.kind !== "property" ? {} : { ofEnum: inEnum }),
      ...(options === undefined ? {} : { options }),
      path: found.path,
      ...(found.shown === undefined ? {} : { shown: found.shown }),
      type: found.earliest,
      ...(found.optional === undefined ? {} : { optional: found.optional }),
      // (the variable the literal is the start value of)
      root: ((d) => (d === undefined ? null : storeRoot(walk, d.place)))(
        literal === undefined
          ? undefined
          : (walk.pass.definitions.byValue.get(literal) ?? []).find(
              (each) => each.kind === "whole" && each.path.length === 0,
            ),
      ),
    },
    found.kinds,
  );
}

/**
 * ADR 0021 1.3, V30 §4 and §16: a list's `+` or a collection's `union` whose right operand's elements are of another
 * type than the left's (`Admission.joinElements`, #1272): an error at the join, a `+=`'s at its right operand. Its fix
 * declares the variable whose start value the joined collection is, with its own start value (#1268), and names the
 * type in words elsewhere (`mixedJoinFix`).
 */
export function mixedJoin(
  walk: Consumers,
  found: Parameters<Parameters<Admission["joinElements"]>[1]>[0],
): void {
  const { program } = walk.pass;
  const { c } = found;
  const right = c.arguments[1]!;
  const place = program.place(c.result).kind;
  const compound = place.kind === "value" && place.node === "compound";
  const site = compound ? (program.ownPlaces[right]?.site ?? c.site) : c.site;
  // (a collection's `union` has a sentence of its own)
  const united = c.contract.name === "union";
  const start = (walk.pass.definitions.byValue.get(found.value) ?? []).find(
    (d) =>
      d.kind === "whole" &&
      d.path.length === 0 &&
      (d.how === "initializer" || d.how === "parameter default"),
  );
  mixedError(
    walk,
    site,
    {
      rule: "mixed",
      collection: found.collection,
      joined: found.joined,
      ...(enumAt(walk, site) === undefined ? {} : { inEnum: true }),
      path: found.path,
      ...(found.shown === undefined ? {} : { shown: found.shown }),
      type: found.earliest,
      root: start === undefined ? null : storeRoot(walk, start.place),
      operator: united ? "union()" : compound ? "+=" : "+",
      levels: found.levels,
      ...(found.optional === undefined ? {} : { optional: found.optional }),
    },
    found.kinds,
  );
}

/**
 * Per pass, the sites of the literals' and joins' errors of mixed elements (`mixed`, `mixedJoin`, made before the walk,
 * `Consumers.check`), and whether they are in order yet.
 */
const MIXED_SITES = new WeakMap<Consumers, { sites: SourceSite[]; sorted: boolean }>();

/** A literal's or a join's error of mixed elements, its site recorded for `holdsMixed`. */
function mixedError(
  walk: Consumers,
  site: SourceSite,
  rule: DiagnosticRule,
  kinds: readonly ItemTag[],
): void {
  error(walk, "written-target", site, rule, kinds);
  let made = MIXED_SITES.get(walk);
  if (made === undefined) MIXED_SITES.set(walk, (made = { sites: [], sorted: true }));
  made.sites.push(site);
  made.sorted = false;
}

/**
 * Whether a literal's or a join's error of mixed elements lies within `site`: a search of their sites, by start, each
 * step charged (their sort once, by their number).
 */
function holdsMixed(walk: Consumers, site: SourceSite): boolean {
  const made = MIXED_SITES.get(walk);
  if (made === undefined) return false;
  if (!made.sorted) {
    walk.pass.program.work.charge("checks", made.sites.length);
    made.sites.sort((a, b) => a.file - b.file || a.start - b.start);
    made.sorted = true;
  }
  const { sites } = made;
  // (the first at or after the site's start, which lies within it where any does)
  let low = 0;
  let high = sites.length;
  while (low < high) {
    walk.pass.program.work.charge("checks");
    const middle = (low + high) >> 1;
    const at = sites[middle]!;
    if (at.file < site.file || (at.file === site.file && at.start < site.start)) low = middle + 1;
    else high = middle;
  }
  const first = sites[low];
  return first !== undefined && first.file === site.file && first.end <= site.end;
}

/** What a mixed answer's first store into a place whose type would be inferred says (`mixedChoice`). */
type Stored = Omit<Extract<DiagnosticRule, { rule: "mixed-choice" }>, "rule" | "command">;

/** Where the buttons' values stand in a choice ask's answer: the answer itself, or an element of `askChoices`' list. */
type ButtonValues = "answer" | "element";
const pathOf = (values: ButtonValues): readonly string[] => (values === "element" ? [values] : []);

/** Per pass, each value's first such store, its own or one a value it passes on reaches (`passedOperands`), once. */
const REACHED: Readonly<Record<ButtonValues, WeakMap<Consumers, Map<PlaceId, Stored | null>>>> = {
  answer: new WeakMap(),
  element: new WeakMap(),
};

/**
 * The first store of `value` itself, or of a literal where it lands, into a place with no written type there whose
 * admitted type holds more than one type and comes from no copy of a written one; a place another store decides as one
 * type keeps that store's check. An argument's call alone types its parameter (V30 §11). The union to declare is every
 * type the place takes; of a list of buttons' `values`, its elements'.
 */
function storedUnion(walk: Consumers, value: PlaceId, values: ButtonValues): Stored | null {
  const { program, definitions } = walk.pass;
  const { admission } = walk;
  const stores = definitions.byValue.get(value) ?? [];
  program.work.charge("checks", stores.length);
  for (const d of stores) {
    if (d.kind !== "whole" && d.kind !== "add") continue;
    // (a literal's cell: where the literal lands, at the cell's step below it)
    const owner = program.cellOwner.get(d.place);
    let place = d.place;
    let path = admission.destPath(d);
    if (owner !== undefined) {
      const landing = landingOf(walk, owner.owner);
      if (landing === null) continue;
      const cell = program.place(d.place).kind;
      place = landing.place;
      path = joinSteps(landingPath(walk, landing), [
        cell.kind === "property" ? propertyStep(cell.name) : "element",
      ]);
    }
    path = joinSteps(path, pathOf(values));
    const written = writtenOf(program.place(place).kind);
    if (written !== null && termAt(written, path) !== null) continue;
    const admitted = admission.admitted(place, path);
    const own = answerRead(walk, value, pathOf(values)).kinds;
    const argument = d.how === "argument";
    if (argument ? oneType(own) : admission.inheritsWritten(place, path) || oneType(admitted))
      continue;
    const steps = storeSteps(walk, place, path);
    return {
      into: placeText(walk, place, path),
      root: storeRoot(walk, place),
      steps,
      type: kindsInOrder(new Set([...admitted.filter((tag) => tag !== "unknown"), ...own])),
      // (a collection root that holds null beside its lists: an optional collection, V30 §13)
      ...(steps.length === 1 && admission.admitted(place, []).includes("null")
        ? { optional: true as const }
        : {}),
    };
  }
  return null;
}

/**
 * The first store whose place's type would be a union of `value`'s, or of what it passes on (`passedOperands`), its
 * own stores first, then each value it reaches in order: each value once per pass (`REACHED`), however many choices
 * reach it, in an explicit post-order, so a chain of `otherwise`s costs its length (#1660).
 */
function reachedUnion(walk: Consumers, start: PlaceId, values: ButtonValues): Stored | null {
  const { program } = walk.pass;
  let memo = REACHED[values].get(walk);
  if (memo === undefined) REACHED[values].set(walk, (memo = new Map()));
  const known = memo.get(start);
  if (known !== undefined) return known;
  const next = new Map<PlaceId, PlaceId[]>();
  const stack: { readonly value: PlaceId; readonly expanded: boolean }[] = [
    { value: start, expanded: false },
  ];
  while (stack.length > 0) {
    const { value, expanded } = stack.pop()!;
    if (memo.has(value)) continue;
    if (expanded) {
      // (what a warning keeping this value declares, from a settled read alone: its known types where more than one,
      // none for one; a stopped read proves neither, whatever it holds)
      if (values === "answer") {
        const read = answerRead(walk, value);
        recordAnswer(walk, value, read.stopped ? "stopped" : oneType(read.kinds) ? [] : read.kinds);
      }
      let found = storedUnion(walk, value, values);
      for (const to of next.get(value)!) found ??= memo.get(to) ?? null;
      memo.set(value, found);
      continue;
    }
    if (next.has(value)) continue;
    const uses = program.consumersOf.get(value) ?? [];
    program.work.charge("checks", uses.length);
    const to = uses.flatMap((use) =>
      use.kind === "part" && passedOperands(program.opOf.get(use.result)).includes(value)
        ? [use.result]
        : [],
    );
    next.set(value, to);
    stack.push({ value, expanded: true });
    for (const each of to.toReversed())
      if (!memo.has(each) && !next.has(each)) stack.push({ value: each, expanded: false });
  }
  return memo.get(start) ?? null;
}

/**
 * V30 §13, §19 (#1352): a choice ask whose buttons return more than one type (whole numbers with numbers are one,
 * `null` beside a type is optional, an unknown button adds none) is one error at the choice, where its answer, as it
 * stands or passed on unchanged (`passedOperands`), lands first in a place whose type would be their union.
 */
function mixedChoice(
  walk: Consumers,
  c: Extract<ValueConstraint, { readonly kind: "operation" }>,
  ask: ChoiceAsk,
): void {
  // (the choice's answer: one known type from a settled read, nothing to record; more than one, the error where it
  // lands, proved whether its read settled or stopped, since a stop only hides types. A stopped read of one known type
  // proves neither: it records what it reaches, each value's own read settled or stopped, and makes no error, #1660)
  const values = ask === "choices" ? "element" : "answer";
  const read = answerRead(walk, c.result, pathOf(values));
  if (oneType(read.kinds) && !read.stopped) return;
  const stored = reachedUnion(walk, c.result, values);
  if (oneType(read.kinds)) return;
  const answer = read.kinds;
  // (a list or set option whose elements mix is that literal's error already; what the answer reaches is recorded)
  if (stored !== null && !holdsMixed(walk, c.site)) {
    const command = ASK_NAMES[ask];
    error(walk, "written-target", c.site, { rule: "mixed-choice", command, ...stored }, answer);
  }
}

/**
 * The mixed choices' check (#1352), each choice once; run after every other consumer's read and the publication.
 */
export function mixedChoices(walk: Consumers): void {
  const { program } = walk.pass;
  const choices = program.constraints.filter(
    (c): c is Extract<ValueConstraint, { readonly kind: "operation" }> =>
      c.kind === "operation" && choiceAskOf(c) !== null,
  );
  for (const c of walk.order(choices)) {
    const node = program.exprAt(c.site);
    const ask = choiceAskOf(c);
    if (node === null || ask === null) continue;
    walk.reading = node;
    mixedChoice(walk, c, ask);
  }
  walk.reading = null;
}
