// The candidate route's command operand table (#2488): each operand position's rule (`OPERAND_POSITIONS`,
// `operandRules`), a node's operands by those positions (`positionsOf`), and the call, transfer and prefill forms those
// positions are read through (`sliceCall`, `addCall`, `computedPrefill`).

import type {
  CallExpression,
  Expression,
  ImportTextExpression,
  InteractionExpression,
  ListLiteral,
  ObjectLiteral,
  PositionalArgument,
  PropertyAccessExpression,
  SetLiteral,
  Statement,
  StringLiteral,
} from "../../../ast.js";
import { ARGUMENT_KIND_RULES } from "../../../argument-kind-rules.js";
import { FORM_OPTIONS } from "../../../ask-options.js";
import { isAnyHandleMethod } from "../../../handle-members.js";
import { isFormFieldKind } from "../../../form-fields.js";
import { isTimerDisplay } from "../../../handle-rules.js";
import {
  CONVERSIONS,
  FILE_TEXT_FUNCTIONS,
  isConversion,
  type Conversion,
  valueConversionTakesKind,
} from "../../../conversions.js";
import { dictMethod } from "../../../dict-operations.js";
import { IMAGE_REQUEST_OPTIONS } from "../../../image-input.js";
import { isBlankTextAnswer } from "../../../interaction-answers.js";
import {
  isKindCheckedOption,
  type KindCheckedOption,
  kindCheckedOptionProblem,
} from "../../../message-presentation.js";
import { CONVERSION_FUNCTIONS } from "../../../language-facts.js";
import {
  isListFunction,
  isStatistic,
  LIST_FUNCTION_CONTRACTS,
  takesValues,
} from "../../../list-function-rules.js";
import { listMethod } from "../../../list-methods.js";
import { rootName } from "../../../operation-checks.js";
import { isTemporalMethod } from "../../../temporal-builtins.js";
import { isTextMethod, TEXT_METHODS } from "../../../text-operations.js";
import type { ButtonOption } from "../../../button-features.js";
import { askParts, showButtonOptions, staticText, unwrap } from "../../../expression-children.js";
import { staticVisibleText } from "../../../static-evaluation.js";
import { staticNumber } from "../../../static-number.js";
import { isWidestFunction, NUMERIC_CONTRACTS } from "../../../numeric-functions.js";
import { RANDOM_CONTRACTS } from "../../../random-functions.js";
import type { ItemTag } from "../items.js";
import type { CoreCode } from "../result.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../../../values/value-kinds.js";
import type { KindedCall } from "../operator-table.js";
import { propertyStep } from "../projection-steps.js";
import { listCall } from "./list-call.js";
import type { NodeOf, PositionKind } from "./positions.js";
import {
  BUILTIN_OPERANDS,
  NUMBER_FUNCTIONS,
  OTHER_BUILTINS,
  RUN_CHECKED_VALUES,
  SHOWS,
  SLICE_BUILTINS,
} from "../slice-builtins.js";

/**
 * Where the runtime handles one operand of the operand table whatever the plan carries: the function of `file` that
 * refuses a value the operand does not take, or, at a built-in's argument, refuses it or uses the call's default (for a
 * `pass` row's operand `type-core-pass-rows.test.ts` reads that it raises a runtime fault; the row guard's misfit runs
 * show each operand's code).
 */
export interface OperandCheck {
  readonly file: string;
  readonly function: string;
}

const MEDIA = "src/runtime/statement-rules/media.ts";
const INTERACTION = "src/runtime/statement-rules/interaction.ts";
const TIMERS = "src/runtime/statement-rules/timers.ts";
const SHOWN_TEXT: OperandCheck = {
  file: "src/runtime/values/value-text.ts",
  function: "fieldText",
};
const UI_CHECK: OperandCheck = { file: INTERACTION, function: "materializeInteractionUi" };
const BUTTON_CHECK: OperandCheck = {
  file: "src/runtime/actions/buttons.ts",
  function: "buttonValues",
};
const FORM = "src/runtime/actions/form/materialize.ts";

/** An operand's rule (#2488's operand table, step 1½; its expression positions, #2709's 3-0). */
export interface OperandRule {
  /** The kinds the route admits there, of which the instruction may still refuse a value as it runs. */
  readonly takes: readonly ItemTag[];
  /**
   * The unknowns admitted beside `check`: absent, only one of external origin (`slice-answers.ts`'s `operandAdmitted`);
   * `any`, every unknown, as the built-in argument rule the row took over did (#2709 R15); `none`, only one read from a
   * binding declared with a type whose kinds the rule takes, of the operand and of its `elements`, where `check` does
   * not check what the rule takes.
   */
  readonly unknowns?: "any" | "none";
  /** A rule on the operand as written (a known text, a choice object written in place). */
  readonly form?: (operand: Expression) => boolean;
  /** A list's (`takes` holds `list`): the kinds its elements take, judged in `slice-answers.ts`'s `operandAdmitted`. */
  readonly elements?: readonly ItemTag[];
  /**
   * A prefill's (#3102) or a form field's start (`operandAdmitted`): no operand without a value; a written or decided
   * place's read judged by its kinds too, `null` aside; outside data only from an undecided place, a host value read
   * by name, or a place whose type holds no `null` but at `opensEmpty`. `whole` (`askInteger`'s, an `integer` start's): only the forms
   * today's checker types as a whole number by their places (`wholeForm`).
   */
  readonly prefill?: "value" | "whole";
  /**
   * A start a `null` leaves empty as its input opens (V30 §20): one that may be `null` is taken, and one the analysis
   * proves `null` is the operand's error (`operand-errors.ts`'s `knownNull`).
   */
  readonly opensEmpty?: true;
  /** Today's compile errors for a value the route does not admit. */
  readonly today: readonly string[];
  /** Where the runtime handles a value the position does not take, whatever the plan says. */
  readonly check: OperandCheck;
  /**
   * Where `check` handles, as the script runs, each value of a kind the analysis has not proved fits: a number
   * function's value no domain of its contract reads, a conversion's value (refused, or its fallback) or a shown text
   * (at `${…}` a list's elements checked, elsewhere a list refused whole); `slice-answers.ts`'s `transferRead` admits
   * an untyped transfer's read there (#3728).
   */
  readonly checked?: "number" | "conversion" | "shown";
  /**
   * The forms `slice-answers.ts`'s `openForm` admits where the default rule declines (#4320): an operand whose values a
   * function's untyped parameter leaves open, which `check` takes or refuses as the script runs; each row's forms are
   * those #4320 admits there.
   */
  readonly open?: readonly OpenForm[];
  /**
   * A form button's label (`askForm`'s `cancel:` and `submit:`, `askBooleans`' `cancel:`, V30 §20): admitted without
   * TSV078 only as a value of `takes` whose objects' `text:` is of these kinds, by its place's contract
   * (`slice-answers.ts`'s `labelProved`); `check` refuses any other label that is no text (#5749).
   */
  readonly label?: readonly ItemTag[];
  /**
   * A command's button (V30 §21, §28), which is its text or a button object: `check` tests a value that is an object,
   * so the route plans past it with its warning, whatever its `text:` is (`liftedDomain`).
   */
  readonly buttonObject?: true;
  /**
   * A conversion's `default:` whose run takes only its result: a `null` written in place, parentheses and identity calls
   * aside (r4-452), admitted beside `takes` (`writtenNull`); the plan's `fallbackCheck` lets it past that run's check
   * (V30 §13, r4-533).
   */
  readonly writtenNull?: true;
  /**
   * Where `check` refuses every value of a kind outside `takes`: the compile error at a value whose every kind is one
   * (`operand-errors.ts`); one that only may be of such a kind is run-checked with its warning, not refused.
   */
  readonly otherKinds?: { readonly code: CoreCode; readonly message: string };
  /** The only option of an `askChoice`: judged by what the tests at the read leave (`Answers.soleOption`). */
  readonly sole?: true;
}

/**
 * The forms `slice-answers.ts`'s `openForm` admits at a position with `open` (#4320), each by the operand's syntax as
 * the identity view gives it, its parentheses unwrapped: a read, a call of a function (not a method) and an element
 * read.
 */
const OPEN_FORMS = [
  ["read", (written: Expression): boolean => written.kind === "identifier"],
  [
    "call",
    (written: Expression): boolean =>
      written.kind === "callExpression" && written.callee.kind !== "propertyAccessExpression",
  ],
  ["element", (written: Expression): boolean => written.kind === "indexExpression"],
] as const;

/** The open-operands test's templates are keyed by it, so a form added here fails to build without its template. */
export type OpenForm = (typeof OPEN_FORMS)[number][0];

/** The form of `OPEN_FORMS` an unwrapped operand is written in, or `null`. */
export function openFormOf(written: Expression): OpenForm | null {
  return OPEN_FORMS.find(([, test]) => test(written))?.[0] ?? null;
}

const shown = (check: OperandCheck): OperandRule => ({
  takes: SHOWS,
  today: ["TSV040", "TSV042"],
  check,
  ...(check === SHOWN_TEXT ? { checked: "shown" as const } : {}),
});

/**
 * The row of an argument of `ARGUMENT_KIND_RULES`: its kinds, its elements' and, as `label`, a button object's `text:`
 * kinds, with the error a value of another kind gets (TSV043, `operand-errors.ts`); the run's check reads the same rule
 * where `runCheckedPosition` lifts it (#5749).
 */
const argumentKinds = (
  position: keyof typeof ARGUMENT_KIND_RULES,
  check: OperandCheck,
): OperandRule => {
  const rule = ARGUMENT_KIND_RULES[position];
  return {
    takes: rule.kinds,
    ...("elements" in rule ? { elements: rule.elements } : {}),
    ...("text" in rule ? { label: rule.text } : {}),
    today: ["TSV043"],
    check,
  };
};

/**
 * An `askForm` field's text, description or option text: shown as other texts are, which today's checker does not
 * check by kind there; the form, as it opens, fails on each kind no shown text takes (TSR021, `fieldText`).
 */
const FORM_TEXT: OperandRule = { takes: SHOWS, today: [], check: SHOWN_TEXT, checked: "shown" };

/**
 * An `askForm` field's start, `value:`, or a toggle option's value: of its written `type:`'s kinds, by a prefill's kind
 * and place checks (`prefill`, #3102), an `integer` one by `askInteger`'s form rule too. A typed field's opens it unset
 * where it is `null` or blank text (V30 §20); a toggle's may not be. The form checks each as it opens.
 */
