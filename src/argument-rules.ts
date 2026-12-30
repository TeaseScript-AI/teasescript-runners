import type { CallShape } from "./conversions.js";

/**
 * Rules of a call's arguments, each with one message: compile error `TSV020` for their number and form, `TSV022` for a
 * name the callee does not take, `TSV024` for a value it needs. The runtime checks built-ins and methods again, for a
 * plan this compiler did not check or a receiver of unknown type: `TSR028`, or `TSR015` for a name given to a method of
 * text, a list, or a set, with the same message, but for the `tooMany` of a numeric or random function.
 */

/** What a callee takes, as in `no arguments`, `1 argument (text)`, or `1 to 2 arguments (start, end)`. */
export function argumentsTaken(names: readonly string[], required = names.length): string {
  if (names.length === 0) return "no arguments";
  const count =
    required === names.length
      ? `${required} argument${required === 1 ? "" : "s"}`
      : `${required} to ${names.length} arguments`;
  return `${count} (${names.join(", ")})`;
}

/**
 * A call of `callee` with a number of arguments without a name that it does not take: `takes` says what it takes, as
 * `argumentsTaken` does, and `fix`, when given, how to write the call or what else the callee takes.
 */
export function argumentCountMessage(
  callee: string,
  takes: string,
  received: number,
  fix?: string,
): string {
  return `${callee}() takes ${takes}, received ${received}.${fix === undefined ? "" : ` ${fix}`}`;
}

/**
 * A named argument `name` that `callee` does not take. `names` are the names it takes; a callee that takes none takes
 * its arguments without names, or no arguments at all when `positional` is false.
 */
export function unknownNamedArgumentMessage(
  callee: string,
  name: string,
  names: readonly string[],
  positional = true,
): string {
  if (names.length === 0)
    return `${callee}() takes ${positional ? "its arguments without names" : "no arguments"}. Remove '${name}:'.`;
  return `${callee}() has no parameter '${name}'. ${namedArgumentsListed(names)}`;
}

/** The named arguments that a callee takes, one at least, as a sentence. */
export function namedArgumentsListed(names: readonly string[]): string {
  const quoted = names.map((one) => `'${one}:'`);
  return quoted.length === 1
    ? `Its only named argument is ${quoted[0]}.`
    : `Its named arguments are ${quoted.length === 2 ? quoted.join(" and ") : `${quoted.slice(0, -1).join(", ")}, and ${quoted.at(-1)}`}.`;
}

/**
 * A call written as `form` without the `default:` it needs: `when` says what the default is for, and `fix` what to do
 * instead of a default that is never needed.
 */
export function missingDefaultMessage(
  form: string,
  when: string,
  fix = "Add one, such as 'default: null'.",
): string {
  return `'${form}' needs a 'default:' ${when}. ${fix}`;
}

/**
 * A command that takes `what` first, without a name, and every other argument by name, such as `showPopup` or
 * `exportText`, called another way; `example` is a call of the right form.
 */
export function leadingArgumentMessage(callee: string, what: string, example: string): string {
  return `${callee}() takes ${what} first, without a name, and every other argument by name, as in '${example}'.`;
}

/** A command whose `name` is given both without a name and as `name:`. */
export function leadingArgumentTwiceMessage(callee: string, name: string): string {
  return `${callee}() takes one ${name}: give it without a name or as '${name}:', not both.`;
}

/** An option `name` of `callee`, described as `given`, that is not true or false. */
export function booleanOptionMessage(callee: string, name: string, given: string): string {
  return `'${name}:' of ${callee}(...) takes true or false (boolean), not ${given}.`;
}

/** A call of `callee` without `what` it needs, such as `a value for 'a'`; `fix` says how to give it. */
export function missingArgumentMessage(callee: string, what: string, fix: string): string {
  return `${callee}() needs ${what}. ${fix}`;
}

/** A problem with the names or the number of a call's arguments; `name` is the name the callee does not take. */
export type ArgumentProblem =
  | { readonly kind: "unknownNamedArgument"; readonly name: string; readonly message: string }
  | { readonly kind: "argumentCount"; readonly message: string };

/** What a callee takes: `count` arguments without a name, which `takes` says as `argumentsTaken` does, and `names`. */
export interface ArgumentShape {
  readonly count: number;
  readonly takes: string;
  readonly names: readonly string[];
}

/** The shape of a callee that takes no arguments, such as a timer's `pause()`. */
export const NO_ARGUMENTS: ArgumentShape = { count: 0, takes: argumentsTaken([]), names: [] };

/**
 * The shape of a callee that takes `parameters` without a name, and `names`; `takes` is spelled only where it is read.
 * `count` and `takes` are getters of its class, so a spread (`{ ...shape }`) or a JSON write of it lacks both.
 */
export function positionalShape(
  parameters: readonly string[],
  names: readonly string[] = [],
): ArgumentShape {
  return new PositionalShape(parameters, names);
}

