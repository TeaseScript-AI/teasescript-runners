import type { DiagnosticSeverity } from "./diagnostics.js";

/**
 * The passes and components that report diagnostics, runtime failures, and checkpoint errors, as
 * `docs/DIAGNOSTICS.md#owners` describes them.
 */
export type DiagnosticOwner =
  | "lexer"
  | "parser"
  | "name pass"
  | "type checker"
  | "compiler"
  | "lowering"
  | "plan analysis"
  | "plan validation"
  | "runtime"
  | "checkpoint";

/**
 * A code that more than one owner reports: one problem, which each owner finds in another place and reports with the
 * same text. Two problems need a code each (`IMPLEMENTATION-AND-REVIEW.md`, "One home for each language rule").
 */
export interface SharedDiagnosticCode {
  /** What each owner reports, in the order of the owners. */
  readonly parts: readonly string[];
}

/** What the registry records for one code. */
export interface DiagnosticCodeInfo {
  /** The passes or components that report the code: one, or several with {@link shared}. */
  readonly owners: readonly [DiagnosticOwner, ...DiagnosticOwner[]];
  /**
   * The severities that the code is reported with: one, or both for a rule that is an error where the compiler proves
   * the problem and a warning where the script checks it when it runs, or where V30 makes a case a warning (TSV039's
   * literal `null` or blank prefill).
   */
  readonly severities: readonly [DiagnosticSeverity, ...DiagnosticSeverity[]];
  /** A short title, as the code's row in its document shows it. */
  readonly title: string;
  /** The document and section that explain the code, from the repository root. */
  readonly docs: string;
  readonly shared?: SharedDiagnosticCode;
  /** No longer reported. The code stays registered so that it is never given to another problem. */
  readonly retired?: true;
}

const DOCS = {
  lexer: "docs/DIAGNOSTICS.md#lexer-tsl",
  parser: "docs/DIAGNOSTICS.md#parser-tsp",
  header: "docs/DIAGNOSTICS.md#file-header-tsh",
  values: "docs/DIAGNOSTICS.md#names-types-and-values-tsv",
  tags: "docs/DIAGNOSTICS.md#tags-tst",
  compiler: "docs/DIAGNOSTICS.md#compiler-tsc",
  runtime: "docs/runtime/ERRORS.md#code-catalog",
  checkpoint: "docs/runtime/FORMATS.md#checkpoint-boundary",
} as const;

/** One code's entry: its owners, its severity or both severities, its title, and its documentation. */
function entry<const O extends DiagnosticCodeInfo["owners"], const S extends DiagnosticSeverity>(
  owners: O,
  severity: S | readonly [S, S],
  title: string,
  docs: string,
): {
  readonly owners: O;
  readonly severities: readonly [S, ...S[]];
  readonly title: string;
  readonly docs: string;
} {
  return { owners, severities: typeof severity === "string" ? [severity] : severity, title, docs };
}

/**
 * Every diagnostic code: each code that a compiler diagnostic, runtime failure, developer warning, or checkpoint error
 * carries, once, with its owner, severities, title, and documentation. Emission sites take the code types below, so an
 * unregistered code does not compile, and `diagnostic-codes.test.ts` checks the rest against the source and the
 * documents.
 */