const formStart = (
  takes: readonly ItemTag[],
  form?: (operand: Expression) => boolean,
): OperandRule => ({
  takes,
  ...(form === undefined ? {} : { form }),
  prefill: takes.length === 1 && takes[0] === "integer" ? "whole" : "value",
  ...(takes.includes("boolean") ? {} : { opensEmpty: true as const }),
  today: takes.length === 1 && takes[0] === "integer" ? ["TSV043"] : [],
  check: { file: FORM, function: "materializeForm" },
});

/** The kinds a choice's button may return (V30 §19). */
const CHOICE_VALUES: readonly ItemTag[] = VALUE_KIND_NAMES.filter(
  (kind) => VALUE_KINDS[kind].choice,
);
const CHOICE_CHECK: OperandCheck = {
  file: "src/runtime/actions/choice-options.ts",
  function: "expandChoiceOptions",
};
/** A choice's rule; the shape of a choice object written in place is `writtenButtonErrors`'. */
const choice = (takes: readonly ItemTag[]): OperandRule => ({
  takes,
  today: ["TSV029", "TSV040", "TSV042"],
  check: CHOICE_CHECK,
});
/** A rule on the text today's checker folds (`staticVisibleText`), true where the text is not known. */
const knownVisible =
  (rule: (text: string) => boolean) =>
  (operand: Expression): boolean => {
    const text = staticVisibleText(operand);
    return text === undefined || rule(text);
  };

const prefillRule = (
  takes: readonly ItemTag[],
  check: string,
  form?: (operand: Expression) => boolean,
): OperandRule => ({
  takes,
  ...(form === undefined ? {} : { form }),
  prefill: takes.length === 1 && takes[0] === "integer" ? "whole" : "value",
  opensEmpty: true,
  today: ["TSV039"],
  check: { file: INTERACTION, function: check },
});
/**
 * The computed prefills of the slice's asks, by kind (#3102). A literal `null` or blank text holds no position: it warns
 * (`emptyLiteralPrefill`).
 */
const PREFILL_RULES = {
  text: prefillRule(["string"], "interactionPrefill"),
  number: prefillRule(["integer", "number"], "interactionPrefill"),
  integer: prefillRule(["integer"], "interactionPrefill", (operand) => {
    const value = staticNumber(operand);
    return value === undefined || Number.isSafeInteger(value);
  }),
  boolean: prefillRule(["boolean"], "materializeInteractionUi"),
  // (an unknown held, as at `onTimeout:`: a known date or time, or `null`, only, #5691)
  date: { ...prefillRule(["date"], "temporalPrefill"), unknowns: "none" },
  time: { ...prefillRule(["time"], "temporalPrefill"), unknowns: "none" },
  datetime: { ...prefillRule(["datetime"], "temporalPrefill"), unknowns: "none" },
} satisfies Partial<Record<InteractionExpression["interactionKind"], OperandRule>>;

/** The decrypt calls, each with its value's position (V30 §33). */
const DECRYPT_PARAMETERS = [
  ["decryptText", "text"],
  ["decryptFile", "file"],
] as const;

const IMAGE_CHECK: OperandCheck = { file: INTERACTION, function: "imageInteractionUi" };
/** `askImage`'s `types:` or `mime:` (V30 §20): a list of texts, its known values judged by `argument-values.ts`. */
const IMAGE_FILTER: OperandRule = {
  takes: ["list"],
  elements: ["string"],
  today: ["TSV043"],
  check: { file: INTERACTION, function: "imageFilterTexts" },
};
/** `askImage`'s arguments by name, its message the one it may also take first without a name (V30 §20). */
const IMAGE_OPERANDS: Readonly<Record<string, OperandRule>> = {
  message: shown(SHOWN_TEXT),
  hint: shown(SHOWN_TEXT),
  allowCamera: { takes: ["boolean"], today: ["TSV043"], check: IMAGE_CHECK },
  allowFile: { takes: ["boolean"], today: ["TSV043"], check: IMAGE_CHECK },
  allowSkip: { takes: ["boolean"], today: ["TSV043"], check: IMAGE_CHECK },
  types: IMAGE_FILTER,
  mime: IMAGE_FILTER,
};

const presentationOption = (option: KindCheckedOption): OperandRule => ({
  takes: ["string", "null"],
  today: ["TSC008"],
  check: { file: "src/runtime/message-presentation.ts", function: "resolveMessagePresentation" },
  otherKinds: { code: "TSC008", message: kindCheckedOptionProblem(option) },
});
/** The options of a message's or a question's mode whose value of another kind stops the run (V30 §37). */
const PRESENTATION = {
  "presentation.position": presentationOption("position"),
  "presentation.align": presentationOption("align"),
  "presentation.font": presentationOption("font"),
} satisfies Readonly<Record<`presentation.${KindCheckedOption}`, OperandRule>>;
/** `runCheckedPosition`'s decisions there: `resolveMessagePresentation` refuses each other kind before the message shows. */
const PRESENTATION_LIFTED = {
  "presentation.position": true,
  "presentation.align": true,
  "presentation.font": true,
} as const satisfies Readonly<Record<keyof typeof PRESENTATION, true>>;

/**
 * A built-in's argument at a call of the slice (`sliceCall`): any unknown is admitted, as before this table took the
 * rule over, beside the built-in's own handling as it runs (`check`), which refuses such a value or uses the default.
 */
const argument = (takes: readonly ItemTag[], check: OperandCheck): OperandRule => ({
  takes,
  unknowns: "any",
  today: ["TSV043"],
  check,
});
const LOCK_CHECK: OperandCheck = { file: "src/runtime/actions/lock.ts", function: "startLock" };

/**
 * The positions of the calls of the slice (`sliceCall`) whose arguments a built-in reads by kind: a conversion's value,
 * pair parts and `default:` where that is not any value, `fromJson`'s text and `files:`, `fileFromBase64`'s text, a
 * decrypt call's value and `password:` or `key:`, `takePhoto`'s `tags:`, each `askImage` argument, each `SLICE_BUILTINS`
 * or `OTHER_BUILTINS` argument. Any other argument has no position: the core's own checks read it, or none.
 */
const CALL_OPERANDS: Readonly<Record<string, OperandRule>> = {
  ...Object.fromEntries(
    CONVERSION_FUNCTIONS.flatMap((name): (readonly [string, OperandRule])[] => {
      const conversion: Conversion = CONVERSIONS[name];
      if (conversion.takes !== "value") return [];
      const check: OperandCheck = {
        file: "src/runtime/values/pure-operations.ts",
        function: "conversionResult",
      };
      // (its value's kinds, by the predicate today's checker classes an input by, V30 §13)
      const takes = VALUE_KIND_NAMES.filter((kind) => valueConversionTakesKind(conversion, kind));
      return [
        [
          `${name}.${conversion.parameter}`,
          { takes, today: ["TSV043"], check, checked: "conversion" },
        ],
        // `toDateTime(date, time)`: each part of its kind alone, by the built-ins' rule (an outside unknown only where its
        // place's kinds fit, `operandAdmitted`), not `argument`'s, so that no read today refuses there passes unchecked
        ...(conversion.pair ?? []).map(
          (kind) => [`${name}.${kind}`, { takes: [kind], today: ["TSV043"], check }] as const,
        ),
        // (`toString`'s `default:` is `SLICE_BUILTINS`' row; a whole number is a `number` default too, V30 §13)
        ...(conversion.fallback?.type === "any" || conversion.kinds === "shown"
          ? []
          : [
              [
                `${name}.default`,
                {
                  ...argument(
                    [
                      conversion.result,
                      ...(conversion.result === "number" ? ["integer" as const] : []),
                      ...(conversion.fallback?.type === "optional" ? ["null" as const] : []),
                    ],
                    {
                      file: "src/runtime/expression-rules/support.ts",
                      function: "acceptedDefault",
                    },
                  ),
                  ...(conversion.fallback?.type === "result" ? { writtenNull: true as const } : {}),
                },
              ] as const,
            ]),
      ];
    }),
  ),
  // (any value: text that is not JSON, or a value that is not text, gives the call's `default:`, with no warning,
  // V30 §13 "Type conversion")
  "fromJson.text": argument(VALUE_KIND_NAMES, {
    file: "src/runtime/values/pure-operations.ts",
    function: "conversionResult",
  }),
  // (`toRegex(text, default:)`: its pattern text and its default, a regex or null, V30 §8 "Regexes")
  "toRegex.text": argument(["string"], {
    file: "src/runtime/values/pure-operations.ts",
    function: "conversionResult",
  }),
  "toRegex.default": argument(["regex", "null"], {
    file: "src/runtime/expression-rules/support.ts",
    function: "acceptedDefault",
  }),
  // (`toJson`'s and `fromJson`'s `files:`, true or false, computed or written, checked where it runs, V30 §13)
  "toJson.files": argument(["boolean"], {
    file: "src/runtime/actions/file-store.ts",
    function: "filesOperand",
  }),
  "fromJson.files": argument(["boolean"], {
    file: "src/runtime/actions/file-store.ts",
    function: "filesOperand",
  }),
  "fileFromBase64.text": argument(["string"], {
    file: "src/runtime/actions/file-store.ts",
    function: "startFileStore",
  }),
  ...Object.fromEntries(
    ["message", ...IMAGE_REQUEST_OPTIONS].flatMap((name) =>
      Object.hasOwn(IMAGE_OPERANDS, name) ? [[`askImage.${name}`, IMAGE_OPERANDS[name]!]] : [],
    ),
  ),
  // (V30 §41 "Image tags": a list of tags, read before the photo is taken, its known ones judged by `argument-values.ts`)
  "takePhoto.tags": {
    takes: ["list", "set"],
    elements: ["string"],
    today: ["TSV043", "TST004", "TST005"],
    check: { file: "src/runtime/statement-rules/camera.ts", function: "captureTags" },
  },
  ...Object.fromEntries(
    DECRYPT_PARAMETERS.flatMap(([call, value]) =>
      [value, "password", "key"].map((position) => [
        `${call}.${position}`,
        argument(["string"], LOCK_CHECK),
      ]),
    ),
  ),
  ...BUILTIN_OPERANDS,
  // (`askImage`'s, its only call with a mode)
  ...PRESENTATION,
};

/** What an amount before a unit or an angle takes (`n s`, `n deg`): a number (ADR 0026 §8), checked by its own function. */
const amount = (check: string): OperandRule => ({
  takes: ["integer", "number"],
  today: ["TSV043"],
  check: { file: "src/runtime/values/literal-rules.ts", function: check },
});

/**
 * A computed transfer target (V30 §29): a script reference; the transfer refuses any other value as it runs (TSR058).
 */
const TRANSFER_TARGET: OperandRule = {
  takes: ["script"],
  today: ["TSV043"],
  check: { file: "src/runtime/operations/transfers.ts", function: "resolveDestination" },
};