class PositionalShape implements ArgumentShape {
  readonly #parameters: readonly string[];
  public readonly names: readonly string[];
  public constructor(parameters: readonly string[], names: readonly string[]) {
    this.#parameters = parameters;
    this.names = names;
  }
  public get count(): number {
    return this.#parameters.length;
  }
  public get takes(): string {
    return argumentsTaken(this.#parameters);
  }
}

/**
 * The first problem with the names and the number of a call's arguments, as the compiler reports it first: the first of
 * `named` that `shape` does not take, then `received` arguments without a name where it takes another number.
 * `positional` is as for `unknownNamedArgumentMessage`. `undefined` when the arguments fit.
 */
export function argumentShapeProblem(
  callee: string,
  shape: ArgumentShape,
  received: number,
  named: readonly string[],
  positional = true,
): ArgumentProblem | undefined {
  const unknown = named.find((name) => !shape.names.includes(name));
  if (unknown !== undefined)
    return {
      kind: "unknownNamedArgument",
      name: unknown,
      message: unknownNamedArgumentMessage(callee, unknown, shape.names, positional),
    };
  if (received === shape.count) return undefined;
  return { kind: "argumentCount", message: argumentCountMessage(callee, shape.takes, received) };
}

/** The names that a call of `shape` (see `CallShape`) takes: `default:` and `files:` where it takes them. */
export function callShapeNames(shape: CallShape): readonly string[] {
  return [...(shape.fallback === null ? [] : ["default"]), ...(shape.files ? ["files"] : [])];
}

/**
 * What each named argument of `shape` is for, then its `tooMany`: true whatever the values and the place of the call,
 * since neither is known to take the option where arguments are counted. `undefined` for a callee without either, and
 * for one with a `pair`, whose `default:` is no help to two values that are combined.
 */
function callShapeOptions(shape: CallShape): string | undefined {
  if (shape.pair !== undefined) return undefined;
  const options = [
    ...(shape.fallback === null
      ? []
      : [
          `The named argument 'default:' takes the result for ${shape.fallback.required ?? `a ${shape.parameter} that does not convert`}.`,
        ]),
    ...(shape.files
      ? [
          "The named argument 'files:' takes true or false (boolean): whether stored files are converted to or from data URLs.",
        ]
      : []),
    ...(shape.tooMany === undefined ? [] : [shape.tooMany]),
  ];
  return options.length === 0 ? undefined : options.join(" ");
}

/**
 * The first problem with a call of `shape` (see `CallShape`), as the compiler reports it first: the first of `named`
 * that it does not take, then `received` positional arguments where it takes one, or the two of its pair, then a
 * `default:` that it needs and that the call leaves out (`defaulted` false). `undefined` when the call fits.
 */
export function callShapeProblem(
  callee: string,
  shape: CallShape,
  received: number,
  named: readonly string[],
  defaulted: boolean,
): ArgumentProblem | undefined {
  const names = callShapeNames(shape);
  const unknown = named.find((name) => !names.includes(name));
  if (unknown !== undefined)
    return {
      kind: "unknownNamedArgument",
      name: unknown,
      message: unknownNamedArgumentMessage(callee, unknown, names),
    };
  const required = shape.fallback?.required ?? null;
  if (received !== 1 && (shape.pair === undefined || received !== 2))
    return {
      kind: "argumentCount",
      message: argumentCountMessage(
        callee,
        `1 argument (${shape.parameter})${required === null ? "" : " and a 'default:'"}${shape.pair === undefined ? "" : ` or 2 (${shape.pair.join(", ")})`}`,
        received,
        received > 1 ? callShapeOptions(shape) : undefined,
      ),
    };
  if (required === null || defaulted) return undefined;
  return {
    kind: "argumentCount",
    message: missingDefaultMessage(
      `${callee}(${shape.parameter}, default: value)`,
      `for ${required}`,
    ),
  };
}

/** The parameters of the built-ins that take a fixed number of positional arguments and no names (V30 §7, §8). */
export const FIXED_PARAMETERS: ReadonlyMap<string, readonly string[]> = new Map([
  ["escapeMarkup", ["text"]],
]);

/** The path parameter of `script(path)` (V30 §29). */
export const SCRIPT_PARAMETERS: readonly string[] = ["path"];

/** The argument count message of `script(...)`, which takes a path (V30 §29). */
export function scriptArgumentCountMessage(received: number): string {
  return argumentCountMessage("script", argumentsTaken(SCRIPT_PARAMETERS), received);
}

/** What `get` reads with a `default:`: an index of a list, a key of a dict, or either, where the compiler knows neither. */
export type GetReceiver = "list" | "dict" | "either";

const GET_TEXTS = {
  list: {
    reads: "index",
    when: "for an index the list does not have",
    fix: "Read an element that must exist as 'list[index]'.",
  },
  dict: {
    reads: "key",
    when: "for a missing key",
    fix: "Read a key that must exist as 'dict[key]'.",
  },
  either: {
    reads: "index or key",
    when: "for an index or key the value does not have",
    fix: "Read one that must exist as 'value[index]'.",
  },
} as const;

/**
 * The first problem with the arguments of `get(index or key, default: value)` (#844), which takes one index or key and a
 * `default:`; `named` are the names of the call, `default` among them.
 */
export function getArgumentsProblem(
  receiver: GetReceiver,
  received: number,
  named: readonly string[],
): ArgumentProblem | undefined {
  const unknown = named.find((name) => name !== "default");
  if (unknown !== undefined)
    return {
      kind: "unknownNamedArgument",
      name: unknown,
      message: unknownNamedArgumentMessage("get", unknown, ["default"]),
    };
  if (received === 1 && named.length === 1) return undefined;
  const { reads, when, fix } = GET_TEXTS[receiver];
  return {
    kind: "argumentCount",
    message:
      received === 1 && named.length === 0
        ? missingDefaultMessage(`get(${reads}, default: value)`, when, fix)
        : argumentCountMessage("get", `1 argument (${reads}) and a 'default:'`, received),
  };
}