export const DIAGNOSTIC_CODES = {
  TSL001: entry(["lexer"], "error", "Invalid character", DOCS.lexer),
  TSL002: entry(["lexer"], "error", "Unknown escape sequence", DOCS.lexer),
  TSL003: entry(["lexer"], "error", "Unterminated string", DOCS.lexer),
  TSL004: entry(["lexer"], "error", "Unterminated block string", DOCS.lexer),
  TSL005: entry(["lexer"], "error", "Unterminated interpolation", DOCS.lexer),
  TSL006: entry(["lexer"], "error", "Invalid number", DOCS.lexer),
  TSL007: entry(["lexer"], "error", "Unterminated block comment", DOCS.lexer),
  TSL008: entry(["lexer"], "error", "Newline inside a single-line string", DOCS.lexer),
  TSL009: entry(["lexer"], "error", "Unterminated regex", DOCS.lexer),

  TSP001: entry(["parser"], "error", "Expected a statement", DOCS.parser),
  TSP002: entry(["parser"], "error", "Expected the end of the statement", DOCS.parser),
  TSP003: entry(["parser"], "error", "Expected a speaker name after `speaker`", DOCS.parser),
  TSP004: entry(["parser"], "error", "Expected a property, option, or key name", DOCS.parser),
  TSP005: entry(["parser"], "error", "Expected `:`", DOCS.parser),
  TSP006: entry(["parser"], "error", "Expected a string", DOCS.parser),
  TSP007: entry(["parser"], "error", "Expected `}`", DOCS.parser),
  TSP008: entry(["parser"], "error", "Expected an expression in `${...}`", DOCS.parser),
  TSP009: entry(["parser"], "error", "Unsupported string or interpolation content", DOCS.parser),
  TSP010: entry(["parser"], "error", "Expected a property name after `.`", DOCS.parser),
  TSP011: entry(["parser"], "error", "Expected the end of a speaker property", DOCS.parser),
  TSP012: entry(["parser"], "error", "Expected an expression", DOCS.parser),
  TSP013: entry(["parser"], "error", "Expected a name", DOCS.parser),
  TSP014: entry(["parser"], "error", "Expected `=`", DOCS.parser),
  TSP015: entry(["parser"], "error", "Invalid assignment target", DOCS.parser),
  TSP016: entry(["parser"], "error", "Expression that is not a statement", DOCS.parser),
  TSP017: entry(["parser"], "error", "Expected a bracket, parenthesis, or separator", DOCS.parser),
  TSP018: entry(["parser"], "error", "Expected a block", DOCS.parser),
  TSP019: entry(["parser"], "error", "Positional argument after a named one", DOCS.parser),
  TSP020: entry(["parser"], "error", "Chained comparison", DOCS.parser),
  TSP021: entry(["parser"], "error", "Invalid type", DOCS.parser),
  TSP022: entry(["parser"], "error", "Chained range", DOCS.parser),
  TSP023: entry(["parser"], "error", "Expected `in`", DOCS.parser),
  TSP024: entry(["parser"], "error", "Expected a function name", DOCS.parser),
  TSP025: entry(["parser"], "error", "Expected a parameter", DOCS.parser),
  TSP026: entry(["parser"], "error", "Empty parameter parentheses", DOCS.parser),
  TSP028: entry(["parser"], "error", "Expected interaction text or an option value", DOCS.parser),
  TSP029: entry(["parser"], "error", "Expected a speaker after `as`", DOCS.parser),
  TSP030: entry(["parser"], "error", "Expected a choice option", DOCS.parser),
  TSP031: entry(["parser"], "error", "Expected `,` after a choice option", DOCS.parser),
  TSP032: entry(["parser"], "error", "Unsupported interaction form", DOCS.parser),
  TSP033: entry(["parser"], "error", "Misplaced or invalid unit", DOCS.parser),
  TSP034: entry(["parser"], "error", "Invalid timer form", DOCS.parser),
  TSP035: entry(["parser"], "error", "Invalid media or permanent button form", DOCS.parser),
  TSP036: entry(["parser"], "error", "Expected a storage key", DOCS.parser),
  TSP037: {
    ...entry(["lexer", "parser", "name pass"], "error", "Form from another language", DOCS.parser),
    shared: {
      parts: [
        "a symbol of another language that is no token, as `;`, with the text of `FOREIGN_FORMS`",
        "the same rule with the same text for a symbol that is a token, such as `&&`, a word that starts a " +
          "statement, such as `var`, and a loop head in parentheses, each where the source fails without it",
        "the same rule with the same text for a name that no declaration takes, such as `None` or `print(...)`",
      ],
    },
  },
  TSP038: entry(["parser"], "error", "Invalid switch form", DOCS.parser),
  TSP039: entry(["parser"], "error", "Expected a label name or file path", DOCS.parser),
  TSP040: entry(["parser"], "error", "Invalid load form", DOCS.parser),
  TSP041: entry(["parser"], "error", "Unclear `otherwise` without parentheses", DOCS.parser),

  TSH001: entry(["parser"], "error", "Header without a closing line", DOCS.header),
  TSH002: entry(["parser"], "error", "Misplaced header", DOCS.header),
  TSH003: entry(["parser"], "error", "Expected a header field", DOCS.header),
  TSH004: entry(["parser"], "error", "Unknown header field", DOCS.header),
  TSH005: entry(["parser"], "error", "Repeated header field", DOCS.header),
  TSH006: entry(["parser"], "error", "Expected text", DOCS.header),
  TSH007: entry(["parser"], "error", "Interpolation in a header", DOCS.header),
  TSH008: entry(["parser"], "error", "Expected a tag", DOCS.header),
  TSH009: entry(["parser"], "error", "Invalid tag name", DOCS.header),
  TSH010: entry(["parser"], "error", "Invalid tag value", DOCS.header),
  TSH011: entry(["parser"], "warning", "Repeated tag", DOCS.header),
  TSH012: {
    ...entry(["parser"], "error", "Tag with two different numbers, now `TST004`", DOCS.header),
    retired: true,
  },
  TSH013: entry(["parser"], "error", "Empty keyword", DOCS.header),
  TSH014: entry(["parser"], "warning", "Repeated keyword", DOCS.header),
  TSH015: entry(["parser"], "error", "Expected the end of the line", DOCS.header),
  TSH016: entry(["parser"], "error", "Expected a value", DOCS.header),
  TSH017: entry(["name pass"], "error", "Invalid version", DOCS.header),
  TSH018: entry(["name pass"], "error", "Version outside `main.tease`", DOCS.header),
  TSH019: entry(["parser"], "warning", "Tag with the name of a header field", DOCS.header),

  TSV001: {
    ...entry(
      ["parser", "name pass"],
      "error",
      "Protected name, or name already in use",
      DOCS.values,
    ),
    shared: {
      parts: [
        "a declaration whose name is a keyword or another protected name, where it reads the name",
        "the same rule with the same text (`protectedNameMessage`) where it finds such a declaration, " +
          "and a name that is already in use",
      ],
    },
  },
  TSV002: entry(["name pass"], "error", "Unknown variable", DOCS.values),
  TSV003: entry(["name pass"], "error", "Assignment to an unknown variable", DOCS.values),
  TSV004: {
    ...entry(
      ["name pass", "type checker", "runtime"],
      ["error", "warning"],
      "Write to a read-only name or into a constant",
      DOCS.values,
    ),
    shared: {
      parts: [
        "a store to a name that cannot be assigned, a constant's included, and a change of the player profile",
        "a write into a constant's data (`constantWriteMessage`), and a warning where the value may be a speaker or a " +
          "handle instead (`constantWriteWarning`)",
        "the same rule with the same text for a write of which only the run tells what it reaches",
      ],
    },
  },
  TSV005: entry(["name pass"], "error", "Unknown speaker", DOCS.values),
  TSV007: {
    ...entry(["name pass", "type checker"], "error", "Duplicate property or key", DOCS.values),
    shared: {
      parts: [
        "a property name that a speaker declaration or an object literal gives twice, or an entry that an enum does " +
          "(`duplicateEntryMessage`)",
        "the same rule with the same text for a key whose text a dict literal writes twice; " +
          "a key from a variable is not compared",
      ],
    },
  },
  TSV008: entry(["name pass"], "error", "`break` or `continue` outside a loop", DOCS.values),
  TSV009: entry(["name pass"], "error", "Chained range", DOCS.values),
  TSV010: entry(["type checker"], "error", "Invalid range bound or empty range", DOCS.values),
  TSV011: entry(
    ["type checker"],
    ["error", "warning"],
    "Invalid wait, timer, repeat count, pacing, or timeout",
    DOCS.values,
  ),
  TSV012: entry(["type checker"], ["error", "warning"], "Invalid `for` loop source", DOCS.values),
  TSV013: entry(["name pass"], "error", "Duplicate function", DOCS.values),
  TSV014: entry(["name pass"], "error", "Duplicate parameter", DOCS.values),
  TSV015: entry(["name pass"], "error", "Required parameter after a default", DOCS.values),
  TSV016: entry(["name pass"], "error", "Nested function", DOCS.values),
  TSV017: entry(["name pass"], "error", "`return` outside a function", DOCS.values),
  TSV018: entry(["name pass"], "error", "Unknown function", DOCS.values),
  TSV019: entry(["name pass"], "error", "Call of a value that is not a function", DOCS.values),
  TSV020: {
    ...entry(
      ["name pass", "type checker"],
      "error",
      "Wrong number or form of arguments",
      DOCS.values,
    ),
    shared: {
      parts: [
        "calls of the script's functions and of the commands it knows by name, such as `load` " +
          "without `default:`, `askImage`, `showPopup`, `exportText`, and " +
          "`takePhoto`, with the messages of `argument-rules.ts`",
        "the same rules with the same texts for method calls, `script(...)`, the functions of " +
          "the current date and time, and the other built-ins",
      ],
    },
  },
  TSV022: {
    ...entry(["name pass", "type checker"], "error", "Unknown named argument", DOCS.values),
    shared: {
      parts: [
        "calls of the script's functions and of the commands it knows by name " +
          "(`unknownNamedArgumentMessage`)",
        "the same rule with the same text for method calls, `script(...)`, and the other " +
          "built-ins",
      ],
    },
  },
  TSV023: entry(["name pass"], "error", "Argument given twice", DOCS.values),
  TSV024: entry(["name pass"], "error", "Missing argument", DOCS.values),
  TSV025: entry(["name pass"], "error", "Default that uses a later parameter", DOCS.values),
  TSV026: entry(["name pass"], "error", "Assignment to a function", DOCS.values),
  TSV028: entry(["name pass"], "error", "Function, built-in or enum used as a value", DOCS.values),
  TSV029: entry(["type checker"], "error", "Invalid choice or button", DOCS.values),
  TSV032: entry(["name pass"], "error", "Blocking command in a parameter default", DOCS.values),
  TSV033: entry(["name pass"], "error", "Invalid timer or handler return", DOCS.values),
  TSV034: {
    ...entry(["type checker", "runtime"], "error", "Invalid timer handle member", DOCS.values),
    shared: {
      parts: [
        "a member that a timer handle does not have, a property it cannot assign, and a value " +
          "outside a property's domain (`handle-members.ts`)",
        "the same rules with the same texts for a property it cannot assign and a value " +
          "outside a property's domain, where the handle is not known when the script is compiled",
      ],
    },
  },
  TSV035: entry(["type checker"], "error", "Duration combined with a number", DOCS.values),
  TSV036: entry(["type checker"], "error", "Invalid media file, option, or cue", DOCS.values),
  TSV037: {
    ...entry(["type checker", "runtime"], "error", "Invalid media handle member", DOCS.values),
    shared: {
      parts: [
        "a member that a media handle does not have, a property it cannot assign, and a value " +
          "outside a property's domain (`handle-members.ts`)",
        "the same rules with the same texts for a property it cannot assign and a value " +
          "outside a property's domain, where the handle is not known when the script is compiled",
      ],
    },
  },
  TSV038: entry(["type checker"], "error", "Invalid storage key", DOCS.values),
  TSV039: entry(["type checker"], ["error", "warning"], "Invalid prefill", DOCS.values),
  TSV040: entry(["type checker"], "error", "List where text is shown", DOCS.values),
  TSV041: {
    ...entry(["type checker", "runtime"], ["error", "warning"], "Type mismatch", DOCS.values),
    shared: {
      parts: [
        "every value that does not fit its place, among them a handle property of another type " +
          "(`assignedTypeMessage`), but for a camera view's placement (`TSV059`)",
        "the same rule with the same text for a handle property, where the handle is not known " +
          "when the script is compiled",
      ],
    },
  },
  TSV042: {
    ...entry(
      ["type checker", "runtime"],
      ["error", "warning"],
      "Value that cannot be shown",
      DOCS.values,
    ),
    shared: {
      parts: [
        "every value that text cannot show, among them in `${...}` and `join()` " +
          "(`shown-text-rules.ts`)",
        "the same rules with the same texts for `${...}` and `join()` of a value whose type " +
          "the compiler does not know",
      ],
    },
  },
  TSV043: {
    ...entry(
      ["type checker", "plan analysis", "runtime"],
      ["error", "warning"],
      "Unsupported operand, method, or property",
      DOCS.values,
    ),
    shared: {
      parts: [
        "every operation that its operands do not support, among them a speaker property that " +
          "no declaration or assignment gives a speaker the read may reach " +
          "(`missingSpeakerPropertyMessage`)",
        "the same rule with the same text for a speaker property that a way to the read " +
          "misses (V30 §37)",
        "the same rules with the same texts for a value whose type or value the compiler does " +
          "not know: a built-in's argument of another type, among them the text of " +
          "`text-operand-rules.ts`, the options of `lock-rules.ts`, `toJson`, the numeric and " +
          "list functions, the arguments of a text or list method, a `save` of a value that " +
          "exists only in the session (`save-rules.ts`), and a property of a message handle or " +
          "a permanent button that cannot be assigned",
      ],
    },
  },
  TSV044: entry(["type checker"], "error", "Mixed types", DOCS.values),
  TSV045: {
    ...entry(["type checker", "runtime"], "error", "Negative list index", DOCS.values),
    shared: {
      parts: [
        "a list index that the compiler knows is below 0 (`negativeListIndexMessage`)",
        "the same rule with the same text for an index it does not know",
      ],
    },
  },
  TSV046: entry(
    ["type checker"],
    "warning",
    "Test with a constant result, or range without numbers",
    DOCS.values,
  ),
  TSV047: entry(["name pass"], "error", "Invalid `case` value", DOCS.values),
  TSV048: entry(["name pass"], "error", "Repeated or overlapping `case`", DOCS.values),
  TSV049: entry(["type checker"], "error", "`case` that can never match", DOCS.values),
  TSV050: entry(["type checker"], "error", "Known values without a finite result", DOCS.values),
  TSV051: entry(["name pass"], "error", "Invalid label", DOCS.values),
  TSV052: entry(["plan analysis"], "warning", "File end without `exit` or `end`", DOCS.values),
  TSV053: entry(["plan analysis"], "warning", "Script that never reaches `exit`", DOCS.values),
  TSV054: entry(
    ["name pass"],
    "error",
    "Variable that a `goto` may leave without a value",
    DOCS.values,
  ),
  TSV055: {
    ...entry(["name pass", "type checker"], "error", "Invalid start value", DOCS.values),
    shared: {
      parts: [
        "a start value that says, asks, waits, plays media, calls a function, or uses a local " +
          "or a later global (`startValueMessage`)",
        "the same rule with the same text for a start value that selects at random, with " +
          "`random()` or a list in `${...}`, which needs the value's type",
      ],
    },
  },
  TSV056: entry(["name pass"], "error", "Global function that uses names of its file", DOCS.values),
  TSV057: {
    ...entry(["name pass", "plan analysis"], "error", "Invalid file target", DOCS.values),
    shared: {
      parts: [
        "a file target that names no file the `goto` or `call` can start, but for the path of a file that is not " +
          "there yet (TSV082); among them a `goto` to a file of declarations only, by its path or a `script(...)` of " +
          "its path written out (`declarationsOnlyMessage`)",
        "the same rule with the same text for a computed `goto`, such as `goto (next)`, when the references of the " +
          "project can name only one file and it holds declarations only",
      ],
    },
  },
  TSV058: entry(["plan analysis"], "warning", "Loop with no way out", DOCS.values),
  TSV059: {
    ...entry(
      ["type checker", "runtime"],
      ["error", "warning"],
      "Invalid camera view member",
      DOCS.values,
    ),
    shared: {
      parts: [
        "a member that a camera view does not have, a property it cannot assign, and every value " +
          'but `"window"` and `"stage"` for its placement, of another type too ' +
          "(`handle-members.ts`)",
        "the same rules with the same texts for a property it cannot assign and a placement, " +
          "where the compiler does not know the camera view or the value",
      ],
    },
  },
  TSV061: entry(["compiler"], "warning", "Wait or timer written in days or weeks", DOCS.values),
  TSV062: entry(["type checker"], "warning", "Fallback that is never used", DOCS.values),
  TSV063: entry(["name pass"], "error", "`speaker` without a speaker", DOCS.values),
  TSV064: {
    ...entry(["name pass", "type checker"], "error", "Invalid regex", DOCS.values),
    shared: {
      parts: [
        "a regex literal whose flags or pattern do not compile, among them one over the size limits",
        "a regex literal that compiles, but with which every search of a text would stop at its start " +
          "(`regex.nfa-nesting` in `docs/RESOURCE-LIMITS.md`)",
      ],
    },
  },
  TSV065: entry(["plan analysis"], "warning", "Code that never runs", DOCS.values),
  TSV066: entry(["plan analysis"], "warning", "`exit` that never runs", DOCS.values),
  TSV067: entry(["type checker"], "error", "Change of a copy that no variable holds", DOCS.values),
  TSV068: entry(["type checker"], "error", "Invalid timer display", DOCS.values),
  TSV069: entry(
    ["name pass"],
    "error",
    "Blocking media handle, `finish` twice, or `priorityInterrupt: true` without a block",
    DOCS.values,
  ),
  TSV070: entry(["plan analysis"], "error", "`end` with no call to return to", DOCS.values),
  TSV071: entry(
    ["plan analysis"],
    "warning",
    "`end` that may have no call to return to",
    DOCS.values,
  ),
  TSV072: entry(["plan analysis"], "error", "`call` of the running file", DOCS.values),
  TSV073: entry(
    ["plan analysis"],
    "warning",
    "`call` that may start the running file",
    DOCS.values,
  ),
  TSV074: entry(
    ["plan analysis"],
    "warning",
    "`goto` that may lead to a file of declarations only",
    DOCS.values,
  ),
  TSV075: entry(
    ["type checker"],
    "error",
    "Union with a whole list, set, or dict beside an object or program-control type",
    DOCS.values,
  ),
  TSV076: {
    ...entry(
      ["type checker"],
      ["warning", "info"],
      "Script too large to check completely before it plays, now `TSC012`",
      DOCS.values,
    ),
    retired: true,
  },
  TSV077: entry(
    ["compiler"],
    "warning",
    "Right side of `and` or `or` that the player sees or answers",
    DOCS.values,
  ),
  TSV078: entry(
    ["type checker"],
    "warning",
    "Value the compiler cannot check here yet, checked when the script runs",
    DOCS.values,
  ),
  TSV081: entry(
    ["type checker"],
    ["warning", "info"],
    "Name that no line of the script fills in",
    DOCS.values,
  ),
  TSV082: entry(["name pass"], "warning", "Scene that is not there yet", DOCS.values),
  TSV083: entry(["name pass"], "error", "Signs behind `~` that are no lasting ID", DOCS.values),
  TSV084: {
    ...entry(["name pass", "compiler"], "error", "One lasting ID on two things", DOCS.values),
    shared: {
      parts: [
        "a name in a script whose ID another name has too, or a file or folder of the package",
        "each file and folder of the package whose ID another file or folder has too",
      ],
    },
  },
  TSV085: entry(["name pass"], "error", "Unknown enum entry", DOCS.values),
  TSV086: entry(["name pass"], "error", "Enum data that is not fixed", DOCS.values),
  TSV087: entry(["name pass"], "error", "Storage key that the language keeps", DOCS.values),
  TSV093: entry(
    ["name pass"],
    "error",
    "Lasting ID where nothing is made that has one",
    DOCS.values,
  ),

  TST001: {
    ...entry(["parser", "compiler"], "error", "Invalid tag query", DOCS.tags),
    shared: {
      parts: [
        "a tag query that does not read as one, among them a tag name in it with another sign",
        "the same rule with the same text for a tag name in a list of `all:`, `none:` or `any:`, and for a number there how a query compares one",
      ],
    },
  },
  TST002: entry(["type checker"], "warning", "Tag query that matches nothing", DOCS.tags),
  TST003: entry(["compiler"], "warning", "Image keywords that are not tags", DOCS.tags),
  TST004: {
    ...entry(
      ["parser", "compiler", "type checker"],
      "error",
      "Tag with two different numbers",
      DOCS.tags,
    ),
    shared: {
      parts: [
        "a tag that a file header gives two different numbers (`conflictingTagMessage`)",
        "the same rule with the same text, naming the image, for the keywords of an image",
        "the same rule with the same text for the written tags of `takePhoto(tags: [...])`",
      ],
    },
  },
  TST005: entry(["type checker"], "error", "Invalid tag", DOCS.tags),
  TST006: entry(["type checker"], "error", "Invalid `from:` of a tag query", DOCS.tags),
  TST007: entry(["compiler"], "warning", "Image tags that could not be read", DOCS.tags),
  TST008: {
    ...entry(["name pass", "compiler"], "error", "Two lasting IDs on tags of one name", DOCS.tags),
    shared: {
      parts: [
        "a tag in a script whose name has another ID before it, in a script or a picture",
        "the same rule with the same text, naming both pictures, for the keywords of an image",
      ],
    },
  },
  TST009: {
    ...entry(
      ["name pass", "compiler"],
      "warning",
      "One lasting ID on tags of two names",
      DOCS.tags,
    ),
    shared: {
      parts: [
        "a tag in a script whose ID has another name before it, in a script or a picture",
        "the same rule with the same text, naming both pictures, for the keywords of an image",
      ],
    },
  },
  TST010: entry(["compiler"], "warning", "Lasting ID of a tag in an ordinary text", DOCS.tags),

  TSC001: entry(["parser"], "error", "Literal that is not finite", DOCS.compiler),
  TSC002: entry(["plan validation"], "error", "Malformed instruction plan", DOCS.compiler),
  TSC003: entry(["lowering"], "error", "Lowering failure", DOCS.compiler),
  TSC006: entry(["compiler"], "error", "Compiled plan rejected by plan validation", DOCS.compiler),
  TSC007: entry(["compiler"], "error", "Host call stack exhausted", DOCS.compiler),
  TSC008: entry(
    ["type checker"],
    "error",
    "Invalid presentation option or markup colour",
    DOCS.compiler,
  ),
  TSC009: entry(["compiler"], "error", "Invalid or repeated package path", DOCS.compiler),
  TSC010: entry(
    ["plan validation"],
    "error",
    "Unsupported instruction plan format or revision",
    DOCS.compiler,
  ),
  TSC011: {
    ...entry(
      ["name pass", "compiler"],
      ["error", "warning"],
      "Package file that could not be loaded",
      DOCS.compiler,
    ),
    shared: {
      parts: [
        "a path or glob written out that names a file the host could not load, or may name a file in a folder it " +
          "could not read, as the target of a `goto` or `call`, in `script(...)`, as the `from:` of a tag query, or " +
          "as the file of `showImage`, `playAudio`, or `playVideo`, with the host's reason as its text",
        "the same rule with the same text for `main.tease`, where every session starts, and as a warning at each " +
          "other file or folder the host could not load that no such path or glob names but code may use: a computed " +
          "`goto` or `call` that can run, when a script reference may name the file, or, for a folder, any media or " +
          "image file known only when the script runs, also in code that never runs. Such a `.tease` file or folder " +
          "that no such code may use is `TSV065`, with the host's reason after the `TSV065` text. When errors prevent " +
          "reachability analysis, each keeps `TSC011`",
      ],
    },
  },
  TSC012: entry(["compiler"], "error", "Script too costly to analyse", DOCS.compiler),
  TSC013: entry(["compiler"], "error", "Script nested too deeply to play", DOCS.compiler),
  TSC014: {
    ...entry(
      ["type checker", "compiler"],
      ["error", "warning"],
      "Code the type checker does not cover yet",
      DOCS.compiler,
    ),
    shared: {
      parts: [
        "a form in code that cannot run (ADR 0021 rule 1.11) whose refusal the analysis can go past, as a warning: " +
          "this refusal does not prevent a plan, and may once that code can run",
        "any other form, as an error without a plan",
      ],
    },
  },

  TSR001: entry(["runtime"], "error", "Declaration set up twice (defect)", DOCS.runtime),
  TSR002: entry(["runtime"], "error", "Assignment without a variable (defect)", DOCS.runtime),
  TSR003: entry(["runtime"], "error", "Property that cannot be assigned", DOCS.runtime),
  TSR004: entry(["runtime"], "error", "Index on a set", DOCS.runtime),
  TSR005: entry(
    ["runtime"],
    "error",
    "Index assignment on a value that is not a list or dict",
    DOCS.runtime,
  ),
  TSR006: entry(["runtime"], "error", "Unknown name (defect)", DOCS.runtime),
  TSR007: entry(["runtime"], "error", "Property set up twice (defect)", DOCS.runtime),
  TSR008: entry(["runtime"], "error", "Index on a value that is not a list or dict", DOCS.runtime),
  TSR009: entry(["runtime"], "error", "Operator that cannot combine its operands", DOCS.runtime),
  TSR010: {
    ...entry(["runtime"], "error", "Named argument given twice (defect)", DOCS.runtime),
    retired: true,
  },
  TSR011: entry(
    ["runtime"],
    "error",
    "Built-in function that the host does not provide",
    DOCS.runtime,
  ),
  TSR012: entry(["runtime"], "error", "Host built-in failed", DOCS.runtime),
  TSR013: entry(
    ["runtime"],
    "error",
    "Host built-in returned an invalid value (defect)",
    DOCS.runtime,
  ),
  TSR014: {
    ...entry(["runtime"], "error", "Call of a value that is not a function", DOCS.runtime),
    retired: true,
  },
  TSR015: entry(["runtime"], "error", "Named arguments where a call takes none", DOCS.runtime),
  TSR016: entry(["runtime"], "error", "Unknown method", DOCS.runtime),
  TSR017: entry(["runtime"], "error", "Unknown property", DOCS.runtime),
  TSR018: entry(["runtime"], "error", "Too few elements", DOCS.runtime),
  TSR019: entry(["runtime"], "error", "Random selection from an empty list or set", DOCS.runtime),
  TSR020: {
    ...entry(["runtime"], "error", "Host random number out of range", DOCS.runtime),
    retired: true,
  },
  TSR021: entry(["runtime"], "error", "Value that cannot be shown as text", DOCS.runtime),
  TSR022: entry(["runtime"], "error", "Empty speaker display name", DOCS.runtime),
  TSR023: entry(["runtime"], "error", "Speaker the session does not have (defect)", DOCS.runtime),
  TSR024: entry(["runtime"], "error", "Index or position that is not a whole number", DOCS.runtime),
  TSR025: entry(["runtime"], "error", "List index beyond the end", DOCS.runtime),
  TSR026: entry(["runtime"], "error", "Condition that is not true or false", DOCS.runtime),
  TSR027: entry(["runtime"], "error", "Operand that is not a number", DOCS.runtime),
  TSR028: entry(["runtime"], "error", "Wrong number or form of arguments", DOCS.runtime),
  TSR029: {
    ...entry(["runtime"], "error", "Equality of composite values", DOCS.runtime),
    retired: true,
  },
  TSR030: entry(
    ["runtime"],
    "error",
    "Speaker property shown that is not text (defect)",
    DOCS.runtime,
  ),
  TSR031: entry(
    ["runtime"],
    "error",
    "Host value of a shape a script value cannot have (defect)",
    DOCS.runtime,
  ),
  TSR032: {
    ...entry(["runtime"], "error", "Set member of an unsupported kind", DOCS.runtime),
    retired: true,
  },
  TSR033: {
    ...entry(["runtime"], "error", "Leaving the root scope (defect)", DOCS.runtime),
    retired: true,
  },
  TSR034: entry(["runtime"], "error", "Assignment to a speaker's name (defect)", DOCS.runtime),
  TSR035: entry(["runtime"], "error", "Unsupported operation (defect)", DOCS.runtime),
  TSR036: entry(["runtime"], "error", "Arithmetic without a finite result", DOCS.runtime),
  TSR037: {
    ...entry(["runtime"], "error", "Instruction budget used up", DOCS.runtime),
    retired: true,
  },
  TSR039: entry(["runtime"], "error", "Numeric argument out of range", DOCS.runtime),
  TSR040: entry(["runtime"], "error", "`randomInteger` without a range", DOCS.runtime),
  TSR041: entry(["runtime"], "error", "Random selection from an empty range", DOCS.runtime),
  TSR042: {
    ...entry(
      ["runtime"],
      "error",
      "Loop state that does not match the plan (defect)",
      DOCS.runtime,
    ),
    retired: true,
  },
  TSR043: entry(["runtime"], "error", "Invalid `repeat` count", DOCS.runtime),
  TSR044: entry(["runtime"], "error", "`for` loop over a value it cannot go through", DOCS.runtime),
  TSR045: entry(["runtime"], "error", "Range bounds that are not safe whole numbers", DOCS.runtime),
  TSR046: {
    ...entry(["runtime"], "error", "Missing temporary value (defect)", DOCS.runtime),
    retired: true,
  },
  TSR047: entry(["runtime"], "error", "Call depth limit exceeded", DOCS.runtime),
  TSR048: {
    ...entry(["runtime"], "error", "Inconsistent parameter state (defect)", DOCS.runtime),
    retired: true,
  },
  TSR049: {
    ...entry(["runtime"], "error", "Required parameter without a value (defect)", DOCS.runtime),
    retired: true,
  },
  TSR050: entry(["runtime"], "error", "Command or handle value that cannot be used", DOCS.runtime),
  TSR051: entry(["runtime"], "error", "Runtime counter used up (defect)", DOCS.runtime),
  TSR052: entry(["runtime"], "error", "Interaction that cannot open", DOCS.runtime),
  TSR053: entry(
    ["runtime"],
    "error",
    "Malformed handle, prepared request or Playroom answer (defect)",
    DOCS.runtime,
  ),
  TSR054: entry(["runtime"], "error", "Storage key that is not text", DOCS.runtime),
  TSR055: {
    ...entry(
      ["runtime"],
      "error",
      "Save of a value that exists only in the session, now `TSV043`",
      DOCS.runtime,
    ),
    retired: true,
  },
  TSR057: entry(["runtime"], "error", "Regex value that cannot be compiled (defect)", DOCS.runtime),
  TSR058: entry(["runtime"], "error", "Value that does not fit its type", DOCS.runtime),
  TSR059: entry(["runtime"], "error", "Built-in argument that cannot be used", DOCS.runtime),
  TSR060: entry(["runtime"], "error", "Collection elements of the wrong kind", DOCS.runtime),
  TSR061: entry(["runtime"], "error", "Missing dict key", DOCS.runtime),
  TSR062: entry(["runtime"], "error", "Dict key that is not text", DOCS.runtime),
  TSR063: entry(["runtime"], "error", "Date or time out of range", DOCS.runtime),
  TSR064: entry(["runtime"], "error", "Current time without a clock", DOCS.runtime),
  TSR065: entry(["runtime"], "error", "Calendar duration where a duration is needed", DOCS.runtime),
  TSR066: entry(["runtime"], "error", "File end without a calling file", DOCS.runtime),
  TSR067: entry(["runtime"], "error", "Start value that selects at random", DOCS.runtime),
  TSR069: entry(["runtime"], "error", "`call` of the running file", DOCS.runtime),
  TSR070: entry(["runtime"], "error", "Variable read before its `let` ran", DOCS.runtime),
  TSR071: entry(["runtime"], "error", "`speaker` without a speaker", DOCS.runtime),
  TSR072: entry(["runtime"], "error", "File end without `exit` or `end`", DOCS.runtime),
  TSR073: entry(["runtime"], "error", "Scene that is not there yet", DOCS.runtime),
  TSR080: entry(["runtime"], "error", "Tag number compared with something else", DOCS.runtime),
  TSR081: entry(["runtime"], "error", "Tag query option that is not tag names", DOCS.runtime),
  TSR082: entry(["runtime"], "error", "Tagged `goto` or `call` that finds no file", DOCS.runtime),
  TSR083: entry(["runtime"], "error", "Invalid `takePhoto` tags", DOCS.runtime),
  TSR084: entry(["runtime"], "error", "Text too long", DOCS.runtime),
  TSR085: entry(["runtime"], "error", "Stored file that could not be read", DOCS.runtime),
  TSR086: entry(["runtime"], "error", "Lock that could not be made or opened", DOCS.runtime),
  TSR087: entry(["runtime"], "error", "Regex work limit exceeded", DOCS.runtime),
  TSR088: entry(["runtime"], "error", "Collection too large", DOCS.runtime),
  TSR100: {
    ...entry(["runtime"], "error", "Invalid instruction plan", DOCS.runtime),
    retired: true,
  },
  TSR101: entry(["runtime"], "error", "Invalid runtime snapshot", DOCS.runtime),

  TSW001: entry(
    ["runtime"],
    "warning",
    "Speaker shown by its identifier",
    "docs/runtime/VALUES-AND-STORAGE.md#globals-global-functions-and-speakers",
  ),
  TSW002: entry(
    ["runtime"],
    "warning",
    "`remove(...)` found no matching value",
    "docs/runtime/ERRORS.md#runtime-errors",
  ),
  TSW010: entry(
    ["runtime"],
    "warning",
    "Handle operation without effect",
    "docs/specifications/accepted-syntaxes-v30.md#handles",
  ),
  TSW011: entry(
    ["runtime"],
    "warning",
    "`null` image or media file, or no image that matches the tags",
    "docs/specifications/accepted-syntaxes-v30.md#34-runtime-warnings-and-recoverable-values",
  ),
  TSW012: entry(
    ["runtime"],
    "warning",
    "Media cue outside the playback range",
    "docs/specifications/accepted-syntaxes-v30.md#cues",
  ),
  TSW013: entry(
    ["runtime"],
    "warning",
    "Media that could not be played",
    "docs/runtime/TIME-AND-MEDIA.md#stage-image-and-media-playback",
  ),
  TSW014: entry(
    ["runtime"],
    "warning",
    "Storage write that could not persist",
    "docs/runtime/VALUES-AND-STORAGE.md#script-storage",
  ),
  TSW015: entry(
    ["runtime"],
    "warning",
    "Camera unavailable",
    "docs/runtime/TIME-AND-MEDIA.md#camera-capture",
  ),
  TSW016: entry(
    ["runtime"],
    "warning",
    "Stored value that does not fit the load's type",
    "docs/runtime/VALUES-AND-STORAGE.md#script-storage",
  ),
  TSW017: entry(
    ["runtime"],
    "warning",
    "Prefill that no button has",
    "docs/runtime/INTERACTIONS.md#generic-foreground-interactions",
  ),
  TSW018: entry(
    ["runtime"],
    "warning",
    "Timer round that started before its block finished",
    "docs/runtime/TIME-AND-MEDIA.md#timers-and-scene-time",
  ),
  TSW019: entry(
    ["runtime"],
    "warning",
    "File that the Playroom could not keep",
    "docs/runtime/VALUES-AND-STORAGE.md#stored-files",
  ),
  TSW020: entry(
    ["runtime"],
    "warning",
    "JSON that does not fit fromJson's expected type",
    "docs/runtime/VALUES-AND-STORAGE.md#json-and-base64-text",
  ),
  TSW021: entry(
    ["runtime"],
    "warning",
    "Message colour made at run time that falls back",
    "docs/runtime/INTERACTIONS.md#message-reading-time",
  ),
  TSW022: entry(
    ["runtime"],
    "warning",
    "Player style an answer cannot take",
    "docs/runtime/VALUES-AND-STORAGE.md#the-player-and-the-player-profile",
  ),

  TSK001: entry(
    ["checkpoint"],
    "error",
    "Unsupported checkpoint format or revision",
    DOCS.checkpoint,
  ),
  TSK002: entry(["checkpoint"], "error", "Malformed checkpoint", DOCS.checkpoint),
  TSK003: entry(["checkpoint"], "error", "Checkpoint that is not JSON", DOCS.checkpoint),
  TSK004: entry(["checkpoint"], "error", "State too large to save", DOCS.checkpoint),
  TSK005: entry(
    ["checkpoint"],
    "error",
    "Save that needs another engine interface",
    DOCS.checkpoint,
  ),
  TSK006: entry(["checkpoint"], "error", "Save that belongs to other code", DOCS.checkpoint),
  TSK007: entry(
    ["checkpoint"],
    "error",
    "Save that is not the text the runtime wrote",
    DOCS.checkpoint,
  ),
} as const satisfies Record<string, DiagnosticCodeInfo>;

