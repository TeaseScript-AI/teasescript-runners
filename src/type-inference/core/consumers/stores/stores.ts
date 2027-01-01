import type { SourceSite, StoreKind } from "../../../graph.js";
import { SPEAKER_FIELD_DOMAINS } from "../../../../speaker-terms.js";
import {
  concrete,
  contributes,
  deciding,
  fits,
  fitsItem,
  isExternal,
  isOpaque,
  requiredKind,
  type DecidedAt,
  type Decision,
} from "../../admission.js";
import { decidedReturn } from "../../admission/decided-returns.js";
import { followsItsCall } from "../../unknown-returns.js";
import { demandAllowanceFor, joinParts } from "../../budget.js";
import type { Consumers } from "../../consumers.js";
import { typeTags, writtenOf } from "../../contract.js";
import { answeredAsk } from "../../contract/choices.js";
import { termAt } from "../../contract/terms.js";
import { stepIndex, stepsArray, stepsRest, type Steps } from "../../contract/key-ids.js";
import { labelText } from "../../contract/labels.js";
import { writtenInsertion, type Definition } from "../../definitions.js";
import { withoutEmpty } from "../../exact-path.js";
import { bodyGate, carriesPartChecks } from "../../invocations/gate.js";
import { kindsInOrder, makeItem, type Item, type ItemTag, type Writer } from "../../items.js";
import { builtinResult } from "../../method-categories.js";
import { siteKey } from "../../program.js";
import { offendingKinds, type DiagnosticRule, type Obligation } from "../../result.js";
import { type BindingRead, readsBindings } from "./bindings.js";
import { error } from "../reports/diagnostics.js";
import { outsideParts } from "../reports/origins.js";
import { provedFits } from "../reports/proved.js";
import { kindsOf, quietItems } from "../names.js";
import { copiedErrorSite, copiesOnly, storeReach } from "./reach.js";
import { handleStoreDecisions } from "./message-text.js";
import { steppedPathUnused, waive } from "./stepped-copies.js";
import {
  copyMemberWarning,
  nullWarning,
  obligation,
  placeText,
  refusedStore,
  storeRoot,
  storeSteps,
  storeWarning,
} from "../reports/warnings.js";

// The stores' obligations (each store must fit its destination's written or decided type): each admitted store's check,
// a key's decision on demand, a stopped key's marks.

type StoreRule = Extract<DiagnosticRule, { readonly rule: "store" }>;

/** The route's refusal of a conflict `absentPrefix` cannot prove certain (#1749). */
const BELOW_NULL = "a value that does not fit, below a value that may be null";
const NO_ITEMS: readonly Item[] = [];

/**
 * The whole stores that owe a warning for their own outside data (r4-570): what a `let`, a `global` or an assignment
 * keeps. A compound assignment stores an operation's result, not the outside data itself.
 */
const KEEPING: ReadonlySet<string> = new Set<StoreKind>([
  "initializer",
  "assignment",
  "element",
  "property",
]);

const writerRank = (writer: Writer | null): number =>
  writer === null ? Infinity : writer.file * 1e9 + writer.start;

/** Each walk's class sides whose members' values a quiet proof has already marked quiet, kept as long as the walk. */
const quietSides = new WeakMap<Consumers, Set<string>>();

function quietSidesOf(walk: Consumers): Set<string> {
  let known = quietSides.get(walk);
  if (known === undefined) quietSides.set(walk, (known = new Set()));
  return known;
}

/**
 * Whether an item is external data for the boundary check: an external unknown, or a kind a type test proved of
 * external data that still carries its ingress (`fromExternal`: the test proves the kind, never the ingress, #1073; a
 * result computed from it brought no data in).
 */
function boundaryData(item: Item): boolean {
  return isExternal(item) || item.fromExternal === true;
}