/** A button that a command shows: its text, or a button object; the text of one written in place is its `caption`. */
const BUTTON: OperandRule = { ...shown(SHOWN_TEXT), buttonObject: true };

/** A button's colour, beside its text or in its object; one the source knows is `writtenButtonErrors`' to judge. */
const buttonBackground = (check: OperandCheck): OperandRule => ({
  takes: ["string", "null"],
  today: ["TSV029"],
  check,
});

/** A `showButton`'s operands, the statement's and the expression's. */
const SHOW_BUTTON = {
  label: BUTTON,
  caption: shown(SHOWN_TEXT),
  background: buttonBackground(BUTTON_CHECK),
  timeout: {
    takes: ["duration"],
    today: ["TSV043"],
    check: { file: INTERACTION, function: "buttonTimeoutMs" },
  },
} satisfies Readonly<Record<"label" | "caption" | ButtonOption<"showButton">, OperandRule>>;

/** A `say`'s operands, the statement's and the value's. */
const SAY_OPERANDS = {
  ...PRESENTATION,
  pacing: {
    takes: ["duration"],
    today: ["TSV043"],
    check: { file: "src/runtime/statement-rules/say.ts", function: "sayDurationMs" },
  },
} satisfies Readonly<Record<string, OperandRule>>;

/** A popup's operands, the statement's and the value's (V30 §31). */
const POPUP = { message: shown(SHOWN_TEXT), buttonText: shown(SHOWN_TEXT) } satisfies Readonly<
  Record<string, OperandRule>
>;

/**
 * A permanent button's operands, the statement's and the value's (V30 §28); its `persist:` and `priorityInterrupt:` are
 * literals.
 */
const PERMANENT_BUTTON = {
  text: BUTTON,
  caption: shown(SHOWN_TEXT),
  background: buttonBackground(BUTTON_CHECK),
} satisfies Readonly<
  Record<
    | "text"
    | "caption"
    | Exclude<ButtonOption<"showPermanentButton">, "persist" | "priorityInterrupt">,
    OperandRule
  >
>;

/** A timer's operands, the statement's and the value's (V30 §27). */
const TIMER = {
  display: {
    takes: ["string"],
    form: knownVisible(isTimerDisplay),
    today: ["TSV068"],
    check: { file: TIMERS, function: "timerDisplay" },
  },
  duration: {
    takes: ["duration"],
    today: ["TSV043"],
    check: { file: TIMERS, function: "timerDurationMs" },
  },
  amount: {
    takes: ["integer", "number", "range"],
    today: ["TSV043"],
    check: { file: TIMERS, function: "timerDurationMs" },
  },
  label: shown(SHOWN_TEXT),
} satisfies Readonly<Record<string, OperandRule>>;

/** A play's arguments, the statement's and the value's (V30 §22). */
const PLAY_ARGUMENTS = {
  file: {
    takes: ["string", "null"],
    today: ["TSV036"],
    check: { file: MEDIA, function: "mediaRequest" },
  },
  repeat: {
    takes: ["boolean", "duration"],
    today: ["TSV036"],
    check: { file: MEDIA, function: "mediaRepeat" },
  },
  startAt: {
    takes: ["duration"],
    today: ["TSV036"],
    check: { file: MEDIA, function: "mediaMilliseconds" },
  },
  endAt: {
    takes: ["duration"],
    today: ["TSV036"],
    check: { file: MEDIA, function: "mediaMilliseconds" },
  },
  volume: {
    takes: ["integer", "number"],
    today: ["TSV036"],
    check: { file: MEDIA, function: "mediaRequest" },
  },
} satisfies Readonly<Record<string, OperandRule>>;

/** A play's arguments and its cue positions (V30 §22). */
const PLAY = {
  ...PLAY_ARGUMENTS,
  // (a cue's position, V30 §22: a non-negative exact duration)
  at: {
    takes: ["duration"],
    today: ["TSV036"],
    check: { file: MEDIA, function: "mediaMilliseconds" },
  },
  beforeEnd: {
    takes: ["duration"],
    today: ["TSV036"],
    check: { file: MEDIA, function: "mediaMilliseconds" },
  },
} satisfies Readonly<Record<string, OperandRule>>;

const storageKey = (message: string): OperandRule => ({
  takes: ["string"],
  today: ["TSV038"],
  check: { file: "src/runtime/host-data/script-storage.ts", function: "storageKey" },
  open: ["read"],
  otherKinds: { code: "TSV038", message },
});
/** V30 §25's sentences: a `load`'s key may be a comparison meant for the loaded value. */
const KEY_MESSAGE = "Storage key must be a string.";
const LOAD_KEY_MESSAGE = `${KEY_MESSAGE} To compare the loaded value, load it on a line before this one, as in 'let value: string? = load("k", default: null)', then use 'value == null'.`;

/**
 * The operand table, by row and position: a command's, an ask's (read as `askText.question`), a built-in's argument
 * (read as `toInteger.value`, `CALL_OPERANDS`), and a unit's amount. An operator's operands have no row: the core's own
 * rules C3 and C4 judge every kind there, and the route reports their diagnostics (`slice-answers.ts`'s
 * `ROUTE_OPERAND_RULES`).
 */
export const OPERAND_POSITIONS = {
  showImageStatement: {
    image: {
      takes: ["string", "null"],
      today: ["TSV036"],
      check: { file: MEDIA, function: "stageImageOf" },
      open: ["read", "call", "element"],
    },
  },
  exportTextStatement: {
    text: { takes: ["string"], today: ["TSV043"], check: UI_CHECK },
    title: shown(SHOWN_TEXT),
    fileName: { takes: ["string"], today: ["TSV043"], check: UI_CHECK },
  },
  showPopupStatement: POPUP,
  showPopupExpression: POPUP,
  // (V30 §31: its title shown as a popup's message, its prefill as `askText`'s)
  importTextExpression: { title: shown(SHOWN_TEXT), prefill: PREFILL_RULES.text },
  showPermanentButtonStatement: PERMANENT_BUTTON,
  showPermanentButtonExpression: PERMANENT_BUTTON,
  waitStatement: {
    // (a duration without a unit after it; with one, `wait n s`, an amount of that unit, or a range of them)
    duration: {
      takes: ["duration"],
      today: ["TSV043"],
      check: { file: TIMERS, function: "timerDurationMs" },
    },
    amount: {
      takes: ["integer", "number", "range"],
      today: ["TSV043"],
      check: { file: TIMERS, function: "timerDurationMs" },
      open: ["read", "call"],
    },
  },
  timerStatement: TIMER,
  timerExpression: TIMER,
  playMediaStatement: PLAY,
  playMediaExpression: PLAY,
  deleteStatement: { key: storageKey(KEY_MESSAGE) },
  // (its value has no row: the storage rules check it after the analysis, `storageKeyDiagnostics`)
  saveStatement: { key: storageKey(KEY_MESSAGE) },
  // (its default has no row: the fallback rule checks it, ADR 0021 rule 7)
  loadExpression: { key: storageKey(LOAD_KEY_MESSAGE) },
  showButtonStatement: SHOW_BUTTON,
  showButtonExpression: SHOW_BUTTON,
  sayStatement: SAY_OPERANDS,
  sayExpression: SAY_OPERANDS,
  gotoStatement: { target: TRANSFER_TARGET },
  callFileStatement: { target: TRANSFER_TARGET },
  interactionExpression: {
    ...PRESENTATION,
    "askText.prefill": PREFILL_RULES.text,
    "askNumber.prefill": PREFILL_RULES.number,
    "askInteger.prefill": PREFILL_RULES.integer,
    "askChoice.prefill": PREFILL_RULES.boolean,
    "askDate.prefill": PREFILL_RULES.date,
    "askTime.prefill": PREFILL_RULES.time,
    "askDateTime.prefill": PREFILL_RULES.datetime,
    "askText.question": shown(SHOWN_TEXT),
    "askText.hint": shown(SHOWN_TEXT),
    "askNumber.question": shown(SHOWN_TEXT),
    "askNumber.hint": shown(SHOWN_TEXT),
    "askInteger.question": shown(SHOWN_TEXT),
    "askInteger.hint": shown(SHOWN_TEXT),
    "askDate.question": shown(SHOWN_TEXT),
    "askDate.hint": shown(SHOWN_TEXT),
    "askTime.question": shown(SHOWN_TEXT),
    "askTime.hint": shown(SHOWN_TEXT),
    "askDateTime.question": shown(SHOWN_TEXT),
    "askDateTime.hint": shown(SHOWN_TEXT),
    "askPassword.question": shown(SHOWN_TEXT),
    "askPassword.hint": shown(SHOWN_TEXT),
    // (`askBooleans`' message, its lists and its cancel button, V30 §20; the run shows any value a field shows as its
    // message, which is held, #6308)
    "askBooleans.question": argumentKinds("askBooleans.question", SHOWN_TEXT),
    "askBooleans.texts": argumentKinds("askBooleans.texts", {
      file: FORM,
      function: "materializeForm",
    }),
    "askBooleans.prefill": argumentKinds("askBooleans.prefill", {
      file: FORM,
      function: "materializeForm",
    }),
    "askBooleans.cancel": argumentKinds("askBooleans.cancel", {
      file: FORM,
      function: "checkArgumentKind",
    }),
    // (`askForm`'s question, help, outro and buttons, V30 §20; a descriptor written in place: its label, description and
    // a toggle's options' texts shown, a start under its written `type:` and a toggle's options' values of that kind,
    // which the form checks when it opens; every other field's answer and start by its decision, `fieldDecision`)
    "askForm.question": shown(SHOWN_TEXT),
    "askForm.hint": shown(SHOWN_TEXT),
    "askForm.outro": argumentKinds("askForm.outro", { file: FORM, function: "materializeForm" }),
    "askForm.submit": argumentKinds("askForm.submit", {
      file: FORM,
      function: "checkArgumentKind",
    }),
    "askForm.cancel": argumentKinds("askForm.cancel", {
      file: FORM,
      function: "checkArgumentKind",
    }),
    "askForm.timeout": {
      takes: ["duration"],
      today: ["TSV043"],
      check: { file: FORM, function: "formTimeout" },
    },
    "askForm.onTimeout": {
      takes: ["string"],
      // (written as text only: a form that may time out answers `null` unless the text is `"submit"`, which the
      // analysis reads as written, `formCancellable`; a computed one is held, #5799)
      form: (operand) => staticText(operand) !== undefined,
      unknowns: "none",
      today: ["TSV043"],
      check: { file: FORM, function: "formTimeout" },
    },
    // (written `true` or `false` only: the field's answer holds `null` unless it is written `false`, as the analysis
    // reads it, `formFieldSyntax`; a computed one is held, #5799)
    "askForm.optional": {
      takes: ["boolean"],
      form: (operand) => unwrapped(operand).kind === "booleanLiteral",
      today: [],
      check: { file: FORM, function: "materializeForm" },
    },
    "askForm.text": FORM_TEXT,
    "askForm.description": FORM_TEXT,
    "askForm.optionText": FORM_TEXT,
    "askForm.booleanValue": formStart(["boolean"]),
    "askForm.integerValue": formStart(["integer"], PREFILL_RULES.integer.form),
    "askForm.numberValue": formStart(["integer", "number"]),
    "askForm.textValue": formStart(["string"]),
    "askForm.dateValue": formStart(["date"]),
    "askForm.timeValue": formStart(["time"]),
    "askForm.datetimeValue": formStart(["datetime"]),
    "askForm.optionValue": formStart(["boolean"]),
    "askForm.optionBackground": buttonBackground({ file: FORM, function: "materializeForm" }),
    "askChoice.question": shown(SHOWN_TEXT),
    // (an `askChoice`'s buttons, V30 §19)
    "askChoice.option": choice([...CHOICE_VALUES, "object", "list", "set"]),
    "askChoice.only": { ...choice(["list", "set"]), sole: true },
    "askChoice.element": choice([...CHOICE_VALUES, "object"]),
    "askChoice.label": choice([...SHOWS, "object", "list", "set"]),
    "askChoice.labelledElement": choice([...SHOWS, "object"]),
    // (a choice object written in place: its text, shown, and also returned where it has no `value` and no label; its
    // value)
    "askChoice.text": choice(SHOWS),
    "askChoice.returnedText": choice(CHOICE_VALUES),
    "askChoice.value": choice(CHOICE_VALUES),
    "askChoice.background": buttonBackground(CHOICE_CHECK),
  },
  callExpression: CALL_OPERANDS,
  // (ADR 0021 rule 2.4: a value `${…}` shows; an unknown only of external origin, beside the runtime's refusal of a
  // value it cannot show, TSV042; a list, whose elements C11 judges, #3144; one it shows only in part is refused, #5107)
  stringLiteral: {
    interpolation: {
      takes: [...SHOWS, "list"],
      today: ["TSV042"],
      check: { file: "src/runtime/values/value-text.ts", function: "interpolationTextOf" },
      checked: "shown",
    },
  },
  unitExpression: { amount: amount("unitAmountValue") },
  angleExpression: { amount: amount("angleAmountValue") },
  // (a tag query's comparison bound and `all:`, `none:` or `any:` list, V30 §41: each checked as the query starts)
  tagQueryExpression: {
    bound: {
      takes: ["integer", "number"],
      today: ["TSV043"],
      check: { file: "src/runtime/expression-rules/draws.ts", function: "tagBound" },
    },
    list: argumentKinds("tagQuery.list", {
      file: "src/runtime/expression-rules/draws.ts",
      function: "tagNames",
    }),
  },
} satisfies { readonly [K in PositionKind]?: Readonly<Record<string, OperandRule>> };