type Registry = typeof DIAGNOSTIC_CODES;

/** A code that may be reported: every registered code but the retired ones. */
export type DiagnosticCode = {
  [C in keyof Registry]: Registry[C] extends { readonly retired: true } ? never : C;
}[keyof Registry];

/** The severities that `code` is reported with. */
export type DiagnosticCodeSeverity<C extends DiagnosticCode> = Registry[C]["severities"][number];

/**
 * The codes of `registry` that `owner` reports, but the retired ones, with `severity` among their severities when it is
 * given: a code with both severities is a code of each.
 */
export type OwnedCodeOf<
  R extends Readonly<Record<string, DiagnosticCodeInfo>>,
  O extends DiagnosticOwner,
  S extends DiagnosticSeverity = DiagnosticSeverity,
> = {
  [C in keyof R]: R[C] extends { readonly retired: true }
    ? never
    : O extends R[C]["owners"][number]
      ? [Extract<R[C]["severities"][number], S>] extends [never]
        ? never
        : C
      : never;
}[keyof R];

/** The codes that `owner` reports, with `severity` among their severities when it is given. */
export type OwnedDiagnosticCode<
  O extends DiagnosticOwner,
  S extends DiagnosticSeverity = DiagnosticSeverity,
> = OwnedCodeOf<Registry, O, S>;

/** The code of a runtime failure. */
export type RuntimeErrorCode = OwnedDiagnosticCode<"runtime", "error">;

/** The code of a developer warning. */
export type DeveloperWarningCode = OwnedDiagnosticCode<"runtime", "warning">;
