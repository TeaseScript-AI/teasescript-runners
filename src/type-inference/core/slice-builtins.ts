import { FIXED_PARAMETERS, SCRIPT_PARAMETERS } from "../../argument-rules.js";
import { LOCK_OPENERS } from "../../builtin-call-checks.js";
import { CONVERSIONS, FILE_TEXT_FUNCTIONS } from "../../conversions.js";
import { LIST_FUNCTION_CONTRACTS, listValueKind } from "../../list-function-rules.js";
import {
  NUMERIC_CONTRACTS,
  type NumberDomain,
  type NumberSignature,
} from "../../numeric-functions.js";
import { RANDOM_CONTRACTS } from "../../random-functions.js";
import { CLOCK_CONTRACTS } from "../../temporal-builtins.js";
import { VALUE_KIND_NAMES, VALUE_KINDS } from "../../values/value-kinds.js";
import type { ItemTag } from "./items.js";
import type { OperandCheck, OperandRule } from "./slice-syntax/operand-rules.js";

/*
 * The built-in calls the candidate slice takes beside the conversions (#3702, #3703): each one's shape, which
 * `sliceCall` admits, and the operand rows of its arguments, which `CALL_OPERANDS` holds, read from the contracts that
 * today's checker and the runtime read. Data only: every condition on a call stays in `slice-syntax/operand-rules.ts`,
 * whose functions `tools/slice-conditions.mjs` scans.
 */

/** The kinds that show as text. */
export const SHOWS: readonly ItemTag[] = VALUE_KIND_NAMES.filter(
  (kind) => VALUE_KINDS[kind].shown !== null,
);

/**
 * A built-in's shape on the slice: its positional parameters, by name, the named arguments it may take, and those it
 * must take.
 */
export interface BuiltinShape {
  readonly parameters: readonly string[];
  readonly named: readonly string[];
  readonly required: readonly string[];
}

/** The functions of numbers or angles the slice takes (V30 §4, §13), by their contracts. */
export const NUMBER_FUNCTIONS: Readonly<
  Record<string, NumberSignature & { readonly domains: readonly NumberDomain[] }>
> = {
  round: NUMERIC_CONTRACTS.round,
  floor: NUMERIC_CONTRACTS.floor,
  ceil: NUMERIC_CONTRACTS.ceil,
  sqrt: NUMERIC_CONTRACTS.sqrt,
  pow: NUMERIC_CONTRACTS.pow,
  ln: NUMERIC_CONTRACTS.ln,
  sin: NUMERIC_CONTRACTS.sin,
  cos: NUMERIC_CONTRACTS.cos,
  sign: NUMERIC_CONTRACTS.sign,
  exp: NUMERIC_CONTRACTS.exp,
  log10: NUMERIC_CONTRACTS.log10,
  tan: NUMERIC_CONTRACTS.tan,
  asin: NUMERIC_CONTRACTS.asin,
  acos: NUMERIC_CONTRACTS.acos,
  atan: NUMERIC_CONTRACTS.atan,
  atan2: NUMERIC_CONTRACTS.atan2,
  toDeg: NUMERIC_CONTRACTS.toDeg,
  toRad: NUMERIC_CONTRACTS.toRad,
  random: RANDOM_CONTRACTS.random,
  chance: RANDOM_CONTRACTS.chance,
  randomNormal: RANDOM_CONTRACTS.randomNormal,
  randomBeta: RANDOM_CONTRACTS.randomBeta,
  randomPert: RANDOM_CONTRACTS.randomPert,
};

/**
 * The functions of numbers whose result's kind their arguments decide (V30 §13: whole numbers give a whole number):
 * `callItems` (`operator-table.ts`) gives their results, and `kindedCall` judges their shape (#3264).
 */
export const KINDED_NUMBER_FUNCTIONS: Readonly<
  Record<string, NumberSignature & { readonly domains: readonly NumberDomain[] }>
> = { abs: NUMERIC_CONTRACTS.abs, mod: NUMERIC_CONTRACTS.mod, clamp: NUMERIC_CONTRACTS.clamp };

/**
 * The built-ins the slice takes, each with its shape: the functions of numbers, kinded ones included, `randomInteger` of
 * a range (V30 §4), the clock reads (V30 §35), and three of texts, `fromBase64` with its `default:` (V30 §13). `min` and
 * `max` take one list or two or more values (`LIST_FUNCTION_CONTRACTS`), so `kindedCall` judges their shape alone.
 */
