import {
  argumentShapeProblem,
  callShapeProblem,
  FIXED_PARAMETERS,
  positionalShape,
  scriptArgumentCountMessage,
  unknownNamedArgumentMessage,
} from "../../argument-rules.js";
import {
  CONVERSIONS,
  FILE_TEXT_FUNCTIONS,
  type Conversion,
  type ValueConversion,
} from "../../conversions.js";
import type { ConversionName } from "../../language-facts.js";
import { copySpan } from "../../plan/source-location.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../source.js";
import { escapeMarkupFix, textOperandMessage } from "../../text-operand-rules.js";
import { describeValue, valueKindOf } from "../../values/value-kinds.js";
import { escapedMarkupLength, escapeMarkup } from "../../message-markup.js";
import { fault, ownFault, RuntimeFault } from "../errors.js";
import { RandomControlSignal } from "../random/random-control.js";
import {
  admitExternalValue,
  findRuntimeIdentity,
  SerializableValueError,
} from "./serializable-values.js";
import type {
  SerializableRuntimeValue,
  SerializableScriptReference,
} from "../../values/value-shapes.js";
import { textSha256 } from "./sha256.js";
import type { ScriptFiles } from "./script-files.js";
import { checkTextLength, messageText, textLengthLimit } from "./text-length.js";
import { isDict, isList, isSet } from "../../values/value-predicates.js";
import { isVisibleScalar, quotedText } from "./value-text.js";
import { cannotConvert, describeShownValue } from "./value-types.js";

// Built-in functions whose rules the runtime library uses: `hashText`, `script`, why a conversion
// without `default:` fails, a host function's call, and `escapeMarkup`.

type SourceSpan = RichSourceSpan | PlanSourceLocation;

/**
 * The failure of a conversion that gave no result and has no `default:`: a conversion of a value fails with a fix
 * (`TSR058`), any other gives its default or fails as it runs. `label` gives the argument as the source writes it, or
 * `null`, read only for the fix.
 */
export function conversionRefusal(
  name: ConversionName,
  positional: readonly SerializableRuntimeValue[],
  label: () => string | null,
  span: SourceSpan,
): RuntimeFault {
  const conversion: Conversion = CONVERSIONS[name];
  const pair = positional.length === 2 ? conversion.pair : undefined;
  if (conversion.takes !== "value")
    return ownFault("TSR035", `${name}(...) gave no result and has no default:.`, span);
  if (pair !== undefined)
    return fault(
      "TSR058",
      `${name}(${pair.join(", ")}) combines a ${pair[0]} and a ${pair[1]}, not ${describeValue(positional[0]!)} and ${describeValue(positional[1]!)}.`,
      span,
    );
  return fault("TSR058", conversionFailure(name, conversion, positional[0]!, label()), span);
}

/**
 * Why `value` does not convert, and what to do: a comparison for `toBoolean` of a number or text, `join()` for a
 * collection of shown values, and otherwise a `default:` fallback. The compiler gives the first part, `cannotConvert`,
 * for text it can see.
 */
function conversionFailure(
  name: ConversionName,
  conversion: ValueConversion,
  value: SerializableRuntimeValue,
  label: string | null,
): string {
  // The code of a fix names the argument as the source writes it, a name or a member, and replaces the call: a
  // comparison in parentheses, as it may stand next to another operator, as in `toBoolean(n) == true`. Without a name,
  // the fix is in words.
  const fallback = " Give a fallback with 'default:' if the value may not convert.";
  const shown = describeShownValue(value);
  // `toBoolean` keeps 1, 0, and other texts invalid: an explicit comparison says what the script means.
  if (conversion.result === "boolean" && typeof value !== "string")
    return typeof value === "number"
      ? `${name}(...) converts ${conversion.converts}, not the number ${shown}. ${label === null ? "Compare the number with 0 instead." : `Compare the number instead, such as '(${label} != 0)'.`}`
      : `${name}(...) converts ${conversion.converts}, not ${shown}.${fallback}`;
  const failed = cannotConvert(name, conversion, value);
  if (typeof value === "string" && conversion.result === "boolean")
    return `${failed} ${label === null ? "Compare the text using '==' instead." : `Compare the text instead, such as '(${label} == ${quotedText(messageText(value))})'.`}`;
  if (conversion.kinds === "shown" && (isList(value) || isSet(value) || isDict(value))) {
    const items = isDict(value) ? value.entries.map((entry) => entry.value) : value.items;
    if (items.every(isVisibleScalar)) {
      const join = isSet(value) ? ".toList().join()" : isDict(value) ? ".values.join()" : ".join()";
      return `${failed} ${
        label !== null
          ? `Use '${label}${join}' to combine its ${isDict(value) ? "values" : "elements"} as text.`
          : isSet(value)
            ? "Copy the set into a list with toList(), then call join() on that list to combine its elements as text."
            : isDict(value)
              ? "Call join() on the values of the dict to combine them as text."
              : "Call join() on the list to combine its elements as text."
      }`;
    }
  }
  return `${failed}${fallback}`;
}

/** `hashText(text)` (V30 §13): the SHA-256 of the text's UTF-8 bytes. */
export function hashedText(
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): string {
  const problem = callShapeProblem(
    "hashText",
    FILE_TEXT_FUNCTIONS.get("hashText")!,
    positional.length,
    Object.keys(named),
    false,
  );
  if (problem !== undefined) throw fault("TSR028", problem.message, span);
  const text = positional[0]!;
  if (typeof text !== "string")
    throw fault("TSV043", textOperandMessage("hashText", describeValue(text)), span);
  return textSha256(text);
}