/** Where a store's warning about outside data stands: at the read that brings the item, else at the stored value. */
function outsideSite(walk: Consumers, d: Definition, at: Steps, item: Item): SourceSite {
  return d.kind === "whole"
    ? walk.admission.ingressSiteOf(d, at, item)
    : walk.admission.contributionSited(d.site, item, d);
}

/**
 * One admission decision for one key as one demand, bounded by the analysis's work limit alone, past which the analysis
 * is refused (#2801); `allowance`, the program's nodes' (a decision's stores come from every call site), stays in its
 * record alone. A key whose decision stopped, or that a literal's stopped element left undecided (#2289), stands for its
 * stores' obligations (`stoppedStores`).
 */
export function decide(walk: Consumers, group: DecidedAt, lazily = false): Decision | null {
  const { root } = group;
  const ledger = walk.pass.program.work;
  const before = ledger.own;
  const allowance = demandAllowanceFor(walk.pass.program.flow.nodes.length);
  // (a key whose decision stopped, in this pass or before it, or a key below one: undecided, no decision runs)
  if (walk.admission.decisionStoppedAt(group)) {
    walk.decisions.push(walk.admission.decisionWork(group, 0, allowance, true));
    // (the stopped stores keep arrays: a cursor's steps copied out, `stepsArray`)
    walk.stoppedStores(root, stepsArray(walk.admission.stepsAt(group)));
    return null;
  }
  // (its work is the decision's, not a consumer read's)
  walk.reading = null;
  try {
    const decision = walk.admission.decide(group, lazily);
    // (#2289: a decision a literal's stopped element left undecided owes what a stopped one's stores owe)
    // (no test reaches this guard; it stays so that a stop never loses a check, #2289)
    if (decision === null && walk.admission.budgetUndecidedKey(group))
      walk.stoppedStores(root, stepsArray(walk.admission.stepsAt(group)));
    return decision;
  } finally {
    walk.decisions.push(walk.admission.decisionWork(group, ledger.own - before, allowance, false));
  }
}

/**
 * The variable or parameter with its own written type a read at a site reads (`readsBindings`): by the
 * read's place (`placeBySite`) and the binding it reads (`occurrenceOf`), map reads alone; `null` for any other site. A
 * store's sentence asks it only where it names a copy's source (#2289), so nothing runs for a rule no sentence words.
 */
function declaredRead(walk: Consumers): BindingRead {
  const { program } = walk.pass;
  return (read) => {
    const occurrence = program.placeBySite.get(siteKey(read));
    if (occurrence === undefined) return null;
    const binding = program.occurrenceOf.get(occurrence);
    if (binding === undefined) {
      // (#2378: a call of a function with a written result, a copy of that result; named by the function)
      const site = program.callSites.get(occurrence);
      if (site === undefined) return null;
      const fn = site.callee();
      const result = writtenOf(program.place(fn.result).kind);
      return result === null ? null : { name: fn.name, site: fn.site, type: typeTags(result) };
    }
    const { kind, site } = program.place(binding);
    const written = writtenOf(kind);
    const declared =
      kind.kind === "parameter" ||
      (kind.kind === "binding" && (kind.declared === "let" || kind.declared === "global"));
    return written === null || site === null || !declared
      ? null
      : { name: kind.name, site, type: typeTags(written) };
  };
}

/**
 * Whether `d` is the start value of a speaker's own field, set up with the globals (V30 §37): no plan carries a check for
 * a copied value there, and one copied from a place with a written type was checked by that type (r4-578).
 */
function startsOwnField(walk: Consumers, d: Definition): boolean {
  return (
    d.kind === "whole" &&
    d.how === "initializer" &&
    walk.pass.program.place(d.place).kind.kind === "speakerProperty"
  );
}