export const SLICE_BUILTINS: ReadonlyMap<string, BuiltinShape> = new Map<string, BuiltinShape>([
  ...Object.entries({ ...NUMBER_FUNCTIONS, ...KINDED_NUMBER_FUNCTIONS }).map(
    ([name, signature]) =>
      [
        name,
        { parameters: signature.parameters, named: signature.named ?? [], required: [] },
      ] as const,
  ),
  [
    "randomInteger",
    { parameters: RANDOM_CONTRACTS.randomInteger.parameters, named: [], required: [] },
  ],
  ...Object.keys(CLOCK_CONTRACTS).map(
    (name) => [name, { parameters: [], named: [], required: [] }] as const,
  ),
  ["toString", { parameters: [CONVERSIONS.toString.parameter], named: ["default"], required: [] }],
  // (a script reference, V30 §29: a value wherever it stands; the call checks its path is text, a transfer that it names
  // a file)
  ["script", { parameters: SCRIPT_PARAMETERS, named: [], required: [] }],
  ["toBase64", { parameters: [CONVERSIONS.toBase64.parameter], named: [], required: [] }],
  [
    "fromBase64",
    { parameters: [CONVERSIONS.fromBase64.parameter], named: ["default"], required: ["default"] },
  ],
]);

const TEXT: readonly ItemTag[] = ["string"];
const BUILTIN_CALLS: string = "src/runtime/values/builtin-calls.ts";
const FILE_STORE: OperandCheck = {
  file: "src/runtime/actions/file-store.ts",
  function: "startFileStore",
};
const LOCK: OperandCheck = { file: "src/runtime/actions/lock.ts", function: "startLock" };
const rule: (takes: readonly ItemTag[], check: OperandCheck) => OperandRule = (takes, check) => ({
  takes,
  today: ["TSV043"],
  check,
});

const OTHER_ROWS: Readonly<Record<string, Readonly<Record<string, OperandRule>>>> = {
  hashText: { text: rule(TEXT, { file: BUILTIN_CALLS, function: "hashedText" }) },
  hashFile: { file: rule(TEXT, FILE_STORE) },
  fileToBase64: { file: rule(TEXT, FILE_STORE) },
  escapeMarkup: { text: rule(TEXT, { file: BUILTIN_CALLS, function: "escapedMarkup" }) },
  ...Object.fromEntries(
    (["encryptText", "encryptFile"] as const).map((name) => [
      name,
      {
        [name === "encryptText" ? "text" : "file"]: rule(TEXT, LOCK),
        password: rule(["string", "boolean"], LOCK),
        // (a list's keys, each checked as the lock starts: `writtenKeys`)
        publicKey: rule(["string", "boolean", "list"], LOCK),
        timeLock: rule(["absoluteDateTime", "boolean"], LOCK),
      },
    ]),
  ),
};

const OTHER_SHAPES: ReadonlyMap<string, BuiltinShape> = new Map<string, BuiltinShape>([
  ...(["fileToBase64", "hashText", "hashFile"] as const).map(
    (name) =>
      [
        name,
        { parameters: [FILE_TEXT_FUNCTIONS.get(name)!.parameter], named: [], required: [] },
      ] as const,
  ),
  ["escapeMarkup", { parameters: FIXED_PARAMETERS.get("escapeMarkup")!, named: [], required: [] }],
  ["encryptText", { parameters: ["text"], named: LOCK_OPENERS, required: [] }],
  ["encryptFile", { parameters: ["file"], named: LOCK_OPENERS, required: [] }],
]);

/**
 * The other built-ins the slice takes (#5697), each in its shape with its arguments' rows, and each giving the text its
 * contract fixes (`builtinResult`). A built-in whose result the analysis does not give, such as a list statistic's, is
 * not here: the screen refuses its call (#5779).
 */
export const OTHER_BUILTINS: ReadonlyMap<
  string,
  { readonly shape: BuiltinShape; readonly rules: Readonly<Record<string, OperandRule>> }
> = new Map(
  [...OTHER_SHAPES].map(([name, shape]) => [name, { shape, rules: OTHER_ROWS[name]! }] as const),
);

const NUMBERS_CHECK: OperandCheck = {
  file: "src/runtime/values/pure-operations.ts",
  function: "callNumbers",
};
const CONVERSION_CHECK: OperandCheck = {
  file: "src/runtime/values/pure-operations.ts",
  function: "conversionResult",
};
const DEFAULT_CHECK: OperandCheck = {
  file: "src/runtime/expression-rules/support.ts",
  function: "acceptedDefault",
};
const MIN_MAX_CHECK: OperandCheck = {
  file: "src/runtime/values/list-statistics.ts",
  function: "minMaxValue",
};

/** The kinds of values `min` and `max` compare (V30 §13, `LIST_FUNCTION_CONTRACTS`). */
const COMPARED_KINDS: readonly ItemTag[] = VALUE_KIND_NAMES.filter((kind) => {
  const family = listValueKind(kind);
  return family !== undefined && LIST_FUNCTION_CONTRACTS.min.values.includes(family);
});

