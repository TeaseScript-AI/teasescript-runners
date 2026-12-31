/** A command that shows buttons. */
export type ButtonCommand = "askChoice" | "askForm" | "showButton" | "showPermanentButton";

/** Whether it is an option after the button's text, a property of an object given as the button, or why it is neither. */
type Cell = { readonly option: boolean; readonly property: boolean } | { readonly absent: string };

/**
 * What a button can have, decided for every command that shows one (V30 §19 to §21, §28; #1111): the parser, the operand
 * table, the editor and `buttonProblem`, for the compiler and the runtime, read a button's options and properties here.
 */
const BUTTON_FEATURES = {
  background: {
    askChoice: { option: false, property: true },
    askForm: { option: false, property: true },
    showButton: { option: true, property: true },
    showPermanentButton: { option: true, property: true },
  },
  timeout: {
    askChoice: { absent: "A choice waits until the player answers." },
    askForm: { absent: "A time limit is the whole form's option, not a button's." },
    showButton: { option: true, property: false },
    showPermanentButton: {
      absent: "A permanent button stays until remove() on its handle takes it away.",
    },
  },
  persist: {
    askChoice: { absent: "A choice's buttons go when the player answers." },
    askForm: { absent: "A form's buttons go when the form ends." },
    showButton: {
      absent: "A button that stays while the script goes on is written with showPermanentButton.",
    },
    showPermanentButton: { option: true, property: false },
  },
  priorityInterrupt: {
    askChoice: { absent: "A choice's buttons give an answer and run no block." },
    askForm: { absent: "A form's buttons give an answer and run no block." },
    showButton: {
      absent: "A button whose block interrupts another one is written with showPermanentButton.",
    },
    showPermanentButton: { option: true, property: false },
  },
  hint: {
    askChoice: { absent: "A button has no help text. Say it before the choice." },
    askForm: { absent: "Help text belongs to the field that the player types in." },
    showButton: { absent: "A button has no help text. Say it before the button." },
    showPermanentButton: { absent: "A button has no help text. Say what the button is for." },
  },
} as const satisfies Readonly<Record<string, Readonly<Record<ButtonCommand, Cell>>>>;

type ButtonFeature = keyof typeof BUTTON_FEATURES;

/** The options `Command` takes after its button's text. */
export type ButtonOption<Command extends ButtonCommand> = Command extends ButtonCommand
  ? {
      [Feature in ButtonFeature]: (typeof BUTTON_FEATURES)[Feature][Command] extends {
        readonly option: true;
      }
        ? Feature
        : never;
    }[ButtonFeature]
  : never;

const FEATURES = Object.keys(BUTTON_FEATURES).filter(isButtonFeature);

function isButtonFeature(name: string): name is ButtonFeature {
  return Object.hasOwn(BUTTON_FEATURES, name);
}

const cellOf = (feature: ButtonFeature, command: ButtonCommand): Cell =>
  BUTTON_FEATURES[feature][command];

function isOption<Command extends ButtonCommand>(
  feature: ButtonFeature,
  command: Command,
): feature is ButtonOption<Command> {
  const cell = cellOf(feature, command);
  return "option" in cell && cell.option;
}

/** The options `command` takes after its button's text. */
export function buttonOptions<Command extends ButtonCommand>(
  command: Command,
): readonly ButtonOption<Command>[] {
  return FEATURES.filter((feature) => isOption(feature, command));
}

/** Whether an object given as a button of `command` may have the property `name`. */
export function isButtonProperty(command: ButtonCommand, name: string): boolean {
  if (name === "text") return true;
  if (!isButtonFeature(name)) return false;
  const cell = cellOf(name, command);
  return "property" in cell && cell.property;
}

/** Why a button of `command` does not have `name`, which another command's may, or `undefined`. */
export function absentButtonFeature(command: ButtonCommand, name: string): string | undefined {
  if (!isButtonFeature(name)) return undefined;
  const cell = cellOf(name, command);
  return "absent" in cell ? cell.absent : undefined;
}