export type OperandRow = keyof typeof OPERAND_POSITIONS;
type RowPosition<K extends OperandRow> = K extends OperandRow
  ? keyof (typeof OPERAND_POSITIONS)[K] & string
  : never;

/** The table's rows by AST kind. */
const OPERAND_RULES: Readonly<Record<string, Readonly<Record<string, OperandRule>>>> =
  OPERAND_POSITIONS;

/** A row's operand rules (`OPERAND_POSITIONS`), or `undefined` for a kind the table has no row for. */
export function operandRules(kind: string): Readonly<Record<string, OperandRule>> | undefined {
  return Object.hasOwn(OPERAND_RULES, kind) ? OPERAND_RULES[kind] : undefined;
}

/**
 * Whether `operand`, as the analysis reads it (parentheses and identity calls aside, r4-452), is a `null` written in
 * place at a position whose `rule` admits one (`OperandRule.writtenNull`).
 */
export function writtenNull(rule: OperandRule | undefined, operand: Expression): boolean {
  return rule?.writtenNull === true && unwrap(operand).kind === "nullLiteral";
}

/**
 * The number and angle functions whose positional arguments `runCheckedPosition` lifts (decision 81499 on #5869; the
 * other `NUMBER_FUNCTIONS` with an argument, #5691): `callNumbers` refuses every kind but a number or an angle.
 */
const RUN_CHECKED_FUNCTIONS: ReadonlySet<string> = new Set([
  "round",
  "floor",
  "ceil",
  "sqrt",
  "pow",
  "ln",
  "sin",
  "cos",
  "chance",
  "randomNormal",
  "sign",
  "exp",
  "log10",
  "tan",
  "asin",
  "acos",
  "atan",
  "atan2",
  "toDeg",
  "toRad",
  "randomBeta",
  "randomPert",
]);

/**
 * The built-ins' arguments `runCheckedPosition` lifts (#5691, decision 106085 point 5), each because its row's cited
 * check refuses, as the call runs, every kind V30 does not take there.
 */
const RUN_CHECKED_BUILTIN_ARGUMENTS: ReadonlySet<string> = new Set([
  "script.path",
  "takePhoto.tags",
  "askImage.types",
  "askImage.mime",
  "askImage.allowCamera",
  "askImage.allowFile",
  "askImage.allowSkip",
  "encryptText.password",
  "fileToBase64.file",
  "hashFile.file",
  "hashText.text",
  "toBase64.text",
  "escapeMarkup.text",
  "randomInteger.range",
  "randomWeighted.weight",
  "round.decimals",
]);

/**
 * Whether the route plans past an operand it does not admit at a row's position, with TSV078 there or the core's own
 * warning standing in (#5691): only where the route's admission and the runtime's check are one contract at the
 * consuming use (decision 76694 on #5737). Every other position stays behind its gate until its own evidence admits it.
 */
export function runCheckedPosition(kind: string, position: string): boolean {
  if (!isOperandRow(kind)) return false;
  // (a field text: its row takes `SHOWS`, which `fieldText` shows, and it refuses every other kind; held at
  // `askBooleans`' message, whose row takes text and whose run shows any of them, #6308)
  const rules = operandRules(kind);
  if (
    rules !== undefined &&
    Object.hasOwn(rules, position) &&
    rules[position]!.check === SHOWN_TEXT
  )
    return !TEXT_FIELDS.has(position);
  switch (kind) {
    case "callExpression": {
      const [name = "", parameter = ""] = position.split(".");
      if (Object.hasOwn(PRESENTATION, position)) return true;
      if (RUN_CHECKED_BUILTIN_ARGUMENTS.has(position)) return true;
      // (a conversion's value, #5691: `conversionResult` runs its `CONVERSIONS` contract on any value and, for one it
      // does not convert, gives the call's `default:` or stops the run)
      if (isConversion(name))
        return CONVERSIONS[name].takes === "value" && CONVERSIONS[name].parameter === parameter;
      if (RUN_CHECKED_VALUES.has(position)) return true;
      // (a positional argument of a number or angle function decision 81499 on #5869 names: its row and `callNumbers`
      // both read the call's `NUMBER_FUNCTIONS` signature)
      if (!RUN_CHECKED_FUNCTIONS.has(name)) return false;
      return NUMBER_FUNCTIONS[name]!.parameters.includes(parameter);
    }
    case "timerStatement":
      // (a timer statement's display: its row and `timerDisplay` both judge it by `isTimerDisplay`; its length and a
      // wait's, #5691: their rows take numbers and ranges where the command keeps the unit apart, else a duration,
      // which `timerDurationMs` tests of every value)
      return decided(kind, position, { display: true, duration: true, amount: true, label: SHOWN });
    // (a timer that gives its handle: its length as the statement's, by the same row)
    case "timerExpression":
      return decided(kind, position, { display: true, duration: true, amount: true, label: SHOWN });
    case "waitStatement":
      return decided(kind, position, { duration: true, amount: true });
    // (a say's evaluated pacing, its row's duration: `sayDurationMs` refuses every other value, the plan's words
    // `instant` and `smart` told apart before it, #5741)
    case "sayStatement":
    case "sayExpression":
      return decided(kind, position, { ...PRESENTATION_LIFTED, pacing: true });
    // (a number before a unit or an angle unit, #5691: `unitAmountValue` and `angleAmountValue` test it is a number)
    case "unitExpression":
    case "angleExpression":
      return decided(kind, position, { amount: true });
    case "stringLiteral":
      // (a value at `${…}`, #5691: its row takes `SHOWS` and lists, and `interpolationTextOf` shows a value, or a
      // list's drawn element, only of a kind whose `VALUE_KINDS[kind].shown` is set)
      return decided(kind, position, { interpolation: true });
    // (the Stage image and a play's file: their rows take text and `null`, which `stageImageOf` and `mediaRequest` test
    // before any effect)
    case "showImageStatement":
      return decided(kind, position, { image: true });
    case "playMediaStatement":
    case "playMediaExpression":
      // (#5691: `mediaRepeat`, `mediaMilliseconds` and `mediaRequest` refuse every other value before it plays, a cue's
      // position among them)
      return decided(kind, position, {
        file: true,
        repeat: true,
        startAt: true,
        endAt: true,
        volume: true,
        at: true,
        beforeEnd: true,
      });
    // (a computed transfer's target: `resolveDestination` refuses every value but a script reference of a file it has)
    case "gotoStatement":
    case "callFileStatement":
      return decided(kind, position, { target: true });
    // (a button's background and timeout: the UI's colour check and `buttonTimeoutMs`, before the button shows)
    case "showButtonStatement":
    case "showButtonExpression":
      return decided(kind, position, {
        label: SHOWN,
        caption: SHOWN,
        background: true,
        timeout: true,
      });
    // (the text `exportText` shows and its file name: the UI's checks before the dialog)
    case "exportTextStatement":
      return decided(kind, position, { text: true, title: SHOWN, fileName: true });
    // (the prefill `interactionPrefill` tests as the field opens, as `askText`'s)
    case "importTextExpression":
      return decided(kind, position, { title: SHOWN, prefill: true });
    // (a storage key: its row takes text, which `storageKey` tests before anything is stored)
    case "saveStatement":
    case "deleteStatement":
    case "loadExpression":
      return decided(kind, position, { key: true });
    case "showPopupStatement":
    case "showPopupExpression":
      return decided(kind, position, { message: SHOWN, buttonText: SHOWN });
    case "showPermanentButtonStatement":
    case "showPermanentButtonExpression":
      return decided(kind, position, { text: SHOWN, caption: SHOWN, background: true });
    case "interactionExpression":
      return decided(kind, position, {
        ...PRESENTATION_LIFTED,
        // (an ask's prefill, #5691: its row takes the kinds the input accepts, which `interactionPrefill` and
        // `materializeForm` test of every value as the input opens)
        "askText.prefill": true,
        "askNumber.prefill": true,
        "askInteger.prefill": true,
        "askChoice.prefill": false,
        "askDate.prefill": false,
        "askTime.prefill": false,
        "askDateTime.prefill": false,
        "askText.question": SHOWN,
        "askText.hint": SHOWN,
        "askNumber.question": SHOWN,
        "askNumber.hint": SHOWN,
        "askInteger.question": SHOWN,
        "askInteger.hint": SHOWN,
        "askDate.question": SHOWN,
        "askDate.hint": SHOWN,
        "askTime.question": SHOWN,
        "askTime.hint": SHOWN,
        "askDateTime.question": SHOWN,
        "askDateTime.hint": SHOWN,
        "askPassword.question": SHOWN,
        "askPassword.hint": SHOWN,
        // (a form's argument whose row and run both read `ARGUMENT_KIND_RULES`, #5749)
        "askBooleans.question": SHOWN,
        "askBooleans.texts": true,
        "askBooleans.prefill": true,
        "askBooleans.cancel": true,
        "askForm.question": SHOWN,
        "askForm.hint": SHOWN,
        "askForm.outro": true,
        "askForm.submit": true,
        "askForm.cancel": true,
        "askForm.timeout": false,
        "askForm.onTimeout": false,
        "askForm.optional": false,
        "askForm.text": SHOWN,
        "askForm.description": SHOWN,
        "askForm.optionText": SHOWN,
        "askForm.booleanValue": false,
        "askForm.integerValue": true,
        "askForm.numberValue": false,
        "askForm.textValue": false,
        "askForm.dateValue": false,
        "askForm.timeValue": false,
        "askForm.datetimeValue": false,
        "askForm.optionValue": false,
        "askForm.optionBackground": false,
        "askChoice.question": SHOWN,
        // (a choice's shown part: its row takes what `expandChoiceOptions` shows on a button, and it refuses every
        // other value)
        "askChoice.option": false,
        // (a possible `null`, and a kind that `soleOption` finds possible and not shown; one shown is an error)
        "askChoice.only": true,
        "askChoice.element": false,
        "askChoice.label": true,
        "askChoice.labelledElement": true,
        "askChoice.text": true,
        "askChoice.returnedText": false,
        "askChoice.value": false,
        "askChoice.background": false,
      });
    // (a tag list: its row and `tagNames` both read `ARGUMENT_KIND_RULES`, #5749; a comparison's bound, which `tagBound`
    // refuses unless it is a number)
    case "tagQueryExpression":
      return decided(kind, position, { list: true, bound: true });
    default:
      kind satisfies never;
      return false;
  }
}

