import type {
  DictLiteral,
  Expression,
  InteractionExpression,
  ObjectLiteral,
  Statement,
} from "../../../ast.js";
import { isChoiceAsk } from "../../../ask-options.js";
import {
  buttonBackgroundMessage,
  buttonProblem,
  CHOICE_ENTRY_RULE,
  CHOICE_VALUE_RULE,
} from "../../../choice-rules.js";
import { staticText, unwrap } from "../../../expression-children.js";
import type { SourceSpan } from "../../../source.js";
import type { SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import type { ItemTag } from "../items.js";
import { STOPS } from "../messages/warnings.js";
import { described } from "../messages/words.js";
import type { CoreDiagnostic, DiagnosticRule } from "../result.js";
import {
  buttonsOf,
  dictButtons,
  type JudgedEntry,
  type WrittenButton,
} from "../slice-syntax/button-operands.js";
import { OPERAND_POSITIONS } from "../slice-syntax/operand-rules.js";
import type { WrittenValue } from "./argument-values.js";
import { diagnosticSites } from "./diagnostic-sites.js";
import { nodeOf, siteKey, type SliceIndex } from "./slice-index.js";

const {
  "askChoice.labelledElement": { takes: ENTRIES },
  "askChoice.text": { takes: TEXTS },
  "askChoice.background": { takes: COLOURS },
} = OPERAND_POSITIONS.interactionExpression;

/** What is wrong with a button, by the run's sentence (`TSR052`): the operand it is about, and the place to show. */
export interface WrittenButtonError {
  readonly message: string;
  readonly operand: Expression;
  readonly site: SourceSite;
}

interface ButtonFault {
  readonly message: string;
  readonly operand: Expression;
  readonly span: SourceSpan;
}

/** The kinds of an operand that all fail at its position in the table (`operandErrors`), else `null`. */
type Misfit = (position: string, operand: Expression) => readonly ItemTag[] | null;

/**
 * V30 §19 to §21, §28: the one error of each button that a command, a choice or a form shows, of the objects written in
 * place and the values the source knows. A choice's dict is judged by its entries (V30 §20, §40), once for all choices
 * that take it, also where a variable that nothing has changed since holds it or the object of an entry.
 */
export class ButtonJudge {
  /**
   * All that is written of each wrong button and of each dict entry that never gives one: what gives it, its text, its
   * other parts and its colours, so that nothing else is told of them; not an expression inside one.
   */
  readonly operands = new Set<Expression>();
  /** What the analysis says at these of the value it returns, an error or a warning, which the button's own replaces. */
  readonly replaced = new Set<CoreDiagnostic>();
  /** What is wrong with each button that may not be there when the choice opens, as the run checks what is. */
  readonly warnings: WrittenButtonError[] = [];
  /** Each judged dict, and whether the analysis's own warning of its entries still tells of one. */
  readonly #dicts = new Map<DictLiteral, boolean>();
  readonly #producers = new Map<Expression, Expression>();

  public constructor(
    readonly answers: Answers,
    readonly index: SliceIndex,
    /** The values the program knows. */
    readonly known: WrittenValue,
    readonly misfit: Misfit,
  ) {}

  public errorsOf(node: Statement | Expression): readonly WrittenButtonError[] {
    const errors: WrittenButtonError[] = [];
    // (the analysis judges what an `askChoice`'s button returns)
    const form = node.kind === "interactionExpression" && node.interactionKind === "form";
    for (const button of buttonsOf(node, (dict) => this.#entriesOf(dict))) {
      const { given, only } = button;
      // (an only option with the analysis's own error)
      const done =
        only &&
        given !== null &&
        choiceErrorsAt(this.answers, this.index, given).some(({ rule }) => rule.part === "only");
      const fault = done ? null : this.#faultOf(button, form);
      if (done || fault !== null) this.#settle(button);
      if (fault !== null) errors.push(this.#errorAt(button, fault));
    }
    if (node.kind === "interactionExpression" && isChoiceAsk(node.interactionKind))
      for (const option of node.options) errors.push(...this.#dictErrors(option));
    return errors;
  }

  /** The errors of the entries of the dict that an option is, its first time. */
  #dictErrors({
    value,
    expression,
  }: InteractionExpression["options"][number]): readonly WrittenButtonError[] {
    const dict = value === null ? this.#producerOf(expression) : null;
    if (dict?.kind !== "dictLiteral") {
      if (value === null) this.#changedDict(expression);
      return [];
    }
    const errors: WrittenButtonError[] = [];
    let left = this.#dicts.get(dict);
    if (left === undefined) {
      left = false;
      for (const button of dictButtons(this.#entriesOf(dict))) {
        const fault = button.stays === "never" ? null : this.#faultOf(button, false);
        if (button.stays === "never" || fault !== null) this.#settle(button);
        else left ||= this.#kindsAt(button.given!, []).some((tag) => !fitsEntry(tag));
        if (fault === null) continue;
        const error = this.#errorAt(button, fault);
        if (button.stays === "surely") errors.push(error);
        else
          this.warnings.push({
            ...error,
            message: `${error.message} Unless a later entry has the same key and replaces this one, ${STOPS}`,
          });
      }
      this.#dicts.set(dict, left);
    }
    if (!left)
      for (const said of choiceDiagnosticsAt(this.answers, this.index, expression))
        if (said.rule.part === "entry") this.replaced.add(said);
    return errors;
  }

  /** A dict whose entries the source does not show: a text that no button shows may be left in it, or not. */
  #changedDict(option: Expression): void {
    const { answers, index } = this;
    if (!this.#kindsAt(option, []).includes("dict")) return;
    const texts = this.#unshown(option, ["element", "text"]);
    if (texts === null || answers.dictEntries(nodeOf(answers, index, option)) === "none") return;
    const message = `${CHOICE_ENTRY_RULE}, but the 'text' of an entry here may be ${described(texts)}. If it is, ${STOPS}`;
    this.warnings.push({ message, operand: option, site: index.site(this.#sourceOf(option)) });
  }

  #errorAt({ named }: WrittenButton, { message, operand, span }: ButtonFault): WrittenButtonError {
    const site = {
      file: this.index.fileOf(operand),
      start: span.start.offset,
      end: span.end.offset,
    };
    return { message: `${named}${message}`, operand, site };
  }

  /** Nothing else is told of a button: of what gives it, its parts there, one without a position among them. */
  #settle({ given, object, operands, beside }: WrittenButton): void {
    const parts =
      object !== null && !writes(given, object)
        ? []
        : [
            ...operands.map(([, operand]) => operand),
            ...(object?.properties ?? []).map(({ value }) => value),
          ];
    for (const operand of [given, ...parts, beside]) {
      if (operand === null) continue;
      this.operands.add(operand);
      for (const said of choiceDiagnosticsAt(this.answers, this.index, operand))
        if (said.rule.part === "value") this.replaced.add(said);
    }
  }

  /**
   * What is wrong with a button, the operand to blame and what of it to show. The kinds of its parts are asked in a
   * dict's entry, and of the value of a form's option (`form`).
   */
  #faultOf(
    { command, given, object, operands, beside, label, stays }: WrittenButton,
    form: boolean,
  ): ButtonFault | null {
    const parts = object?.properties ?? [];
    // (a part is shown where it is written for this button; one of an object that a variable holds, at the entry)
    const here = object === null || writes(given, object);
    const at = (operand: Expression): Pick<ButtonFault, "operand" | "span"> =>
      here || operand === beside
        ? { operand, span: this.#sourceOf(operand).span }
        : { operand: given!, span: this.#sourceOf(given!).span };
    const problem = buttonProblem(
      command,
      object === null ? null : parts.map(({ name, value }) => ({ name: name.name, part: value })),
      beside ?? undefined,
      this.known,
      label,
    );
    if (problem !== null) {
      const { message, part, name } = problem;
      // (without a part to blame it is the object)
      if (part === null)
        return here ? { message, operand: given!, span: object!.span } : { message, ...at(given!) };
      const named = name === true ? parts.find(({ value }) => value === part) : undefined;
      const place = at(part);
      return { message, ...place, span: (here ? named?.name.span : undefined) ?? place.span };
    }
    const value = form ? parts.find(({ name }) => name.name === "value")?.value : undefined;
    const asked =
      stays !== null ? operands : value === undefined ? [] : [["askChoice.value", value] as const];
    for (const [position, operand] of asked) {
      const kinds = this.misfit(position, operand);
      if (kinds === null) continue;
      const message =
        position === "askChoice.value"
          ? `${CHOICE_VALUE_RULE}.`
          : position === "askChoice.background"
            ? buttonBackgroundMessage(described(kinds))
            : here
              ? `${CHOICE_ENTRY_RULE}, but this is ${described(kinds)}.`
              : unshownText(kinds);
      return { message, ...at(operand) };
    }
    return stays !== null && object === null ? this.#heldFault(given!) : null;
  }

  /** What is wrong in every run with the object that an entry holds, where the source does not show it. */
  #heldFault(given: Expression): ButtonFault | null {
    const { answers, index } = this;
    if (!this.#kindsAt(given, []).every((tag) => tag === "object")) return null;
    const at = { operand: given, span: this.#sourceOf(given).span };
    const texts = this.#unshown(given, ["text"]);
    if (texts !== null) return { message: unshownText(texts), ...at };
    if (answers.presence(nodeOf(answers, index, given), [], "value") === "present") {
      const names = ["text", "value"].map((name) => ({ name, part: name }));
      const { message } = buttonProblem("askChoice", names, undefined, () => undefined, "key")!;
      return { message, ...at };
    }
    const colours = this.#unshown(given, ["background"], COLOURS);
    return colours === null
      ? null
      : { message: buttonBackgroundMessage(described(colours)), ...at };
  }

  /** The kinds a value may have at the path below it, where each is known and none is `null` or taken; else `null`. */
  #unshown(
    value: Expression,
    path: readonly string[],
    takes: readonly ItemTag[] = TEXTS,
  ): readonly ItemTag[] | null {
    const kinds = this.#kindsAt(value, path);
    return kinds.length > 0 &&
      kinds.every((tag) => tag !== "unknown" && tag !== "null" && !takes.includes(tag))
      ? kinds
      : null;
  }

  #kindsAt(value: Expression, path: readonly string[]): readonly ItemTag[] {
    const { answers, index } = this;
    return answers
      .valueAt(nodeOf(answers, index, value), path)
      .items.map(({ tag }) => tag)
      .filter((tag) => tag !== "empty");
  }

  #sourceOf(part: Expression): Expression {
    return unwrap(this.answers.identity.sourceOf(part));
  }

  /**
   * What is written where a value comes from, past its parentheses: the start of a variable that no code changes, or the
   * last store of one on every way to the read, with nothing between that may change it (`exactDefinition`).
   */
  #producerOf(value: Expression): Expression {
    const passed: Expression[] = [];
    let at = unwrap(value);
    for (let from: Expression | undefined = at; from !== undefined;) {
      this.answers.messageWork(1);
      at = this.#producers.get(from) ?? from;
      if (at !== from) break;
      passed.push(at);
      from = this.#storedIn(at);
    }
    for (const each of passed) this.#producers.set(each, at);
    return at;
  }

  #storedIn(read: Expression): Expression | undefined {
    if (read.kind !== "identifier") return undefined;
    const { answers, index } = this;
    const own = answers.initializers.get(siteKey(index.fileOf(read), read.span));
    const d = own === undefined ? answers.exactDefinition(nodeOf(answers, index, read)) : null;
    const site =
      own ?? (d?.value === undefined ? null : (answers.program().ownPlaces[d.value]?.site ?? null));
    const written = site === null ? undefined : index.findExpressionAt(site);
    return written === undefined ? undefined : unwrap(written);
  }

  /**
   * The entries of a dict literal, in source order, by whether each stays in it: one goes where a later one has its key
   * (V30 §40), by its known text or as the same unchanged value, and may go where its key or a later one is not known.
   * The last entry stays under any key.
   */
  #entriesOf({ entries }: DictLiteral): readonly JudgedEntry[] {
    const { answers, index, known } = this;
    const judged: JudgedEntry[] = [];
    const later = new Set<string | Expression>();
    let open = false;
    for (const { key, value } of entries.toReversed()) {
      answers.messageWork(1);
      const held = this.#producerOf(value);
      const entry = { value, object: held.kind === "objectLiteral" ? held : null };
      const text = staticText(key) ?? known(key);
      if (typeof text === "string") {
        const stays = later.has(text) ? "never" : open ? "maybe" : "surely";
        judged.push({ ...entry, key: { text }, stays });
        later.add(text);
        continue;
      }
      const source = answers.program().textAt(index.site(answers.identity.sourceOf(key)));
      const last = judged.length === 0 && text === undefined && !keyErred(answers, index, key);
      const same = this.#producerOf(key);
      const stays = later.has(same) ? "never" : last ? "surely" : "maybe";
      judged.push({ ...entry, key: { source }, stays });
      // (another read of the same unchanged variable has this key too)
      if (same !== unwrap(key)) later.add(same);
      open = true;
    }
    return judged.reverse();
  }
}

