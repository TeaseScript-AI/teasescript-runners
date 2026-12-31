// long-comment -- what the route publishes at each kind of function place and why it declines, which the code cannot show
// What the candidate route publishes at a function's places (#2806's body and
// `tests/helpers/type-core/function-places.ts`). The core answers a parameter without a written type
// from all its calls together, where ADR 0021 rule 1.5 types it per call, so each of these refusals is answered per call
// (`backend.ts`'s `lifted`), else over all calls where its rule admits that answer (`OverAllCalls`), else declines:
// - a place without a written type is given nothing: a diagnostic or a check the route would publish there
//   (`untypedFunctionPlace`), but a store into a parameter its function never reads owes none (`unreadParameter`),
//   and a return in a function whose parameters all have a written type takes its result's check as a variable's
//   where that check is for a scalar, `null`, or a union of those, and every part of the value has an answer, none
//   `unknown` (`resultAsVariable`, r4-504), and a list joined into a parameter of a function called once uses one
//   whole-list check for its items, its warning, where the analysis reports one, naming the call (`single-call-join.ts`);
//   and two returns whose known kinds disagree are V30 §17's error where a function's returns must agree
//   (`#returnsDisagree`, `returnsMustAgree`, r4-556);
// - a diagnostic that depends on an answer the core took from a function's transfers
//   (`transferDerived`): its expression, or a part of it, reads a marked value (`untyped-mark.ts`: a
//   parameter without a written type or a copy of one, or a written parameter whose type leaves a part open), or so
//   does the store its rule names, the member's or the one that decided the place's type; until checking is per
//   call (ADR 0021 rule 1.5) and an open part is known only when the script runs (#2887). Rule A stays its own test:
//   it is about the place a store writes, which has no answer to carry a mark;
// - a place with a written type keeps its check where the stored value itself carries the mark (`keptChecks`), with no
//   warning, as today's plan has it; the mark stops as far as a written type spells (`placeMarked`, `untyped-mark.ts`).
// - a `return` into a result without a written type, in a function with a parameter without one, follows each call
//   (V30 §17): a store's warning against the whole result at a value it gives whole owes no check there
//   (`returnOwesNothing`), as each caller reads every kind it may return; a part's check stays refused (#2768), and an
//   error there too, as the answer over all calls drops the value it rejects, but for `#returnsDisagree`'s.
// A parameter's own exception is per call: a use of a parameter without a written type, directly or through calls (a
// read of it outside its tests' guard regions passed to another such parameter, a relay), that every call's argument
// fits or leaves unknown, and its default fits
// (`composeDirect`, accepted record r4-466). Its warning gives way (`superseded`), but where a call of an unknown
// argument, or a relaying call that carries one, reaches it, the use's own warning stands once and names those calls
// (`groupedWarning`); an error there is proved from the use itself (a guard's type) and keeps its refusal. An argument
// or a default stored into a parameter whose every use is so judged, takes any value or relays to such a parameter owes
// no check (`coveredTransfer`).
// A function with one call site answered in one environment wherever it runs (#2768 step 3a, `#eachCall`): a diagnostic
// whose marked reads are all its own untyped parameters, directly or through its variables, is that call's, and the two
// gates pass it.
import type { Expression, Statement } from "../../../ast.js";
import type { TypePlan } from "../../../plan/model.js";
import { expressionParts } from "../../../expression-children.js";
import type { Answers } from "../answers.js";
import type { Item } from "../items.js";
import type { CheckedDiagnostic } from "../result.js";
import {
  isTransfer,
  OutsideContract,
  type OverAllCalls,
  type SliceIndex,
  type Store,
  storedValue,
  type Transfer,
  unwrap,
} from "./slice-index.js";
import type { Contracts } from "./store-contracts.js";
import type { FunctionSignature, PlaceId, SourceSite } from "../../graph.js";
import {
  composeDirect,
  type Composition,
  type Judged,
  type Verdict,
} from "../function-requirements/compose.js";
import { storePlace } from "./slice-index.js";
import { explainingItem, provenanceOf, readChecksItself } from "../result.js";
import { runCheckedWarning } from "../messages/run-checked.js";
import { transferTarget } from "./transfers.js";
import { SCALAR_NAMES } from "../written.js";
import { joinCovers, SingleCallJoins } from "./single-call-join.js";

export const sameSite = (a: SourceSite, b: SourceSite): boolean =>
  a.file === b.file && a.start === b.start && a.end === b.end;