const isOperandRow = (kind: string): kind is OperandRow => Object.hasOwn(OPERAND_POSITIONS, kind);

/** A shown text's position, which `runCheckedPosition` decides by its rule's check before its row's own decisions. */
const SHOWN = "shown";

/**
 * A row's run check at `position` (`runCheckedPosition`), one decision for each of its positions, so that a position
 * added to the row fails the type check until it is decided; a position of no rule plans past nothing.
 */
function decided<K extends OperandRow>(
  _row: K,
  position: string,
  decisions: { readonly [P in RowPosition<K>]: boolean | typeof SHOWN } & Readonly<
    Record<string, boolean | typeof SHOWN>
  >,
): boolean {
  return Object.hasOwn(decisions, position) && decisions[position] === true;
}

/** A field text V30 asks for as text (§20) whose run shows any shown value, which `runCheckedPosition` holds (#6308). */
const TEXT_FIELDS: ReadonlySet<string> = new Set(["askBooleans.question"]);

/** An ask's name as a script writes it: `askText`, `askDateTime`. */
export const ASK_NAMES = {
  text: "askText",
  number: "askNumber",
  integer: "askInteger",
  date: "askDate",
  time: "askTime",
  datetime: "askDateTime",
  password: "askPassword",
  boolean: "askChoice",
  choice: "askChoice",
  form: "askForm",
  booleans: "askBooleans",
} as const satisfies Readonly<Record<InteractionExpression["interactionKind"], string>>;

/**
 * A statement's, an ask's or another expression's operands by the table's positions (`OPERAND_POSITIONS`), in source
 * order: at its row's positions, and an operand read by the source's own name (a popup's or
 * `exportText`'s argument) at that name, rule or none; a built-in's argument only at a position its row has.
 */
export function positionsOf(
  node: Statement | Expression,
): readonly (readonly [string, Expression])[] {
  switch (node.kind) {
    case "showImageStatement":
      return read(node.kind, [["image", node.image]]);
    case "waitStatement":
      return read(node.kind, [pair(node.unit === null ? "duration" : "amount", node.duration)]);
    case "timerStatement":
    case "timerExpression":
      return inSourceOrder(
        read(node.kind, [
          ["display", typeof node.display === "object" ? node.display : null],
          pair(node.unit === null ? "duration" : "amount", node.duration),
          ["label", node.label],
        ]),
      );
    case "playMediaStatement":
    case "playMediaExpression":
      return inSourceOrder(
        read(node.kind, [
          ["file", node.file],
          ["repeat", node.repeat?.kind === "value" ? node.repeat.value : null],
          ["startAt", node.startAt],
          ["endAt", node.endAt],
          ["volume", node.volume],
          // (a `finish` cue has no position: it holds no offset)
          ...(node.handlers?.kind === "cues"
            ? node.handlers.cues.flatMap((cue) =>
                cue.kind === "finish" ? [] : [pair(cue.kind, cue.offset)],
              )
            : []),
        ]),
      );
    case "deleteStatement":
    case "saveStatement":
    case "loadExpression":
      return read(node.kind, [["key", node.key]]);
    case "showPopupStatement":
    case "showPopupExpression":
    case "exportTextStatement": {
      const first =
        node.kind === "showPopupStatement" || node.kind === "showPopupExpression"
          ? ("message" satisfies RowPosition<typeof node.kind>)
          : ("text" satisfies RowPosition<typeof node.kind>);
      // (by the arguments' own names: a named argument with no rule is refused, `runCheckedOperands`)
      return readByName(
        node.kind,
        node.arguments.map((argument) => [
          argument.kind === "namedArgument" ? argument.name.name : first,
          argument.value,
        ]),
      );
    }
    case "showButtonStatement":
    case "showButtonExpression":
      return read(node.kind, [
        ...commandButton("label", node.label),
        ...showButtonOptions(node).map((option) => pair(option.name, option.value)),
      ]);
    case "showPermanentButtonStatement":
    case "showPermanentButtonExpression":
      return read(node.kind, [
        ...commandButton("text", node.text),
        ...(node.background === null ? [] : [pair("background", node.background)]),
      ]);
    case "sayStatement":
    case "sayExpression":
      return read(node.kind, [
        ...presentationOperands(node.presentation),
        ...(node.pacing === null || node.pacing === "instant"
          ? []
          : [["pacing", node.pacing] as const]),
      ]);
    case "stringLiteral":
      return read(
        node.kind,
        node.parts.flatMap((part) =>
          part.kind === "stringInterpolation" ? [["interpolation", part.expression] as const] : [],
        ),
      );
    case "gotoStatement":
    case "callFileStatement": {
      const target = node.target;
      // (a computed target, `script(…)` included; not a tagged pick, whose own positions are the query's)
      return read(
        node.kind,
        target.kind === "scriptTarget" && target.expression.kind !== "tagQueryExpression"
          ? [["target", target.expression]]
          : [],
      );
    }
    case "interactionExpression":
      return read(node.kind, askOperandsByPosition(node));
    case "importTextExpression": {
      const prefill = computedImportPrefill(node);
      return read(
        node.kind,
        node.arguments
          .map((argument) =>
            argument.kind !== "namedArgument"
              ? null
              : argument.name.name === "title"
                ? (["title", argument.value] as const)
                : argument.value === prefill
                  ? (["prefill", argument.value] as const)
                  : null,
          )
          .filter((operand) => operand !== null),
      );
    }
    case "callExpression":
      // (a built-in's by its contract's parameter names, `callOperands`)
      return readByName(node.kind, [
        ...presentationOperands(node.presentation ?? null),
        ...callOperands(node),
      ]);
    case "unitExpression":
    case "angleExpression":
      return read(node.kind, [["amount", node.operand]]);
    case "tagQueryExpression":
      return read(
        node.kind,
        node.steps
          .map((step) =>
            step.kind === "tagCompare"
              ? (["bound", step.bound] as const)
              : step.kind === "tagList"
                ? (["list", step.value] as const)
                : null,
          )
          .filter((operand) => operand !== null),
      );
    default:
      node satisfies NodeOf<Exclude<PositionKind, OperandRow>>;
      return [];
  }
}

type Entries = readonly (readonly [string, Expression | null])[];
/** The positions `P` that no operand of `E` stands at alone: a tuple whose name is a union witnesses none of them. */
type Unwitnessed<P extends string, E> = P extends unknown
  ? [Extract<E, readonly [P, unknown]>] extends [never]
    ? P
    : never
  : never;
/** Where a case's operands `T` and each of its rows `K` disagree: a position left unread, or a name outside the row. */
type Difference<K extends OperandRow, T extends Entries> = K extends OperandRow
  ? Unwitnessed<RowPosition<K>, T[number]> | Exclude<T[number][0], RowPosition<K>>
  : never;

/** An operand at one of several names, as one tuple per name, so that each witnesses its own position (`read`). */
function pair<P extends string, E extends Expression | null>(
  name: P,
  value: E,
): P extends unknown ? readonly [P, E] : never;
function pair(name: string, value: Expression | null) {
  return [name, value] as const;
}

/**
 * A case of `positionsOf` whose operands stand at exactly its rows' positions, so that a forgotten reader or a name
 * outside the row fails the type check. A reader that is there but returns nothing when it runs is held by the
 * declared-positions test's witnesses instead.
 */
function read<K extends OperandRow, const T extends Entries>(
  _row: K,
  operands: T,
  ..._check: [Difference<K, T>] extends [never] ? [] : [never]
): readonly (readonly [string, T[number][1]])[] {
  return operands;
}

/**
 * A case that reads operands by the source's own names (a popup's and `exportText`'s arguments, a
 * built-in's), each of which may have no rule: its names must be any string, not a list of names a reader could miss.
 */