/** Whether an object is written where its button is given. */
const writes = (given: Expression | null, object: ObjectLiteral): boolean =>
  given !== null && unwrap(given) === object;

const fitsEntry = (tag: ItemTag): boolean => tag === "unknown" || ENTRIES.includes(tag);

const unshownText = (kinds: readonly ItemTag[]): string =>
  `${CHOICE_ENTRY_RULE}, but the 'text' of this one is ${described(kinds)}.`;

/** The analysis's errors of a choice's value exactly at `operand`, but one that only a missing check gives (#8452). */
export function choiceErrorsAt(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
): readonly ChoiceDiagnostic[] {
  return choiceDiagnosticsAt(answers, index, operand).filter(
    (found) => found.class === "compile-error",
  );
}

function choiceDiagnosticsAt(
  answers: Answers,
  index: SliceIndex,
  operand: Expression,
): readonly ChoiceDiagnostic[] {
  return diagnosticSites(answers)
    .at(index.site(unwrap(operand)))
    .filter(isChoiceDiagnostic);
}

type ChoiceDiagnostic = CoreDiagnostic & {
  readonly rule: Extract<DiagnosticRule, { readonly rule: "choice" }>;
};

function isChoiceDiagnostic(found: CoreDiagnostic): found is ChoiceDiagnostic {
  return (
    found.kind === "operator" &&
    found.rule.rule === "choice" &&
    (found.class !== "compile-error" || found.requiredCheck === undefined)
  );
}

/** Whether the analysis shows that a dict's key is no text. */
function keyErred(answers: Answers, index: SliceIndex, key: Expression): boolean {
  return diagnosticSites(answers)
    .at(index.site(unwrap(key)))
    .some(
      (found) =>
        found.class === "compile-error" && found.kind === "operator" && found.rule.rule === "key",
    );
}
