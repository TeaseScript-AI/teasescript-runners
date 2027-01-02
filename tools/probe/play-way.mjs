// What `probe.mjs --play` says of an answer that a request refused: what that request does take, by its own labels.

/** How many labels a refusal names. */
const NAMED = 6;
/** A value that a field of each kind takes, for a form answered with none of its fields. */
const SAMPLES = {
  text: "Bo",
  integer: "4",
  number: "4.5",
  date: "2026-10-04",
  time: "18:30",
  datetime: "2026-10-04T18:30",
};
/** What answers the requests that no text answers, or only a skip: a dialog to close, and a picture to give. */
const PAYLOADS = {
  export: '{"kind": "close"}',
  image: '{"kind": "image", "reference": "photo-1"}',
  capture: '{"kind": "captured", "media": {"kind": "image", "reference": "photo-1"}}',
};

/** `; taken here: ` and the texts that answer `action`, a few of them, or nothing where none stands there to name. */
export function takenHere({ kind, ui }) {
  const texts = textsOf(ui);
  // (a text that two buttons show answers nothing)
  const alone = texts.filter((text) => texts.indexOf(text) === texts.lastIndexOf(text));
  const named = alone.slice(0, NAMED).map((text) => JSON.stringify(text));
  if (alone.length > NAMED) named.push(`and ${alone.length - NAMED} more`);
  const payload = PAYLOADS[ui?.kind ?? kind];
  if (payload !== undefined) named.push(payload);
  return named.length === 0 ? "" : `; taken here: ${named.join(", ")}`;
}

function textsOf(ui) {
  switch (ui?.kind) {
    case "form":
      return [ui.submit, ui.cancel, ...ui.fields].filter(Boolean).map(({ text }) => text);
    case "choice":
      return ui.options.map(({ text }) => text);
    case "button":
      return [ui.text];
    case "popup":
      return [ui.buttonText];
    case "image":
      return ui.allowSkip ? ["Skip"] : [];
    default:
      return [];
  }
}

/** Whether `payload` is one of the two that a form takes whole. */
export const endsForm = (payload) =>
  ["submit", "cancel"].some((kind) => JSON.stringify(payload) === JSON.stringify({ kind }));

/**
 * How the form of `action` is answered as `given` means it: the answers for the fields that it names, by id or label,
 * with a sample for each other field that still needs a value, or, where it names none, a sample for every field.
 */
export function formWay(action, given) {
  const { ui, form } = action;
  const valueOf = ({ id, text }) => given?.[id] ?? given?.[text];
  const isNamed = (field) => valueOf(field) !== undefined && valueOf(field) !== null;
  const isMissing = ({ optional }, at) => !optional && form.values[at] === null;
  const shown = ui.fields.some(isNamed)
    ? ui.fields.filter((field, at) => isNamed(field) || isMissing(field, at))
    : ui.fields;
  const isChoice = ({ kind }) => SAMPLES[kind] === undefined;
  const answers = shown.flatMap((field) => {
    const value = valueOf(field);
    if (isChoice(field)) return Array(pressesTo(action, field, value)).fill(field.text);
    const isTyped = ["string", "number"].includes(typeof value);
    return [field.text, String(isTyped ? value : (field.min ?? field.max ?? SAMPLES[field.kind]))];
  });
  const list = [...answers, ui.submit.text].map((text) => JSON.stringify(text)).join(", ");
  const steps = shown.some(isChoice) ? " (a choice's label steps it to its next option)" : "";
  return `a form is answered field by field: [${list}]${steps}`;
}

/** How many presses take the choice `field` to `value`, an option's value or text; one where it is none of these. */
function pressesTo(action, field, value) {
  const values = field.options?.map((option) => [option.value, option.text]) ?? [[false], [true]];
  const wanted = values.findIndex((option) => option.includes(value));
  if (wanted < 0) return 1;
  return (wanted - optionAt(action, field) + values.length) % values.length;
}

/** The place of the option that the choice `field` stands at. */
export function optionAt({ ui, form }, field) {
  const held = form.values[ui.fields.indexOf(field)];
  // (a boolean holds its value, whichever of its options was written first)
  if (field.kind === "boolean" && field.options)
    return field.options.findIndex(({ value }) => value === held);
  return Number(held);
}