function readByName<
  K extends "showPopupStatement" | "showPopupExpression" | "exportTextStatement" | "callExpression",
  const T extends readonly (readonly [string, Expression])[],
>(
  _row: K,
  operands: T,
  ..._check: string extends T[number][0] ? [] : [never]
): readonly (readonly [string, Expression])[] {
  return operands;
}

/** The named operands a command writes, in source order (`timerOperands`, `mediaOperands`). */
function inSourceOrder(
  named: readonly (readonly [string, Expression | null])[],
): (readonly [string, Expression])[] {
  return named
    .filter((entry): entry is readonly [string, Expression] => entry[1] !== null)
    .sort((a, b) => a[1].span.start.offset - b[1].span.start.offset);
}

/** The options of a message's or a question's mode that have a row (`PRESENTATION`), in source order. */
function presentationOperands(presentation: ObjectLiteral | null) {
  return (presentation?.properties ?? []).flatMap(({ name, value }) =>
    isKindCheckedOption(name.name) ? [pair(`presentation.${name.name}`, value)] : [],
  );
}

/**
 * A call's arguments by their positions in `CALL_OPERANDS`, of a slice call (`sliceCall`) of a built-in named plainly:
 * a positional one by its index's parameter in its contract, but each of `min`'s or `max`'s two or more values by
 * `value`, a conversion's pair by its part's, `askImage`'s by its message; a named one by its name. An argument without
 * a position there is not listed.
 */
function callOperands(call: CallExpression) {
  if (call.callee.kind !== "identifier" || sliceCall(call) === null) return [];
  const name = call.callee.name;
  const conversion: Conversion | undefined = isConversion(name) ? CONVERSIONS[name] : undefined;
  const pair =
    conversion?.pair !== undefined &&
    call.arguments.length === 2 &&
    call.arguments.every((argument) => argument.kind === "positionalArgument")
      ? conversion.pair
      : undefined;
  const values = call.arguments.filter((argument) => argument.kind === "positionalArgument");
  const parameters =
    SLICE_BUILTINS.get(name)?.parameters ??
    OTHER_BUILTINS.get(name)?.shape.parameters ??
    ((name === "min" || name === "max") && values.length > 1
      ? values.map(() => "value")
      : isListFunction(name)
        ? LIST_FUNCTION_CONTRACTS[name].parameters
        : pair);
  const parameter =
    conversion?.parameter ??
    FILE_TEXT_FUNCTIONS.get(name)?.parameter ??
    DECRYPT_PARAMETERS.find(([decrypt]) => decrypt === name)?.[1] ??
    (name === "askImage" ? "message" : undefined);
  let index = 0;
  return call.arguments.flatMap((argument) => {
    const position = `${name}.${argument.kind === "namedArgument" ? argument.name.name : (parameters?.[index++] ?? parameter)}`;
    return Object.hasOwn(CALL_OPERANDS, position) ? [[position, argument.value] as const] : [];
  });
}

type ButtonPart = readonly ["caption", Expression] | readonly ["background", Expression];

/** A command's button, at `position`, or the text and the colour of an object written in place. */
function commandButton<P extends "label" | "text">(
  position: P,
  button: Expression,
): readonly (readonly [P, Expression] | ButtonPart)[] {
  const written = unwrapped(button);
  if (written.kind !== "objectLiteral") return [[position, button]];
  return written.properties.flatMap(({ name, value }): ButtonPart[] =>
    name.name === "text"
      ? [["caption", value]]
      : name.name === "background"
        ? [["background", value]]
        : [],
  );
}

/**
 * A choice object written in place, by its properties' positions: its text, returned where it has no `value` and the
 * button does not return the value written before `:` (`labelled`).
 */
function choiceObject(object: ObjectLiteral, labelled: boolean) {
  const returned =
    !labelled && !object.properties.some((property) => property.name.name === "value");
  return object.properties
    .map((property) =>
      property.name.name === "text"
        ? pair(returned ? "askChoice.returnedText" : "askChoice.text", property.value)
        : property.name.name === "value"
          ? (["askChoice.value", property.value] as const)
          : property.name.name === "background"
            ? (["askChoice.background", property.value] as const)
            : null,
    )
    .filter((operand) => operand !== null);
}

const askAt = <A extends string, P extends string>(
  ask: A,
  position: P,
  operand: Expression | null,
) => (operand === null ? [] : [pair(`${ask}.${position}`, operand)]);

function askOperandsByPosition(ask: InteractionExpression) {
  const options = presentationOperands(ask.presentation);
  if (ask.interactionKind === "form") return [...options, ...formOperands(ask)];
  if (ask.interactionKind === "choice" || ask.interactionKind === "boolean")
    return [
      ...options,
      ...askParts(ask).flatMap(({ name }) => [
        ...(name === "message" ? askAt("askChoice", "question", ask.question) : []),
        ...(name === "options"
          ? ask.options.flatMap((option) => choiceOperands(option, ask.options.length === 1))
          : []),
        // (the prefill of the default yes/no buttons alone: with options it may be any value, V30 §19)
        ...(name === "prefill" ? askAt("askChoice", "prefill", computedPrefill(ask)) : []),
      ]),
    ];
  return [...options, ...otherAskOperands(ask, ASK_NAMES[ask.interactionKind])];
}

/**
 * An `askForm`'s operands: its question, each argument by its name, which the parser reads only from `FORM_OPTIONS`,
 * and its fields' parts (`formFieldOperands`), in source order.
 */
function formOperands(ask: InteractionExpression) {
  return [
    ...askAt("askForm", "question", ask.question),
    ...ask.formArguments.flatMap((argument) => {
      const name = argument.name.name;
      return [
        ...(name === "fields"
          ? fieldsOperands(argument.value)
          : name === "message"
            ? askAt("askForm", "question", argument.value)
            : isFormOption(name)
              ? askAt("askForm", name, argument.value)
              : []),
      ];
    }),
  ].sort((a, b) => a[1].span.start.offset - b[1].span.start.offset);
}

const isFormOption = (
  name: string,
): name is Exclude<(typeof FORM_OPTIONS)[number], "fields" | "message"> =>
  name !== "fields" && name !== "message" && FORM_OPTIONS.some((option) => option === name);

function fieldsOperands(value: Expression) {
  return writtenFields(value).flatMap((field) => formFieldOperands(field.value));
}

/** The fields of a `fields:` object written in place. */
function writtenFields(value: Expression): ObjectLiteral["properties"] {
  const fields = unwrapped(value);
  return fields.kind === "objectLiteral" ? fields.properties : [];
}

/**
 * An `askChoice` option's operands: the only option, a labelled option and each of its list's elements, or an option,
 * or each element of a list written as the option, each with its choice object's parts.
 */
function choiceOperands(option: InteractionExpression["options"][number], only: boolean) {
  const value = unwrapped(option.expression);
  const literal = collectionLiteralOf(value);
  const labelled = option.value !== null;
  return [
    ...(only && literal === null
      ? [["askChoice.only", option.expression] as const]
      : labelled
        ? [["askChoice.label", option.expression] as const]
        : literal === null
          ? [["askChoice.option", option.expression] as const]
          : []),
    ...(value.kind === "objectLiteral" ? choiceObject(value, labelled) : []),
    ...(literal === null
      ? []
      : literal.elements.flatMap((element) => elementOperands(element, labelled))),
  ];
}

function elementOperands(element: Expression, labelled: boolean) {
  const written = unwrapped(element);
  return [
    pair(labelled ? "askChoice.labelledElement" : "askChoice.element", element),
    ...(written.kind === "objectLiteral" ? choiceObject(written, labelled) : []),
  ];
}

function otherAskOperands(ask: InteractionExpression, name: OtherAsk) {
  const named = (argument: string) =>
    ask.formArguments.find((given) => given.name.name === argument)?.value ?? null;
  return [
    ...askAt(name, "question", ask.question ?? named("message")),
    ...(name === "askBooleans"
      ? [
          ...askAt(name, "texts", named("texts")),
          ...askAt(name, "prefill", named("prefill")),
          ...askAt(name, "cancel", named("cancel")),
        ]
      : [
          ...askAt(name, "hint", ask.hint),
          ...(name === "askPassword" ? [] : askAt(name, "prefill", computedPrefill(ask))),
        ]),
  ].sort((a, b) => a[1].span.start.offset - b[1].span.start.offset);
}

type OtherAsk = Exclude<(typeof ASK_NAMES)[keyof typeof ASK_NAMES], "askForm" | "askChoice">;

export function unwrapped(expression: Expression): Expression {
  let current = expression;
  while (current.kind === "parenthesizedExpression") current = current.expression;
  return current;
}

/**
 * The list or set literal a choice's option is written as, past parentheses, else `null`: V30 §19 makes a button of
 * each element of a list and each distinct member of a set.
 */
export function collectionLiteralOf(option: Expression): ListLiteral | SetLiteral | null {
  const written = unwrapped(option);
  return written.kind === "listLiteral" || written.kind === "setLiteral" ? written : null;
}

/** The calls of the slice, by what each is; `null` for any other call. */
type SliceCall =
  | "get"
  | "conversion"
  | "fromJson"
  | "fileFromBase64"
  | "decrypt"
  | "method"
  | "toJson"
  | "builtin"
  | "photo"
  | "image";

/**
 * The changes of a receiver the analysis takes past the screen: none, an order's (V30 §16), a clear's (F6), a
 * removal's (F7) and an add's, which it answers or refuses there (`insertionRefusals`, `temporaryAddRefusals`).
 */
const FOLLOWED: ReadonlySet<string | undefined> = new Set([
  undefined,
  "reorders",
  "clears",
  "removes",
  "adds",
]);

/**
 * A call of a method that only lists and sets have, as its contract takes it (`listCall`); a call with no argument of a
 * handle method's name (r4-489); or a call of a method name that a contract of text, a list, a set, a dict or a date or
 * time value has, its change of the receiver `FOLLOWED`, with as many positional arguments as one of them takes and no
 * named one (`signatures.ts`, TSV020); the analysis checks the receiver.
 */
function sliceMethod(call: CallExpression): boolean {
  if (call.callee.kind !== "propertyAccessExpression") return false;
  const listOnly = listCall(call);
  if (listOnly !== null) return listOnly.problem === null;
  const name = call.callee.property.name;
  // (a handle's method, none of which takes an argument, V30 §22, §27, §28, §37; its receiver is the answers')
  if (call.arguments.length === 0 && isAnyHandleMethod(name)) return true;
  if (call.arguments.some((argument) => argument.kind === "namedArgument")) return false;
  const list = listMethod(name);
  const dict = dictMethod(name);
  if (!FOLLOWED.has(list?.changes) || !FOLLOWED.has(dict?.changes)) return false;
  const parameters = [
    isTextMethod(name) ? TEXT_METHODS[name].parameters : null,
    list === undefined || list.named !== undefined ? null : list.parameters,
    dict === undefined || dict.named !== undefined ? null : dict.parameters,
    // a date or time value's method takes none (V30 §35)
    isTemporalMethod(name) ? [] : null,
  ];
  return parameters.some(
    (taken) =>
      taken !== null &&
      call.arguments.length <= taken.length &&
      call.arguments.length >=
        taken.filter((parameter) => !("optional" in parameter && parameter.optional === true))
          .length,
  );
}