/** Stores and arguments against their place's admitted type, written or decided by admission. */
export function admittedStores(walk: Consumers): void {
  const { program, definitions } = walk.pass;
  const admission = walk.admission;
  const binding = declaredRead(walk);
  function* decided(): Generator<readonly [DecidedAt, Decision]> {
    for (const group of walk.order<DecidedAt>(admission.groups())) {
      // (a speaker's built-in field takes what its domain takes, no type its first store decides: `speakerField`; what
      // several speakers' fields give is judged at each field)
      const field = program.place(group.root).kind;
      if (field.kind === "speakerProperties") continue;
      if (field.kind === "speakerProperty" && SPEAKER_FIELD_DOMAINS.has(field.name)) continue;
      const decision = decide(walk, group);
      // (its decision ended: what a stop forgets by is kept for its place only while another can stop it, #1599)
      walk.pass.contract.decided(group.root);
      if (decision !== null) yield [group, decision];
    }
    yield* handleStoreDecisions(walk);
  }
  for (const [group, decision] of decided()) {
    // (a cursor's group's steps made only where a diagnostic or a check names its path)
    const { root } = group;
    // (the sentences and checks keep arrays: a cursor's steps copied out once, `stepsArray`)
    let made: readonly string[] | undefined;
    const path = (): readonly string[] =>
      (made ??= group.path ?? stepsArray(admission.stepsAt(group)));
    const { tags, nullable, decider } = decision;
    // (the label's text made where a diagnostic or a check shows it, not for every decision)
    const label = (): string => labelText(walk.pass.contract, decision.label);
    const written = decision.written;
    const nullableTags = written && nullable ? [...tags, "null" as const] : tags;
    // (#2727: where the decision counts kinds possible only through external data as such, `marks`, one fits only as a
    // written type takes it, `fitsItem`; the errors below keep `fits`, so no such store is rejected at compile time)
    const fitsStore = (item: Item, ref: ItemTag): boolean =>
      decision.marks === true ? fitsItem(item, ref, written) : fits(item.tag, ref, written);
    const fitsAny = (item: Item): boolean =>
      item.tag === "unknown" ||
      (item.tag === "null" ? nullable : tags.some((tag) => fits(item.tag, tag, written)));
    const fitting = (item: Item): boolean =>
      item.tag === "unknown" ||
      (concrete(item) && tags.some((tag) => fits(item.tag, tag, written)));
    const named = (): readonly ItemTag[] =>
      written || !admission.admitted(root, path()).includes("null")
        ? nullableTags
        : [...tags, "null"];
    const rule = (brought: SourceSite | null = null): StoreRule => {
      const made: StoreRule = {
        rule: "store",
        into: decision.handleStore === undefined ? placeText(walk, root, path()) : `'${label()}'`,
        type: named(),
        written,
        decider: decider?.site ?? null,
        brought,
        root: storeRoot(walk, root),
        steps: storeSteps(walk, root, path(), written ? writtenOf(program.place(root).kind) : null),
        ...(!written && decision.checksExternal ? { copied: true as const } : {}),
        ...(decision.open === undefined ? {} : { open: decision.open }),
        ...(decision.handleStore === undefined ? {} : { handleStore: decision.handleStore }),
      };
      // (a copy decides it: the sentence's reader of the declared variable it copies, beside the rule, #2289)
      if ((written || decision.checksExternal) && !decision.own) readsBindings(made, binding);
      return made;
    };
    if (decision.published) {
      for (const candidate of decision.candidates)
        // (its members by reference, read one by one only while each owes: no per-path member list)
        for (let index = 0; index <= (candidate.members?.length ?? 0); index += 1) {
          const d = index === 0 ? candidate.d : candidate.members![index - 1]!;
          const { at } = candidate;
          walk.reading = d.node;
          // (a class's representative proves its members: its site is the class's proof, each member a visit)
          program.work.charge(index === 0 ? "quietProofs" : "c1Visits");
          const site = admission.namedExternalSite(d, at);
          // (r4-507, r4-570: with no named data there, a store's own outside data at the store's own level, an
          // `addAll`'s list at its element, owes its check's warning, as at a decided place)
          const tells = d.kind === "add" || (d.kind === "whole" && KEEPING.has(d.how));
          if (site === null && tells && at.length === (d.how === "elements" ? 1 : 0)) {
            const value = admission.valueAt(d, stepsRest(at));
            const own = value.filter(
              (item) => isExternal(item) && admission.ownIngress(item, d, at),
            );
            if (own.length === 0) break;
            if (!(
              at.length === 0 &&
              d.value !== undefined &&
              provedFits(walk, d.value, [], tags, nullable)
            ))
              for (const { item } of offendingKinds(own)) {
                const against = admission.admitted(root, path());
                const where = outsideSite(walk, d, at, item);
                storeWarning(walk, where, label(), item, against, rule(), value.filter(fitting));
              }
            continue;
          }
          // (an equivalent copy holds what its representative holds: none of them owes it)
          if (site === null) break;
          const value = admission.valueAt(d, stepsRest(at));
          const named = value.filter(
            (item) => isExternal(item) && !admission.ownIngress(item, d, at),
          );
          const against = admission.admitted(root, path());
          // (#4440: a value the proof query proves fits owes no kind's warning; its ingress keeps its boundary)
          if (
            named.length === 0 ||
            !(
              at.length === 0 &&
              d.value !== undefined &&
              provedFits(walk, d.value, [], tags, nullable)
            )
          )
            for (const { item } of offendingKinds(named))
              storeWarning(walk, site, label(), item, against, rule(), value.filter(fitting));
          // the named data's own ingress keeps its boundary, as at a decided store (a kind a test proved of it too)
          for (const item of value)
            if (boundaryData(item) && !admission.ownIngress(item, d, at))
              admission.boundaryFor(item, () => {
                const text = label();
                return obligation(
                  "copy-type",
                  site,
                  text,
                  against.map(requiredKind),
                  `validate ${text} against ${against.join("|")}`,
                );
              });
        }
      continue;
    }
    // the store that decides the type by the other buttons of a choice, whose text may be a dict's key (V30 §19)
    const keyWarning = (d: Definition, item: Item, items: readonly Item[]): boolean => {
      const ask = d.value === undefined ? null : answeredAsk(program, d.value);
      if (item.dictKey !== true || d !== decider || ask === null) return false;
      const { into, root: of, steps, type } = rule();
      const union = kindsInOrder(new Set([...type, item.tag]));
      const beside = { rule: "mixed-choice", ask, into, root: of, steps, type: union } as const;
      storeWarning(
        walk,
        d.site,
        label(),
        item,
        type,
        { ...beside, besideKey: type },
        items.filter(fitting),
      );
      return true;
    };
    const ownKey = (d: Definition): void => {
      if (d.value === undefined || answeredAsk(program, d.value) === null) return;
      const items = admission.valueAt(d, stepsRest([]));
      for (const item of items)
        if (!fitsAny(item) && item.tag !== "empty") keyWarning(d, item, items);
    };
    // (#4440: whether the last visit's kinds were discharged, so its class's members are each visited)
    let discharged = false;
    const visit = (d: Definition, at: Steps): void => {
      discharged = false;
      // (#2289: a strict literal cell's undeclared host element leaves through its decider's own store, which is
      // checked)
      if (d === decider && at.length === 0 && decision.deciderHost !== true) return ownKey(d);
      walk.reading = d.node;
      if (at.length === 0 || startsOwnField(walk, d)) {
        // (a kind possible only through external data is quiet only where it fits, `fitsStore`, #2727)
        const quiet = quietItems(walk, d.value, stepsArray(at));
        if (
          quiet !== null &&
          quiet.every((item) =>
            item.tag === "null" ? nullable : tags.some((ref) => fitsStore(item, ref)),
          )
        ) {
          if (at.length === 0) walk.skip(d.value);
          return;
        }
      }
      // (ADR 0021 1.5, V30 §11: what a return of unknown type or of a parameter without a type brings owes nothing at a
      // result without a written type, `followsItsCall`; the known returns still agree)
      const returned = !written && at.length === 0 && program.place(root).kind.kind === "result";
      const free = returned ? followsItsCall(walk.pass, d) : null;
      const read = decision.judges ?? admission.valueAt(d, stepsRest(at));
      // (V30 §§12, 17: a returned variable of a decided type gives that type, whatever was stored into it)
      const all =
        (returned ? decidedReturn(admission, d, read, decider, tags, nullable) : null) ?? read;
      const items = free === null ? all : all.filter((item) => !free(item));
      // (#4440: where the proof query proves the value stored whole fits, no kind of it errs or warns, `judged`; its
      // external data keeps its boundary checks, which ask `items`)
      discharged =
        at.length === 0 &&
        d.value !== undefined &&
        items.some(
          (item) =>
            item.tag === "unknown" ||
            (item.tag === "null"
              ? !nullable
              : item.tag !== "empty" && !tags.some((tag) => fitsStore(item, tag))),
        ) &&
        provedFits(walk, d.value, [], tags, nullable);
      const judged = discharged ? NO_ITEMS : items;
      // a dead call's argument holding a kind that came through a call may lack the marks that call's binding would
      // give (`called`): it stays unchecked
      if (
        d.how === "argument" &&
        !program.live(d.node) &&
        items.some((item) => item.called === true)
      )
        return;
      const before = decider !== null && admission.sourceOrder(d) < admission.sourceOrder(decider);
      const copy = before && at.length === 0 ? decision.unsettledCopies?.get(d) : undefined;
      if (copy !== undefined) {
        const nullable = admission.admitted(root, path()).includes("null");
        const required = nullable ? [...tags, "null" as const] : tags;
        const outside = copy.members.find((member) =>
          member === "null" ? !nullable : !tags.some((tag) => fits(member, tag, true)),
        );
        if (outside !== undefined)
          copyMemberWarning(
            walk,
            d.site,
            label(),
            items.find((item) => item.tag === outside) ?? makeItem(outside),
            required,
            { ...rule(), union: copy.members },
            items.filter(fitting),
          );
        return;
      }
      const bad = deciding(judged).filter(
        (item) => !tags.some((tag) => fits(item.tag, tag, written)),
      );
      const nulls = judged.filter((item) => item.tag === "null");
      // (V30 §12: where the value may hold `null` above the path, the path may be absent and its conflict only
      // possible; certain where the place's type there, its own or one a copy keeps (`keptTakesNoNull`), takes no
      // `null`, or no value standing there holds one; asked only before an error, once a visit: both gates return after
      // it, #1749)
      const absentPrefix = (): boolean => {
        const steps = stepsArray(at);
        const full = path();
        const own = written ? writtenOf(program.place(root).kind) : null;
        // (the place's own written type at each prefix, by one descent from the store's destination)
        const from = full.length - steps.length;
        let above = own === null ? null : termAt(own, full.slice(0, from));
        for (let length = 0; length < steps.length; length += 1) {
          if (length > 0 && above !== null)
            above = termAt(above, full.slice(from + length - 1, from + length));
          if (above !== null && !typeTags(above).includes("null")) continue;
          if (own === null && keptTakesNoNull(full.slice(0, from + length))) continue;
          if (admission.valueAt(d, steps.slice(0, length)).some((item) => item.tag === "null"))
            return true;
        }
        return false;
      };
      // (a type a copy keeps at a prefix, decided as any key is, its `null` by admission's rule)
      const keptTakesNoNull = (prefix: readonly string[]): boolean => {
        if (!admission.inheritsWritten(root, prefix)) return false;
        const kept = admission.admitted(root, prefix);
        return kept.length > 0 && !kept.includes("null") && !kept.includes("unknown");
      };
      if (bad.length > 0 && d !== decider && admission.cycling.has(d.uid)) {
        storeWarning(
          walk,
          d.site,
          label(),
          { ...bad[0]!, cert: "pos" },
          tags,
          rule(),
          items.filter(fitting),
        );
        return;
      }
      // ADR 0021 1.1 and 1.7: a literal's cell whose kinds are all known and none fits, a `null` where the path takes
      // none included, is an error, sited at the cell's value place (#4003)
      const wrong =
        written &&
        stepIndex(at, "element") >= 0 &&
        (d.kind === "whole" || writtenInsertion(program, d) !== null) &&
        d !== decider &&
        !admission.cycling.has(d.uid)
          ? admission.offendingAt(
              d,
              at,
              (elements) =>
                elements.length > 0 &&
                elements.every(
                  (item) => item.cert === "def" && (concrete(item) || item.tag === "null"),
                ) &&
                !elements.some(fitsAny),
              true,
            )
          : null;
      if (wrong !== null) {
        walk.wrongCells.add(wrong.value!);
        error(
          walk,
          "written-target",
          program.place(wrong.value!).site ?? d.site,
          rule(),
          kindsOf(walk, wrong.value!, d.node).map((item) => item.tag),
        );
        admission.reject(d, root, path());
        return;
      }
      // (`downgraded`: a gated conflict `absentPrefix` cannot prove certain is refused by name, one refusal at the
      // store, and the visit ends, so no later arm errs there; V30's check there is #4331's, #1749)
      const downgraded = (): boolean => {
        if (!absentPrefix()) return false;
        refusedStore(walk, d.site, label(), undefined, { ...rule(), refused: BELOW_NULL });
        return true;
      };
      if (bad.length > 0 && d !== decider && !items.some(fitting)) {
        if (downgraded()) return;
        const reach = !written && d.place === root ? storeReach(walk, d, path()) : null;
        const { site, brought } = copiedErrorSite(
          walk,
          admission.siteAt(d, at, (elements) =>
            deciding(elements).some((item) => !tags.some((tag) => fits(item.tag, tag, written))),
          ),
          root,
          path(),
          reach !== null &&
            reach.brought &&
            !admission.atCopy(root, path()) &&
            copiesOnly(walk, root, path()),
          () => reach?.copy ?? null,
        );
        // (a `null` the type the error names does not hold joins the definite kinds it names, so the written union it
        // suggests takes the value whole: an untyped place takes a later `null`, a written union does not, rule 1.2)
        const made = rule(brought);
        error(walk, "written-target", site, made, [
          ...bad.map((item) => item.tag),
          ...(nulls.length > 0 && !made.type.includes("null") ? ["null" as const] : []),
        ]);
        admission.reject(d, root, path());
        return;
      }
      // ADR 1.7: a value none of whose kinds fits errs, against a written type at any path or a type decided earlier
      // in the source for a store into the place itself; never against a later decider, never under a guard, and not
      // where the collection may be empty (no element: the empty list fits); the store is rejected, whether its kinds
      // are definite or possible: none of them fits
      if (
        !before &&
        judged.length > 0 &&
        (written || at.length === 0) &&
        !(
          at.length > 0 &&
          d.kind !== "const" &&
          walk.valueRun(d.value!, d.node, stepsRest(at)).some((item) => item.tag === "empty")
        ) &&
        !items.some((item) => item.guarded === true) &&
        !items.some(fitsAny)
      ) {
        if (downgraded()) return;
        error(
          walk,
          "written-target",
          admission.siteAt(d, at, (elements) => elements.length > 0 && !elements.some(fitsAny)),
          rule(),
          items.map((item) => item.tag),
        );
        admission.reject(d, root, path());
        return;
      }
      const later = (item: Item): Item => (before ? { ...item, context: "later" } : item);
      // An addAll's first element step is the inserted value's destination. Only steps below it
      // can be parts of a whole outside value.
      const inserted = d.kind === "add" && d.how === "elements" ? 1 : 0;
      const whole =
        decision.checksExternal || at.length <= inserted || d.kind === "const"
          ? null
          : admission.wholeBelow(d.value!, at);
      // (a `load` or `fromJson` typed by its default alone validates the loaded value by the default's own kinds: host
      // data the default holds leaves the path's kind open, its contribution the store check's)
      const record =
        whole !== null && definitions.ingress.has(whole) && !admission.typedByDefault(whole);
      const wholeKinds =
        whole === null || definitions.ingress.has(whole)
          ? []
          : withoutEmpty(walk.valueRun(whole, d.node, []));
      // (as below a copy whose part there decides nothing, its value not known at the copy: V30 §12, #4262)
      const below =
        decision.openCopies?.has(d) === true ||
        (whole !== null &&
          (record || (wholeKinds.length > 0 && wholeKinds.every((item) => isExternal(item)))));
      // A check at an earlier place or a parameter says nothing about the parts this destination
      // requires. Keep the exception at the value's own entry (V30 §12). Opaque values and own
      // reads owe their own warnings even below a whole outside value.
      const outsidePart = (item: Item): boolean =>
        below &&
        at.length > 0 &&
        isExternal(item) &&
        !isOpaque(item) &&
        !admission.ownReadItem(item, d);
      // A host function's result enters at the call itself (#5505). Unlike a host global
      // or load, it has no ingress leaf for ownIngress to recognise.
      const source = d.value === undefined ? undefined : program.opOf.get(d.value);
      const hostResult =
        source?.kind === "operation" &&
        source.contract.family === "builtin" &&
        builtinResult(source.contract.name) === undefined;
      // Only a whole, non-transfer definition writes to its enclosing statement's destination.
      // Limit new checks to stores that carry parts. Other refusals are settled by routeOutcome.
      const place = program.place(d.place).kind;
      const carriesParts =
        program.outsideParts.owed &&
        !hostResult &&
        d.kind === "whole" &&
        d.fn === undefined &&
        carriesPartChecks(d.node.statement) &&
        !bodyGate(
          place.kind === "parameter"
            ? program.functionRegion(place.fn)?.declaration.parameters[place.index]
            : undefined,
        );
      // every concrete kind that does not fit, definite or possible, owes its check (`fitsStore`: a number an operation
      // over host data gives owes it at a decided `integer`, #2727)
      const offending = judged
        .filter(
          (item) =>
            (concrete(item) && !tags.some((tag) => fitsStore(item, tag))) ||
            (item.tag === "unknown" &&
              (at.length === 0
                ? isOpaque(item) || isExternal(item)
                : contributes(item) &&
                  (!outsidePart(item) || (carriesParts && !admission.ownIngress(item, d, at))))),
        )
        .sort((a, b) => writerRank(a.writer) - writerRank(b.writer));
      // (a path that only a cycle of copies taking a step brings other kinds to, and nothing reads, owes the copy no
      // check: its warnings are made and marked by their obligations, and the plan leaves them and the path out,
      // docs/specifications/type-inference-accepted-record/admission.md#r4-478)
      const waived =
        !written &&
        d.place === root &&
        walk.pass.contract.stoppedCount === 0 &&
        at.length > 0 &&
        steppedPathUnused(
          walk,
          d,
          root,
          path,
          offending.filter((item) => !outsidePart(item)),
          fitsAny,
          decider,
        );
      const made: Obligation[] | undefined = waived ? [] : undefined;
      for (const { item } of offendingKinds(offending)) {
        if (keyWarning(d, item, items)) continue;
        const target = rule();
        const part = outsidePart(item);
        const parts: Obligation[] | undefined = part ? [] : undefined;
        storeWarning(
          walk,
          isExternal(item) ? outsideSite(walk, d, at, item) : d.site,
          label(),
          later(item),
          target.type,
          target,
          items.filter(fitting),
          parts ?? made,
        );
        if (parts !== undefined && parts.length > 0) {
          program.outsideParts.made(d.node);
          for (const check of parts) {
            outsideParts.add(check);
            made?.push(check);
          }
        }
      }
      if (made !== undefined) waive(walk, d.site, path(), made);
      if (
        d.value !== undefined &&
        definitions.ingress.has(d.value) &&
        (at.length === 0 || (d.kind === "add" && at.length === 1 && at.at(0) === "element"))
      )
        admission.boundaryAt(d);
      // (only external data owes it, `boundaryFor`: the label shown only where the check is owed, #1483)
      for (const item of items)
        if (boundaryData(item)) {
          const cell = admission.cellSited(d.site, item, d);
          admission.boundaryFor(item, () => {
            const text = label();
            return obligation(
              "copy-type",
              cell,
              text,
              tags.map(requiredKind),
              `validate ${text} against ${tags.join("|")}`,
            );
          });
        }
      // a null beside external data owes its null-check, unless the destination's admitted type holds null; a possible
      // null into a non-nullable type a null-check, a definite one an error
      const external = items.some(isExternal);
      if (
        (!nullable && (at.length === 0 || written) && !before) ||
        (external && !admission.admitted(root, path()).includes("null"))
      )
        for (const item of nulls)
          if (item.cert === "def" && !external) {
            error(
              walk,
              "written-target",
              admission.siteAt(d, at, (elements) =>
                elements.some((element) => element.tag === "null" && element.cert === "def"),
              ),
              rule(),
              ["null"],
            );
            admission.reject(d, root, path());
          } else {
            const text = label();
            nullWarning(
              walk,
              "written-target",
              d.site,
              later(item),
              `check that the value is not null before ${text} holds it`,
              text,
              rule(),
              items.filter(fitting),
              tags.map(requiredKind),
            );
          }
    };
    // a class's quiet proofs, one per side of the decider, each its side's first member but the decider's own store;
    // a proof that emits nothing (no diagnostic, rejection or check) proves its side quiet, else each member of the
    // side is visited. The class in source order (its representative, then its members by reference), each side a
    // range of it found by a binary search: no per-path member list
    const emitted = (): number =>
      walk.diagnostics.length + admission.rejections + admission.readChecks.length;
    const order = decider === null ? null : admission.sourceOrder(decider);
    for (const { d, at, members } of decision.candidates) {
      if (members === undefined) {
        visit(d, at);
        continue;
      }
      const member = (index: number): Definition => (index === 0 ? d : members[index - 1]!);
      const size = members.length + 1;
      let split = 0;
      if (order !== null) {
        let high = size;
        while (split < high) {
          const middle = (split + high) >> 1;
          program.work.charge("quietProofs");
          if (admission.sourceOrder(member(middle)) < order) split = middle + 1;
          else high = middle;
        }
      }
      for (const [low, high] of [
        [0, split],
        [split, size],
      ] as const) {
        let proof = low;
        if (proof < high && member(proof) === decider && at.length === 0) {
          ownKey(member(proof));
          proof += 1;
        }
        if (proof >= high) continue;
        program.work.charge("quietProofs");
        const was = emitted();
        visit(member(proof), at);
        const value = member(proof).value;
        if (emitted() === was && !discharged) {
          // (equivalent values are quiet alike: each side's once)
          const side = joinParts(d.uid, low, high);
          const sides = quietSidesOf(walk);
          if (value !== undefined && walk.quiet.has(value) && !sides.has(side)) {
            sides.add(side);
            program.work.charge("checksSkipped");
            for (let index = low; index < high; index += 1) {
              program.work.charge("checksSkipped");
              const skipped = member(index).value;
              if (index !== proof && skipped !== undefined) walk.quiet.add(skipped);
            }
          }
          continue;
        }
        for (let index = low; index < high; index += 1) {
          if (index === proof) continue;
          program.work.charge("c1Visits");
          visit(member(index), at);
        }
      }
    }
  }
  // (the member-answer oracle's paths the copies land and no decision took)
  admission.compareLanded();
}
