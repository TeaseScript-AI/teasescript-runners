// What the search tries at any question, before a script has shown what it compares an answer with. Another kind of try
// is another row here: a text to type, a time to take, a way to fill a form.
import type { FormUi } from "../src/plan/model.js";
import { statesOf } from "./acts.js";
import type { Input, Payload } from "./world.js";

/** By the kind of a question or of a field. */
export const TYPED: Readonly<Record<string, readonly string[]>> = {
  text: ["test", "x", "7919", ""],
  number: ["-1", "0", "1", "0.5", "7", "1000000", "999999999999999"],
  date: ["2026-10-02", "2000-02-29", "2031-12-31"],
  time: ["00:00", "09:30", "23:59"],
  datetime: ["2026-10-02T12:00", "2000-02-29T00:00", "2031-12-31T23:59"],
};

/** How long a player takes before an answer, whatever the script compares. */
export const PAUSES_MS: readonly number[] = [10_000, 120_000];

/** How a player fills a form. */
interface Fill {
  /** Which of so many options each choice gets; `null` leaves it as it is. */
  readonly choice: (options: number, draw: () => number) => number | null;
  /** What all choices of the form have in common, where that is the point of it. */
  readonly alike?: string;
}

const byChance: Fill = {
  choice: (options, draw) => (draw() < 0.3 ? null : Math.floor(draw() * options)),
};
/** A form can want answers that fit together, which chance hardly ever gives where there are many. */
const FILLS: readonly Fill[] = [
  byChance,
  byChance,
  byChance,
  byChance,
  { choice: () => 0, alike: "every choice the first" },
  {
    choice: (options) => Math.min(1, options - 1),
    alike: "every choice the second, if it has one",
  },
];

/** `ui` filled in one way; `suited` are texts that may suit this question, beside `TYPED`. */
function filled(
  ui: FormUi,
  { choice, alike }: Fill,
  suited: readonly string[],
  draw: () => number,
): Input {
  const edits: Payload[] = [];
  const words = alike === undefined ? [] : [alike];
  for (const field of ui.fields) {
    const fieldId = field.id;
    const states = statesOf(field);
    if (states !== null) {
      const optionIndex = choice(states.length, draw);
      if (optionIndex === null) continue;
      edits.push({ kind: "select", fieldId, optionIndex });
      if (alike === undefined) words.push(`${fieldId}: option ${optionIndex + 1}`);
      continue;
    }
    if (draw() < 0.3) continue;
    const kind = field.kind === "integer" ? "number" : field.kind;
    const limits = "min" in field ? [field.min, field.max] : [];
    const bounds = limits.filter((limit) => limit !== null).map(String);
    const texts = [...(TYPED[kind] ?? TYPED.text!), ...suited, ...bounds, ...bounds];
    const text = texts[Math.floor(draw() * texts.length)]!;
    edits.push(
      { kind: "edit", fieldId },
      { kind: "draft", fieldId, text },
      { kind: "commit", fieldId },
    );
    words.push(`${fieldId}: ${text}`);
  }
  return { do: "form", key: `fill the form (${words.join(", ") || "as it is"})`, edits };
}

/** `ui` filled in each way that can bring something: only several choices must fit together. */
export function formsOf(ui: FormUi, suited: readonly string[], draw: () => number): Input[] {
  const choices = ui.fields.filter((field) => statesOf(field) !== null).length;
  const fills = FILLS.filter(({ alike }) => alike === undefined || choices > 1);
  return fills.map((fill) => filled(ui, fill, suited, draw));
}