/** A call of a method that adds to its receiver (`LIST_METHODS`, `changes: "adds"`) with one positional argument. */
export type AddCall = CallExpression & {
  readonly callee: PropertyAccessExpression;
  readonly arguments: readonly [PositionalArgument];
};

/**
 * Whether a call has the form of an add the slice takes as a statement (#3706): `add` or `addAll` with one argument, a
 * positional one, on a name or a part of its value: element and property reads rooted at it, in parentheses or not.
 */
export function addCall(call: CallExpression): call is AddCall {
  return singleAdd(call) && rootName(call.callee.object) !== null;
}

/** Whether a call is `add` or `addAll` with one argument, a positional one. */
function singleAdd(call: CallExpression): call is AddCall {
  return (
    call.callee.kind === "propertyAccessExpression" &&
    listMethod(call.callee.property.name)?.changes === "adds" &&
    call.arguments.length === 1 &&
    call.arguments[0]!.kind === "positionalArgument"
  );
}

/**
 * Each expression kind as the root of an add's receiver: `true` where its value is one no name holds (#4142), `false`
 * for a name (`addCall`) and for a link the walk goes through. A new kind fails the build until it has a row. (A copy of
 * an enum's data is an identifier that names nothing: `temporaryAdd`.)
 */
const TEMPORARY_ROOTS: { readonly [K in Expression["kind"]]: boolean } = {
  identifier: false,
  parenthesizedExpression: false,
  propertyAccessExpression: false,
  indexExpression: false,
  booleanLiteral: true,
  nullLiteral: true,
  numberLiteral: true,
  durationLiteral: true,
  unitExpression: true,
  angleExpression: true,
  stringLiteral: true,
  regexLiteral: true,
  listLiteral: true,
  objectLiteral: true,
  setLiteral: true,
  dictLiteral: true,
  callExpression: true,
  unaryExpression: true,
  binaryExpression: true,
  rangeExpression: true,
  interactionExpression: true,
  sayExpression: true,
  showButtonExpression: true,
  showPopupExpression: true,
  importTextExpression: true,
  timerExpression: true,
  playMediaExpression: true,
  showCameraExpression: true,
  showPermanentButtonExpression: true,
  loadExpression: true,
  tagQueryExpression: true,
  typeTestExpression: true,
};

/**
 * Whether a call has the form of an add on a value no name holds (#4142): `add` or `addAll` with one positional argument
 * on a receiver whose root (`addRoot`) is a kind `TEMPORARY_ROOTS` marks, or a copy of an enum's data (`rootName`).
 * The screen walks its receiver and argument, refusing a root by that root's own row; the route answers it only with
 * its own compile error (`temporaryAddRefusals`).
 */
export function temporaryAdd(call: CallExpression): call is AddCall {
  if (!singleAdd(call)) return false;
  const root = addRoot(call);
  return root.kind === "identifier" ? rootName(root) === null : TEMPORARY_ROOTS[root.kind];
}

/** The root of an add's receiver, through parentheses, element reads and property reads. */
export function addRoot(call: AddCall): Expression {
  let root = unwrapped(call.callee.object);
  while (root.kind === "indexExpression" || root.kind === "propertyAccessExpression")
    root = unwrapped(root.object);
  return root;
}

/** Whether an argument is given and written `false`, in parentheses or not (today's checker's reading). */
function writtenFalse(operand: Expression | undefined): boolean {
  const written = operand === undefined ? undefined : unwrapped(operand);
  return written?.kind === "booleanLiteral" && !written.value;
}

/**
 * A call of the slice, in a shape the dispatch below admits: each built-in's own, `kindedCall`'s,
 * `weightedOrLineCall`'s. Any other is `null`.
 */
export function sliceCall(call: CallExpression): SliceCall | null {
  if (call.callee.kind === "propertyAccessExpression" && call.callee.property.name !== "get")
    return sliceMethod(call) ? "method" : null;
  const positional = call.arguments.filter((argument) => argument.kind === "positionalArgument");
  const named = new Map(
    call.arguments.flatMap((argument) =>
      argument.kind === "namedArgument" ? [[argument.name.name, argument.value] as const] : [],
    ),
  );
  if (call.callee.kind === "identifier") {
    // `takePhoto` with no positional argument, each named one with a position of `CALL_OPERANDS` (V30 §41: any other
    // is TSV020 or TSV022 before the analysis)
    if (call.callee.name === "takePhoto")
      return positional.length === 0 &&
        [...named.keys()].every((name) => Object.hasOwn(CALL_OPERANDS, `takePhoto.${name}`))
        ? "photo"
        : null;
    // `askImage` with its message first or none, each named argument with a position of `CALL_OPERANDS` (any other is
    // TSV020 or TSV022 before the analysis), and not both sources written `false` (today's TSV043 at the call)
    if (call.callee.name === "askImage")
      return positional.length <= 1 &&
        [...named.keys()].every((name) => Object.hasOwn(CALL_OPERANDS, `askImage.${name}`)) &&
        !(writtenFalse(named.get("allowCamera")) && writtenFalse(named.get("allowFile")))
        ? "image"
        : null;
    // a call of `kindedCall` only in a shape whose result's kind `callItems` gives: another has no result rows, so it
    // never plans (#3264)
    const kinded = kindedCall(call.callee.name, call);
    if (kinded !== undefined) return kinded === null ? null : "builtin";
    const chosen = weightedOrLineCall(call.callee.name, call);
    if (chosen !== undefined) return chosen === null ? null : "builtin";
    // a built-in of `SLICE_BUILTINS` with as many positional arguments as its contract, only its own named ones and
    // those it requires (a name given twice is TSV023 before the analysis)
    const builtin = SLICE_BUILTINS.get(call.callee.name);
    if (builtin !== undefined)
      return positional.length === builtin.parameters.length &&
        [...named.keys()].every((name) => builtin.named.includes(name)) &&
        builtin.required.every((name) => named.has(name))
        ? "builtin"
        : null;
    // a built-in of `OTHER_BUILTINS` in its shape, a built-in as those of `SLICE_BUILTINS` are (V30 §13: an encrypt
    // call's openers, all of them or none)
    const other = OTHER_BUILTINS.get(call.callee.name)?.shape;
    if (other !== undefined)
      return positional.length === other.parameters.length &&
        [...named.keys()].every((name) => other.named.includes(name)) &&
        (named.size === 0 || other.named.every((name) => named.has(name)))
        ? "builtin"
        : null;
    // `toJson` of a value, whose file references the checker reads as text, while the writer gives a file's data URL
    // with files on (C13: what it writes, `signatures.ts`), maybe with `files:`, written or computed (V30 §13)
    if (call.callee.name === "toJson")
      return positional.length === 1 && [...named.keys()].every((name) => name === "files")
        ? "toJson"
        : null;
    // a conversion of a value, maybe with its `default:`, or of a pair (`toDateTime(date, time)`) alone: without a
    // default, a value that does not convert faults as the call runs (V30 §13)
    const conversion: Conversion | undefined = isConversion(call.callee.name)
      ? CONVERSIONS[call.callee.name]
      : undefined;
    if (conversion?.takes === "value")
      return (positional.length === 1 && [...named.keys()].every((name) => name === "default")) ||
        (positional.length === 2 && conversion.pair !== undefined && named.size === 0)
        ? "conversion"
        : null;
  }
  if (positional.length !== 1 || !named.has("default")) return null;
  const others = [...named.keys()].filter((name) => name !== "default");
  if (call.callee.kind === "propertyAccessExpression") return others.length === 0 ? "get" : null;
  if (call.callee.kind !== "identifier") return null;
  const name = call.callee.name;
  if (name === "fromJson") {
    return others.every((other) => other === "files") ? "fromJson" : null;
  }
  if (name === "fileFromBase64") return others.length === 0 ? "fileFromBase64" : null;
  if (name === "toRegex") return others.length === 0 ? "conversion" : null;
  // (`password:`, `key:`, each or neither: without them the Playroom's dialog may ask, V30 §13 "Encryption")
  if (name === "decryptText" || name === "decryptFile")
    return others.every((other) => other === "password" || other === "key") ? "decrypt" : null;
  return null;
}

/** A call of `kindedCall`: its name, and for a call of one list the path below the list to what it reads. */
interface KindedCallShape {
  readonly name: KindedCall;
  /** `["element"]`, or with `by:` `["element"]` and the property's step as `propertyStep` encodes it; `null` for values. */
  readonly compared: readonly string[] | null;
}

/**
 * The shape of a call of `name` whose result's kind its arguments decide (`callItems`, #3264, #5779): its contract's
 * positional arguments, with no named one but a list's `by:` written as a text without interpolation (V30 §16), or `min`
 * or `max` of values. `null` for such a call in another shape, which `sliceCall` refuses, so the transfer reads this
 * shape alone (`kindedCallOf`); `undefined` for another name.
 */
export function kindedCall(name: string, call: CallExpression): KindedCallShape | null | undefined {
  const named = call.arguments.flatMap((argument) =>
    argument.kind === "namedArgument" ? [argument] : [],
  );
  const values = call.arguments.length - named.length;
  if (isWidestFunction(name))
    return named.length === 0 && values === NUMERIC_CONTRACTS[name].parameters.length
      ? { name, compared: null }
      : null;
  if (!isListFunction(name) || !(takesValues(name) || isStatistic(name))) return undefined;
  if (takesValues(name) && named.length === 0 && values > 1) return { name, compared: null };
  if (values !== LIST_FUNCTION_CONTRACTS[name].parameters.length) return null;
  if (named.length === 0) return { name, compared: ["element"] };
  const property =
    named.length === 1 && named[0]!.name.name === "by" ? staticText(named[0]!.value) : undefined;
  return property === undefined ? null : { name, compared: ["element", propertyStep(property)] };
}

/** A call of `weightedOrLineCall`: its name, and by its name each argument that names a property. */
export interface WeightedOrLineShape {
  readonly name: "randomWeighted" | "linearRegression" | "predict";
  readonly selectors: Readonly<Partial<Record<"weight" | "x" | "y", Expression>>>;
}

