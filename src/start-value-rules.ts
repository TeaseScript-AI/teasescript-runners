import type { GlobalStatement, SpeakerDeclaration } from "./ast.js";
import type { DrawnProperty } from "./list-methods.js";

/**
 * What a start value uses that it may not, with one message whichever pass finds it (TSV055): the name pass finds
 * effects, calls, and names without a value yet, the type checker random selection, which needs the value's type. The
 * runtime gives the same message where a start value of a type that the compiler does not know selects at random
 * (TSR067). A start value is set up at the start of the session, before the story runs (ADR 0022 §6).
 */
export type StartValueUse =
  /** A command that says, asks, waits, or plays media. */
  | { readonly kind: "effect" }
  | { readonly kind: "call" }
  /** A local variable `name`; `defaulted`: in the global's `default:`, as in `global g = value, default: name`. */
  | { readonly kind: "local"; readonly name: string; readonly defaulted: boolean }
  /** A global or speaker `name` that is set up after this one. */
  | { readonly kind: "later"; readonly name: string }
  /** The global itself. */
  | { readonly kind: "itself" }
  /** A constant's `, default:`, which would assign it each time its declaration runs. */
  | { readonly kind: "default" }
  /** An element drawn from a list or set. */
  | { readonly kind: DrawnProperty }
  /** A list shown in `${...}`, which shows a random element. */
  | { readonly kind: "shownList" };

/** The global, the global constant or the speaker whose start value a message names. */
export interface StartValueOwner {
  readonly kind: "global" | "constant" | "speaker";
  readonly name: string;
}

export function startValueOwner(owner: GlobalStatement | SpeakerDeclaration): StartValueOwner {
  return {
    kind: owner.kind === "speakerDeclaration" ? "speaker" : owner.constant ? "constant" : "global",
    name: owner.name.name,
  };
}

export function startValueMessage(owner: StartValueOwner, use: StartValueUse): string {
  const name = owner.name;
  const speaker = owner.kind === "speaker";
  const constant = owner.kind === "constant";
  const subject = speaker
    ? `The properties of speaker '${name}'`
    : `The start value of ${constant ? "constant" : "global"} '${name}'`;
  const before = `${speaker ? "a speaker is set up" : "it is set"} at the start of the session, before the story runs`;
  const plain =
    "Use literals, globals declared before it, operators, and 'load' with a 'default:'.";
  // (who reads the global before its new value comes does not show here, so no value is named for it)
  const start = `Give '${name}' a start value that suits every place that reads it before its new value comes.`;
  const later =
    "it with that value, as in 'global score = 0', and assign the new value on a later line, as in 'score = points'. A value that is chosen once needs a line that runs once. Null suits only where the type allows it and those places handle null.";
  // (a later assignment, which the global's fixes name, is an error for a constant, V30 §12)
  const constantFix =
    "Use a value that is available then. For a later value, change 'global const' to 'global'.";
  const assignedFix = `${constant ? `${constantFix} ` : ""}${start} Declare ${later}`;
  switch (use.kind) {
    case "effect":
      return `${subject} cannot say, ask the player, wait, or play media: ${before}.${speaker ? "" : ` ${assignedFix}`}`;
    case "call":
      return `${subject} cannot call a function: ${before}. ${speaker ? plain : assignedFix}`;
    case "random":
    case "random()":
      return `${subject} cannot select a random element with '${use.kind === "random" ? ".random" : use.kind}': ${before}. ${constant ? assignedFix : "Pick the element in the story instead."}`;
    case "shownList":
      return `${subject} cannot show a list in '\${...}', which selects a random element: ${before}. Show one element, as in '\${items[0]}'.`;
    case "itself":
      return `${subject} cannot use '${name}' itself, which has no value yet.`;
    case "later":
      return `${subject} cannot use '${use.name}', which gets its value later: globals and speakers are set up in order, main.tease first, then the other files by path, each from top to bottom. Declare '${use.name}' before '${name}'.`;
    case "default":
      return `Constant '${name}' cannot have a 'default:', which assigns a global again each time its declaration runs: ${before}. ${constantFix}`;
    case "local":
      if (speaker)
        return `${subject} cannot use '${use.name}': a speaker is set up at the start of the session, before '${use.name}' has a value. ${plain}`;
      if (constant)
        return `Constant '${name}' cannot start with '${use.name}': ${before}, and '${use.name}' has no value yet. ${assignedFix}`;
      if (use.defaulted)
        return `The default of global '${name}' cannot use '${use.name}': it is the value '${name}' has from the start of the session, before '${use.name}' has one. Use a literal or a global declared before it.`;
      return `Global '${name}' needs a value from the start of the session, before the story runs, so it cannot start with '${use.name}'. ${start} Do that with 'default:', as in 'global score = points, default: 0', or declare ${later}`;
  }
}