export class FunctionPlaces {
  /** Whether an expression, or a part of it, reads a marked value: each expression decided once. */
  readonly #reads = new Map<Expression, boolean>();
  /** Whether an expression, or a part of it, answers an `unknown` item or has no answer: each decided once. */
  readonly #unknown = new Map<Expression, boolean>();
  /** The places the program reads and its functions by site, once (`unreadParameter`). */
  #unread: {
    read: ReadonlySet<PlaceId>;
    signatures: ReadonlyMap<string, FunctionSignature>;
  } | null = null;
  /** Whether a function of the program has a parameter, the only source of the mark. */
  readonly #marks: boolean;

  /** The direct requirements' verdicts per call, and the formals whose every actual and default is covered. */
  readonly composition: Composition;
  readonly #superseded = new Set<CheckedDiagnostic>();
  /** Each verdict's first warning at the use, kept as the grouped warning for its calls of unknown actuals. */
  readonly #kept = new Map<CheckedDiagnostic, Verdict>();
  readonly #keptVerdicts = new Set<Verdict>();
  /**
   * The sites of the kept warnings the compile publishes (in code that runs, not a read that checks itself), by the
   * sites of the calls they name and of their actuals, made once (`unowed`). A kept warning is a candidate only.
   */
  #named: Map<string, SourceSite[]> | null = null;
  #bySite: Map<string, Verdict[]> | null = null;
  readonly #grouped = new Map<CheckedDiagnostic, CheckedDiagnostic>();
  /** The list joins into a parameter that take one check (`single-call-join.ts`). */
  readonly joins: SingleCallJoins;

  public constructor(
    private readonly answers: Answers,
    private readonly index: SliceIndex,
    private readonly contracts: Contracts,
    private readonly reported: (
      diagnostics: readonly CheckedDiagnostic[],
    ) => readonly CheckedDiagnostic[],
  ) {
    this.#marks = index.statements.some(
      (statement) => statement.kind === "functionDeclaration" && statement.parameters.length > 0,
    );
    this.joins = new SingleCallJoins(answers, index, contracts);
    this.composition =
      !this.#marks || answers.budget.exhausted !== null
        ? { verdicts: [], covered: new Set() }
        : this.#compose();
    if (this.composition.verdicts.length > 0 || this.composition.covered.size > 0)
      for (const diagnostic of answers.diagnostics) this.#judge(diagnostic);
  }

  #compose(): Composition {
    const program = this.answers.program();
    const classify = (items: readonly Item[]): Judged => {
      if (items.length === 0) return { kind: "unjudged" };
      if (items.some((item) => item.untypedParameter === true || item.guarded === true))
        return { kind: "unjudged" };
      if (items.every((item) => item.tag === "unknown" && (item.reasons & ~3) === 0))
        return { kind: "unknown" };
      const tags = items.filter((item) => item.tag !== "empty");
      if (tags.length === 0 || tags.some((item) => item.tag === "unknown" || item.cert !== "def"))
        return { kind: "unjudged" };
      return { kind: "known", tags: [...new Set(tags.map((item) => item.tag))] };
    };
    // (an actual, a default or a fixed peer, judged only in a form of `JUDGED_FORMS`: every other form is unjudged, so
    // its formal or its use keeps its refusal by name)
    const judge = (value: number): Judged => {
      const site = program.place(value).site;
      const found = site === null ? undefined : this.index.findExpressionAt(site);
      const form = found === undefined ? undefined : JUDGED_FORMS[found.kind];
      if (site === null || form === undefined) return { kind: "unjudged" };
      const node = this.answers.graph.expressionAt(site);
      const items = node === undefined ? undefined : this.answers.at(node)?.items;
      if (items === undefined) return { kind: "unjudged" };
      const own = classify(items);
      if (own.kind === "unjudged" || form === "literal") return own;
      // (a read: of outside data by its own answer; of a variable by its own answer, which a guard narrows, joined
      // with the variable's contract (`Answers.place`: its written type, or every kind stored into it anywhere); of any
      // other place unjudged)
      const binding = program.occurrenceOf.get(value);
      if (binding === undefined) return { kind: "unjudged" };
      if (this.answers.isHost(binding)) return own;
      if (program.place(binding).kind.kind !== "binding") return { kind: "unjudged" };
      const whole = classify(this.answers.place(binding).contract.kinds);
      if (whole.kind === "unjudged") return whole;
      const tags = [own, whole].flatMap((j) => (j.kind === "known" ? j.tags : []));
      return tags.length === 0 ? { kind: "unknown" } : { kind: "known", tags: [...new Set(tags)] };
    };
    return composeDirect(program, judge, (value) => this.answers.guardedRead(value));
  }

  /** Whether a diagnostic stands at a verdict's use, by the row's own rule. */
  #at(diagnostic: CheckedDiagnostic): Verdict | undefined {
    if (!("rule" in diagnostic)) return undefined;
    const { rule } = diagnostic;
    if (this.#bySite === null) {
      // (the verdicts by their read's and their record's site, once: each diagnostic looks up its own site)
      this.#bySite = new Map();
      for (const verdict of this.composition.verdicts)
        for (const site of [
          verdict.read,
          verdict.record.site,
          ...(verdict.whole == null ? [] : [verdict.whole]),
        ]) {
          const key = siteKey(site);
          const list = this.#bySite.get(key);
          if (list === undefined) this.#bySite.set(key, [verdict]);
          else if (!list.includes(verdict)) list.push(verdict);
        }
    }
    // (an argument's diagnostic stands at its value as written, the read inside its parentheses: #4016)
    const written = this.index.findExpressionAt(diagnostic.site);
    const inner =
      written === undefined || unwrap(written) === written
        ? null
        : this.index.site(unwrap(written));
    for (const verdict of [
      ...(this.#bySite.get(siteKey(diagnostic.site)) ?? []),
      ...(inner === null ? [] : (this.#bySite.get(siteKey(inner)) ?? [])),
    ]) {
      const record = verdict.record;
      switch (verdict.row) {
        case "condition":
          if (rule.rule === "boolean" && rule.operator === null) return verdict;
          break;
        case "count":
          if (rule.rule === "count" && (rule.use === "repeat" || rule.use === "play"))
            return verdict;
          break;
        case "operator":
          if (
            rule.rule === "operator" &&
            record.form === "operation" &&
            rule.operator === record.operation.contract.name
          )
            return verdict;
          break;
        case "written-store":
        case "written-return":
          // (the store's own diagnostic stands at its whole stored value, which may be the read in parentheses)
          if (
            rule.rule === "store" &&
            (sameSite(diagnostic.site, verdict.read) ||
              (verdict.whole != null && sameSite(diagnostic.site, verdict.whole)))
          )
            return verdict;
          break;
        case "written-argument":
          if (
            rule.rule === "store" &&
            (sameSite(diagnostic.site, verdict.read) ||
              (inner !== null && sameSite(inner, verdict.read)))
          )
            return verdict;
          break;
      }
    }
    return undefined;
  }

  #judge(diagnostic: CheckedDiagnostic): void {
    // (an error at an admitted use is proved from the use itself, as a guard's type: it stays, by its refusal)
    const verdict = diagnostic.class === "compile-error" ? undefined : this.#at(diagnostic);
    if (verdict !== undefined) {
      // (one warning for the use's calls of unknown actuals: the consumer's first there; a later one, of another
      // kind the joined answer offered, gives way)
      const first = !this.#keptVerdicts.has(verdict);
      if (
        first &&
        verdict.unknown.length > 0 &&
        diagnostic.class === "warning-runtime-check" &&
        "provenance" in diagnostic
      ) {
        this.#kept.set(diagnostic, verdict);
        this.#keptVerdicts.add(verdict);
        this.#grouped.set(diagnostic, this.#groupedWarning(diagnostic, verdict));
      } else this.#superseded.add(diagnostic);
      return;
    }
    if (diagnostic.class === "compile-error") return;
    const expression = this.index.findExpressionAt(diagnostic.site);
    const store = expression === undefined ? undefined : this.index.storeOf(expression);
    // (only the store's own: a diagnostic at the stored value itself, never one inside it)
    if (
      store !== undefined &&
      expression !== undefined &&
      unwrap(storedValue(store)) === expression &&
      "rule" in diagnostic &&
      diagnostic.rule.rule === "store" &&
      this.coveredTransfer(store)
    )
      this.#superseded.add(diagnostic);
  }

  /** Whether a store is an argument or a default into a covered formal: no check is owed there. */
  public coveredTransfer(store: Store): boolean {
    if (this.composition.covered.size === 0) return false;
    if (!isTransfer(store) || store.kind === "returnStatement") return false;
    const place = storePlace(this.answers, this.index, store);
    return place !== null && place.path.length === 0 && this.composition.covered.has(place.id);
  }

  /**
   * Whether a `return` into a result without a written type follows each call (V30 §§11, 17; ADR 0021 rule 1.5): its
   * function has a parameter without a written type, so the result's type over all calls is no call's own; each caller
   * checks the value where it uses it.
   */
  public followsEachCall(store: Store): boolean {
    if (store.kind !== "returnStatement" || !this.contracts.untypedFunctionPlace(store))
      return false;
    const fn = this.index.functionOf(store);
    return fn !== undefined && fn.parameters.some((parameter) => parameter.typeAnnotation === null);
  }

  /**
   * #2768 step 3b, row 2: whether a transfer stores into an untyped parameter its function never reads: each call's
   * parameter is its argument and nothing reads it (ADR 0021 rule 1.5), so the store owes no check.
   */
  public unreadParameter(store: Store): boolean {
    if (!isTransfer(store) || store.kind === "returnStatement") return false;
    const { fn, parameter } = transferTarget(this.answers, this.index, store);
    if (fn === undefined || parameter === undefined || parameter.typeAnnotation !== null)
      return false;
    const program = this.answers.program();
    if (this.#unread === null) {
      program.work.charge("applications", program.occurrenceOf.size + program.functions.length);
      this.#unread = {
        read: new Set(program.occurrenceOf.values()),
        signatures: new Map(program.functions.map((s) => [siteKey(s.site), s])),
      };
    }
    const signature = this.#unread.signatures.get(siteKey(this.index.site(fn)));
    const place =
      signature === undefined
        ? undefined
        : program.parameterPlace(signature.id, parameter.name.name);
    return place !== undefined && !this.#unread.read.has(place);
  }

  /**
   * Whether a `return` into a result without a written type takes the check a variable holding the result takes
   * (r4-504): no parameter of its function lacks a written type, every part of the value has an answer and none is
   * `unknown` (#6193 decides an `otherwise` by its fallback alone), and the check is a scalar's or `null`'s, or a union
   * of those (V30 §13's scalars; a part below the root has no node here).
   */
  public resultAsVariable(store: Store): boolean {
    if (store.kind !== "returnStatement" || this.followsEachCall(store)) return false;
    if (this.#answersUnknown(storedValue(store))) return false;
    const check = this.contracts.stored(store);
    return check !== null && scalarCheck(check.type);
  }

  /**
   * Whether a check against `target` at `expression` is owed at no return: `expression` is a value a `return` that
   * follows each call gives as its whole (the returned value, or an operand of an `otherwise` that is, V30 §18, through
   * parentheses), and `target` is the whole result (`f.result`, a step below the function the return stores into). A
   * part's check, a literal cell's among them, keeps its refusal (#2768 ruling 84218).
   */
  public returnOwesNothing(store: Store, expression: Expression, target: string): boolean {
    if (!this.followsEachCall(store) || target !== `${this.contracts.destination(store)}.result`)
      return false;
    const at = unwrap(expression);
    for (let value: Expression | undefined = unwrap(storedValue(store)); value !== undefined;) {
      if (value === at) return true;
      if (value.kind !== "binaryExpression" || value.operator !== "otherwise") return false;
      // (an operand of an `otherwise` holds `at` on one side at most: the side whose span holds it)
      const left = unwrap(value.left);
      value =
        at.span.start.offset >= left.span.start.offset && at.span.end.offset <= left.span.end.offset
          ? left
          : unwrap(value.right);
    }
    return false;
  }

  /** Whether a diagnostic gives way to the verdicts (not shown, not refused). */
  public superseded(diagnostic: CheckedDiagnostic): boolean {
    return this.#superseded.has(diagnostic);
  }

  /**
   * The use's warning for its calls whose actual is unknown: the consumer's, its kinds and provenance those
   * actuals' own (the first in source order), its obligation and fix as the consumer made them.
   */
  #groupedWarning(
    diagnostic: Extract<CheckedDiagnostic, { class: "warning-runtime-check" }>,
    verdict: Verdict,
  ): CheckedDiagnostic {
    const program = this.answers.program();
    const site = program.place(verdict.unknownValues[0]!).site;
    const node = site === null ? undefined : this.answers.graph.expressionAt(site);
    const items = node === undefined ? [] : (this.answers.at(node)?.items ?? []);
    const item = explainingItem(items);
    if (item === undefined) return diagnostic;
    const provenance = provenanceOf(item, {
      direct: false,
      outside: (item.reasons & 1) !== 0,
      callable: null,
      label: null,
      handler: null,
      later: null,
      receiver: null,
    });
    return { ...diagnostic, kinds: ["unknown"], besides: [], provenance };
  }

  /** The warning published in place of a kept one. */
  public groupedWarning(diagnostic: CheckedDiagnostic): CheckedDiagnostic {
    return this.#grouped.get(diagnostic) ?? diagnostic;
  }

  /** The verdict a kept warning carries (its unknown calls). */
  public keptVerdict(diagnostic: CheckedDiagnostic): Verdict | undefined {
    return this.#kept.get(diagnostic);
  }

  /**
   * Whether an error at the only option of an `askChoice` depends on that option alone, whatever a call brings (V30
   * §20): outside data of no known type is shown to come there, or the option's own written type leaves no list or set,
   * or a `null` beside one.
   */
  #soleOptionErred(diagnostic: CheckedDiagnostic): boolean {
    if (diagnostic.class !== "compile-error" || !("rule" in diagnostic)) return false;
    const node = this.answers.graph.expressionAt(diagnostic.site);
    const sole = node === undefined ? null : this.answers.soleOption(node);
    if (sole === null || sole.answer === "unsure") return false;
    const { rule } = diagnostic;
    if (rule.rule === "choice" && rule.part === "only") return sole.written || sole.outside;
    return (
      rule.rule === "run-checked" &&
      sole.written &&
      "requiredCheck" in diagnostic &&
      diagnostic.requiredCheck?.written != null &&
      sole.items.some(({ tag }) => tag === "null")
    );
  }

  /** The refusal of a diagnostic the route would publish, or `null`: the two rules, in their order. */
  public refusal(diagnostic: CheckedDiagnostic): OutsideContract | null {
    if (this.#superseded.has(diagnostic) || this.#kept.has(diagnostic)) return null;
    if (lacksMember(diagnostic, this.answers)) return null;
    // (#4455: an error an operand's own kinds prove depends on that operand alone, whose items carry no untyped
    // parameter's mark, `settles`)
    if (
      "rule" in diagnostic &&
      diagnostic.rule.rule === "operator" &&
      diagnostic.rule.proved !== undefined
    )
      return null;
    if (this.#soleOptionErred(diagnostic)) return null;
    const expression = this.index.findExpressionAt(diagnostic.site);
    const at: Expression | Statement | undefined =
      expression ?? this.index.findStatementAt(diagnostic.site);
    const store = expression === undefined ? undefined : this.index.storeOf(expression);
    if (store !== undefined && this.contracts.untypedFunctionPlace(store)) {
      if (this.#joinWarning(diagnostic, store, expression!)) return null;
      if (this.#returnsDisagree(diagnostic, store, expression!)) return null;
      return new OutsideContract(
        storedValue(store),
        {
          reason: "untypedFunctionPlace",
          overAllCalls:
            this.#untypedOverAllCalls(diagnostic, store, expression!) ??
            // (never one return against another's decided type, but as `#returnsDisagree` publishes it: V30 §17 asks
            // agreement of the returns each call's argument types reach, which the result over all its returns does
            // not tell)
            (store.kind === "returnStatement" &&
            !(
              "rule" in diagnostic &&
              diagnostic.rule.rule === "store" &&
              !diagnostic.rule.written
            ) &&
            this.#eachCall(diagnostic, expression)
              ? "checked"
              : undefined),
        },
        () => this.#untypedBecause(diagnostic, store, expression!),
      );
    }
    if (at === undefined || !this.#marks) return null;
    return (expression !== undefined && this.#readsMarked(expression)) ||
      this.#sitesMarked(diagnostic)
      ? new OutsideContract(
          at,
          {
            reason: "transferDerived",
            overAllCalls:
              this.#transferOverAllCalls(diagnostic, expression) ??
              (this.#eachCall(diagnostic, expression) ? "checked" : undefined),
          },
          () => this.#transferBecause(diagnostic, expression),
        )
      : null;
  }

  /**
   * Whether a diagnostic is V30 §17's error, one `return` against the type another decided, in every call: the error is
   * the whole returned value's, its known kinds are not a call's own (the mark), the deciding value has no other kind,
   * and the function's returns must agree (`returnsMustAgree`).
   */
  #returnsDisagree(diagnostic: CheckedDiagnostic, store: Store, expression: Expression): boolean {
    if (
      diagnostic.class !== "compile-error" ||
      !("rule" in diagnostic) ||
      diagnostic.rule.rule !== "store" ||
      diagnostic.rule.written ||
      store.kind !== "returnStatement" ||
      unwrap(storedValue(store)) !== unwrap(expression) ||
      this.#itemsAt(unwrap(expression)).some(
        (item) => item.tag !== "unknown" && item.untypedParameter === true,
      )
    )
      return false;
    const { decider } = diagnostic.rule;
    const decided = decider === null ? undefined : this.index.findExpressionAt(decider);
    if (
      decided === undefined ||
      this.#itemsAt(unwrap(decided)).some(
        (item) => item.tag === "unknown" || item.untypedParameter === true,
      )
    )
      return false;
    const place = storePlace(this.answers, this.index, store);
    const kind = place === null ? null : this.answers.program().place(place.id).kind;
    return kind?.kind === "result" && this.answers.returnsMustAgree(kind.fn);
  }

  /** The call a proved join's warning names, where `diagnostic` is that warning (`#joinWarning`). */
  public joinCalls(diagnostic: CheckedDiagnostic): readonly SourceSite[] | undefined {
    const expression = this.index.findExpressionAt(diagnostic.site);
    const store = expression === undefined ? undefined : this.index.storeOf(expression);
    return store !== undefined && this.#joinWarning(diagnostic, store, expression!)
      ? this.joins.proved(store)!.calls
      : undefined;
  }

  /** Whether a diagnostic is a proved join's own warning: the store's, at an item whose obligation its check covers. */
  #joinWarning(diagnostic: CheckedDiagnostic, store: Store, expression: Expression): boolean {
    if (
      diagnostic.class !== "warning-runtime-check" ||
      diagnostic.kind !== "written-target" ||
      diagnostic.rule.rule !== "store"
    )
      return false;
    const join = this.joins.proved(store);
    return join !== null && joinCovers(join, expression, diagnostic.obligation);
  }

  /**
   * #2768 step 3a: whether a diagnostic is its function's one call's: the function has one call site, answered in one
   * environment in every activation (`Answers.oneEnvironment`), and every marked value it and its rule's sites read is
   * that function's own parameter's, read directly or through its variables. A caller's own answer over all calls may
   * still carry a deferred unknown into that parameter; the diagnostic then says what main says.
   */
  #eachCall(diagnostic: CheckedDiagnostic, expression: Expression | undefined): boolean {
    if (expression === undefined) return false;
    const node = this.answers.graph.expressionAt(this.index.site(expression));
    const fn = node === undefined ? null : this.answers.oneEnvironment(node);
    if (fn === null) return false;
    const read = [
      expression,
      ...this.#ruleSites(diagnostic).flatMap((site) =>
        site === null ? [] : (this.index.findExpressionAt(site) ?? []),
      ),
    ];
    return read.every((value) => this.#ownInputs(value, fn));
  }

  /**
   * Whether every marked value `value` reads, in it or below and through `fn`'s variables' stores, is a parameter of
   * `fn` without a written type: never a call's (`#readsMarked` passes an answered one) nor another place's; and it
   * reads no load of a key written as text, which a declaration may type (#6116: the answers do not carry that fact).
   */
  #ownInputs(value: Expression, fn: number): boolean {
    const program = this.answers.program();
    const seen = new Set<PlaceId>();
    const pending: Expression[] = [value];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      program.work.charge("applications");
      for (const part of expressionParts(at)) pending.push(part);
      if (at.kind === "loadExpression") {
        const key = unwrap(at.key);
        if (key.kind === "stringLiteral" && key.parts.every((part) => part.kind === "stringText"))
          return false;
      }
      const marked = this.#marked(at) && !this.#applied(at);
      if (at.kind === "callExpression" && marked) return false;
      if (at.kind !== "identifier") continue;
      // (a part the slice's walk did not meet, as a default's value: nothing is known of what it reads)
      if (!this.index.knows(at)) return false;
      const node = this.answers.graph.expressionAt(this.index.site(at));
      const binding = node === undefined ? null : this.answers.bindingAt(node);
      if (binding === null) {
        if (marked) return false;
        continue;
      }
      if (seen.has(binding)) continue;
      seen.add(binding);
      const kind = program.place(binding).kind;
      if (kind.kind === "parameter" && kind.fn === fn && kind.written === null) continue;
      // (a variable of `fn`'s own: its every store in `fn`'s body, each value read as this one)
      const definitions =
        kind.kind === "binding" &&
        kind.written === null &&
        (kind.declared === "let" || kind.declared === "loop")
          ? this.answers.wholeDefinitions(binding)
          : [];
      const stored = definitions.map((d) => {
        const site = d.value === undefined ? null : program.place(d.value).site;
        return site === null || this.answers.oneEnvironment(d.node) !== fn
          ? undefined
          : this.index.findExpressionAt(site);
      });
      if (definitions.length > 0 && stored.every((each) => each !== undefined))
        for (const each of stored) pending.push(each!);
      else if (marked) return false;
    }
    return true;
  }

  /** Whether an expression is a call its callee's environment answers (`Answers.applied`). */
  #applied(expression: Expression): boolean {
    if (expression.kind !== "callExpression" || !this.index.knows(expression)) return false;
    const node = this.answers.graph.expressionAt(this.index.site(expression));
    return node !== undefined && this.answers.applied(node);
  }

  /** For the count (`Outside`'s `because`): which branch of `#untypedOverAllCalls` answers a diagnostic, and its store. */
  #untypedBecause(diagnostic: CheckedDiagnostic, store: Store, expression: Expression): string {
    const whole = unwrap(storedValue(store)) === expression;
    let branch: string;
    if (diagnostic.class === "compile-error")
      branch =
        store.kind === "returnStatement" && whole
          ? "an error at a returned value"
          : this.#readsMarked(expression)
            ? "an error reading a marked value"
            : this.#sitesMarked(diagnostic)
              ? "an error whose rule's site reads a marked value"
              : "an error every call gives";
    else if (diagnostic.class !== "warning-runtime-check" || diagnostic.kind !== "written-target")
      branch = "a check at its use";
    else if (diagnostic.rule.rule !== "store") branch = `a ${diagnostic.rule.rule} rule's warning`;
    else if (store.kind === "returnStatement")
      branch = this.returnOwesNothing(store, expression, diagnostic.obligation.target)
        ? "the whole result, at a return that follows each call"
        : !whole
          ? "a value inside the returned value"
          : this.followsEachCall(store)
            ? "a part of the result, at a return that follows each call"
            : "the result, at a return in a function whose parameters all have a type";
    else if (!isTransfer(store)) branch = "an assignment to the place";
    else if (!whole) branch = "a value inside the stored value";
    else if (diagnostic.obligation.target !== this.contracts.destination(store))
      branch = "a part of the place";
    else branch = "the place's own type";
    return `${branch} @${store.kind} ${diagnostic.code}`;
  }

  /** For the count (`Outside`'s `because`): which branch of `#transferOverAllCalls` answers a diagnostic. */
  #transferBecause(diagnostic: CheckedDiagnostic, expression: Expression | undefined): string {
    const store = expression === undefined ? undefined : this.index.storeOf(expression);
    const at = store === undefined ? "" : ` @${store.kind}`;
    const named = "rule" in diagnostic ? ` (${diagnostic.rule.rule})` : "";
    if (diagnostic.class === "compile-error") return `an error${named}${at} ${diagnostic.code}`;
    if (diagnostic.class !== "warning-runtime-check" || diagnostic.kind !== "written-target")
      return `a check at its use${named}${at} ${diagnostic.code}`;
    const { rule } = diagnostic;
    if (rule.rule !== "store") return `a ${rule.rule} rule's warning${at} ${diagnostic.code}`;
    if (store === undefined) return `a store's warning with no store ${diagnostic.code}`;
    if (unwrap(storedValue(store)) !== expression)
      return `a value inside the stored value${at} ${diagnostic.code}`;
    if (this.contracts.writtenPlace(store)) return `a written place${at} ${diagnostic.code}`;
    const decider = rule.decider === null ? undefined : this.index.findExpressionAt(rule.decider);
    if (decider === undefined) return `no deciding store${at} ${diagnostic.code}`;
    if (!this.#readsMarked(decider)) return `decided by an unmarked value${at} ${diagnostic.code}`;
    const form = unwrap(decider);
    const node = this.answers.graph.expressionAt(this.index.site(form));
    const items = node === undefined ? [] : (this.answers.at(node)?.items ?? []);
    const kinds = [...new Set(items.map((item) => `${item.tag}${item.cert === "def" ? "" : "?"}`))]
      .sort()
      .join(",");
    const called =
      form.kind !== "callExpression"
        ? ""
        : this.index.authorOf(form) !== undefined
          ? " of an author function"
          : " of a built-in";
    return `decided by a marked value: ${form.kind}${called}${this.#marked(form) ? "" : ", a part marked"}${at} ${diagnostic.code} [${kinds}]`;
  }

  /**
   * A diagnostic at a value an untyped function place stores: a store's warning at the value itself owes the place's
   * check, but an argument, a default, or a return that follows each call against its whole result, owes none; an error
   * that reads no marked value is every call's, but not one at a returned value (V30 §17); any other warning's check is
   * at its use.
   */
  #untypedOverAllCalls(
    diagnostic: CheckedDiagnostic,
    store: Store,
    expression: Expression,
  ): OverAllCalls | undefined {
    // (a store's own warning against the whole result at a returned value that follows each call: no check at the
    // return; an error stays refused, as the answer over all calls drops the value it rejects from what each caller reads)
    if (
      diagnostic.class === "warning-runtime-check" &&
      diagnostic.rule.rule === "store" &&
      store.kind === "returnStatement" &&
      this.returnOwesNothing(store, expression, diagnostic.obligation.target)
    )
      return this.unowed(store);
    if (diagnostic.class === "compile-error")
      return (store.kind === "returnStatement" &&
        unwrap(storedValue(store)) === unwrap(expression)) ||
        this.#readsMarked(expression) ||
        this.#sitesMarked(diagnostic)
        ? undefined
        : "checked";
    if (diagnostic.class === "warning-runtime-check" && diagnostic.kind === "written-target")
      return diagnostic.rule.rule === "store" &&
        isTransfer(store) &&
        store.kind !== "returnStatement" &&
        unwrap(storedValue(store)) === expression &&
        diagnostic.obligation.target === this.contracts.destination(store)
        ? this.unowed(store)
        : undefined;
    return "checked";
  }

  /**
   * A store that owes no check: `named` where the published warnings of uses in the body name its call, or the actual
   * a default or a result stands in for (`groupedWarning`), each the one warning there (#2768 ruling 76851), at its own
   * site; else, a kept warning in code that never runs included, `unowed` with its sentence.
   */
  public unowed(store: Transfer): OverAllCalls {
    if (this.#named === null) {
      const program = this.answers.program();
      const named = new Map<string, SourceSite[]>();
      const add = (key: string, site: SourceSite): void => {
        const sites = named.get(key);
        if (sites === undefined) named.set(key, [site]);
        else sites.push(site);
      };
      // (only the warnings the maker sees: a kept one in code that never runs, or that its read checks itself, is not)
      const published = new Set(
        this.reported([...this.#kept.keys()].filter((kept) => !readChecksItself(kept))),
      );
      for (const [kept, verdict] of this.#kept) {
        if (!published.has(kept)) continue;
        for (const call of verdict.unknown) add(siteKey(call), kept.site);
        for (const value of verdict.unknownValues) {
          const site = program.place(value).site;
          if (site !== null) add(`value ${siteKey(site)}`, kept.site);
        }
      }
      this.#named = named;
    }
    const value = unwrap(storedValue(store));
    // (an argument's call, as the warning lists it; a default's or a returned value, which no call writes)
    const call =
      store.kind === "positionalArgument" || store.kind === "namedArgument"
        ? this.index.callOf(store)
        : undefined;
    const sites = this.#named.get(
      call === undefined
        ? `value ${siteKey(this.index.site(value))}`
        : siteKey(this.index.site(call)),
    );
    if (sites !== undefined)
      return { named: sites.flatMap((site) => this.index.findExpressionAt(site) ?? []) };
    const place = transferTarget(this.answers, this.index, store).label;
    const filled = storePlace(this.answers, this.index, store);
    return {
      unowed: runCheckedWarning({ check: "unwritten", value, place }),
      ...(filled === null || filled.path.length > 0 ? {} : { parameter: filled.id }),
    };
  }

  /**
   * A diagnostic over all calls: an error offends in every kind those calls bring, so in each call's; a store's warning
   * checks its place's written type, or a type a store that reads no marked value decided, the same for every call; a
   * type a marked value decided is every call's together, wider than one call's (V30 §12), so it stays refused. Any other
   * warning's check is the runtime's own at its use.
   */
  #transferOverAllCalls(
    diagnostic: CheckedDiagnostic,
    expression: Expression | undefined,
  ): OverAllCalls | undefined {
    if (diagnostic.class !== "warning-runtime-check" || diagnostic.kind !== "written-target")
      return "checked";
    const store = expression === undefined ? undefined : this.index.storeOf(expression);
    const { rule } = diagnostic;
    if (rule.rule !== "store" || store === undefined || unwrap(storedValue(store)) !== expression)
      return undefined;
    if (this.contracts.writtenPlace(store)) return "checked";
    const decider = rule.decider === null ? undefined : this.index.findExpressionAt(rule.decider);
    return decider !== undefined && !this.#readsMarked(decider) ? "checked" : undefined;
  }

  /**
   * The other sites a diagnostic's rule names: the store a member is missing for, the store that decided the place's
   * type, the copy or store that brought the value of another kind. Each is marked as the diagnostic's own site is.
   */
  #sitesMarked(diagnostic: CheckedDiagnostic): boolean {
    for (const site of this.#ruleSites(diagnostic)) {
      const expression = site === null ? undefined : this.index.findExpressionAt(site);
      if (expression !== undefined && this.#readsMarked(expression)) return true;
    }
    return false;
  }

  /** The other sites a diagnostic's rule names (`#sitesMarked`). */
  #ruleSites(diagnostic: CheckedDiagnostic): readonly (SourceSite | null)[] {
    if (!("rule" in diagnostic)) return [];
    const { rule } = diagnostic;
    return rule.rule === "absent"
      ? [rule.store]
      : rule.rule === "store"
        ? [rule.decider, rule.brought]
        : [];
  }

  /**
   * The stores into a place with a written type, a variable, a function's parameter or its result, whose stored value
   * itself carries the mark (`#ownMarked`): each keeps its check, as today's plan has it. Not rule B's test, which asks
   * whether a value reads a marked one anywhere below it: a value made from a marked one by a call with a written
   * result, or a constant, carries none, so the place it lands in gets no check today's plan lacks.
   */
  public keptChecks(): Store[] {
    const kept: Store[] = [];
    if (!this.#marks) return kept;
    for (const expression of this.index.expressions) {
      const store = this.index.storeOf(expression);
      if (store === undefined || unwrap(storedValue(store)) !== expression) continue;
      if (!this.#ownMarked(expression) || !this.contracts.writtenPlace(store)) continue;
      kept.push(store);
    }
    return kept;
  }

  /** Whether an expression's own answer carries the mark. */
  #marked(expression: Expression): boolean {
    return this.#itemsAt(expression).some((item) => item.untypedParameter === true);
  }

  /** An expression's own answer's items; none where it has no answer. */
  #itemsAt(expression: Expression): readonly Item[] {
    if (!this.index.knows(expression)) return [];
    const node = this.answers.graph.expressionAt(this.index.site(expression));
    return node === undefined ? [] : (this.answers.at(node)?.items ?? []);
  }

  /** `#marked` of a value, or of a literal's element or property value, at any depth: a composed value's own parts. */
  #ownMarked(value: Expression): boolean {
    const pending: Expression[] = [value];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const at = unwrap(next);
      if (this.#marked(at)) return true;
      if (at.kind === "listLiteral" || at.kind === "setLiteral")
        for (const element of at.elements) pending.push(element);
      else if (at.kind === "objectLiteral")
        for (const property of at.properties) pending.push(property.value);
      else if (at.kind === "dictLiteral") for (const entry of at.entries) pending.push(entry.value);
    }
    return false;
  }

  /** `#marked` of the expression or any part of it, on the heap: a part's answer is decided once for every diagnostic. */
  #readsMarked(expression: Expression): boolean {
    if (!this.#marks) return false;
    const pending: [Expression, boolean][] = [[expression, false]];
    for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
      const [at, visited] = entry;
      if (this.#reads.has(at)) continue;
      const parts = expressionParts(at);
      if (!visited) {
        pending.push([at, true]);
        for (const part of parts) if (!this.#reads.has(part)) pending.push([part, false]);
        continue;
      }
      // (#2768 step 3a: a call its callee's environment answers gives its own call's answer, never all calls')
      this.#reads.set(
        at,
        (this.#marked(at) && !this.#applied(at)) ||
          parts.some((part) => this.#reads.get(part) === true),
      );
    }
    return this.#reads.get(expression) === true;
  }

  /** Whether the expression or any part of it answers an `unknown` item, or has no answer; on the heap, each part once. */
  #answersUnknown(expression: Expression): boolean {
    const program = this.answers.program();
    const pending: [Expression, boolean][] = [[expression, false]];
    for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
      const [at, visited] = entry;
      if (this.#unknown.has(at)) continue;
      program.work.charge("applications");
      const parts = expressionParts(at);
      if (!visited) {
        pending.push([at, true]);
        for (const part of parts) if (!this.#unknown.has(part)) pending.push([part, false]);
        continue;
      }
      const node = this.index.knows(at)
        ? this.answers.graph.expressionAt(this.index.site(at))
        : undefined;
      const items = node === undefined ? null : (this.answers.at(node)?.items ?? null);
      this.#unknown.set(
        at,
        items === null ||
          items.some((item) => item.tag === "unknown") ||
          parts.some((part) => this.#unknown.get(part) === true),
      );
    }
    return this.#unknown.get(expression) === true;
  }
}

/**
 * The forms of an actual, a default or a fixed peer that the judge answers (#2686, accepted record r4-466), by the syntax kind at
 * the value's place (a parenthesized value's place is its inner expression's: the collector makes none for the
 * parentheses): a literal whose kind is its type, whatever its parts hold (a string's interpolations are text), by its
 * own answer; an identifier by what it reads. Every other syntax kind is unjudged.
 */
const JUDGED_FORMS: Partial<Record<Expression["kind"], "literal" | "read">> = {
  numberLiteral: "literal",
  stringLiteral: "literal",
  booleanLiteral: "literal",
  nullLiteral: "literal",
  identifier: "read",
};

const siteKey = (site: {
  readonly file: number;
  readonly start: number;
  readonly end: number;
}): string => `${site.file}:${site.start}:${site.end}`;

/**
 * Whether an error says that every receiver its member can reach lacks it (V30 §15): so does each call's, whose
 * receivers are among them, unless a type test in the script may keep one out (`holdsTypeTest`). A `null` receiver's
 * error is another matter: another call may bring a value.
 */
function lacksMember(diagnostic: CheckedDiagnostic, answers: Answers): boolean {
  if (diagnostic.class !== "compile-error" || diagnostic.kind !== "member-read") return false;
  if (answers.holdsTypeTest()) return false;
  return (
    diagnostic.rule.rule === "absent" ||
    (diagnostic.rule.rule === "member" && !diagnostic.kinds.includes("null"))
  );
}

/** Whether a check is a scalar's (`SCALAR_NAMES`) or `null`'s, or a union of those; any other kind is not. */
const scalarCheck = (type: TypePlan): boolean =>
  (type.kind === "union" ? type.members : [type]).every(
    (member) => member.kind === "null" || SCALAR_NAMES.has(member.kind),
  );