/**
 * The shape of a call of `randomWeighted`, `linearRegression` or `predict` whose result `weightedOrLineItems` gives
 * (#5779): one argument, or `predict`'s line and x, with only its own named ones, `x:` only beside `y:` (V30 §4, §16).
 * `null` for one of the three in another shape; `undefined` for another name.
 */
export function weightedOrLineCall(
  name: string,
  call: CallExpression,
): WeightedOrLineShape | null | undefined {
  if (name !== "randomWeighted" && name !== "linearRegression" && name !== "predict")
    return undefined;
  const named = call.arguments.flatMap((argument) =>
    argument.kind === "namedArgument" ? [argument] : [],
  );
  const { count, names }: { readonly count: number; readonly names: readonly string[] } =
    name === "randomWeighted"
      ? RANDOM_CONTRACTS.randomWeighted.shape
      : {
          count: LIST_FUNCTION_CONTRACTS[name].parameters.length,
          names: LIST_FUNCTION_CONTRACTS[name].named,
        };
  if (call.arguments.length - named.length !== count) return null;
  const selectors: Partial<Record<"weight" | "x" | "y", Expression>> = {};
  for (const argument of named) {
    const key = argument.name.name;
    if (key !== "weight" && key !== "x" && key !== "y") return null;
    if (!names.includes(key)) return null;
    selectors[key] = argument.value;
  }
  return selectors.x !== undefined && selectors.y === undefined ? null : { name, selectors };
}

/** The properties a call of `linearRegression` names, by its `y:` and `x:`. */
export function lineSelectors(call: CallExpression): readonly Expression[] {
  if (call.callee.kind !== "identifier") return [];
  const { x, y } = weightedOrLineCall(call.callee.name, call)?.selectors ?? {};
  return [y, x].filter((selector) => selector !== undefined);
}

/** An ask's `prefill:`, a basic ask's or a choice's own, or `askBooleans`' named argument. */
export function askPrefill(ask: InteractionExpression): Expression | null {
  return (
    ask.prefill ??
    ask.formArguments.find((argument) => argument.name.name === "prefill")?.value ??
    null
  );
}

/**
 * An ask's computed prefill (#3102): on an ask of `PREFILL_RULES`, a prefill that is no scalar literal as written, the
 * operand table's position; or `null`. Text with an interpolation is a scalar literal on `askText` where its literal parts
 * are not blank, which the screen takes with no answer query, as before #3102. It runs on the source and on the identity
 * view, whose literal argument of an identity call holds no position, so no rule judges it there (today plans it).
 */
export function computedPrefill(ask: InteractionExpression): Expression | null {
  const written = askPrefill(ask);
  return written === null || !Object.hasOwn(PREFILL_RULES, ask.interactionKind)
    ? null
    : computedOf(ask.interactionKind, written);
}

/** `importText`'s `prefill:` (V30 §31). */
export function importPrefill(node: ImportTextExpression): Expression | null {
  for (const argument of node.arguments)
    if (argument.kind === "namedArgument" && argument.name.name === "prefill")
      return argument.value;
  return null;
}

/** `importText`'s computed prefill, as `askText`'s (`computedPrefill`). */
export function computedImportPrefill(node: ImportTextExpression): Expression | null {
  const written = importPrefill(node);
  return written === null ? null : computedOf("text", written);
}

function computedOf(
  kind: InteractionExpression["interactionKind"],
  written: Expression,
): Expression | null {
  const prefill = unwrapped(written);
  if (!SCALAR_PREFILLS.has(prefill.kind)) return written;
  if (prefill.kind !== "stringLiteral" || prefill.parts.every((part) => part.kind === "stringText"))
    return null;
  return kind === "text" && visibleLiteralText(prefill) ? null : written;
}

const SCALAR_PREFILLS: ReadonlySet<Expression["kind"]> = new Set([
  "stringLiteral",
  "numberLiteral",
  "booleanLiteral",
  "nullLiteral",
]);

/** Whether a text literal's own parts, its interpolations aside, hold a visible character (V30 §20's blank prefill). */
function visibleLiteralText(literal: StringLiteral): boolean {
  return !isBlankTextAnswer(
    literal.parts.map((part) => (part.kind === "stringText" ? part.value : "")).join(""),
  );
}

/**
 * A literal `null` or blank text prefill of an ask of `PREFILL_RULES` or of `importText`, as written and as the literal
 * in its parentheses, with its call's name and which it is, else `null`: V30 §20 plans it with a warning and opens the
 * field empty (owner, 2026-11-29, #4794).
 */
export function emptyLiteralPrefill(
  node: InteractionExpression | ImportTextExpression,
): EmptyPrefill | null {
  const asks = node.kind === "interactionExpression";
  const written = !asks
    ? importPrefill(node)
    : Object.hasOwn(PREFILL_RULES, node.interactionKind)
      ? askPrefill(node)
      : null;
  const empty = written === null ? null : emptyLiteral(written);
  return empty === null
    ? null
    : { ...empty, name: asks ? ASK_NAMES[node.interactionKind] : "importText", option: "prefill" };
}

/** A start written as a literal `null` or blank text: as written, and as the literal in its parentheses. */
interface EmptyLiteral {
  readonly written: Expression;
  readonly literal: Expression;
  readonly empty: "null" | "blank text";
}

/** An empty literal start with the call or field it starts and the option that gives it. */
interface EmptyPrefill extends EmptyLiteral {
  readonly name: string;
  readonly option: "prefill" | "value";
}

function emptyLiteral(written: Expression): EmptyLiteral | null {
  const literal = unwrapped(written);
  const empty =
    literal.kind === "nullLiteral"
      ? "null"
      : literal.kind === "stringLiteral" &&
          literal.parts.every((part) => part.kind === "stringText") &&
          !visibleLiteralText(literal)
        ? "blank text"
        : null;
  return empty === null ? null : { written, literal, empty };
}

/**
 * Each literal `null` or blank text start of an ask or an import: its prefill (`emptyLiteralPrefill`), or the `value:`
 * of each typed field of a form's `fields:` written in place, whose kind its `type:` gives (V30 §20).
 */
export function emptyLiteralPrefills(
  node: InteractionExpression | ImportTextExpression,
): readonly EmptyPrefill[] {
  if (node.kind !== "interactionExpression" || node.interactionKind !== "form") {
    const prefill = emptyLiteralPrefill(node);
    return prefill === null ? [] : [prefill];
  }
  return formStarts(node).flatMap(({ field, value, position }) => {
    const empty = opensEmpty(position) ? emptyLiteral(value) : null;
    return empty === null ? [] : [{ ...empty, name: formFieldName(field), option: "value" }];
  });
}

/** The name of the form field each start of `ask` starts, as messages give it. */
export const startedFields = (ask: InteractionExpression): ReadonlyMap<Expression, string> =>
  new Map(formStarts(ask).map(({ field, value }) => [value, formFieldName(field)]));

const formFieldName = (field: string): string => `askForm field '${field}'`;

/** Whether `node` is a form that submits by itself at its time limit, which needs a value in every field (V30 §20). */
export function submitsByItself(node: Statement | Expression): boolean {
  if (node.kind !== "interactionExpression" || node.interactionKind !== "form") return false;
  const settled = node.formArguments.find((argument) => argument.name.name === "onTimeout")?.value;
  return settled !== undefined && staticText(settled) === "submit";
}

/** The start of each field of a form written in place whose descriptor writes its `type:`, by the start's position. */
function formStarts(ask: InteractionExpression) {
  const fields = ask.formArguments.find((argument) => argument.name.name === "fields");
  return fields === undefined || ask.interactionKind !== "form"
    ? []
    : writtenFields(fields.value).flatMap((field) => {
        const descriptor = unwrapped(field.value);
        const start = descriptor.kind === "objectLiteral" ? descriptorStart(descriptor) : null;
        return start === null ? [] : [{ field: field.name.name, ...start }];
      });
}

const descriptorPart = (descriptor: ObjectLiteral, name: string): Expression | undefined =>
  descriptor.properties.find((candidate) => candidate.name.name === name)?.value;

/** The kind a descriptor's `type:` writes. */
function writtenKind(descriptor: ObjectLiteral): string | undefined {
  const type = descriptorPart(descriptor, "type");
  return type === undefined ? undefined : staticText(type);
}

/** A descriptor's start, by the position its written kind gives; `null` without either, or at a cycle's. */
function descriptorStart(descriptor: ObjectLiteral, kind = writtenKind(descriptor)) {
  const value = descriptorPart(descriptor, "value");
  return value === undefined || !isFormFieldKind(kind) || kind === "cycle"
    ? null
    : { value, position: `askForm.${kind}Value` as const };
}

const opensEmpty = (position: keyof typeof OPERAND_POSITIONS.interactionExpression): boolean =>
  operandRules("interactionExpression")?.[position]?.opensEmpty === true;

/**
 * A field descriptor's operands by their positions: its texts, its start by its written `type:` of a typed field or a
 * toggle but a literal that opens the field empty, which warns (`emptyLiteralPrefills`), its `optional:`, a toggle's
 * options' parts; the form checks the rest when it opens (`materializeForm`).
 */
function formFieldOperands(value: Expression) {
  const descriptor = unwrapped(value);
  if (descriptor.kind !== "objectLiteral") return [];
  const written = writtenKind(descriptor);
  const start = descriptorStart(descriptor, written);
  const judged =
    start !== null && !(opensEmpty(start.position) && emptyLiteral(start.value) !== null);
  return descriptor.properties.flatMap((property) => [
    ...(property.name.name === "text" || property.name.name === "description"
      ? [pair(`askForm.${property.name.name}`, property.value)]
      : property.name.name === "optional"
        ? [["askForm.optional", property.value] as const]
        : property.value === start?.value && judged
          ? [pair(start.position, property.value)]
          : property.name.name === "options" && written === "boolean"
            ? optionParts(property.value)
            : []),
  ]);
}

const TOGGLE_OPTION_POSITIONS = {
  text: "askForm.optionText",
  value: "askForm.optionValue",
  background: "askForm.optionBackground",
} as const;

/** The parts of a toggle's written options. */
function optionParts(options: Expression) {
  const list = unwrapped(options);
  return list.kind !== "listLiteral"
    ? []
    : list.elements.flatMap((element) => {
        const option = unwrapped(element);
        return option.kind !== "objectLiteral"
          ? []
          : option.properties.flatMap(({ name: { name }, value }) =>
              name === "text" || name === "value" || name === "background"
                ? [pair(TOGGLE_OPTION_POSITIONS[name], value)]
                : [],
            );
      });
}