/**
 * The values of the kinded calls the route plans past (`runCheckedPosition`, #5691): each of two or more values of `min`
 * or `max`, which `minMaxValue` refuses as it runs where it is no kind they compare or another kind than the others
 * (TSR059), and those of `abs`, `mod` and `clamp`, which `callNumbers` refuses where one is no number.
 */
export const RUN_CHECKED_VALUES: ReadonlySet<string> = new Set([
  "min.value",
  "max.value",
  "abs.value",
  "mod.value",
  "mod.divisor",
  "clamp.value",
  "clamp.min",
  "clamp.max",
]);

/**
 * The built-ins' argument rows by the default rule (`operandAdmitted`): a known value of a kind it takes, an unknown only
 * of external origin (any at `kindedCall`'s positions but `abs`'s, `min`'s and `max`'s), by its place's written or decided
 * kinds. `round`'s `decimals:` and `randomInteger`'s bounds are whole-number uses (V30 §12, §6). `toString`'s
 * `default:` takes text, the result's kind: the route refuses another, `null` included, which V30 §13 allows.
 */
export const BUILTIN_OPERANDS: Readonly<Record<string, OperandRule>> = Object.fromEntries([
  ...Object.entries({ ...NUMBER_FUNCTIONS, ...KINDED_NUMBER_FUNCTIONS }).flatMap(
    ([name, signature]) =>
      [...signature.parameters, ...(signature.named ?? [])].map(
        (parameter): readonly [string, OperandRule] => [
          `${name}.${parameter}`,
          Object.hasOwn(KINDED_NUMBER_FUNCTIONS, name)
            ? // (a kinded call checks each argument's kind as it runs, so any unknown passes to that check, #3264; at
              // abs's one value only as the default rule admits it, else planned past, `RUN_CHECKED_VALUES`)
              {
                takes: ["integer", "number"],
                ...(name === "abs" ? {} : { unknowns: "any" as const }),
                today: ["TSV043"],
                check: NUMBERS_CHECK,
              }
            : {
                takes: signature.takes === "angles" ? ["angle"] : ["integer", "number"],
                today: ["TSV043"],
                check: NUMBERS_CHECK,
                // (no domain of the contract reads the parameter: no condition on its value, a drawn sample's limit aside)
                ...(signature.takes === "numbers" &&
                signature.parameters.includes(parameter) &&
                !signature.domains.some((domain) => domain.reads.includes(parameter))
                  ? { checked: "number" as const }
                  : {}),
              },
        ],
      ),
  ),
  [
    "toString.default",
    { takes: ["string"], today: ["TSV043"], check: DEFAULT_CHECK, writtenNull: true },
  ],
  [
    "script.path",
    {
      takes: ["string"],
      today: ["TSV043"],
      check: { file: "src/runtime/values/builtin-calls.ts", function: "scriptReference" },
    },
  ],
  ["toBase64.text", { takes: ["string"], today: ["TSV043"], check: CONVERSION_CHECK }],
  [
    "randomInteger.range",
    {
      takes: ["range"],
      today: ["TSV043"],
      check: { file: "src/runtime/expression-rules/draws.ts", function: "randomFunction" },
    },
  ],
  // (any value: one that is not Base64 text gives the call's `default:`, with no warning, V30 §13 "Type conversion")
  [
    "fromBase64.text",
    { takes: VALUE_KIND_NAMES, unknowns: "any", today: [], check: CONVERSION_CHECK },
  ],
  // (text or `null`, V30 §13 "JSON and Base64")
  ["fromBase64.default", { takes: ["string", "null"], today: [], check: DEFAULT_CHECK }],
  // (each of two or more values; one list's position has no row: the core reads its elements, `callItems`)
  ...["min", "max"].map((name): readonly [string, OperandRule] => [
    `${name}.value`,
    { takes: COMPARED_KINDS, today: ["TSV043"], check: MIN_MAX_CHECK },
  ]),
  // (a statistic's list has no row either; `percentile`'s percentage, which `numbersOf` checks as it runs, as a kinded
  // call's argument, V30 §16)
  [
    "percentile.percentage",
    {
      takes: ["integer", "number"],
      unknowns: "any",
      today: ["TSV043"],
      check: { file: "src/runtime/values/list-statistics.ts", function: "numbersOf" },
    },
  ],
  // (the name of a property of the list's objects, V30 §4)
  [
    "randomWeighted.weight",
    {
      takes: ["string"],
      today: ["TSV043"],
      check: { file: "src/runtime/values/list-statistics.ts", function: "propertyValue" },
    },
  ],
  ...[...OTHER_BUILTINS].flatMap(([name, { rules }]) =>
    Object.entries(rules).map(([position, row]) => [`${name}.${position}`, row] as const),
  ),
]);
