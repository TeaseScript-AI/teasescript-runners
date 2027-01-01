import assert from "node:assert/strict";
import test from "node:test";

import {
  OPERAND_POSITIONS,
  operandRules,
  runCheckedPosition,
} from "../../../src/type-inference/core/slice-syntax/operand-rules.js";
import { RUN_CHECKED_VALUES } from "../../../src/type-inference/core/slice-builtins.js";
import { calendarDuration, wholeDuration } from "../../../src/duration.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { restoreGeneratedSession } from "../../../src/runtime/chain/session.js";
import { type SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { emittedBuild, firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { candidate, insideSlice } from "../../helpers/type-core/type-core-candidate-setup.js";

// Decision 81499 on #5869: each position the route plans past with TSV078 (`runCheckedPosition`) has a witness here,
// one without fails the inventory. An unsettled value there lifts, warns at the operand and plays V30's domain at the
// use: valid values, each domain fault, the wrong kinds; unless the operand's own answer names a kind outside it.

/** The value the analysis cannot settle, written where a witness's operand stands. */
const UNSETTLED = "[hostValue][0]";

/** The positions that do not admit `UNSETTLED` and so keep the warning of a value the compiler cannot check yet. */
const HELD_OPEN: ReadonlySet<string> = new Set([
  "callExpression askImage.mime",
  "callExpression askImage.types",
  "callExpression takePhoto.tags",
  "interactionExpression askBooleans.cancel",
  "interactionExpression askBooleans.prefill",
  "interactionExpression askBooleans.texts",
  "interactionExpression askForm.cancel",
  "interactionExpression askForm.integerValue",
  "interactionExpression askForm.submit",
  "interactionExpression askInteger.prefill",
  "tagQueryExpression list",
]);
const kindAt = (name: string) => (HELD_OPEN.has(name) ? "checker lacks a rule" : "creator can act");

interface Witness {
  /** V30's domain at the position, from its text. */
  readonly domain: string;
  /** A script with `UNSETTLED` at the position. */
  readonly source: string;
  /** A value of the domain, written in a script, which the analysis knows. */
  readonly valid: string;
  /** A value outside the domain, written in a script, which the analysis knows; `null` where not given. */
  readonly outside?: string;
  /**
   * The warning at `UNSETTLED`, of the kind `kindAt` gives: TSV078 where not given,
   * or the core's own warning there standing in for it.
   */
  readonly warning?: "TSV042" | "TSV043";
  /** The gate the warning records. */
  readonly gate: string;
  /** Where a run's fault stands: the text it starts at. */
  readonly faultAt: string;
  /** A use that waits: how long, after which a valid run goes on (it says nothing before). */
  readonly waitsMs?: number;
  /** A use that opens an input: a valid run waits there for the player, the question said. */
  readonly opens?: true;
  /** The written type whose values fit the domain, where `valid`'s kind does not name it. */
  readonly written?: string;
  /** Per host value, the run's fault code, or what it says when it runs on. */
  readonly runs: readonly (readonly [SerializableRuntimeValue, string | readonly string[]])[];
  /** What a run says before its fault, where the row states it. */
  readonly saysBeforeFault?: readonly string[];
  /** The position takes no operand in parentheses (`showButton`'s label), so no variant wraps one there. */
  readonly unparenthesized?: true;
  /**
   * A warning the script gives whatever the operand's type, which the witness does not judge (a `call`'s TSV073, whose
   * span may cover the operand).
   */
  readonly elsewhere?: string;
}

const ARGUMENT = "an argument that its built-in checks";
const INSTRUCTION = "an operand its instruction does not take";
/**
 * The wrong kinds every number function's argument plays, as its check refuses every kind but a number (or an angle)
 * alike: a text of a number, and `null`.
 */
const TEXT_AND_NULL = [
  ["1", "TSV043"],
  [null, "TSV043"],
] as const;

/** A number function's argument (V30 §13 "Numeric functions"; V30 §4 "Randomness", "Random distributions"). */
function numeric(call: string, domain: string, runs: Witness["runs"], valid = "9"): Witness {
  return {
    domain,
    source: `say "\${${call.replace("_", UNSETTLED)}}"\nexit\n`,
    valid,
    gate: ARGUMENT,
    faultAt: call.slice(0, call.indexOf("(") + 1),
    runs: [...runs, ...TEXT_AND_NULL],
  };
}

const ANGLE = (degrees: number): SerializableRuntimeValue => ({ kind: "angle", degrees });

/** An argument of a call whose result's kind its arguments decide: its row took any unknown before the lift. */
function kinded(call: string, runs: Witness["runs"]): Witness {
  return { ...numeric(call, "a number", runs), outside: "true" };
}

/** A media position's runs (V30 §22): a non-negative exact duration plays, any other value stops the run. */
const POSITIONS: Witness["runs"] = [
  [wholeDuration(2), []],
  [wholeDuration(-1), "TSR050"],
  [2, "TSR050"],
  [calendarDuration({ months: 0, days: 1, milliseconds: 0 }), "TSR065"],
  [null, "TSR050"],
];

/** A button's runs (V30 §20): text, or an object whose `text:` is text, opens the form; any other stops the run. */
const BUTTON_RUNS: Witness["runs"] = [
  ["Go", ["Q?"]],
  [{ kind: "object", properties: [{ name: "text", value: "Go" }] }, ["Q?"]],
  [12, "TSR052"],
  [{ kind: "object", properties: [{ name: "text", value: 12 }] }, "TSR052"],
  [null, "TSR052"],
];

/** A value of `min` or `max` beside a whole number: numbers it compares, any other kind stopping the run. */
function minMax(name: string, runs: Witness["runs"]): Witness {
  return {
    domain: "a value of the kind of the others: here a number",
    source: `say "\${${name}(${UNSETTLED}, 3)}"\nexit\n`,
    valid: "9",
    outside: "true",
    gate: ARGUMENT,
    faultAt: `${name}(`,
    runs: [...runs, ["1", "TSR059"], [null, "TSR059"], [ANGLE(30), "TSR059"]],
  };
}

/** Every lifted position, by `kind position`. */
const WITNESSES: Readonly<Record<string, Witness>> = {
  "callExpression round.value": numeric("round(_)", "a number", [
    [2.5, ["3"]],
    [-2.5, ["-3"]],
    [{ kind: "list", items: [1] }, "TSV043"],
    [true, "TSV043"],
  ]),
  "callExpression floor.value": numeric("floor(_)", "a number", [[2.5, ["2"]]]),
  "callExpression ceil.value": numeric("ceil(_)", "a number", [[2.5, ["3"]]]),
  "callExpression sqrt.value": numeric(
    "sqrt(_)",
    "a number; a negative one has no result, TSR036",
    [
      [49, ["7"]],
      [-1, "TSR036"],
    ],
  ),
  "callExpression pow.base": numeric(
    "pow(_, -1)",
    "a number; 0 to a negative exponent has no result, TSR036",
    [
      [2, ["0.5"]],
      [-8, ["-0.125"]],
      [0, "TSR036"],
    ],
  ),
  // (V30 §12: a written `number` read there is a compile error, held, also where it holds a whole number)
  "callExpression pow.exponent": {
    ...numeric("pow(-8, _)", "a number; a negative base needs a whole exponent, TSR036", [
      [2, ["64"]],
      [0.5, "TSR036"],
    ]),
    written: "integer",
  },
  "callExpression ln.value": numeric(
    "ln(_)",
    "a number above 0; otherwise no finite result, TSR036",
    [
      [1, ["0"]],
      [0, "TSR036"],
      [-1, "TSR036"],
    ],
  ),
  "callExpression sin.angle": numeric(
    "sin(_)",
    "an angle",
    [
      [ANGLE(30), ["0.5"]],
      [30, "TSV043"],
    ],
    "30 deg",
  ),
  "callExpression cos.angle": numeric(
    "cos(_)",
    "an angle",
    [
      [ANGLE(60), ["0.5"]],
      [60, "TSV043"],
    ],
    "60 deg",
  ),
  "callExpression chance.percent": numeric(
    "chance(_)",
    "a percentage from 0 through 100; otherwise TSR039",
    [
      [100, ["true"]],
      [0, ["false"]],
      [101, "TSR039"],
      [-1, "TSR039"],
    ],
  ),
  "callExpression randomNormal.mean": numeric("randomNormal(_, 0)", "a number", [[5, ["5"]]]),
  "callExpression randomNormal.spread": numeric(
    "randomNormal(4, _)",
    "a number of at least 0; otherwise TSR039",
    [
      [0, ["4"]],
      [-1, "TSR039"],
    ],
  ),
  "callExpression sign.value": numeric("sign(_)", "a number", [[-2.5, ["-1"]]]),
  "callExpression exp.value": numeric(
    "exp(_)",
    "a number; one too large has no finite result, TSR036",
    [
      [0, ["1"]],
      [1000, "TSR036"],
    ],
  ),
  "callExpression log10.value": numeric(
    "log10(_)",
    "a number above 0; otherwise no finite result, TSR036",
    [
      [1000, ["3"]],
      [0, "TSR036"],
    ],
  ),
  "callExpression tan.angle": numeric(
    "tan(_)",
    "an angle; an odd multiple of 90° has no finite result, TSR036",
    [
      [ANGLE(45), ["1"]],
      [ANGLE(90), "TSR036"],
      [45, "TSV043"],
    ],
    "45 deg",
  ),
  "callExpression asin.value": numeric(
    "asin(_)",
    "a number from -1 through 1; otherwise no result, TSR036",
    [
      [0.5, ["30°"]],
      [2, "TSR036"],
    ],
    "0.5",
  ),
  "callExpression acos.value": numeric(
    "acos(_)",
    "a number from -1 through 1; otherwise no result, TSR036",
    [
      [0.5, ["60°"]],
      [2, "TSR036"],
    ],
    "0.5",
  ),
  "callExpression atan.value": numeric("atan(_)", "a number", [[1, ["45°"]]]),
  "callExpression atan2.y": numeric("atan2(_, -1)", "a number", [[1, ["135°"]]]),
  "callExpression atan2.x": numeric("atan2(1, _)", "a number", [[-1, ["135°"]]]),
  "callExpression toDeg.angle": numeric(
    "toDeg(_)",
    "an angle",
    [
      [ANGLE(180), ["180"]],
      [180, "TSV043"],
    ],
    "180 deg",
  ),
  "callExpression toRad.angle": numeric(
    "toRad(_)",
    "an angle",
    [
      [ANGLE(180), ["3.141592653589793"]],
      [180, "TSV043"],
    ],
    "180 deg",
  ),
  "callExpression randomBeta.alpha": numeric(
    "randomBeta(_, 5)",
    "a number above 0; otherwise TSR039",
    [[0, "TSR039"]],
  ),
  "callExpression randomBeta.beta": numeric(
    "randomBeta(2, _)",
    "a number above 0; otherwise TSR039",
    [[0, "TSR039"]],
  ),
  "callExpression randomPert.min": numeric(
    "randomPert(_, 5, 5)",
    "a number of at most mostLikely and max; otherwise TSR039",
    [
      [5, ["5"]],
      [6, "TSR039"],
    ],
    "5",
  ),
  "callExpression randomPert.mostLikely": numeric(
    "randomPert(5, _, 5)",
    "a number from min through max; otherwise TSR039",
    [
      [5, ["5"]],
      [6, "TSR039"],
    ],
    "5",
  ),
  "callExpression randomPert.max": numeric(
    "randomPert(5, 5, _)",
    "a number of at least min and mostLikely; otherwise TSR039",
    [
      [5, ["5"]],
      [4, "TSR039"],
    ],
  ),
  // (#5691, decision 106085 point 5: a built-in's argument its own check refuses as the call runs)
  // (V30 §13 "Numeric functions": the number of decimals, a whole number of at least 0; its whole-number use warns)
  "callExpression round.decimals": {
    ...numeric(
      "round(2.345, decimals: _)",
      "a whole number of at least 0; otherwise TSR039",
      [
        [2, ["2.35"]],
        [1.5, "TSR039"],
        [-1, "TSR039"],
      ],
      "2",
    ),
    warning: "TSV043",
    written: "integer",
  },
  "callExpression mod.value": kinded("mod(_, 3)", [[7, ["1"]]]),
  "callExpression mod.divisor": kinded("mod(7, _)", [[3, ["1"]]]),
  "callExpression clamp.value": kinded("clamp(_, 0, 5)", [[9, ["5"]]]),
  "callExpression clamp.min": kinded("clamp(1, _, 9)", [[2, ["2"]]]),
  "callExpression clamp.max": kinded("clamp(9, 0, _)", [[5, ["5"]]]),
  // (V30 §6: a range; one of no whole number has none to draw)
  "callExpression randomInteger.range": {
    domain: "a range",
    source: `say "\${randomInteger(${UNSETTLED})}"\nexit\n`,
    valid: "(2..=2)",
    outside: "2",
    gate: ARGUMENT,
    faultAt: "randomInteger(",
    written: "range",
    runs: [
      [{ kind: "range", start: 2, end: 2, inclusive: true }, ["2"]],
      [{ kind: "range", start: 2, end: 2, inclusive: false }, "TSR041"],
      [2, "TSR040"],
      [null, "TSR040"],
    ],
  },
  // (the message shows the stars that unescaped text would lose as markup)
  "callExpression escapeMarkup.text": textArgument("escapeMarkup", "*a*", "*a*"),
  "callExpression toBase64.text": textArgument("toBase64", "Ann", "QW5u"),
  "callExpression hashText.text": textArgument(
    "hashText",
    "corner",
    "45d227c4b297a0ba4ce42738ad3d448e19628a5ecfd509ea861b24a23009d08e",
  ),
  // (V30 §29: `script(...)` takes the file's path as text; the reference it gives is a value, shown here)
  "callExpression script.path": {
    domain: "a text, the path of a file",
    source: `let s = script(${UNSETTLED})\nsay "\${s}"\nexit\n`,
    valid: '"main.tease"',
    outside: "3",
    gate: ARGUMENT,
    faultAt: "script(",
    runs: [
      ["main.tease", ['script("main.tease")']],
      [3, "TSR058"],
      [null, "TSR058"],
    ],
  },
  // (V30 §4 "Weighted choice": the name of the property that holds each element's weight)
  "callExpression randomWeighted.weight": {
    domain: "a text, a property of each element",
    source: `say randomWeighted([{ w: 1 }], weight: ${UNSETTLED}).w\nexit\n`,
    valid: '"w"',
    outside: "3",
    gate: ARGUMENT,
    faultAt: "randomWeighted(",
    runs: [
      ["w", ["1"]],
      ["v", "TSV043"],
      [3, "TSV043"],
      [null, "TSV043"],
    ],
  },
  // (V30 §41 "Image tags": a list or set of tags, checked before the photo is taken)
  "callExpression takePhoto.tags": {
    domain: "a list or set of tags",
    source: `let photo = takePhoto(tags: ${UNSETTLED})\nexit\n`,
    valid: '["bedroom"]',
    outside: "[1]",
    gate: ARGUMENT,
    faultAt: UNSETTLED,
    opens: true,
    runs: [
      [{ kind: "list", items: ["bedroom"] }, []],
      [{ kind: "list", items: ["Bed Room"] }, "TSR083"],
      ["bedroom", "TSR083"],
      [null, "TSR083"],
    ],
  },
  // (V30 §20: `types:` a list of file extensions, checked before the request opens)
  "callExpression askImage.types": {
    domain: "a list of file extensions such as `.png`",
    source: `let image = askImage(types: ${UNSETTLED})\nexit\n`,
    valid: '[".png"]',
    outside: "[1]",
    gate: ARGUMENT,
    faultAt: "askImage(",
    opens: true,
    runs: [
      [{ kind: "list", items: [".png"] }, []],
      [{ kind: "list", items: ["png"] }, "TSR052"],
      [".png", "TSR052"],
      [null, "TSR052"],
    ],
  },
  // (V30 §20: `mime:` a list of image types, and each `allow…:` true or false, checked before the request opens)
  "callExpression askImage.mime": {
    domain: "a list of image types such as `image/png`",
    source: `let image = askImage(mime: ${UNSETTLED})\nexit\n`,
    valid: '["image/png"]',
    outside: "[1]",
    gate: ARGUMENT,
    faultAt: "askImage(",
    opens: true,
    runs: [
      [{ kind: "list", items: ["image/png"] }, []],
      [{ kind: "list", items: ["png"] }, "TSR052"],
      ["image/png", "TSR052"],
      [null, "TSR052"],
    ],
  },
  "callExpression askImage.allowCamera": imageSwitch("allowCamera"),
  "callExpression askImage.allowFile": imageSwitch("allowFile"),
  "callExpression askImage.allowSkip": imageSwitch("allowSkip"),
  // (V30 §13 "Encryption": `password:` text, or `true` for the lock dialog; with both other openers `false`, any other
  // value fails as the lock starts)
  "callExpression encryptText.password": {
    domain: "a text, or true for the lock dialog, when both other openers are false",
    source: `let a = encryptText("x", password: ${UNSETTLED}, publicKey: false, timeLock: false)\nexit\n`,
    valid: '"pw"',
    outside: "3",
    gate: ARGUMENT,
    faultAt: "encryptText(",
    opens: true,
    runs: [
      ["pw", []],
      [true, []],
      [false, "TSV043"],
      [3, "TSV043"],
      [null, "TSV043"],
    ],
  },
  // (V30 §27 "Named form": an expression must evaluate to "visible", "mystery" or "hidden"; the blocking timer then
  // waits its duration, and the script goes on; the check compares the value with the three words, so a near text, a
  // number and `null` play)
  "timerStatement display": {
    domain: '"visible", "mystery" or "hidden"',
    source: `timer(duration: 5 ms, display: ${UNSETTLED})\nsay "after"\nexit\n`,
    valid: '"hidden"',
    gate: "an operand its instruction does not take",
    faultAt: UNSETTLED,
    waitsMs: 5,
    runs: [
      ["visible", ["after"]],
      ["mystery", ["after"]],
      ["hidden", ["after"]],
      ["mystery ", "TSR050"],
      [1, "TSR050"],
      [null, "TSR050"],
    ],
  },
  // (V30 §8, §16 "Lists in text": text, numbers, `true` and `false`, `null`, durations, angles, date and time values,
  // script references and regexes, or a non-empty list of them, of which one element is drawn and shown; any other
  // value stops the run there: a set for the kinds `VALUE_KINDS` shows nothing of, a dict, an empty list, and a list
  // of an unshown kind)
  "stringLiteral interpolation": {
    domain: "a value `${…}` shows, or a non-empty list of them",
    source: `say "\${${UNSETTLED}}"\nexit\n`,
    valid: '"x"',
    outside: "set[1]",
    warning: "TSV042",
    gate: "an operand its instruction does not take",
    faultAt: UNSETTLED,
    runs: [
      ["x", ["x"]],
      [2.5, ["2.5"]],
      [true, ["true"]],
      [ANGLE(30), ["30°"]],
      [{ kind: "list", items: ["a"] }, ["a"]],
      [null, ["null"]],
      [{ kind: "set", items: [1] }, "TSV042"],
      [{ kind: "dict", entries: [{ key: "a", value: 1 }] }, "TSV042"],
      [{ kind: "list", items: [] }, "TSV042"],
      [{ kind: "list", items: [{ kind: "set", items: [1] }] }, "TSV042"],
    ],
  },
  // (V30 §13 "Type conversion": `toString` converts a shown scalar, not a list `${…}` draws from; any other value
  // fails, with its `default:` given, else stopping the run there, and without one the warning suggests a `default:`)
  "callExpression toString.value": conversion("toString", [
    ["x", ["x"]],
    [2.7, ["2.7"]],
    [true, ["true"]],
    [ANGLE(30), ["30°"]],
    [{ kind: "set", items: [1] }, "TSR058"],
  ]),
  // (V30 §33: the text a stored file's reference is; text that names none is TSR059, any other value TSV043)
  "callExpression fileToBase64.file": storedFile("fileToBase64"),
  "callExpression hashFile.file": storedFile("hashFile"),
  // (V30 §13 "Type conversion": `toInteger` and `toNumber` convert a number and number text; any other value, `null`
  // included, fails as `toString`'s does)
  "callExpression toInteger.value": conversion(
    "toInteger",
    [
      ["7", ["7"]],
      [2.7, ["2"]],
      ["x", "TSR058"],
      [true, "TSR058"],
    ],
    [null, "TSR058"],
  ),
  "callExpression toNumber.value": conversion(
    "toNumber",
    [
      ["2.5", ["2.5"]],
      [7, ["7"]],
      ["x", "TSR058"],
      [true, "TSR058"],
    ],
    [null, "TSR058"],
  ),
  // (V30 §13 "Type conversion", V30 §35: the other conversions take their own kinds and text that reads as one)
  "callExpression toBoolean.value": textConversion("toBoolean", "true", "", [[true, ["true"]]]),
  "callExpression toDate.value": textConversion("toDate", "2026-01-01", ".toISO()"),
  "callExpression toTime.value": textConversion("toTime", "14:30", ".toISO()"),
  "callExpression toDateTime.value": textConversion("toDateTime", "2026-01-01T14:30", ".toISO()"),
  "callExpression toAbsoluteDateTime.value": textConversion(
    "toAbsoluteDateTime",
    "2026-01-01T14:30:00Z",
    ".toISO()",
  ),
  // (V30 §13 "Type conversion": two or more values of one kind `min` and `max` compare; a value of another kind,
  // `null` included, stops the run, TSR059)
  "callExpression min.value": minMax("min", [[1, ["1"]]]),
  "callExpression max.value": minMax("max", [[5, ["5"]]]),
  "callExpression abs.value": kinded("abs(_)", [[-2.5, ["2.5"]]]),
  // (V30 §35: a number before a unit; V30 §13 "Exponentials, logarithms, and angles": a number before `deg` or `rad`.
  // The check tests for a number, so `null` stands for every other kind)
  "unitExpression amount": unitAmount("s", "this unit expression", [
    [2, ["2 seconds"]],
    [2.5, ["2.5 seconds"]],
    [-1, ["-1 second"]],
  ]),
  "angleExpression amount": unitAmount("deg", "this angle expression", [
    [2, ["2°"]],
    [2.5, ["2.5°"]],
  ]),
  // (V30 §27: a wait or a timer takes a number or a range with a unit after it, or a duration without one; a negative
  // length is an error, and so is a number without a unit)
  "waitStatement amount": length("wait (_) ms", true),
  "timerStatement amount": length("timer (_) ms", true),
  "waitStatement duration": length("wait (_)", false),
  "timerStatement duration": length("timer (_)", false),
  // (a timer that gives its handle checks its length as it starts, and the script goes on without waiting)
  "timerExpression amount": length("let t = timer async (_) ms", true, false),
  "timerExpression display": {
    domain: '"visible", "mystery" or "hidden"',
    source: `let t = timer(duration: 5 ms, async: true, display: ${UNSETTLED})\nsay "after"\nexit\n`,
    valid: '"hidden"',
    gate: INSTRUCTION,
    faultAt: UNSETTLED,
    runs: [
      ["mystery", ["after"]],
      ["mystery ", "TSR050"],
      [null, "TSR050"],
    ],
  },
  "timerExpression duration": length("let t = timer(duration: _, async: true)", false, false),
  // (V30 §20 "Prefilled answers", "Multiple boolean choices", "Forms": a prefill the input accepts opens it with that
  // answer; `null` opens it empty, as blank text does at `askText`, `askNumber`, `askInteger` and an integer field,
  // but is an error at `askBooleans`; any other value is a runtime error before it opens; one wrong kind stands for the
  // others)
  "interactionExpression askText.prefill": prefill('askText "N?", prefill: _', '"Ada"', [
    ["Ada", "open"],
    ["  ", "open"],
    [2, "TSR052"],
    [null, "open"],
  ]),
  // (V30 §31: the import's prefill is askText's; its dialog says nothing)
  "importTextExpression prefill": {
    ...prefill('importText(title: "N?", prefill: _)', '"Ada"', []),
    runs: [
      ["Ada", []],
      ["  ", []],
      [2, "TSR052"],
      [null, []],
    ],
  },
  "interactionExpression askNumber.prefill": prefill('askNumber "N?", prefill: _', "2.5", [
    [2.5, "open"],
    [2, "open"],
    ["2", "TSR052"],
    [null, "open"],
  ]),
  "interactionExpression askInteger.prefill": prefill('askInteger "N?", prefill: _', "2", [
    [2, "open"],
    ["  ", "open"],
    [2.5, "TSR052"],
    ["2", "TSR052"],
    [null, "open"],
  ]),
  "interactionExpression askBooleans.prefill": prefill(
    'askBooleans("N?", texts: ["A", "B"], prefill: _)',
    "[true, false]",
    [
      [{ kind: "list", items: [true, false] }, "open"],
      [{ kind: "list", items: [true] }, "TSR058"],
      [{ kind: "list", items: [1, false] }, "TSR052"],
      [null, "TSR052"],
    ],
  ),
  "interactionExpression askForm.integerValue": prefill(
    'askForm("N?", fields: { n: { type: "integer", value: _ } })',
    "2",
    [
      [2, "open"],
      ["  ", "open"],
      [2.5, "TSR052"],
      ["2", "TSR052"],
      [null, "open"],
    ],
  ),
  // (V30 "Lists in text": a field text shows what `${…}` shows, `null` too; a list, or another kind it cannot show, is
  // an error; `askBooleans`' question takes text, held, #6308)
  ...Object.fromEntries(
    [
      "askText",
      "askNumber",
      "askInteger",
      "askDate",
      "askTime",
      "askDateTime",
      "askPassword",
    ].flatMap((ask) => [
      [
        `interactionExpression ${ask}.question`,
        fieldText(`let r = ${ask} (_)`, UNSETTLED, undefined, ask === "askText"),
      ],
      [
        `interactionExpression ${ask}.hint`,
        fieldText(`let r = ${ask} "Q?", hint: (_)`, ask, () => ["Q?"]),
      ],
    ]),
  ),
  "interactionExpression askChoice.question": fieldText(
    'let r = askChoice "A", "B", message: (_)',
    UNSETTLED,
  ),
  "interactionExpression askForm.question": fieldText(
    'let r = askForm((_), fields: { n: { type: "integer", value: 1 } })',
    "askForm",
  ),
  "interactionExpression askForm.hint": fieldText(
    'let r = askForm("Q?", hint: (_), fields: { n: { type: "integer", value: 1 } })',
    "askForm",
    () => ["Q?"],
  ),
  "interactionExpression askForm.text": fieldText(
    'let r = askForm("Q?", fields: { n: { type: "integer", value: 1, text: (_) } })',
    "askForm",
    () => ["Q?"],
  ),
  "interactionExpression askForm.description": fieldText(
    'let r = askForm("Q?", fields: { n: { type: "integer", value: 1, description: (_) } })',
    "askForm",
    (shown) => ["Q?", `n: ${shown}`],
  ),
  "interactionExpression askForm.optionText": fieldText(
    'let r = askForm("Q?", fields: { n: { type: "boolean", options: [{ text: (_), value: true }, { text: "B", value: false }] } })',
    "askForm",
    () => ["Q?"],
  ),
  "callExpression askImage.message": {
    ...fieldText("let r = askImage((_))", "askImage"),
    gate: ARGUMENT,
  },
  "callExpression askImage.hint": {
    ...fieldText('let r = askImage("Q?", hint: (_))', "askImage", () => ["Q?"]),
    gate: ARGUMENT,
  },
  "showButtonStatement label": {
    ...fieldText("showButton _", "showButton", () => []),
    unparenthesized: true,
  },
  "showButtonExpression label": {
    ...fieldText("let b = showButton _", "showButton", () => []),
    unparenthesized: true,
  },
  "showButtonStatement caption": fieldText("showButton { text: (_) }", "showButton", () => []),
  "showButtonExpression caption": fieldText(
    "let b = showButton { text: (_) }",
    "showButton",
    () => [],
  ),
  "showPopupStatement message": fieldText("showPopup (_)", "showPopup", () => []),
  "showPopupStatement buttonText": fieldText(
    'showPopup("m", buttonText: (_))',
    "showPopup",
    () => [],
  ),
  "showPopupExpression message": fieldText("let t = showPopup (_)", "showPopup", () => []),
  "showPopupExpression buttonText": fieldText(
    'let t = showPopup("m", buttonText: (_))',
    "showPopup",
    () => [],
  ),
  "exportTextStatement title": fieldText('exportText("x", title: (_))', "exportText", () => []),
  "importTextExpression title": fieldText("let t = importText(title: (_))", "importText", () => []),
  // (V30 §20: `outro:` takes text, a button text or `{ text, background? }` with text, `texts:` a list of texts; any
  // other value stops the run as the form opens, after its question, #5749)
  "interactionExpression askForm.outro": formArgument(
    'askForm("Q?", fields: { n: { type: "integer", value: 1 } }, outro: _)',
    '"Bye"',
    "1",
    [
      ["Bye", ["Q?", "Bye"]],
      [7, "TSR052"],
      [{ kind: "list", items: ["a"] }, "TSR052"],
      [null, "TSR052"],
    ],
  ),
  ...Object.fromEntries(
    ["submit", "cancel"].map((button) => [
      `interactionExpression askForm.${button}`,
      {
        ...formArgument(
          `askForm("Q?", fields: { n: { type: "integer", value: 1 } }, ${button}: _)`,
          '"Go"',
          "1",
          BUTTON_RUNS,
        ),
        gate: `a form's \`${button}:\` label the analysis does not prove to be text`,
      },
    ]),
  ),
  "interactionExpression askBooleans.cancel": formArgument(
    'askBooleans("Q?", texts: ["A"], prefill: [true], cancel: _)',
    '"No"',
    "1",
    BUTTON_RUNS,
  ),
  "interactionExpression askBooleans.texts": formArgument(
    'askBooleans("Q?", texts: _, prefill: [true])',
    '["A"]',
    "1",
    [
      [{ kind: "list", items: ["A"] }, ["Q?"]],
      [{ kind: "list", items: [1] }, "TSR052"],
      ["A", "TSR052"],
    ],
  ),
  // (V30 §41: `all:`, `none:` and `any:` take a list or set of tag names; another kind stops the run there, #5749)
  "tagQueryExpression list": {
    domain: "a list or set of tag names",
    source: `let r = findImages(all: (${UNSETTLED}))\nsay "\${r.length}"\nexit\n`,
    valid: '["a"]',
    outside: '"a"',
    gate: INSTRUCTION,
    faultAt: UNSETTLED,
    runs: [
      [{ kind: "list", items: ["a"] }, ["0"]],
      [{ kind: "set", items: ["a"] }, ["0"]],
      ["a", "TSR081"],
      [{ kind: "set", items: [1] }, "TSR081"],
    ],
  },
  // (V30 §41: a tag's number is compared with a number; another kind stops the run as the query starts)
  "tagQueryExpression bound": {
    domain: "a number",
    source: `let r = findImages(where: "level" > (${UNSETTLED}))\nsay "\${r.length}"\nexit\n`,
    valid: "2",
    outside: '"a"',
    gate: INSTRUCTION,
    faultAt: UNSETTLED,
    runs: [
      [2, ["0"]],
      ["a", "TSR080"],
      [null, "TSR080"],
    ],
  },
  // (a timer's label and a permanent button's text, which the script goes on past)
  "timerStatement label": {
    ...goesOn(fieldText("timer(duration: 2 ms, label: (_))", UNSETTLED)),
    waitsMs: 2,
  },
  "timerExpression label": goesOn(
    fieldText("let t = timer(duration: 2 ms, async: true, label: (_))", UNSETTLED),
  ),
  "showPermanentButtonStatement text": goesOn(
    fieldText('showPermanentButton (_) {\n  say "x"\n}', "showPermanentButton"),
  ),
  "showPermanentButtonExpression text": goesOn(
    fieldText('let b = showPermanentButton (_) {\n  say "x"\n}', "showPermanentButton"),
  ),
  "showPermanentButtonStatement caption": goesOn(
    fieldText('showPermanentButton { text: (_) } {\n  say "x"\n}', "showPermanentButton"),
  ),
  "showPermanentButtonExpression caption": goesOn(
    fieldText('let b = showPermanentButton { text: (_) } {\n  say "x"\n}', "showPermanentButton"),
  ),
  // (V30 §19: a choice's button shows its option, or its choice object's `text`, as `${…}` does; these options return
  // the value written before `:`; a list or a set option gives one button per element, of which none is a list or a
  // set; a choice object has `text`, only `value`, `text` and `background`, and no `value` beside one written before `:`)
  "interactionExpression askChoice.label": choicePart('back: (_), "Stay"', [
    ["Back", "wait"],
    [null, "wait"],
    [{ kind: "list", items: ["A", "B"] }, "wait"],
    [{ kind: "object", properties: [{ name: "text", value: "T" }] }, "wait"],
    [{ kind: "list", items: [{ kind: "list", items: ["a"] }] }, "TSR052"],
    [
      {
        kind: "object",
        properties: [
          { name: "text", value: "T" },
          { name: "value", value: 1 },
        ],
      },
      "TSR052",
    ],
    [{ kind: "dict", entries: [{ key: "a", value: 1 }] }, "TSR052"],
  ]),
  "interactionExpression askChoice.labelledElement": choicePart('back: [(_), "B"], "Stay"', [
    ["Back", "wait"],
    [{ kind: "object", properties: [{ name: "text", value: "T" }] }, "wait"],
    [{ kind: "list", items: ["a"] }, "TSR052"],
    [{ kind: "dict", entries: [{ key: "a", value: 1 }] }, "TSR052"],
  ]),
  "interactionExpression askChoice.text": choicePart('back: { text: (_) }, "Stay"', [
    ["Back", "wait"],
    [null, "wait"],
    [{ kind: "list", items: ["a"] }, "TSR021"],
    [{ kind: "dict", entries: [{ key: "a", value: 1 }] }, "TSR021"],
  ]),
  // (V30 §22: the Stage image and a play's file are a file reference string or `null`, which clears the Stage or stops
  // the play at once; any other kind is an error before any effect)
  "showImageStatement image": {
    domain: "a file reference string, or `null`",
    source: `showImage (${UNSETTLED})\nsay "after"\nexit\n`,
    valid: '"a.jpg"',
    outside: "2",
    gate: INSTRUCTION,
    faultAt: "showImage",
    runs: [
      ["a.jpg", ["after"]],
      [null, ["after"]],
      [2, "TSR050"],
    ],
  },
  "playMediaStatement file": {
    domain: "a file reference string, or `null`",
    source: `playAudio (${UNSETTLED})\nexit\n`,
    valid: '"a.mp3"',
    outside: "2",
    gate: INSTRUCTION,
    faultAt: UNSETTLED,
    opens: true,
    runs: [
      ["a.mp3", []],
      [2, "TSR050"],
    ],
  },
  "playMediaExpression file": {
    domain: "a file reference string, or `null`",
    source: `let m = playAudio async (${UNSETTLED})\nexit\n`,
    valid: '"a.mp3"',
    outside: "2",
    gate: INSTRUCTION,
    faultAt: UNSETTLED,
    opens: true,
    runs: [
      ["a.mp3", []],
      [2, "TSR050"],
    ],
  },
  // (V30 §25: a storage key is text, any other kind TSR054; `save` evaluates its value first, then its key)
  "saveStatement key": {
    ...storageKey(`function v {\n  say "v"\n  return 1\n}\nsave v() as (_)`),
    runs: [
      ["k", ["v", "after"]],
      [2, "TSR054"],
    ],
    saysBeforeFault: ["v"],
  },
  "deleteStatement key": storageKey("delete (_)"),
  "loadExpression key": storageKey("let x = load((_), default: 0)"),
  // (V30 §37, ADR 0018: a say's pacing is an exact duration, not negative; an evaluated "instant" is text, #5741)
  "sayStatement pacing": pacing('say "a", _'),
  "sayExpression pacing": pacing('let m = say("a", _)'),
  ...messageOptions("sayStatement", 'say _ "a", instant', "a"),
  ...messageOptions("sayExpression", 'let m = say _ ("a", instant)', "a"),
  ...messageOptions("interactionExpression", 'let r = askText _ "Q?"', "Q?"),
  ...messageOptions("callExpression", 'let r = askImage _ ("Q?")', "Q?", ARGUMENT),
  // (V30 §29: a computed target is a script reference of the project's file; a successful `call`, which needs a second
  // file, runs in #5691's family)
  "gotoStatement target": transfer("goto"),
  "callFileStatement target": transfer("call"),
  // (V30 §22: `repeat:` true, false or a duration above 0; `endAt:` and a cue's position a non-negative exact duration)
  ...plays("repeat", ", repeat: _)", "true", [
    [true, []],
    [false, []],
    [wholeDuration(2), []],
    [3, "TSR050"],
    [null, "TSR050"],
  ]),
  ...plays("endAt", ", endAt: _)", "2 ms", POSITIONS),
  ...plays("at", ') {\n  at (_) {\n    say "cue"\n  }\n}', "2 ms", POSITIONS),
  ...plays("beforeEnd", ') {\n  beforeEnd (_) {\n    say "cue"\n  }\n}', "2 ms", POSITIONS),
  // (V30 §22: `startAt` a non-negative exact duration, `volume` a number from 0 through 1, each checked before it plays)
  "playMediaStatement startAt": media('playAudio(file: "a.mp3", async: true, startAt: _)', "2 ms", [
    [wholeDuration(2), []],
    [wholeDuration(-1), "TSR050"],
    [2, "TSR050"],
    [calendarDuration({ months: 0, days: 1, milliseconds: 0 }), "TSR065"],
  ]),
  "playMediaExpression startAt": media(
    'let m = playAudio(file: "a.mp3", async: true, startAt: _)',
    "2 ms",
    [
      [wholeDuration(2), []],
      [2, "TSR050"],
    ],
  ),
  "playMediaStatement volume": media('playAudio(file: "a.mp3", async: true, volume: _)', "0.5", [
    [0.5, []],
    [1, []],
    [2, "TSR050"],
    [-0.1, "TSR050"],
    ["1", "TSR050"],
  ]),
  "playMediaExpression volume": media(
    'let m = playAudio(file: "a.mp3", async: true, volume: _)',
    "0.5",
    [
      [0.5, []],
      [2, "TSR050"],
    ],
  ),
  // (V30 §21, §37: a button's background is an authored colour; how the run answers an invalid one is #6582's)
  "showButtonStatement background": button('showButton "Go", background: _', '"gold"', [
    ["red", []],
    ["#336699", []],
  ]),
  "showButtonExpression background": button('let b = showButton "Go", background: _', '"gold"', [
    ["red", []],
  ]),
  "showPermanentButtonStatement background": goesOn({
    ...button('showPermanentButton "Go", background: _ {\n  say "x"\n}', '"gold"', [
      ["red", []],
      ["nope", "TSR052"],
    ]),
    faultAt: "showPermanentButton",
  }),
  "showPermanentButtonExpression background": goesOn({
    ...button('let b = showPermanentButton "Go", background: _ {\n  say "x"\n}', '"gold"', [
      ["red", []],
      ["nope", "TSR052"],
    ]),
    faultAt: "showPermanentButton",
  }),
  // (V30 §21: a timeout is an exact duration greater than zero; any other value, a calendar one too, is an error)
  "showButtonStatement timeout": button('showButton "Go", timeout: _', "2 ms", [
    [wholeDuration(2), []],
    [wholeDuration(0), "TSR050"],
    [2, "TSR050"],
    [null, "TSR050"],
    [calendarDuration({ months: 0, days: 1, milliseconds: 0 }), "TSR065"],
  ]),
  "showButtonExpression timeout": button('let e = showButton "Go", timeout: _', "2 ms", [
    [wholeDuration(2), []],
    [2, "TSR050"],
  ]),
  // (V30 §31: the text exportText shows is text)
  "exportTextStatement text": {
    domain: "text",
    source: `exportText(${UNSETTLED})\nexit\n`,
    valid: '"report"',
    outside: "2",
    gate: INSTRUCTION,
    faultAt: "exportText",
    opens: true,
    runs: [
      ["report", []],
      [3, "TSR050"],
      [null, "TSR050"],
      [{ kind: "list", items: ["a"] }, "TSR050"],
    ],
  },
  // (V30 §31: the file name the text downloads as is text)
  "exportTextStatement fileName": {
    domain: "text",
    source: `exportText("report", fileName: (${UNSETTLED}))\nexit\n`,
    valid: '"report.txt"',
    outside: "2",
    gate: INSTRUCTION,
    faultAt: "exportText",
    opens: true,
    runs: [
      ["report.txt", []],
      [3, "TSR050"],
      [null, "TSR050"],
    ],
  },
};

/** `name` of a text: what it `gives` of `text`, and a stop at every other kind. */
function textArgument(name: string, text: string, gives: string): Witness {
  return {
    domain: "text",
    source: `say "\${${name}(${UNSETTLED})}"\nexit\n`,
    valid: '"a"',
    outside: "3",
    gate: ARGUMENT,
    faultAt: `${name}(`,
    runs: [
      [text, [gives]],
      [3, "TSV043"],
      [null, "TSV043"],
    ],
  };
}

/** An `askImage` option that takes true or false: either opens the request, any other value stops the run. */
function imageSwitch(option: string): Witness {
  return {
    domain: "true or false",
    source: `let image = askImage(${option}: ${UNSETTLED})\nexit\n`,
    valid: "true",
    outside: '"yes"',
    gate: ARGUMENT,
    faultAt: "askImage(",
    opens: true,
    runs: [
      [true, []],
      [false, []],
      ["yes", "TSR052"],
      [null, "TSR052"],
    ],
  };
}

/**
 * A say's pacing, `use` with `_` at it: an exact nonnegative duration says the text and waits it out; any other value
 * stops the run at the say before its text shows.
 */
function pacing(use: string): Witness {
  return {
    domain: "an exact duration, not negative",
    source: `${use.replace("_", UNSETTLED)}\nexit\n`,
    valid: "2 ms",
    outside: "3",
    gate: INSTRUCTION,
    faultAt: "say",
    opens: true,
    runs: [
      [wholeDuration(2), ["a"]],
      [wholeDuration(-1), "TSR050"],
      ["instant", "TSR050"],
      [null, "TSR050"],
      [calendarDuration({ months: 0, days: 1, milliseconds: 0 }), "TSR065"],
    ],
  };
}

/** The options of a mode a message takes that stop the run at a wrong value (V30 §37), `use` with `_` at the mode. */
function messageOptions(
  row: string,
  use: string,
  shown: string,
  gate = INSTRUCTION,
): Readonly<Record<string, Witness>> {
  const option = (name: string, mode: string, valid: string, wrong: Witness["runs"]) => [
    `${row} presentation.${name}`,
    {
      domain: "text the option takes, or none where `null` keeps its default",
      source: `${use.replace("_", `${mode}(${name}: ${UNSETTLED})`)}\nexit\n`,
      valid: JSON.stringify(valid),
      outside: "2",
      gate,
      faultAt: /say|ask\w+/.exec(use)![0],
      ...(use.includes("ask") ? { opens: true as const } : {}),
      runs: [[valid, [shown]], [null, [shown]], [2, "TSR050"], ...wrong],
    } satisfies Witness,
  ];
  return Object.fromEntries([
    option("position", "prose", "center", [["middle", "TSR050"]]),
    option("align", "prose", "left", [["middle", "TSR050"]]),
    option("font", "bubble", "Georgia", []),
  ]);
}

/**
 * A computed `keyword` target: a script reference of no file stops the run with TSR073, a value that is no script
 * reference with TSR058; the `exit` before it keeps a target of this file from a loop without one (TSV053), and a
 * `goto` ends the file.
 */
function transfer(keyword: "goto" | "call"): Witness {
  return {
    domain: "a script reference of the project's file",
    source: `if hostValue == 0 {\n  exit\n}\n${keyword} (${UNSETTLED})\n${keyword === "call" ? "exit\n" : ""}`,
    valid: 'script("main.tease")',
    outside: '"main.tease"',
    gate: INSTRUCTION,
    faultAt: keyword,
    written: "script",
    ...(keyword === "call" ? { elsewhere: "TSV073" } : {}),
    runs: [
      [{ kind: "script", path: "missing.tease" }, "TSR073"],
      ["main.tease", "TSR058"],
      [null, "TSR058"],
    ],
  };
}

/** A play's argument, `use` with `_` at it: a value it takes requests the media; any other stops the run at the value. */
function media(use: string, valid: string, runs: Witness["runs"]): Witness {
  return {
    domain: "what V30 §22 lists for the argument",
    source: `${use.replace("_", UNSETTLED)}\nexit\n`,
    valid,
    outside: '"x"',
    gate: INSTRUCTION,
    faultAt: UNSETTLED,
    opens: true,
    runs,
  };
}

/** `media`'s witness of a play's `position` in the statement and in the value, `rest` the play after its `async:`. */
function plays(
  position: string,
  rest: string,
  valid: string,
  runs: Witness["runs"],
): Record<string, Witness> {
  const play = `playAudio(file: "a.mp3", async: true${rest}`;
  return {
    [`playMediaStatement ${position}`]: media(play, valid, runs),
    [`playMediaExpression ${position}`]: media(`let m = ${play}`, valid, runs),
  };
}

/** A `showButton` argument, `use` with `_` at it: a value it takes shows the button; any other stops the run there. */
function button(use: string, valid: string, runs: Witness["runs"]): Witness {
  return {
    domain: "what V30 §21 lists for the argument",
    source: `${use.replace("_", UNSETTLED)}\nexit\n`,
    valid,
    outside: "2",
    gate: INSTRUCTION,
    faultAt: "showButton",
    opens: true,
    runs,
  };
}

/**
 * A field text, `use` with `_` at it, whose use waits, saying `says` of the value it shows: `${…}`'s text of a value it
 * shows; a list stops the run with TSR021 at `faultAt`. Where `every`, also text, `null` and another kind it cannot show.
 */
function fieldText(
  use: string,
  faultAt: string,
  says: (shown: string) => readonly string[] = (shown) => [shown],
  every = false,
): Witness {
  const list: Witness["runs"][number] = [{ kind: "list", items: ["a"] }, "TSR021"];
  return {
    domain: "a value `${…}` shows",
    source: `${use.replace("_", UNSETTLED)}\nexit\n`,
    valid: '"Q?"',
    outside: "1..3",
    gate: INSTRUCTION,
    faultAt,
    opens: true,
    runs: every
      ? [
          ["Q?", says("Q?")],
          [2.5, says("2.5")],
          [null, says("null")],
          list,
          [{ kind: "dict", entries: [{ key: "a", value: 1 }] }, "TSR021"],
        ]
      : [[2.5, says("2.5")], list],
  };
}

/**
 * A form's argument of `ARGUMENT_KIND_RULES` (#5749), `ask` with `_` at it and the question `Q?`: a run with a value it
 * takes says the question and opens the form, any other stops it at the ask as the form opens, after the question.
 */
function formArgument(ask: string, valid: string, outside: string, runs: Witness["runs"]): Witness {
  return {
    domain: "what V30 §20 lists for the argument",
    source: `let r = ${ask.replace("_", `(${UNSETTLED})`)}\nexit\n`,
    valid,
    outside,
    gate: INSTRUCTION,
    faultAt: ask.slice(0, ask.indexOf("(")),
    opens: true,
    saysBeforeFault: ["Q?"],
    runs,
  };
}

/** `witness` whose script goes on past its use, saying `after`, where a valid value runs on. */
function goesOn(witness: Witness): Witness {
  const { opens: _opens, ...rest } = witness;
  return {
    ...rest,
    source: witness.source.replace(/exit\n$/u, 'say "after"\nexit\n'),
    runs: witness.runs.map(([value, expected]) =>
      typeof expected === "string" ? [value, expected] : [value, ["after"]],
    ),
  };
}

/**
 * A choice's shown part, `options` with `_` at it: each run waits on the buttons (`"wait"`, nothing said) or stops at
 * the ask with its code.
 */
function choicePart(
  options: string,
  runs: readonly (readonly [SerializableRuntimeValue, string])[],
): Witness {
  return {
    domain: "what a choice's button shows",
    source: `let r = askChoice ${options.replace("_", UNSETTLED)}\nexit\n`,
    valid: '"Back"',
    outside: "1..3",
    gate: INSTRUCTION,
    faultAt: "askChoice",
    opens: true,
    runs: runs.map(([value, expected]) =>
      expected === "wait" ? ([value, []] as const) : ([value, expected] as const),
    ),
  };
}

/** A storage key, `use` with `_` at it, then `say "after"`: text goes on; any other kind stops the run with TSR054. */
function storageKey(use: string): Witness {
  return {
    domain: "text",
    source: `${use.replace("_", UNSETTLED)}\nsay "after"\nexit\n`,
    valid: '"k"',
    outside: "2",
    gate: INSTRUCTION,
    faultAt: UNSETTLED,
    runs: [
      ["k", ["after"]],
      [2, "TSR054"],
    ],
  };
}

/**
 * An ask's prefill, `ask` with `_` at it, `valid` a prefill it accepts: each run opens the input (`"open"`), with that
 * answer or empty where the input allows it, or stops
 * with its code.
 */
function prefill(
  ask: string,
  valid: string,
  runs: readonly (readonly [SerializableRuntimeValue, string])[],
): Witness {
  return {
    domain: "an answer the input accepts, or none where `null` or blank text opens it empty",
    source: `let r = ${ask.replace("_", `(${UNSETTLED})`)}\nexit\n`,
    valid,
    outside: "true",
    gate: "an operand its instruction does not take",
    faultAt: ask.slice(0, ask.search(/[ (]/u)),
    opens: true,
    runs: runs.map(([value, expected]) =>
      expected === "open" ? ([value, ["N?"]] as const) : ([value, expected] as const),
    ),
  };
}

/** A number before `unit`: `runs`, then `null`, standing for every other kind, which stops the run at the amount. */
function unitAmount(unit: string, gate: string, runs: Witness["runs"]): Witness {
  return {
    domain: `a number before '${unit}'`,
    source: `let v = (${UNSETTLED}) ${unit}\nsay "\${v}"\nexit\n`,
    valid: "2",
    gate,
    faultAt: UNSETTLED,
    runs: [...runs, [null, "TSR027"]],
  };
}

/**
 * A wait's or a timer's length, `command` with `_` at the length, which the script waits out where it `waits`: with a
 * unit, a number or a range of 2 ms passes, a negative length or range stops the run, and any other kind (`null`);
 * without one, a duration of 2 ms passes, and a number, a calendar duration or any other kind (`null`) stops it.
 */
function length(command: string, unit: boolean, waits = true): Witness {
  const range = (start: number): SerializableRuntimeValue => ({
    kind: "range",
    start,
    end: 2,
    inclusive: true,
  });
  return {
    domain: unit
      ? "a number or a range of whole units, not negative"
      : "a duration, not negative or calendar",
    source: `${command.replace("_", UNSETTLED)}\nsay "after"\nexit\n`,
    valid: unit ? "2" : "2 ms",
    gate: "an operand its instruction does not take",
    faultAt: UNSETTLED,
    ...(waits ? { waitsMs: 2 } : {}),
    runs: unit
      ? [
          [2, ["after"]],
          [range(2), ["after"]],
          [-1, "TSR050"],
          [range(-1), "TSR050"],
          [null, "TSR027"],
        ]
      : [
          [wholeDuration(2), ["after"]],
          [wholeDuration(-1), "TSR050"],
          [2, "TSR050"],
          [calendarDuration({ months: 0, days: 1, milliseconds: 0 }), "TSR065"],
          [null, "TSR050"],
        ],
  };
}

/**
 * A conversion's value without a `default:`: `runs`, then `null`, which `toString` converts. Its check is one test of the
 * value, so `runs`' wrong kind stands for every other.
 */
function conversion(
  name: string,
  runs: Witness["runs"],
  nullRun: Witness["runs"][number] = [null, ["null"]],
): Witness {
  return {
    domain: `what ${name} converts; any other value stops the run without a default:`,
    source: `say "\${${name}(${UNSETTLED})}"\nexit\n`,
    valid: name === "toString" ? '"x"' : '"3"',
    outside: "set[1]",
    gate: ARGUMENT,
    faultAt: `${name}(`,
    runs: [...runs, nullRun],
  };
}

/** A conversion of `text`, which `shown` after the call says again; other text, a number and `null` stop the run. */
function textConversion(
  name: string,
  text: string,
  shown: string,
  runs: Witness["runs"] = [],
): Witness {
  return {
    ...conversion(
      name,
      [[text, [text]], ...runs, ["x", "TSR058"], [2, "TSR058"]],
      [null, "TSR058"],
    ),
    source: `say "\${${name}(${UNSETTLED})${shown}}"\nexit\n`,
    valid: JSON.stringify(text),
  };
}

/**
 * A run of `plan` with `hostValue`: what it says and its fault (`CODE@start`). Where the use waits `waitsMs`, a run that
 * stops at a wait has said nothing and goes on once that time has passed, and not before.
 */
function played(plan: InstructionPlan, hostValue: SerializableRuntimeValue, waitsMs?: number) {
  const { events, session } = firstStop(plan, { globals: { hostValue } });
  const all = [...events];
  const waited = session.view().status === "waiting";
  if (waitsMs !== undefined && waited) {
    assert.deepEqual(saidTexts(all), [], "nothing said before the wait ends");
    all.push(...session.observeTime(waitsMs - 1, []).events, ...session.run().events);
    assert.equal(session.view().status, "waiting", "still waiting before its time");
    all.push(...session.observeTime(waitsMs, []).events, ...session.run().events);
  }
  const failure = all.find((event) => event.kind === "runtimeFailure");
  return {
    waited,
    says: saidTexts(all),
    failure:
      failure?.kind === "runtimeFailure" ? `${failure.code}@${failure.span.start.offset}` : null,
  };
}

/** Positions where outside data is an error, so that only a possible `null` or a type the analysis lost lifts there. */
const OUTSIDE_ERRS: ReadonlySet<string> = new Set([
  // ("the only option of askChoice is a list or set …" and "an only option that brings null …" play it, V30 §20)
  "interactionExpression askChoice.only",
]);

test("every position the route plans past with TSV078 has its witness, and no other (#5691)", () => {
  const lifted = Object.entries(OPERAND_POSITIONS).flatMap(([kind, positions]) =>
    Object.keys(positions)
      .filter((position) => runCheckedPosition(kind, position))
      .map((position) => `${kind} ${position}`)
      .filter((position) => !OUTSIDE_ERRS.has(position)),
  );
  assert.deepEqual(lifted.sort(), Object.keys(WITNESSES).sort());
});

test("a lifted position's unsettled value warns at the operand and plays V30's domain at its use (#5691)", () => {
  for (const [name, witness] of Object.entries(WITNESSES)) {
    const result = insideSlice(() => candidate(witness.source));
    assert.notEqual(result?.plan ?? null, null, name);
    const at = witness.source.indexOf(UNSETTLED);
    assert.deepEqual(
      result!.diagnostics.flatMap((d) =>
        d.code === witness.elsewhere
          ? []
          : [
              `${d.severity} ${d.code}@${d.span.start.offset}:${d.span.end.offset} ${d.runCheck?.kind}: ${d.runCheck?.gate}`,
            ],
      ),
      [
        `warning ${witness.warning ?? "TSV078"}@${at}:${at + UNSETTLED.length} ${kindAt(name)}: ${witness.gate}`,
      ],
      name,
    );
    const faultAt = witness.source.indexOf(witness.faultAt);
    for (const [value, expected] of witness.runs) {
      const ran = played(result!.plan!, value, witness.waitsMs);
      assert.deepEqual(
        typeof expected === "string"
          ? witness.saysBeforeFault === undefined
            ? ran.failure
            : { says: ran.says, failure: ran.failure }
          : { waited: ran.waited, says: ran.says, failure: ran.failure },
        typeof expected === "string"
          ? witness.saysBeforeFault === undefined
            ? `${expected}@${faultAt}`
            : { says: witness.saysBeforeFault, failure: `${expected}@${faultAt}` }
          : {
              waited: witness.waitsMs !== undefined || witness.opens === true,
              says: expected,
              failure: null,
            },
        `${name} (${witness.domain}) with ${JSON.stringify(value)}`,
      );
    }
  }
});

test("a known kind that fits beside an unsettled value lifts with it (decision 81499 on #5869)", () => {
  for (const [name, witness] of Object.entries(WITNESSES)) {
    if (witness.unparenthesized) continue;
    const operand = `${UNSETTLED} otherwise ${witness.valid}`;
    const source = witness.source.replace(UNSETTLED, `(${operand})`);
    const result = insideSlice(() => candidate(source));
    assert.notEqual(result?.plan ?? null, null, name);
    const at = source.indexOf(operand);
    assert.deepEqual(
      result!.diagnostics.flatMap((d) =>
        d.code === witness.elsewhere
          ? []
          : [`${d.code}@${d.span.start.offset}:${d.span.end.offset}`],
      ),
      [`${witness.warning ?? "TSV078"}@${at}:${at + operand.length}`],
      name,
    );
  }
});

/** A function whose `whenMissing` default `null` only a call that leaves it out brings. */
const PICK =
  "function pick(given, whenMissing = null) {\n  if given == null {\n    return whenMissing\n  }\n  return given\n}\n";

test("a kind only an untyped parameter's other calls bring lifts with the warning (ruling 85907)", () => {
  // (the call gives `whenMissing`, so its default `null` is the answer over all calls alone: only a position whose run
  // stops a `null` tells the rule. Where a whole number alone is taken the marked item keeps the base's refusal, which
  // #6008 leaves open for `null`)
  const WHOLE_ONLY = new Set(["callExpression pow.exponent", "callExpression round.decimals"]);
  for (const [name, witness] of Object.entries(WITNESSES)) {
    if (witness.unparenthesized || !stopsNull(witness) || WHOLE_ONLY.has(name)) continue;
    const operand = `pick(${UNSETTLED}, ${witness.valid})`;
    const source = PICK + witness.source.replace(UNSETTLED, `(${operand})`);
    const result = insideSlice(() => candidate(source));
    assert.notEqual(result?.plan ?? null, null, name);
    const at = source.indexOf(operand);
    assert.deepEqual(
      result!.diagnostics.flatMap((d) =>
        d.span.start.offset === at ? [`${d.code}@${at}:${d.span.end.offset}`] : [],
      ),
      [`${witness.warning ?? "TSV078"}@${at}:${at + operand.length}`],
      name,
    );
  }
});

/** Whether the run stops at a `null` there. */
function stopsNull(witness: Witness): boolean {
  return witness.runs.some(([value, run]) => value === null && typeof run === "string");
}

/** The written type whose values fit the witness's domain. */
function writtenType(witness: Witness): string {
  if (witness.written !== undefined) return witness.written;
  if (witness.valid.startsWith('"')) return "string";
  if (witness.valid === "true") return "boolean";
  if (witness.valid.endsWith(" deg")) return "angle";
  return witness.valid.endsWith(" ms") ? "duration" : "number";
}

/** Asserts that `source` gets no plan: the route's refusal, or the checker's own error. */
function held(source: string): void {
  const result = insideSlice(() => candidate(source));
  assert.ok(
    result === null ||
      (result.plan === null && result.diagnostics.some((d) => d.severity === "error")),
    source,
  );
}

test("a lifted position keeps its refusal where the operand's answer names a kind outside its domain (decision 81499)", () => {
  // (V30 §13: a reachable `null`, or another kind outside the domain, is wrong code at the use, which the run's check
  // does not stand for: refused, or the checker's own error; a written `T?`'s read answers its written kinds, `null`
  // among them)
  const nullBranch = (witness: Witness) =>
    `let amount = ${witness.valid}\nif hostValue == true { amount = null }\n${witness.source.replace(UNSETTLED, "amount")}`;
  for (const [name, witness] of Object.entries(WITNESSES)) {
    if (witness.outside !== undefined) {
      held(witness.source.replace(UNSETTLED, witness.outside));
      // (a kinded call's value, whose row took any unknown before the lift, keeps its refusal of a branch's `null`)
      if (RUN_CHECKED_VALUES.has(name.slice(name.indexOf(" ") + 1))) held(nullBranch(witness));
      continue;
    }
    held(nullBranch(witness));
    const written = writtenType(witness);
    held(`let amount: ${written}? = hostValue\n${witness.source.replace(UNSETTLED, "amount")}`);
    // (ruling 81796: under its null test the read no longer names `null`, and plans)
    const body = witness.source.replace(UNSETTLED, "amount").replace(/exit\n$/u, "");
    const narrowed = `let amount: ${written}? = hostValue\nif amount != null {\n${body}}\nexit\n`;
    assert.notEqual(
      insideSlice(() => candidate(narrowed))?.plan ?? null,
      null,
      `${name}: ${narrowed}`,
    );
  }
});

/** The answer of `answerAt` where the required check's error stands at the operand. */
const UNCHECKED = "no plan: error TSV043 must be checked for null";
/** The answer where the operand is planned past with the warning that it may be null. */
const MAY_BE_NULL = "plan: warning TSV043 may be null";

/** What the compiler answers at `operand` in `source`: refused, its errors there, or a plan with its warnings there. */
function answerAt(
  source: string,
  operand: string,
  result = insideSlice(() => candidate(source)),
): string {
  if (result === null) return "refused";
  const at = source.lastIndexOf(operand);
  const there = result.diagnostics.flatMap((d) =>
    d.span.start.offset === at && d.span.end.offset === at + operand.length
      ? [`${d.severity} ${d.code} ${/must be checked for null|may be null/.exec(d.message)?.[0]}`]
      : [],
  );
  return `${result.plan === null ? "no plan" : "plan"}: ${there.join(", ")}`;
}

test("an operand only a possible null keeps out gets V30's error, or once replaced a plan and its warning (V30 §13)", () => {
  const wrong: string[] = [];
  for (const [name, witness] of Object.entries(WITNESSES)) {
    // (a list operand, whose elements its row judges too, and a conversion's value have rules of their own)
    const [kind = "", position = ""] = name.split(" ");
    if (operandRules(kind)?.[position]?.checked === "conversion") continue;
    if (!stopsNull(witness) || witness.valid.startsWith("[")) continue;
    const type = writtenType(witness);
    const amount = `let amount: ${type}? = load("amount", default: null)\n`;
    for (const [operand, before, expected] of [
      ["amount", amount, UNCHECKED],
      ["amount", `${amount}if amount == null { amount = ${witness.valid} }\n`, MAY_BE_NULL],
    ] as const) {
      const answer = answerAt(before + witness.source.replace(UNSETTLED, operand), operand);
      if (answer !== expected) wrong.push(`${name}: ${before}: ${answer}`);
    }
  }
  assert.deepEqual(wrong, []);
  // (a selection carries a note of its own, never shown, which must not stand for its answer)
  const selected = `let amounts: number?[] = load("amounts", default: [])\nlet e = round(amounts.first)\nexit\n`;
  assert.equal(answerAt(selected, "amounts.first"), MAY_BE_NULL);
});

test("a possible null hides no other wrong kind beside it, and a conversion keeps its own check (V30 §12, §13)", () => {
  for (const source of [
    // (where a whole number is required, another kind of a value no place holds, and of the value's place alone; then
    // of a list's elements)
    "function pick(a): number? {\n  if a == 1 { return 1.5 }\n  return null\n}\nlet base = -8\nsay pow(base, pick(hostValue))\nexit\n",
    "let base = -8\nlet vs = [2, null]\nsay pow(base, vs[0])\nvs[0] = 2.5\nexit\n",
    'let v: integer[]? = load("v", default: null)\nif v == null { v = [1] }\nlet a = askImage("Q?", types: v)\nexit\n',
  ]) {
    const result = insideSlice(() => candidate(source));
    assert.equal(result?.plan ?? null, null, source);
    assert.deepEqual(result?.diagnostics.filter((d) => d.message.includes("null")) ?? [], []);
  }
  assert.match(
    answerAt("let value: string? = hostValue\nsay toInteger(value)\nexit\n", "value"),
    /^plan: warning TSV078/,
  );
});

test("a null from a value that may have lost its check only warns, also past copies, and any other is the error (V30 §13, #8356)", () => {
  const REPLACED = 'let n: integer? = load("n", default: null)\nif n == null { n = 2 }\n';
  const LIST = "let xs = [n]\n";
  const CALLED = "function g { return n }\n";
  // (what stands before the wait, its operand, and the answer: each entry of the closed list, then each link of a chain)
  const rows: readonly (readonly [string, string, string])[] = [
    [`${LIST}let v = xs[0]\n`, "v", MAY_BE_NULL],
    [`${LIST}let v = xs.get(4, default: n)\n`, "v", MAY_BE_NULL],
    [`${LIST}let v = xs.removeAt(0)\n`, "v", MAY_BE_NULL],
    [CALLED, "g()", MAY_BE_NULL],
    [`let m: integer? = load("m", default: null)\nlet v = m otherwise n\n`, "v", MAY_BE_NULL],
    [`let v = askChoice [{ text: "a", value: n }]\n`, "v", MAY_BE_NULL],
    [`${CALLED}let u = g()\nlet v = u\n`, "v", MAY_BE_NULL],
    ["let os = [{ k: n }]\nlet v = os[0].k\n", "v", MAY_BE_NULL],
    ["let os = [{ k: n }]\nlet o = os.first\n", "o.k", MAY_BE_NULL],
    [`${LIST}let w = xs.first\nlet o = { k: w }\nlet q = o\no.k = null\n`, "q.k", MAY_BE_NULL],
    ['let u: integer? = load("u", default: null)\nlet v = u\n', "v", UNCHECKED],
    ['let v = "abc".indexOf("z")\n', "v", UNCHECKED],
    ["let o = { k: 1 }\nif hostValue == 1 { o.k = null }\nlet q = o\n", "q.k", UNCHECKED],
  ];
  for (const [before, operand, expected] of rows)
    assert.equal(
      answerAt(`${REPLACED}${before}wait ${operand} s\nexit\n`, operand),
      expected,
      before,
    );
  const right = `${REPLACED}${LIST}wait xs.first s\nsay "after"\nexit\n`;
  const kept = insideSlice(() => candidate(right));
  assert.equal(answerAt(right, "xs.first", kept), MAY_BE_NULL);
  assert.deepEqual(played(kept!.plan!, null, 2000).says, ["after"]);
  // (through a loop's next round)
  const round = (value: string) =>
    `${REPLACED}${CALLED}let o = { k: 1 }\nrepeat 2 {\n  wait o.k s\n  o = { k: ${value} }\n}\nexit\n`;
  assert.equal(answerAt(round("g()"), "o.k"), MAY_BE_NULL);
  assert.equal(answerAt(round("null"), "o.k"), UNCHECKED);
});

test("a replaced null beside outside data of an unknown type gets that data's one warning, and an untested null the error (V30 §13, r4-551)", () => {
  const cleared = "let v = hostValue\nif hostValue == 1 { v = null }\n";
  const wait = 'wait v s\nsay "after"\nexit\n';
  const outside = `${cleared}if v == null { v = hostValue }\n${wait}`;
  const result = insideSlice(() => candidate(outside));
  assert.deepEqual(
    result?.diagnostics.map((d) => `${d.code}@${d.span.start.offset}`),
    [`TSV078@${outside.lastIndexOf("v s")}`],
  );
  assert.equal(played(result!.plan!, "x").failure, `TSR027@${outside.lastIndexOf("v s")}`);
  assert.deepEqual(played(result!.plan!, 2, 2000).says, ["after"]);
  // (a known value settles the type where it is stored, which leaves the null alone)
  assert.equal(answerAt(`${cleared}if v == null { v = 2 }\n${wait}`, "v"), MAY_BE_NULL);
  assert.equal(answerAt(cleared + wait, "v"), UNCHECKED);
});

test("a script that replaces a null and then waits plays, and a null a call brings back stops at the wait (V30 §13)", () => {
  const script = (before: string) =>
    `let rest: duration? = hostValue\nfunction clear { rest = null }\n${before}wait rest\nsay "after"\nexit\n`;
  const REPLACED = "if rest == null { rest = 1 s }\n";
  assert.equal(answerAt(script(""), "rest"), UNCHECKED);
  const kept = insideSlice(() => candidate(script(REPLACED)));
  assert.deepEqual(played(kept!.plan!, null, 1000), {
    waited: true,
    says: ["after"],
    failure: null,
  });
  const source = script(`${REPLACED}clear()\n`);
  const cleared = insideSlice(() => candidate(source));
  assert.equal(played(cleared!.plan!, null).failure, `TSR050@${source.lastIndexOf("rest")}`);
});

test("a cue's position that a timer or a button changed after its test stops the run, live and restored (V30 §13, §22)", () => {
  for (const cue of ["at", "beforeEnd"])
    for (const undo of ["timer async hidden 1 s", 'showPermanentButton "Change"']) {
      const source = `let o = { at: hostValue.first }\n${undo} { o.at = hostValue.last }\nif o.at is duration {\n  wait 2 s\n  playAudio(file: "a.mp3", async: true) {\n    ${cue} o.at { say "cue" }\n  }\n}\nexit\n`;
      const plan = insideSlice(() => candidate(source))!.plan!;
      const hostValue = { kind: "list" as const, items: [wholeDuration(2000), 5] };
      const live = firstStop(plan, { globals: { hostValue } }).session;
      const restored = restoreGeneratedSession(emittedBuild(plan), live.exportSave());
      for (const session of [live, restored]) {
        for (const { buttonId } of session.permanentButtonProjection())
          session.pressPermanentButton(buttonId);
        session.run();
        session.observeTime(1999, []);
        session.run();
        const ended = [...session.observeTime(2000, []).events, ...session.run().events];
        const failure = ended.find((event) => event.kind === "runtimeFailure");
        assert.equal(
          failure?.kind === "runtimeFailure" && `${failure.code}@${failure.span.start.offset}`,
          `TSR050@${source.lastIndexOf("o.at")}`,
          source,
        );
      }
    }
});

test("pow's exponent beside a base the compiler sees is negative takes a whole number alone (V30 §12)", () => {
  const source = (fallback: string) =>
    `let base = -8\nsay "\${pow(base, ([hostValue][0] otherwise ${fallback}))}"\nexit\n`;
  assert.equal(
    insideSlice(() => candidate(source("sqrt(4)"))),
    null,
  );
  assert.notEqual(insideSlice(() => candidate(source("2")))?.plan ?? null, null);
});

test("round's decimals: takes a whole number alone, with one warning, and toBase64's warning advises no default: (V30 §12, §13)", () => {
  const calls = (second: string) =>
    `function show(n) {\n  say round(2.345, decimals: n)\n}\nshow(1)\nshow(${second})\nexit\n`;
  assert.equal(answerAt(calls("1.5"), "n"), "refused");
  assert.notEqual(insideSlice(() => candidate(calls("2")))?.plan ?? null, null);
  const encoded = 'function show(v) {\n  say toBase64(v)\n}\nshow("a")\nshow("b")\nexit\n';
  assert.deepEqual(
    insideSlice(() => candidate(encoded))?.diagnostics.map((d) => d.message),
    ["The compiler cannot check the type of 'v' here yet; it is checked when the script runs."],
  );
});

test("the checker's own warning at a lifted operand stands in for TSV078, and both checks run (ruling 81629)", () => {
  // (a member of the unsettled value: the read's TSV043 records the gate; the read and the use each check when it runs,
  // played at one position, `askBooleans`' prefill, whose own checks the witnesses play at each)
  const OPERAND = `(${UNSETTLED}).n`;
  const withN = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "object",
    properties: [{ name: "n", value }],
  });
  for (const [name, witness] of Object.entries(WITNESSES)) {
    if (witness.unparenthesized) continue;
    const source = witness.source.replace(UNSETTLED, OPERAND);
    const result = insideSlice(() => candidate(source));
    assert.notEqual(result?.plan ?? null, null, name);
    const at = source.indexOf(OPERAND);
    // (the one that records the gate first)
    assert.deepEqual(
      result!.diagnostics
        .flatMap((d) =>
          d.code === witness.elsewhere
            ? []
            : [
                `${d.code}@${d.span.start.offset}:${d.span.end.offset} ${d.runCheck?.kind}: ${d.runCheck?.gate}`,
              ],
        )
        .sort((a, b) => Number(a.includes("undefined")) - Number(b.includes("undefined"))),
      [
        `${witness.warning ?? "TSV043"}@${at}:${at + OPERAND.length} ${kindAt(name)}: ${witness.gate}`,
        // (the read's own warning beside the one that records the gate)
        ...(witness.warning === undefined
          ? []
          : [`TSV043@${at}:${at + OPERAND.length} undefined: undefined`]),
      ],
      name,
    );
    if (name !== "interactionExpression askBooleans.prefill") continue;
    const [value, says] = witness.runs[0]!;
    assert.deepEqual(played(result!.plan!, withN(value), witness.waitsMs).says, says, name);
    // (a `null` member plays as the witness's own `null`, at the use's check; a receiver with no members stops at the
    // read's)
    const nullRun = witness.runs.find(([one]) => one === null)![1];
    const ran = played(result!.plan!, withN(null), witness.waitsMs);
    assert.deepEqual(
      typeof nullRun === "string" ? ran.failure : ran.says,
      typeof nullRun === "string"
        ? `${nullRun}@${witness.faultAt === UNSETTLED ? at : source.indexOf(witness.faultAt)}`
        : nullRun,
      `${name} with a null member`,
    );
    assert.equal(
      played(result!.plan!, 5, witness.waitsMs).failure,
      `TSR017@${at}`,
      `${name} with no members`,
    );
  }
});

/** A value `null` only through its own `default: null` (V30 §13 "JSON and Base64"). */
const OWN = "fromJson(hostValue, default: null)";

test("a value null only through its own default: null answers as its unknown: a plan, its warning, the use's check (V30 §12, §13, §18)", () => {
  const password = WITNESSES["callExpression encryptText.password"]!;
  const target = WITNESSES["gotoStatement target"]!;
  const types = WITNESSES["callExpression askImage.types"]!;
  // (source, the diagnostics' codes, what a run gives where `"x"`, no JSON, takes the default: a fault where it stands)
  const rows: readonly (readonly [
    string,
    readonly string[],
    string,
    string | readonly string[],
  ])[] = [
    // (a lift: the operand's items, `kindsFit`)
    [password.source.replace(UNSETTLED, OWN), ["TSV078"], "encryptText(", "TSV043"],
    // (an admission, as its unknown read from an undecided place, `defaultAdmitted`)
    [`let v = ${OWN}\n${target.source.replace(UNSETTLED, "v")}`, ["TSV078"], "goto", "TSR058"],
    // (passed on as another unknown value's default)
    [
      `let v = fromJson(hostValue, default: ${OWN})\n${target.source.replace(UNSETTLED, "v")}`,
      ["TSV078"],
      "goto",
      "TSR058",
    ],
    // (a row that admits any unknown; the call gives its default for a value that is not text, V30 §33)
    [`let v = ${OWN}\nlet f = fileFromBase64(v, default: "none")\nsay f\nexit\n`, [], "", ["none"]],
    // (a list written in place whose every element is such a value)
    [types.source.replace(UNSETTLED, `[${OWN}]`), ["TSV078"], "askImage(", "TSR052"],
    // (beside a known kind, its element may have lost a check, r4-558)
    [
      `let v = [${OWN}, "pw"][0]\n${password.source.replace(UNSETTLED, "v")}`,
      ["TSV041", "TSV043"],
      "encryptText(",
      "TSV043",
    ],
  ];
  for (const [source, codes, faultAt, run] of rows) {
    const result = insideSlice(() => candidate(source));
    assert.notEqual(result?.plan ?? null, null, source);
    assert.deepEqual(
      result!.diagnostics.map((d) => d.code),
      codes,
      source,
    );
    const ran = played(result!.plan!, "x");
    assert.deepEqual(
      typeof run === "string" ? ran.failure : ran.says,
      typeof run === "string" ? `${run}@${source.lastIndexOf(faultAt)}` : run,
      source,
    );
  }
  // (proved by a type test: no check left to warn of)
  const proved = `let v = ${OWN}\nif v is string {\n  ${password.source.replace(UNSETTLED, "v").replace("exit\n", "}\nexit\n")}`;
  const result = insideSlice(() => candidate(proved));
  assert.notEqual(result?.plan ?? null, null, proved);
  assert.deepEqual(result!.diagnostics, [], proved);
});

test("the null at a run-checked operand names what brings it and a fallback in words (V30 §13)", () => {
  // (in words, as a value of the operand's kind may lie outside its domain: `ln(0)` has no result)
  const FIX =
    "Check that 'n' is not null first, or give a fallback of the same type with 'otherwise'.";
  const source = (before: string) =>
    `let n: number? = load("n", default: null)\n${before}let x = ln(n)\nexit\n`;
  const sentences = (before: string) =>
    candidate(source(before)).diagnostics.map((d) => `${d.severity} ${d.message}`);
  assert.deepEqual(sentences(""), [
    `error 'n' must be checked for null before it is used here: 'load' on line 1 can give null. ${FIX}`,
  ]);
  assert.deepEqual(sentences("if n == null { n = 2 }\n"), [
    `warning 'n' may be null here. If it is, the Tease stops with an error at this line. ${FIX} 'n' is set inside an 'if' or another branch, so which value reaches this line depends on which branch runs.`,
  ]);
});

test("such a null after a later null, or in a list written in place beside a known kind, gets no plan (V30 §12, §13)", () => {
  const password = WITNESSES["callExpression encryptText.password"]!;
  const use = password.source.replace(UNSETTLED, "v");
  const types = WITNESSES["callExpression askImage.types"]!.source;
  for (const source of [
    `let v = ${OWN}\nif hostValue == "y" { v = null }\n${use}`,
    // (in either order)
    types.replace(UNSETTLED, `[${OWN}, ".png"]`),
    types.replace(UNSETTLED, `[".png", ${OWN}]`),
  ])
    held(source);
});

/** A stored file's reading call: its text names a stored file; text that names none, or another value, stops the run. */
function storedFile(call: "fileToBase64" | "hashFile"): Witness {
  return {
    domain: "a text, the reference of a stored file",
    source: `let d = ${call}(${UNSETTLED})\nexit\n`,
    valid: '"images/a.jpg"',
    outside: "3",
    gate: ARGUMENT,
    faultAt: `${call}(`,
    runs: [
      ["images/a.jpg", "TSR059"],
      [3, "TSV043"],
      [null, "TSV043"],
    ],
  };
}

/** Scripts whose range end or load key may be `null`: the script, the operand warned at, and the warning's code. */
const NULL_WARNINGS: readonly (readonly [string, string, "TSV010" | "TSV043"])[] = [
  ['let n: integer? = load("n", default: null)\nwait (1..=n) ms\nexit\n', "n", "TSV010"],
  ['let k: string? = load("k", default: null)\nsay load(k, default: 1)\nexit\n', "k", "TSV043"],
  // (a value nobody knows, with a default of its own)
  ['let id = 3\nlet n = load("n${id}", default: null)\nwait (n..=9) ms\nexit\n', "n", "TSV010"],
  ["let n: integer? = null\nwait (1..=n) ms\nexit\n", "n", "TSV010"],
  // (no cause is named: nothing changes the constant in the loop)
  [
    'const k: string? = load("k", default: null)\nrepeat 2 { say load(k, default: 1) }\nexit\n',
    "k",
    "TSV043",
  ],
];

test("a possible null at a range's end or as a load's key warns with what the place needs and what a null used there does, and the run stops there (V30 §6, §13, §25, #8302)", () => {
  for (const [source, at, code] of NULL_WARNINGS) {
    const { plan, diagnostics } = candidate(source);
    const needs =
      code === "TSV010"
        ? "A range needs a number at each end. If the Tease tries to make the range with null"
        : "A load needs text (string) for its key. If the Tease tries to load with null as the key";
    assert.deepEqual(
      diagnostics.map((d) => [
        d.severity,
        d.code,
        source.slice(d.span.start.offset, d.span.end.offset),
        d.message,
      ]),
      [["warning", code, at, `'${at}' may be null here. ${needs}, it stops with an error.`]],
      source,
    );
    const { session } = firstStop(plan!);
    assert.equal(session.view().failure?.code, code === "TSV010" ? "TSR027" : "TSR054", source);
  }
});

test("a range a for or randomInteger goes through keeps its own one answer (V30 §6, #8302)", () => {
  for (const use of ["for i in 1..=n { say i }", "say randomInteger((1..=n))"])
    assert.deepEqual(
      candidate(`let n: integer? = load("n", default: null)\n${use}\nexit\n`).diagnostics.map(
        (d) => [d.severity, d.code],
      ),
      [["error", "TSV010"]],
      use,
    );
});
