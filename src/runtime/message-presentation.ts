import { markupColorProblem, messageColorProblem, normalizeColor } from "../color.js";
import type { RejectedColorTag } from "../message-markup.js";
import { isMessagePresentationOption, type MessagePresentation } from "../message-presentation.js";
import type { SourceSpan } from "../source.js";
import { PLAYER } from "../speaker-terms.js";
import type { RuntimeSnapshot, RuntimeSpeakerSnapshot } from "./snapshot/state.js";
import type { SerializableRuntimeValue } from "../values/value-shapes.js";
import { isObject } from "../values/value-predicates.js";
import { RuntimeFault } from "./errors.js";
import { messageText } from "./values/text-length.js";
import { describeShownValue, shownChoice } from "./values/value-types.js";

/** Where a colour that falls back reports it: a `TSW021` warning's message, at the place of the say or write. */
type ColorWarning = (message: string) => void;

/**
 * A message's colour read where the script runs: its normalized form, or `null`, the next default, for none or for a
 * value `normalizeColor` rejects, which `warn` reports with the compile check's sentence and what shows instead (#423).
 */
function runtimeColor(
  value: SerializableRuntimeValue | undefined,
  name: "color" | "background",
  warn: ColorWarning | null,
): string | null {
  if (value === undefined || value === null) return null;
  const normalized = normalizeColor(value);
  if (normalized === null)
    warn?.(
      `${messageColorProblem(name, value, shownChoice(value))} This message shows its next default ${name} instead.`,
    );
  return normalized;
}

/** The `TSW021` message of each markup colour tag `rejected` names: its text shows the colour around it. */
export function rejectedColorTagWarnings(rejected: readonly RejectedColorTag[]): string[] {
  return rejected.map(
    (tag) =>
      `${markupColorProblem(`'${messageText(tag.written)}'`, tag.name, tag.color)} Its text shows the colour around it instead.`,
  );
}

/**
 * The presentation of a message with the presentation `explicit` by `speaker`. A colour that falls back, the speaker's
 * `color` too, warns through `warn`, or nowhere where it is `null`; the name's read (`outputSpeakerOf`) gives no warning
 * (#5304).
 */
export function resolveMessagePresentation(
  explicit: SerializableRuntimeValue,
  speaker: RuntimeSpeakerSnapshot | null,
  span: SourceSpan,
  warn: ColorWarning | null,
): MessagePresentation {
  const property = (name: string) =>
    speaker?.properties.find((item) => item.name === name)?.value ?? null;
  const options = fields(explicit, span);
  const mode = options.get("kind") ?? property("presentation") ?? "bubble";
  if (mode !== "bubble" && mode !== "prose") throw invalid(notPresentationMode(mode), span);
  const defaults = fields(property(mode), span);
  for (const name of defaults.keys()) {
    if (!isMessagePresentationOption(mode, name)) throw invalid(noOption(mode, name), span);
  }
  for (const name of options.keys()) {
    if (name !== "kind" && !isMessagePresentationOption(mode, name))
      throw invalid(noOption(mode, name), span);
  }
  const position = options.get("position") ?? defaults.get("position") ?? null;
  const align = options.get("align") ?? defaults.get("align") ?? null;
  if (position !== null && position !== "left" && position !== "center" && position !== "right")
    throw invalid(notSide("position", position), span);
  if (align !== null && align !== "left" && align !== "center" && align !== "right")
    throw invalid(notSide("align", align), span);
  const font = options.get("font") ?? defaults.get("font") ?? property("font");
  if (font !== null && typeof font !== "string")
    throw invalid(
      `A message's font must be text (string), but this is ${describeShownValue(font)}.`,
      span,
    );
  const color =
    runtimeColor(options.get("color"), "color", warn) ??
    runtimeColor(defaults.get("color"), "color", warn) ??
    runtimeColor(property("color"), "color", warn);
  const background =
    runtimeColor(options.get("background"), "background", warn) ??
    runtimeColor(defaults.get("background"), "background", warn);
  return Object.freeze({ kind: mode, position, align, font, color, background });
}

function fields(
  value: SerializableRuntimeValue,
  span: SourceSpan,
): Map<string, SerializableRuntimeValue> {
  if (value === null) return new Map();
  if (!isObject(value))
    throw invalid(
      `Message presentation options must be an object, such as { position: "right" }, but this is ${describeShownValue(value)}.`,
      span,
    );
  return new Map(value.properties.map((property) => [property.name, property.value]));
}

function invalid(message: string, span: SourceSpan): RuntimeFault {
  return new RuntimeFault("TSR050", message, span);
}

/** Why `mode` is no presentation (`TSR050`), at a message and where a speaker's `presentation` is set (V30 §37). */
export function notPresentationMode(mode: SerializableRuntimeValue): string {
  return `A message's presentation must be "bubble" or "prose", but this is ${shownChoice(mode)}.`;
}

function noOption(mode: "bubble" | "prose", name: string): string {
  return `A ${mode} message has no '${name}' option. Remove it.`;
}

function notSide(name: "position" | "align", value: SerializableRuntimeValue): string {
  return `A message's ${name} must be "left", "center", or "right", but this is ${shownChoice(value)}.`;
}

/**
 * The presentation of the player's answer to a button or ask: the player's own, resolved as for a message of `player`
 * without options. Where the player's options would fail such a message (TSR050), the answer takes the Playroom's
 * defaults instead, and `warn` gives `TSW022` with that refusal (#5356). Colours that fall back give `TSW021` (#5294);
 * they are read after every check that fails, so only a presentation that shows gives colour warnings.
 */
export function answerPresentation(
  player: RuntimeSpeakerSnapshot | null,
  span: SourceSpan,
  warn: ((code: "TSW021" | "TSW022", message: string) => void) | null,
): MessagePresentation {
  try {
    return resolveMessagePresentation(
      null,
      player,
      span,
      warn === null ? null : (message) => warn("TSW021", message),
    );
  } catch (error) {
    if (!(error instanceof RuntimeFault)) throw error;
    warn?.(
      "TSW022",
      `The player's answer cannot take the player speaker's style. ${error.message} The answer shows the default style instead.`,
    );
    return resolveMessagePresentation(null, null, span, null);
  }
}

/**
 * `answerPresentation` of the `player` speaker among a session's `speakers`, or of none when it has no such speaker,
 * for a host's query, which never warns.
 */
export function sessionAnswerPresentation(
  state: Pick<RuntimeSnapshot, "speakers">,
  span: SourceSpan,
): MessagePresentation {
  return answerPresentation(
    state.speakers.find((speaker) => speaker.identifier === PLAYER) ?? null,
    span,
    null,
  );
}