/** `script(path)`: a reference to a file of `files`, from its top, which a transfer checks when it uses it. */
export function scriptReference(
  files: ScriptFiles,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): SerializableScriptReference {
  // The number first, then a name, as the compiler reports them.
  if (positional.length !== 1)
    throw fault("TSR028", scriptArgumentCountMessage(positional.length), span);
  const unknown = Object.keys(named)[0];
  if (unknown !== undefined)
    throw fault("TSR028", unknownNamedArgumentMessage("script", unknown, []), span);
  const path = positional[0]!;
  if (typeof path !== "string")
    throw fault(
      "TSR058",
      `script(...) takes the file path as text (string), not ${describeValue(path)}.`,
      span,
    );
  return files.known({ kind: "script", path });
}

/**
 * `TSR011`: `name`, called, is no function the session has; `bound`, when given, is the value of a binding of that
 * name, which the message shows.
 */
export function uncallableName(
  name: string,
  bound: SerializableRuntimeValue | undefined,
  span: SourceSpan,
): RuntimeFault {
  return fault(
    "TSR011",
    `'${name}' is ${bound === undefined ? "not a function the Playroom provides" : `${describeShownValue(bound)}, not a function`}, so it cannot be called. Call a function by its name instead.`,
    span,
  );
}

/** The record a host function is called with, all frozen. */
export function capabilityCall(
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: SourceSpan,
): RuntimeCapabilityCall {
  return Object.freeze({
    positional: Object.freeze(positional),
    named: Object.freeze(named),
    span: copySpan(span),
  });
}

/**
 * What the built-in `name` gave, run by `called`, as a copy the script can hold, each duration in it made whole (#4130).
 * A host function's failure is `TSR012` with its message (`host`); a core built-in's own failure keeps its code; a
 * cyclic-value error thrown while it runs is `TSR031`. A returned value a script cannot hold, a cycle included, is
 * `TSR013`, as is a handle or speaker reference, which only the engine creates.
 */
export function builtinReturn(
  name: string,
  host: boolean,
  files: ScriptFiles,
  called: () => SerializableRuntimeValue,
  span: SourceSpan,
): SerializableRuntimeValue {
  let returned: SerializableRuntimeValue;
  try {
    returned = called();
  } catch (error) {
    // A pause, or the host's decision callback failing, is not the builtin's failure.
    if (error instanceof RandomControlSignal) throw error;
    if (error instanceof SerializableValueError) {
      const code = error.code === "cyclic" ? "TSR031" : "TSR013";
      throw invalidReturn(code, name, error.message, span);
    }
    // A text that would be too long fails as it does anywhere else.
    if (error instanceof RuntimeFault && error.code === "TSR084") throw error;
    // A core built-in's own failure keeps its code and already says what to do; a host's comes with the built-in's
    // name.
    if (!host && error instanceof RuntimeFault) throw error;
    const message = messageText(error instanceof Error ? error.message : String(error)).trim();
    const reason = message === "" ? "" : `: ${/[.!?…]$/u.test(message) ? message : `${message}.`}`;
    throw fault(
      "TSR012",
      `The built-in function '${name}' failed${reason === "" ? "." : reason} Check the values the script passes to '${name}'. If they are correct, this may be a fault in the Playroom.`,
      span,
    );
  }
  const admitted = admitExternalValue(returned, files);
  if (admitted.failure !== null) throw invalidReturn("TSR013", name, admitted.failure, span);
  // EVIDENCE: validation: admitExternalValue accepted the returned value and gave its whole copy.
  const copied = admitted.value as SerializableRuntimeValue;
  // Handles and speaker references name records that only the runtime creates; a host cannot hand one out.
  const identity = findRuntimeIdentity(copied);
  if (identity !== null) {
    const kind = describeValue(identity);
    throw ownFault(
      "TSR013",
      `The built-in function '${name}' returned a value that contains ${kind}. Only the engine creates ${kind.replace(/^an? /u, "")}s, so a built-in cannot return one.`,
      span,
    );
  }
  return copied;
}

/** The host built-in `name` returned a value that a script cannot hold, for `reason`. */
function invalidReturn(
  code: "TSR013" | "TSR031",
  name: string,
  reason: string,
  span: SourceSpan,
): RuntimeFault {
  return ownFault(
    code,
    `The built-in function '${name}' returned a value that a script cannot hold: ${reason.replace(/[.]$/u, "")}.`,
    span,
  );
}

/** `escapeMarkup(text)` (the platform prelude): the text with each markup character escaped. */
export function escapedMarkup(call: RuntimeCapabilityCall): string {
  const parameters = FIXED_PARAMETERS.get("escapeMarkup")!;
  const problem = argumentShapeProblem(
    "escapeMarkup",
    positionalShape(parameters),
    call.positional.length,
    Object.keys(call.named),
    parameters.length > 0,
  );
  if (problem !== undefined) throw fault("TSR028", problem.message, call.span);
  const text = call.positional[0]!;
  if (typeof text !== "string")
    throw fault(
      "TSV043",
      textOperandMessage(
        "escapeMarkup",
        describeValue(text),
        escapeMarkupFix(valueKindOf(text), isList(text) && text.items.every(isVisibleScalar)),
      ),
      call.span,
    );
  // Escaping puts a backslash before some characters, so only a text that could get too long is measured first.
  if (text.length * 2 > textLengthLimit())
    checkTextLength(escapedMarkupLength(text), "escapeMarkup", call.span);
  return escapeMarkup(text);
}

export interface RuntimeCapabilityCall {
  readonly positional: readonly SerializableRuntimeValue[];
  readonly named: Readonly<Record<string, SerializableRuntimeValue>>;
  readonly span: RichSourceSpan;
}

export type RuntimeBuiltinFunction = (call: RuntimeCapabilityCall) => SerializableRuntimeValue;
