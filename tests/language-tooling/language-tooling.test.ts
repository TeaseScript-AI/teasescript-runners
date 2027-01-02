import assert from "node:assert/strict";
import baseTest from "node:test";
import {
  COMMANDS,
  commandFacts,
  CONVERSION_FUNCTIONS,
  LIST_FUNCTIONS,
  NUMERIC_FUNCTIONS,
  RANDOM_FUNCTIONS,
  CORE_RUNTIME_BUILTINS,
  TEASESCRIPT_GRAMMAR_KEYWORDS,
  TEASESCRIPT_PROTECTED_TYPE_NAMES,
} from "../../src/language-facts.js";
import { CONVERSIONS } from "../../src/conversions.js";
import { NUMERIC_CONTRACTS } from "../../src/numeric-functions.js";
import { RANDOM_CONTRACTS } from "../../src/random-functions.js";
import { CLOCK_CONTRACTS, TEMPORAL_METHODS } from "../../src/temporal-builtins.js";
import { DICT_METHODS } from "../../src/dict-operations.js";
import { HANDLE_MEMBERS, isAnyHandleMethod } from "../../src/handle-members.js";
import { isTextOnlyMethod, TEXT_METHODS } from "../../src/text-operations.js";
import { LIST_FUNCTION_CONTRACTS } from "../../src/list-function-rules.js";
import { LIST_METHODS, type ListMethod } from "../../src/list-methods.js";
import { MESSAGE_PRESENTATION_OPTIONS } from "../../src/message-presentation.js";
import { askOptionNames, requiredAskOptionNames } from "../../src/ask-options.js";
import {
  EXPORT_TEXT_OPTIONS,
  PERMANENT_BUTTON_OPTIONS,
  SHOW_BUTTON_OPTIONS,
  SHOW_POPUP_OPTIONS,
} from "../../src/parser/buttons-and-popups.js";
import { MEDIA_ARGUMENTS } from "../../src/parser/media.js";
import { TIMER_ARGUMENTS } from "../../src/parser/timers.js";
import {
  classifyTokens,
  compileProject,
  compileSource,
  createLanguageDocument,
  formatLanguageDocument,
  languageCompletions,
  languageContextHelp,
  languageDiagnostics,
  languageHover,
  languagePositionAt,
  languageProjectOverview,
  languageSignatureHelp,
} from "../../src/index.js";
import { parse } from "../../src/parser.js";
import { Parser } from "../../src/parser/statement-parser.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function labels(source: string, offset = source.length): readonly string[] {
  const document = createLanguageDocument("file:///main.tease", source);
  return languageCompletions(document, languagePositionAt(document, offset)).map(
    (item) => item.label,
  );
}

test("language positions use UTF-16 offsets and CRLF-aware zero-based lines", () => {
  const document = createLanguageDocument("file:///main.tease", "a\r\n😀b");
  assert.deepEqual(languagePositionAt(document, 2), { offset: 2, line: 1, column: 0 });
  assert.deepEqual(languagePositionAt(document, 3), { offset: 3, line: 1, column: 0 });
  assert.deepEqual(languagePositionAt(document, 5), { offset: 5, line: 1, column: 2 });
});

test("language diagnostics are the canonical compilation diagnostics", () => {
  const document = createLanguageDocument("file:///main.tease", "let answer = askText as");
  assert.deepEqual(languageDiagnostics(document), compileSource(document.text).diagnostics);
});

test("completion exposes accepted compact commands and takePhoto", () => {
  const statement = labels("");
  for (const expected of ["say", "showButton", "showCamera", "hideCamera"])
    assert.ok(statement.includes(expected), expected);
  const expression = labels("let answer = ");
  for (const expected of [
    "askText",
    "askNumber",
    "askInteger",
    "askDate",
    "askTime",
    "askDateTime",
    "askChoice",
    "askChoices",
    "showButton",
    "takePhoto",
    "showCamera",
  ])
    assert.ok(expression.includes(expected), expected);
  // A fallback may ask (V30 §18).
  assert.ok(labels("let name = nickname otherwise ").includes("askText"));
});

test("the importText offered where a value starts compiles there", () => {
  const source = "let notes = ";
  const document = createLanguageDocument("file:///main.tease", source);
  const item = languageCompletions(document, languagePositionAt(document, source.length)).find(
    (each) => each.label === "importText",
  );
  assert.ok(item !== undefined);
  assert.deepEqual(compileSource(`${source}${item.insertText}\nexit`).diagnostics, []);
});

/** The commands and asks of the engine, without the grammar keywords that the parser also reads by name. */
const engineCommands = Object.keys(COMMANDS).filter(
  (name) => !TEASESCRIPT_GRAMMAR_KEYWORDS.some((keyword) => keyword === name),
);

test("completion offers every command where it starts a statement, and where it gives a value", () => {
  const statement = labels("");
  const value = labels("let answer = ");
  for (const name of engineCommands) {
    const facts = commandFacts(name)!;
    assert.equal(statement.includes(name), facts.statement !== undefined, `${name} at a statement`);
    // An earlier name is no completion.
    assert.equal(
      value.includes(name),
      facts.value === true && facts.renamed === undefined,
      `${name} as a value`,
    );
  }
});

/**
 * The named options of each command that is no compact interaction, as the parser and the name pass accept them, and a
 * call that gives each of them; the named form of a timer or media needs its first argument.
 */
const COMMAND_OPTIONS: Readonly<Record<string, readonly [readonly string[], string]>> = {
  showPopup: [SHOW_POPUP_OPTIONS, 'showPopup("Done", buttonText: "Continue")'],
  exportText: [
    EXPORT_TEXT_OPTIONS,
    'exportText("Report", title: "Report", fileName: "report.txt")',
  ],
  timer: [
    TIMER_ARGUMENTS.slice(1),
    'let t = timer(duration: 1 s, async: true, display: "mystery", label: "Beat", repeat: true, persist: true, priorityInterrupt: true) {\n    say "Beat."\n}',
  ],
  showPermanentButton: [
    PERMANENT_BUTTON_OPTIONS,
    'let b = showPermanentButton "Stop", background: "gold", persist: true, priorityInterrupt: true {\n    say "Stopped."\n}',
  ],
  playAudio: [
    MEDIA_ARGUMENTS.slice(1),
    'let m = playAudio(file: "a.mp3", async: true, repeat: true, startAt: 1 s, endAt: 2 s, volume: 0.5, priorityInterrupt: true) {\n    say "Again."\n}',
  ],
  playVideo: [
    MEDIA_ARGUMENTS.slice(1),
    'let m = playVideo(file: "a.mp4", async: true, repeat: 3 times, startAt: 1 s, endAt: 2 s, volume: 0.5, priorityInterrupt: true) {\n    say "Again."\n}',
  ],
};

test("every command has editor help that names each option the parser accepts", () => {
  for (const name of [...engineCommands, "wait"]) {
    const facts = commandFacts(name);
    if (facts?.renamed !== undefined) continue;
    if (facts?.interaction === undefined) {
      const document = createLanguageDocument("file:///main.tease", name);
      const position = languagePositionAt(document, name.length);
      const help = languageContextHelp(document, position);
      assert.equal(help?.command, name, name);
      assert.ok(help.syntax.startsWith(name), name);
      assert.deepEqual(languageHover(document, position)?.contents, [
        `**${name}**`,
        help.summary,
        `Syntax: \`${help.syntax}\``,
      ]);
      const parameters = languageSignatureHelp(document, position)?.parameters ?? [];
      const [options, call] = COMMAND_OPTIONS[name] ?? [[], null];
      for (const option of options) {
        assert.ok(help.syntax.includes(`[, ${option}:`), `${name}: ${option} in ${help.syntax}`);
        assert.ok(parameters.includes(option), `${name}: ${option} in ${parameters.join(", ")}`);
      }
      // The options the help names compile where it names them.
      if (call !== null) assert.deepEqual(compileSource(`${call}\nexit`).diagnostics, [], call);
      continue;
    }
    const source = `let answer = ${name}`;
    const document = createLanguageDocument("file:///main.tease", source);
    const position = languagePositionAt(document, source.length);
    const options =
      facts.interaction === "button" ? SHOW_BUTTON_OPTIONS : askOptionNames(facts.interaction);
    const required =
      facts.interaction === "button" ? [] : requiredAskOptionNames(facts.interaction);
    const help = languageContextHelp(document, position);
    assert.equal(help?.command, name, name);
    assert.ok(help.syntax.startsWith(`${name} `), name);
    for (const option of options) {
      // An option that the ask needs is written without brackets.
      const written = required.includes(option) ? `, ${option}:` : `[, ${option}:`;
      assert.ok(help.syntax.includes(written), `${name}: ${option} in ${help.syntax}`);
    }
    assert.deepEqual(languageSignatureHelp(document, position)?.parameters.slice(2), options, name);
  }
});

test("say's help names the options of its message modes", () => {
  const document = createLanguageDocument("file:///main.tease", 'say "Hi"');
  const summary = languageContextHelp(document, languagePositionAt(document, 1))?.summary ?? "";
  for (const option of MESSAGE_PRESENTATION_OPTIONS.prose)
    assert.ok(summary.includes(option), option);
});

test("help of a command covers its arguments as the parser reads them, and follows the option being written", () => {
  // `|` marks the cursor: the command with help there, and the parameter being written.
  for (const [marked, command, parameter] of [
    ['showPopup("Done", buttonText: |', "showPopup", "buttonText"],
    ['let shown = showPopup "Done|"', "showPopup", "message"],
    ['playAudio(file: "a.mp3", volume: |)', "playAudio", "volume"],
    ['let t = timer(duration: 1 s, async: true, label: "Go|")', "timer", "label"],
    ['let b = showPermanentButton "Stop", persist: |', "showPermanentButton", "persist"],
    ["wait (1..3) s|", "wait", "duration"],
    // The innermost of a call and a command has the help.
    ["showPopup toString(count|", "toString", "value"],
    ['let t = timer async 5 s {\n    say "Hi|"\n}', "say", "text"],
    ["let t = timer async 5 s {\n    count = 1|\n}", null, null],
    ["let t = timer(duration: 1 s, async: true)|", null, null],
    // A comma of the enclosing call ends a command's value, also while it is being written.
    ['say(showPopup "x", |1 s)', "say", "text"],
    ['say(showPopup "x", |', "say", "text"],
    ["say(timer async 5 s, |1 s)", "say", "text"],
    ["say(showCamera, |1 s)", "say", "text"],
    // A call form after a space, where the parser reads one, and a value in braces, which is no block.
    ['showPopup ("x", buttonText: |"Close")', "showPopup", "buttonText"],
    ['say(showPopup ("x"), |1 s)', "say", "text"],
    ["timer async { duration: 1 s| }.duration", "timer", "duration"],
    // Where the parser read a command's arguments in a statement it cannot read yet, such as one without its block.
    ['showPermanentButton "Go " + { text: "now|" }.text', "showPermanentButton", "text"],
    ['let t = timer async showPopup "x" "la|bel" {', "timer", "duration"],
    ['let t = timer async showPopup "x" |"label"', "timer", "duration"],
    ['let b = showPermanentButton "Stop", |', "showPermanentButton", "text"],
    // A key or a property named `wait` is no command.
    ["let x = { wait: 1| }", null, null],
    ["let x = { wait: 1 }\nsay x.wait|", "say", "text"],
    ["let t = timer(duration: 1 s, async: true) {\n    wait 1 s\n|}", null, null],
    // Below a text without its closing quote, and behind a quote too many or a copied one in the arguments themselves.
    ['say "Stand\nshowPopup("x", buttonText: "Cl|ose")', "showPopup", "buttonText"],
    ['say "Stand\nsay ",| and then"', "say", "text"],
    ['showPopup("x"", buttonText: "Cl|ose")', "showPopup", "buttonText"],
    ["showPopup('It isn't, it is', buttonText: \"Cl|ose\")", "showPopup", "buttonText"],
  ] as const) {
    const offset = marked.indexOf("|");
    const document = createLanguageDocument("file:///main.tease", marked.replace("|", ""));
    const position = languagePositionAt(document, offset);
    const signature = languageSignatureHelp(document, position);
    assert.deepEqual(
      [
        languageContextHelp(document, position)?.command ?? null,
        signature === null ? null : signature.parameters[signature.activeParameter],
      ],
      [command, parameter],
      marked,
    );
  }
});

test("completion exposes optional speaker and current say modifiers", () => {
  const speakers = labels('speaker mistress { name: "Mistress" }\nlet answer = askText as');
  assert.ok(speakers.includes("mistress"));
  assert.ok(labels("let photo = askImage").includes("as"));
  // Offered after an askImage only where that surely takes a speaker, and not for the key of a save.
  for (const [line, offered] of [
    ["askImage as", true],
    ["let photo: string? = askImage as", true],
    ["row.photo = askImage as", true],
    ["function ask { return askImage as", true],
    ["save askImage as", false],
    ["save old otherwise\n  askImage as", false],
    ["function f(a = askImage as", false],
    ["let x = { askImage as", false],
    ["timer 5 s, label = askImage as", false],
    ["let askImage as", false],
  ] as const)
    assert.equal(labels(`speaker mistress {}\n${line}`).includes("mistress"), offered, line);
  const protectedSpeaker = labels(
    'speaker set { name: "Set" }\nspeaker mistress { name: "Mistress" }\nsay as',
  );
  assert.ok(protectedSpeaker.includes("mistress"));
  assert.ok(!protectedSpeaker.includes("set"));
  const say = labels("say");
  assert.ok(say.includes("as"));
  assert.ok(say.includes("skippable"));
  assert.ok(say.includes("unskippable"));
});

test("the pacing values offered after a say's comma compile there", () => {
  // `|` marks the cursor, and the rest is written after the completion.
  const cases: readonly (readonly [marked: string, rest: string])[] = [
    ['say "Hi",|\nexit', ""],
    ['say "Hi", |\nexit', ""],
    ['say("Hi", |)\nexit', ""],
    ['say("Hi", |', ")\nexit"],
    ['let line = say "Hi", |\nexit', ""],
    ['say askImage("Hi"), |\nexit', ""],
    ['let lines = [say("Hi", |)]\nexit', ""],
    ['speaker mistress { name: "Mistress" }\nsay as mistress skippable "Hi", |\nexit', ""],
  ];
  for (const [marked, rest] of cases) {
    const offset = marked.indexOf("|");
    const source = marked.replace("|", "");
    const document = createLanguageDocument("file:///main.tease", source);
    const values = languageCompletions(document, languagePositionAt(document, offset)).filter(
      (item) => item.kind === "value",
    );
    assert.ok(
      values.some((item) => item.label === "instant"),
      marked,
    );
    for (const item of values) {
      const completed = source.slice(0, offset) + item.insertText + source.slice(offset) + rest;
      assert.deepEqual(compileSource(completed).diagnostics, [], completed);
    }
  }
});

test("context, hover, and signature help select the compact command and its slots", () => {
  const document = createLanguageDocument(
    "file:///main.tease",
    'let answer = askText "Type here"\nexit',
  );
  const start = document.text.indexOf("askText");
  const position = languagePositionAt(document, document.text.indexOf("Type"));
  assert.equal(languageContextHelp(document, position)?.command, "askText");
  assert.deepEqual(languageHover(document, position)?.range, {
    start: languagePositionAt(document, start),
    end: languagePositionAt(document, start + "askText".length),
  });
  const signature = languageSignatureHelp(document, position);
  assert.deepEqual(signature?.parameters, ["speaker", "question", "prefill", "hint"]);
  assert.equal(signature?.activeParameter, 1);
});

/** The help at the end of `source`: its command, the signature's label, and its active parameter. */
const help = (source: string, after = "") => {
  const document = createLanguageDocument("file:///main.tease", source + after);
  const position = languagePositionAt(document, source.length);
  const signature = languageSignatureHelp(document, position);
  return [
    languageContextHelp(document, position)?.command ?? null,
    signature?.label ?? null,
    signature === null ? null : (signature.parameters[signature.activeParameter] ?? null),
  ];
};

test("a conversion call has help from its contract, also while it is being written", () => {
  for (const name of CONVERSION_FUNCTIONS) {
    const document = createLanguageDocument("file:///main.tease", `say ${name}(value`);
    const position = languagePositionAt(document, document.text.length);
    const context = languageContextHelp(document, position);
    assert.deepEqual([context?.command, context?.summary], [name, CONVERSIONS[name].summary]);
    assert.deepEqual(languageHover(document, position)?.contents, [
      `**${name}**`,
      CONVERSIONS[name].summary,
      `Syntax: \`${context?.syntax}\``,
    ]);
    assert.deepEqual(languageHover(document, position)?.range, {
      start: languagePositionAt(document, 4),
      end: languagePositionAt(document, 4 + name.length),
    });
  }
  // The syntax is the call's shape (V30 §8, §13, §35), and the active parameter the argument being written.
  assert.deepEqual(help("say toNumber("), [
    "toNumber",
    "toNumber(value [, default: number])",
    "value",
  ]);
  assert.deepEqual(help("say toNumber(text, default: "), [
    "toNumber",
    "toNumber(value [, default: number])",
    "default",
  ]);
  assert.deepEqual(help("let rule = toRegex(text, ", ")\nexit"), [
    "toRegex",
    "toRegex(text, default: regex?)",
    "default",
  ]);
  assert.deepEqual(help("say fromJson(text, files: false, default: "), [
    "fromJson",
    "fromJson(text, default: value [, files: boolean])",
    "default",
  ]);
  assert.deepEqual(help("say toJson(value, "), [
    "toJson",
    "toJson(value [, files: boolean])",
    "files",
  ]);
  const dateTime =
    "toDateTime(value [, default: datetime])  or  toDateTime(date, time [, default: datetime])";
  assert.deepEqual(help("let at = toDateTime(text"), ["toDateTime", dateTime, "value"]);
  assert.deepEqual(help("let at = toDateTime(day, "), ["toDateTime", dateTime, "time"]);
  // The innermost of a command and a call has the help: a call in a say or an interpolation, an ask in a call.
  assert.deepEqual(help('say "${toBase64(text'), ["toBase64", "toBase64(text)", "text"]);
  assert.equal(help('say toString(askText "Name?')[0], "askText");
  // A method of the same name converts through the player's zone (V30 §35), so it has its own help, and a declared name
  // is no call.
  assert.deepEqual(help("say stamp.toDateTime(", ").toISO()\nexit"), [
    "toDateTime",
    "value.toDateTime()",
    null,
  ]);
  assert.deepEqual(help("say local.toAbsoluteDateTime(", ").toISO()\nexit"), [
    "toAbsoluteDateTime",
    "value.toAbsoluteDateTime()",
    null,
  ]);
  assert.equal(help("function toNumber(")[0], null);
  assert.equal(help("say toString(count) + ")[0], "say");
  assert.equal(help("sa", "y toString(count)\nexit")[0], "say");
});

test("a random function's call has help from its contract, also while it is being written", () => {
  for (const name of RANDOM_FUNCTIONS) {
    const document = createLanguageDocument("file:///main.tease", `say ${name}(`);
    const position = languagePositionAt(document, document.text.length);
    const context = languageContextHelp(document, position);
    assert.deepEqual([context?.command, context?.summary], [name, RANDOM_CONTRACTS[name].summary]);
    assert.deepEqual(languageHover(document, position)?.contents, [
      `**${name}**`,
      RANDOM_CONTRACTS[name].summary,
      `Syntax: \`${context?.syntax}\``,
    ]);
  }
  // The syntax is the call's shape (V30 §4), and the active parameter the argument being written.
  assert.deepEqual(help("say random("), ["random", "random()", null]);
  assert.deepEqual(help("if chance("), ["chance", "chance(percent)", "percent"]);
  assert.deepEqual(help("let roll = randomInteger("), [
    "randomInteger",
    "randomInteger(range)",
    "range",
  ]);
  assert.deepEqual(help("let pause = randomNormal(30, "), [
    "randomNormal",
    "randomNormal(mean, spread)",
    "spread",
  ]);
  assert.deepEqual(help("let reps = round(randomPert(5, 10, "), [
    "randomPert",
    "randomPert(min, mostLikely, max)",
    "max",
  ]);
  const weighted = "randomWeighted(dict)  or  randomWeighted(list, weight: text)";
  assert.deepEqual(help("let task = randomWeighted("), ["randomWeighted", weighted, "dict"]);
  assert.deepEqual(help("let task = randomWeighted(tasks, weight: "), [
    "randomWeighted",
    weighted,
    "weight",
  ]);
  // A list's draw, a declared name, and a property are no call of the function.
  assert.deepEqual(help("say items.random(", ")\nexit"), [
    "random",
    "list.random()  or  set.random()",
    null,
  ]);
  assert.equal(help("function chance(")[0], null);
});

test("a numeric or angle function's call has help from its contract, also while it is being written", () => {
  for (const name of NUMERIC_FUNCTIONS) {
    const document = createLanguageDocument("file:///main.tease", `say ${name}(`);
    const position = languagePositionAt(document, document.text.length);
    const context = languageContextHelp(document, position);
    assert.deepEqual([context?.command, context?.summary], [name, NUMERIC_CONTRACTS[name].summary]);
    assert.deepEqual(languageHover(document, position)?.contents, [
      `**${name}**`,
      NUMERIC_CONTRACTS[name].summary,
      `Syntax: \`${context?.syntax}\``,
    ]);
  }
  // The syntax is the call's shape (V30 §13), and the active parameter the argument being written.
  const round = "round(value [, decimals: number])";
  assert.deepEqual(help("say round("), ["round", round, "value"]);
  assert.deepEqual(help("say round(2.675, "), ["round", round, "decimals"]);
  assert.deepEqual(help("say round(2.675, decimals: "), ["round", round, "decimals"]);
  assert.deepEqual(help("let level = clamp(level, 1, "), [
    "clamp",
    "clamp(value, min, max)",
    "max",
  ]);
  assert.deepEqual(help("let heading = atan2("), ["atan2", "atan2(y, x)", "y"]);
  assert.deepEqual(help("say sqrt(abs("), ["abs", "abs(value)", "value"]);
  assert.deepEqual(help("say sin("), ["sin", "sin(angle)", "angle"]);
  // A declared name is no call of the function.
  assert.equal(help("function sqrt(")[0], null);
});

test("a method that only text has has help from its contract, also while it is being written", () => {
  for (const [name, method] of Object.entries(TEXT_METHODS)) {
    const document = createLanguageDocument("file:///main.tease", `say name.${name}(`);
    const position = languagePositionAt(document, document.text.length);
    const context = languageContextHelp(document, position);
    // A method that lists, sets, dicts, or other values have too may be called on one of them.
    if (!isTextOnlyMethod(name)) {
      assert.equal(context?.command, "say", name);
      continue;
    }
    assert.deepEqual([context?.command, context?.summary], [name, method.summary]);
    assert.deepEqual(languageHover(document, position)?.contents, [
      `**${name}**`,
      method.summary,
      `Syntax: \`${context?.syntax}\``,
    ]);
  }
  // The syntax is the call's shape (V30 §8), and the active parameter the argument being written.
  assert.deepEqual(help("say name.trim("), ["trim", "text.trim()", null]);
  assert.deepEqual(help('say "a,b".split('), ["split", "text.split(separator)", "separator"]);
  assert.deepEqual(help("say name.substring(1, "), [
    "substring",
    "text.substring(start [, end])",
    "end",
  ]);
  assert.deepEqual(help('say toNumber(code.padStart(3, "0").replace(/0/, '), [
    "replace",
    "text.replace(search, replacement)",
    "replacement",
  ]);
  // `repeat`, which the lexer reads as a keyword, and a call inside another's arguments.
  assert.deepEqual(help('say "ab".repeat('), ["repeat", "text.repeat(count)", "count"]);
  assert.equal(help("say toNumber(code.trim(), default: ", "0)")[0], "toNumber");
  // A function and a property are no call of the method.
  assert.equal(help("say trim(")[0], "say");
  assert.equal(help("say (name.trim)(")[0], "say");
});

test("a clock read or a method of a date or time value has help from its contract, also while it is being written", () => {
  const help = (source: string) => {
    const document = createLanguageDocument("file:///main.tease", source);
    const position = languagePositionAt(document, source.length);
    const context = languageContextHelp(document, position);
    return [context?.command ?? null, context?.summary ?? null, context?.syntax ?? null];
  };
  for (const [name, read] of Object.entries(CLOCK_CONTRACTS))
    assert.deepEqual(help(`let now = ${name}(`), [name, read.summary, `${name}()`]);
  for (const [name, method] of Object.entries(TEMPORAL_METHODS))
    assert.deepEqual(help(`say stamp.${name}(`), [name, method.summary, `value.${name}()`]);
  // A method of the same name as a conversion is the method, and the conversion stays the function.
  assert.equal(help("say stamp.toDateTime(")[1], TEMPORAL_METHODS.toDateTime.summary);
  assert.equal(help("say toDateTime(")[1], CONVERSIONS.toDateTime.summary);
  assert.deepEqual(help("say toNumber(getDate().toISO(), default: "), [
    "toNumber",
    CONVERSIONS.toNumber.summary,
    "toNumber(value [, default: number])",
  ]);
  // A declared function and a property are no call of the built-in.
  assert.notEqual(help("function getDate(")[0], "getDate");
  assert.equal(help("say (stamp.toISO)(")[0], "say");
});

test("a list function's call has help from its contract, also while it is being written", () => {
  for (const name of LIST_FUNCTIONS) {
    const document = createLanguageDocument("file:///main.tease", `say ${name}(`);
    const position = languagePositionAt(document, document.text.length);
    const context = languageContextHelp(document, position);
    assert.deepEqual(
      [context?.command, context?.summary],
      [name, LIST_FUNCTION_CONTRACTS[name].summary],
    );
    assert.deepEqual(languageHover(document, position)?.contents, [
      `**${name}**`,
      LIST_FUNCTION_CONTRACTS[name].summary,
      `Syntax: \`${context?.syntax}\``,
    ]);
  }
  // The syntax is the call's shape (V30 §16), and the active parameter the argument being written.
  const percentile = "percentile(list, percentage [, by: text])";
  assert.deepEqual(help("say percentile("), ["percentile", percentile, "list"]);
  assert.deepEqual(help("say percentile(scores, "), ["percentile", percentile, "percentage"]);
  assert.deepEqual(help("say percentile(scores, 10, "), ["percentile", percentile, "by"]);
  assert.deepEqual(help('say sum(sessions, by: "count"'), ["sum", "sum(list [, by: text])", "by"]);
  assert.deepEqual(help("let line = linearRegression(points, x: "), [
    "linearRegression",
    "linearRegression(list [, y: text] [, x: text])",
    "x",
  ]);
  assert.deepEqual(help("say predict(line, "), ["predict", "predict(line, x)", "x"]);
  // `min` and `max` take one list, or any number of values.
  const min = "min(value, value, ...)  or  min(list [, by: text])";
  assert.deepEqual(help("say min("), ["min", min, "list"]);
  assert.deepEqual(help("say min(20, total, "), ["min", min, "value"]);
  assert.deepEqual(help("say max(sum(scores), "), [
    "max",
    "max(value, value, ...)  or  max(list [, by: text])",
    "value",
  ]);
  // A declared name is no call of the function, and a method of the same name is not either.
  assert.equal(help("function sum(")[0], null);
  assert.equal(help("say scores.sum(")[0], "say");
});

test("a method that only lists and sets have has help from its contract, also while it is being written", () => {
  for (const method of Object.values(LIST_METHODS)) {
    const name = method.name;
    const document = createLanguageDocument("file:///main.tease", `say items.${name}(`);
    const position = languagePositionAt(document, document.text.length);
    const context = languageContextHelp(document, position);
    const contract: ListMethod = method;
    // A method that text, dicts, handles, or ranges have too may be called on one of them.
    if (
      Object.hasOwn(TEXT_METHODS, name) ||
      Object.hasOwn(DICT_METHODS, name) ||
      isAnyHandleMethod(name) ||
      contract.shared === true
    ) {
      assert.equal(context?.command, isTextOnlyMethod(name) ? name : "say", name);
      continue;
    }
    assert.deepEqual([context?.command, context?.summary], [name, method.summary]);
    assert.deepEqual(languageHover(document, position)?.contents, [
      `**${name}**`,
      method.summary,
      `Syntax: \`${context?.syntax}\``,
    ]);
  }
  // The syntax is the call's shape (V30 §16), and the active parameter the argument being written.
  assert.deepEqual(help("items.add("), ["add", "list.add(value)  or  set.add(value)", "value"]);
  assert.deepEqual(help("say items.takeLast("), ["takeLast", "list.takeLast(count)", "count"]);
  assert.deepEqual(help('say items.join(", ".repeat('), ["repeat", "text.repeat(count)", "count"]);
  assert.deepEqual(help("say items.join("), ["join", "list.join([separator])", "separator"]);
  assert.deepEqual(help("say mine.union(yours.toSet("), ["toSet", "list.toSet()", null]);
  assert.deepEqual(help("items.shuffle(", ")"), ["shuffle", "list.shuffle()", null]);
  assert.deepEqual(help('toys.sort(by: "level", descending: '), [
    "sort",
    "list.sort([by: text] [, descending: boolean])",
    "descending",
  ]);
  // A function of the same name, and a method that dicts or text have too, are no call of the method.
  assert.equal(help("say add(")[0], "say");
  assert.equal(help("say items.remove(")[0], "say");
  assert.equal(help("say items.indexOf(")[0], "say");
});

test("a method that only timers and media have has help from its contract, also while it is being written", () => {
  const help = (source: string) => {
    const document = createLanguageDocument("file:///main.tease", source);
    const position = languagePositionAt(document, source.length);
    const context = languageContextHelp(document, position);
    return [context?.command ?? null, context?.summary ?? null, context?.syntax ?? null];
  };
  // Timers and media share the help of each method, which takes no arguments.
  for (const kind of ["timer", "media"] as const)
    for (const [name, method] of Object.entries(HANDLE_MEMBERS[kind].methods)) {
      assert.deepEqual(help(`music.${name}(`), [name, method.summary, `handle.${name}()`]);
      const document = createLanguageDocument("file:///main.tease", `music.${name}(`);
      assert.deepEqual(
        languageSignatureHelp(document, languagePositionAt(document, document.text.length))
          ?.parameters,
        [],
      );
    }
  assert.equal(help("say toString(music.stop(")[0], "stop");
  // Lists, sets, and dicts have a `remove` too, and a message's and a permanent button's differ.
  assert.equal(help("say toString(line.remove(")[0], "toString");
  // A declared function and a property are no call of the method.
  assert.equal(help("say toString(stop(")[0], "toString");
  assert.equal(help("say toString((music.pause)(")[0], "toString");
});

test("askChoice help names set options and the prefill after the options (V30 §19)", () => {
  const source = 'let pick = askChoice hint: "Hint", set["a", "b"], prefill: "b"\nexit';
  assert.deepEqual(compileSource(source).diagnostics, []);
  const document = createLanguageDocument("file:///main.tease", source);
  const at = (text: string) => languagePositionAt(document, source.indexOf(text) + text.length);
  const hover = languageHover(document, at("askC"));
  assert.ok(hover?.contents.some((line) => /\bset\b/u.test(line)));
  assert.ok(hover?.contents.some((line) => line.includes("[, prefill: value]")));
  const slot = (text: string) => {
    const help = languageSignatureHelp(document, at(text));
    return help === null ? null : help.parameters[help.activeParameter];
  };
  // An option's value written before ':' is no named option.
  assert.equal(slot('hint: "Hi'), "options");
  assert.equal(slot('set["a'), "options");
  assert.equal(slot("prefill: "), "prefill");
});

test("formatting reaches a command inside a computed call target", () => {
  const document = createLanguageDocument(
    "file:///main.tease",
    'call script(askText   "Room?")\nexit',
  );
  assert.equal(formatLanguageDocument(document).text, 'call script(askText "Room?")\nexit');
});

test("formatting a say leaves its regex literals as written, also in a nested say", () => {
  // The parse finds a regex after a message mode; lexing the say alone would take its slashes for division.
  const source = [
    "speaker vera {}",
    "say   as   vera /a ,b/",
    "say   prose() /c ,d/",
    "say (say   prose() /e ,f/).text",
    'say "${(say prose() /g ,h/).text}"',
    "exit",
  ].join("\n");
  assert.equal(
    formatLanguageDocument(createLanguageDocument("file:///main.tease", source)).text,
    source.replaceAll("   ", " "),
  );
});

test("formatting spaces an ask's question mode and reaches the asks inside its options", () => {
  const document = createLanguageDocument(
    "file:///main.tease",
    'let name = askText   prose(font: askText   "Font?")   "Name?"\nlet pic = askImage prose(font: askText   "Font?") ("Image?")\nexit',
  );
  assert.equal(
    formatLanguageDocument(document).text,
    'let name = askText prose(font: askText "Font?") "Name?"\nlet pic = askImage prose(font: askText "Font?") ("Image?")\nexit',
  );
});

test("editor help and formatting cover showButton used as a value with a timeout", () => {
  const source = 'let elapsed = showButton   as   mistress "Go", timeout: 5 s';
  const document = createLanguageDocument(
    "file:///main.tease",
    `speaker mistress { name: "Mistress" }\n${source}\nexit`,
  );
  const start = document.text.indexOf("showButton");
  const hover = languageHover(document, languagePositionAt(document, document.text.indexOf("5")));
  assert.deepEqual(hover?.range, {
    start: languagePositionAt(document, start),
    end: languagePositionAt(document, start + "showButton".length),
  });
  assert.ok(hover?.contents.some((line) => line.includes("timeout: duration")));
  assert.match(
    formatLanguageDocument(document).text,
    /let elapsed = showButton as mistress "Go", timeout: 5/u,
  );
});

test("formatting and help reach a say used as a value, which keeps its parentheses where they are written", () => {
  const document = createLanguageDocument(
    "file:///main.tease",
    'let line = say   "Waiting."  ,instant\nlet lines = [say("A" ,instant), say   ("B")]\nexit',
  );
  assert.equal(
    formatLanguageDocument(document).text,
    'let line = say "Waiting.", instant\nlet lines = [say("A", instant), say ("B")]\nexit',
  );
  const hover = languageHover(document, languagePositionAt(document, document.text.indexOf('"A"')));
  assert.ok(hover?.contents.some((line) => line.includes("messageHandle")));
});

test("formatting and help reach a command in a named timer's label and display and in an askChoice's parts", () => {
  // The parts come from the shared order helpers: a named timer's label may come first, and an askChoice's prefill
  // follows its options.
  const source = [
    'let t = timer(label: askText   "Label?", duration: 5 s, display: askText   "Display?", async: true)',
    'let c = askChoice yes: askText   "Yes?", no: "No", prefill: askText   "Which?"',
    "exit",
  ].join("\n");
  const document = createLanguageDocument("file:///main.tease", source);
  assert.equal(formatLanguageDocument(document).text, source.replaceAll("   ", " "));
  for (const question of ['"Label?"', '"Display?"', '"Yes?"', '"Which?"']) {
    const offset = source.indexOf(question);
    const command = source.lastIndexOf("askText", offset);
    assert.deepEqual(
      languageHover(document, languagePositionAt(document, offset + 1))?.range,
      {
        start: languagePositionAt(document, command),
        end: languagePositionAt(document, command + "askText".length),
      },
      question,
    );
  }
});

const DEEP_SAY = 'say   "deep"  ,instant';

/**
 * The deepest `say` has irregular owned whitespace, so formatting that stops descending leaves it unchanged. With
 * `refusal`, the source nests past a bound, so it does not compile but gives that error; it parses, so it is formatted.
 */
function assertDeepSayTooling(source: string, refusal?: "TSC012"): void {
  const document = createLanguageDocument("file:///main.tease", source);
  const start = source.indexOf(DEEP_SAY);
  const formatted = formatLanguageDocument(document);
  if (refusal !== undefined) {
    const { diagnostics, plan } = compileSource(source);
    assert.deepEqual(
      {
        errors: diagnostics.filter(({ severity }) => severity === "error").map(({ code }) => code),
        planned: plan !== null,
      },
      { errors: [refusal], planned: false },
    );
  } else {
    assert.notEqual(compileSource(source).plan, null);
  }
  assert.equal(formatted.text, source.replace(DEEP_SAY, 'say "deep", instant'));
  assert.notEqual(formatted.edits.length, 0);
  for (const edit of formatted.edits) {
    assert.ok(edit.range.start.offset > start && edit.range.end.offset < start + DEEP_SAY.length);
  }
  const say = classifyTokens(source).find((token) => token.span.start.offset === start);
  assert.equal(say?.kind, "keyword");
  const hover = languageHover(document, languagePositionAt(document, start + 1));
  assert.deepEqual(hover?.range, {
    start: languagePositionAt(document, start),
    end: languagePositionAt(document, start + "say".length),
  });
  const topLevel = createLanguageDocument("file:///top.tease", 'say "top"\nexit');
  assert.deepEqual(
    hover?.contents,
    languageHover(topLevel, languagePositionAt(topLevel, 1))?.contents,
  );
}

test("hover and formatting handle deeply nested source inside a timer expiry block, which the analysis refuses", () => {
  const depth = 4_000;
  assertDeepSayTooling(
    `timer async 1 s {\n${"if true {\n".repeat(depth)}${DEEP_SAY}\n${"}\n".repeat(depth)}}\nexit\n`,
    "TSC012",
  );
});

test("formatter normalizes compact owned whitespace and is idempotent", () => {
  const source = [
    'speaker mistress { name: "Mistress" }',
    'showButton   as   mistress   "Continue"',
    'let answer = askText   as   mistress   "Type here"',
    'let result = askChoice   first :   "A"  ,\n   second  : "B"',
    'let several = askChoices   first :   "A"  ,\n   "B", prefill: ["B"]',
    'say as mistress skippable   "Good",   instant',
    "exit",
  ].join("\n");
  const document = createLanguageDocument("file:///main.tease", source);
  const first = formatLanguageDocument(document);
  assert.match(first.text, /showButton as mistress "Continue"/u);
  assert.match(first.text, /askText as mistress "Type here"/u);
  assert.match(first.text, /askChoice first: "A", second: "B"/u);
  assert.match(first.text, /askChoices first: "A", "B", prefill: \["B"\]/u);
  assert.match(first.text, /"Good", instant/u);
  const second = formatLanguageDocument(createLanguageDocument(document.uri, first.text));
  assert.equal(second.text, first.text);
  assert.equal(second.edits.length, 0);
});

test("formatter preserves strings, escapes, interpolation, comments, and choice order", () => {
  const source = [
    "// keep  comment spacing",
    'let prefix = "x  y"',
    'let result = askChoice   first :   "A  ${prefix}"  ,   second  :  "B\\n  C"',
    "exit",
  ].join("\n");
  const result = formatLanguageDocument(createLanguageDocument("file:///main.tease", source));
  assert.notEqual(result.edits.length, 0);
  const formatted = result.text;
  assert.ok(formatted.includes("// keep  comment spacing"));
  assert.ok(formatted.includes('"x  y"'));
  assert.ok(formatted.includes('askChoice first: "A  ${prefix}", second: "B\\n  C"'));
  assert.ok(formatted.indexOf("first:") < formatted.indexOf("second:"));
});

test("formatter preserves block-string values and is idempotent", () => {
  const source = 'say   """\r\n\tFirst\r\n\t  Second ${1 + 1}\r\n\t""",   instant\nexit';
  const document = createLanguageDocument("file:///block.tease", source);
  const first = formatLanguageDocument(document);
  const second = formatLanguageDocument(createLanguageDocument(document.uri, first.text));
  assert.equal(second.text, first.text);
  assert.equal(second.edits.length, 0);

  for (const candidate of [source, first.text]) {
    const compiled = compileSource(candidate);
    assert.deepEqual(compiled.diagnostics, []);
    assert.notEqual(compiled.plan, null);
    assert.equal(saidTexts(firstStop(compiled.plan!).events)[0], "First\n  Second 2");
  }
});

test("formatter formats a file that uses what another file declares, and its project still compiles", () => {
  const main =
    'speaker guide { name: "Guide" }\nglobal line = { say: "Done!" }\ngoto "room.tease"\n';
  for (const [room, expected] of [
    ['say   as guide "Hello"\nexit\n', 'say as guide "Hello"\nexit\n'],
    // (a property named `say` ends its statement: it is no command, whose value would follow)
    [
      "say   (timer async 5 s {\n  let done = line.say\n  say   done\n}).remaining\nexit\n",
      "say (timer async 5 s {\n  let done = line.say\n  say done\n}).remaining\nexit\n",
    ],
  ] as const) {
    const document = createLanguageDocument("file:///room.tease", room);
    assert.equal(formatLanguageDocument(document).text, expected);
    for (const source of [room, expected]) {
      const { diagnostics } = compileProject([
        { path: "main.tease", source: main },
        { path: "room.tease", source },
      ]);
      assert.deepEqual(diagnostics, []);
    }
  }
});

test("formatter leaves malformed and incomplete source untouched", () => {
  for (const source of [
    "showButton",
    "let x = askChoice",
    'let x = askChoice "A",',
    "let x = askText as",
  ]) {
    const result = formatLanguageDocument(createLanguageDocument("file:///main.tease", source));
    assert.equal(result.text, source);
    assert.equal(result.edits.length, 0);
  }
});

/** The length of each script that the parser reads while `run` runs. */
function lengthsRead(run: () => void): readonly number[] {
  const { parseProgram } = Parser.prototype;
  const read: number[] = [];
  Parser.prototype.parseProgram = function (this: Parser) {
    read.push(this.tokens.at(-1)!.span.end.offset);
    return parseProgram.call(this);
  };
  try {
    run();
  } finally {
    Parser.prototype.parseProgram = parseProgram;
  }
  return read;
}

test("only a compile that is asked for compiles a script again, to prove what a message tells", () => {
  const start = 'speaker guide { name: "Guide" }\nsay   as guide   "Ready?"\n';
  const comma = "let sizes = [1 2]\n";
  for (const [slip, proved] of [
    [comma, / Write 'let sizes = \[1, 2\]'\.$/u],
    ['if true {\n  repeat 2 {\n    say "a"\n} else {\n  say "b"\n}\n', /^A '\}' is missing\. If/u],
    ['repeat 3 {\n  if true {\n    say "a"\n  say "b"\n}\n', /If the indentation is right/u],
  ] as const) {
    const source = `${start}${slip}exit\n`;
    const files = [{ path: "main.tease", source, text: source }];
    const document = createLanguageDocument("file:///main.tease", source);
    const general = parse(source).diagnostics.map(({ message }) => message);
    assert.doesNotMatch(general[0]!, proved);
    // Only the script with the lost sign written in it is longer.
    const proofs = (run: () => void) =>
      lengthsRead(run).filter((length) => length > source.length).length;
    for (const diagnosticsOf of [
      () => compileSource(source).diagnostics,
      () => compileProject(files).diagnostics,
    ])
      assert.equal(
        proofs(() => assert.match(diagnosticsOf()[0]!.message, proved)),
        1,
        `${String(diagnosticsOf)}: ${slip}`,
      );
    for (const diagnosticsOf of [
      () => languageDiagnostics(document),
      () => languageProjectOverview(files)[0]!.diagnostics,
    ]) {
      const messages = () => diagnosticsOf().map(({ message }) => message);
      assert.equal(
        proofs(() => assert.deepEqual(messages(), general)),
        0,
        `${String(diagnosticsOf)}: ${slip}`,
      );
    }
    if (slip !== comma) continue;
    const others = () => {
      assert.deepEqual(formatLanguageDocument(document), { edits: [], text: source });
      assert.ok(labels(source, source.indexOf("guide   ")).includes("guide"));
    };
    assert.equal(proofs(others), 0);
  }
});

test("a project is not compiled again where the error of another file stays", () => {
  const main = 'repeat 3 {\n  if true {\n    say "a"\n  say "b"\n}\ngoto "room.tease"\n';
  // (the second is an error that does not keep the types from being checked)
  for (const room of ["say toy\nexit\n", 'let toy = load("toy")\nexit\n']) {
    const read = lengthsRead(() =>
      compileProject([
        { path: "main.tease", source: main },
        { path: "room.tease", source: room },
      ]),
    );
    assert.equal(read.filter((length) => length === room.length).length, 1, room);
  }
});

test("editor functions read one text once, and answer for the text they are given after it changes", () => {
  const answers = (text: string) => {
    const document = createLanguageDocument("file:///main.tease", text);
    const at = languagePositionAt(document, text.indexOf("say") + 1);
    return {
      tokens: classifyTokens(text).map(({ kind, span }) => `${kind} ${span.start.offset}`),
      hover: languageHover(document, at)?.range.start.offset,
      diagnostics: languageDiagnostics(document).map(({ code }) => code),
      formatted: formatLanguageDocument(document).text,
    };
  };
  const first = 'say   "Hi"\nexit';
  const second = 'let a = 1\nsay   "${a + missing}"\nexit';
  const expected = {
    tokens: ["keyword 0", "string 6", "string 7", "string 9", "keyword 11"],
    hover: 0,
    diagnostics: [],
    formatted: 'say "Hi"\nexit',
  };
  assert.deepEqual(answers(first), expected);
  const changed = answers(second);
  assert.deepEqual(
    [changed.hover, changed.diagnostics, changed.formatted],
    [10, ["TSV002"], second.replace("say   ", "say ")],
  );
  assert.deepEqual(answers(first), expected);

  // A text classified by a parse of its own takes nothing from the document asked about before it.
  const other = 'let b = "x"';
  assert.deepEqual(
    classifyTokens(other, parse(other)).map(({ span }) => span.end.offset),
    [3, 5, 7, 9, 10, 11],
  );

  const reads = (run: () => void, { length }: string) =>
    lengthsRead(run).filter((read) => read === length).length;
  const image = 'speaker guide { name: "Guide" }\nlet photo = askImage as';
  for (const text of [image, `${image}\nexit`])
    assert.equal(
      reads(() => assert.ok(labels(text, image.length).includes("guide")), text),
      1,
    );
  assert.equal(
    reads(() => answers(second), second),
    1,
  );
  assert.equal(
    reads(() => answers(second), second),
    0,
  );
});

test("a compilation that ran out of call stack is made again for the same text", () => {
  const document = createLanguageDocument("file:///main.tease", 'say "With little stack"\nexit');
  const codes = () => languageDiagnostics(document).map(({ code }) => code);
  const { parseProgram } = Parser.prototype;
  const overflow = (): never => overflow();
  Parser.prototype.parseProgram = overflow;
  try {
    assert.deepEqual(codes(), ["TSC007"]);
  } finally {
    Parser.prototype.parseProgram = parseProgram;
  }
  assert.deepEqual(codes(), []);
});

test("behind a comma of askChoice the help and the offers are the choice's own, whatever ended before it", () => {
  const START = 'say "Hi"\nlet picked = ';
  const UNFINISHED = 'askChoice say("Red").text, "B", message: "Q", ';
  const helpAt = (text: string, offset: number) => {
    const document = createLanguageDocument("file:///main.tease", text);
    const position = languagePositionAt(document, offset);
    const help = languageSignatureHelp(document, position);
    return {
      part: help?.parameters[help.activeParameter] ?? null,
      command: languageHover(document, position)?.range.start.offset ?? null,
      offered: labels(text, offset),
    };
  };
  // What stands before the cursor, and the first part the choice still takes there with a value for it, or nothing.
  for (const [ask, part, value] of [
    ['askChoice "A", ', "options", '"B"'],
    ['askChoice message: say("Red").text, ', "options", '"A", "B"'],
    ['askChoice "A", "B", message: "Q", ', "prefill", '"B"'],
    ['askChoice "A", "B", message: "Q",\n  ', "prefill", '"B"'],
    ['askChoice "A", "B", prefill: "B", ', "message", '"Q"'],
    ['askChoice "A", "B", message: "Q", prefill: "B", ', null, ""],
    [UNFINISHED, "prefill", '"B"'],
    ['askChoice askText "Name?", "B", message: "Q", ', "prefill", '"B"'],
    ['askChoice askText: "A", b: "B", message: "Q", ', "prefill", '"b"'],
    // A compact ask would take the name itself, one in parentheses has ended.
    ['askChoice "A", "B", message: askText "Q", ', null, ""],
    ['askChoice "A", "B", message: askText("Q"), ', "prefill", '"B"'],
  ] as const)
    for (const source of [ask, ask.replace("askChoice ", "askChoice(")]) {
      const before = START + source;
      const after = source.includes("askChoice(") ? ")\nexit" : "\nexit";
      // Whole, and one of them also while its closers are still to be typed, and those of a list around it.
      const unfinished =
        ask === UNFINISHED
          ? ([
              [before, ""],
              [`${START}[${source}`, ""],
            ] as const)
          : [];
      for (const [written, end] of [[before, after] as const, ...unfinished]) {
        const { command, offered, ...help } = helpAt(written + end, written.length);
        assert.equal(help.part, part, written + end);
        assert.equal(command, written.indexOf("askChoice"), written + end);
        if (part !== "options") assert.deepEqual(offered, [], written + end);
        else assert.ok(offered.includes("askText") && !offered.includes("instant"), written + end);
      }
      if (part === null) continue;
      const written = `${before}${part === "options" ? "" : `${part}: `}${value}${after}`;
      const { diagnostics, program } = compileSource(written);
      assert.deepEqual(diagnostics, [], written);
      const picked = program.statements[1];
      assert.ok(picked?.kind === "letStatement", written);
      const choice = picked.initializer;
      assert.ok(choice.kind === "interactionExpression", written);
      assert.equal(choice.interactionKind, "choice", written);
      if (part !== "options")
        assert.notEqual(part === "message" ? choice.question : choice.prefill, null, written);
    }
  // Where the choice failed before the comma, nobody knows whose it is, and nothing is shown.
  for (const source of [
    'askChoice "A", "B", message: "Q", message: "R", ',
    'askChoice "A", "B", message: askText("Q", hint:), ',
    '{ x askChoice("A", "B", message: "Q", ',
  ])
    assert.deepEqual(
      helpAt(START + source, START.length + source.length),
      { part: null, command: null, offered: [] },
      source,
    );
});

test("signature help ignores punctuation inside say strings and tracks grammar slots", () => {
  // Compare slot names, not positions, so adding an accepted slot to a signature does not shift the expectations.
  // `after` follows the cursor.
  const activeSlot = (source: string, after = "") => {
    const document = createLanguageDocument("file:///main.tease", source + after);
    const help = languageSignatureHelp(document, languagePositionAt(document, source.length));
    return help === null ? null : help.parameters[help.activeParameter];
  };
  assert.equal(activeSlot('say "Hello, there"'), "text");
  assert.equal(activeSlot('say "Hello, there",'), "pacing");
  assert.equal(activeSlot("say as narrator"), "speaker");
  assert.equal(activeSlot("say as narrator "), "text");
  assert.equal(activeSlot("say skippable"), "skip policy");
  assert.equal(activeSlot("say skippable "), "text");
  assert.equal(activeSlot("say unskippable "), "text");
  assert.equal(activeSlot("askText as mistress"), "speaker");
  assert.equal(activeSlot("askText as mistress "), "question");
  assert.equal(activeSlot("askNumber as mistress "), "question");
  assert.equal(activeSlot('askText "Name?", prefill: '), "prefill");
  assert.equal(activeSlot("askNumber prefill: "), "prefill");
  assert.equal(activeSlot('askInteger "How many?", prefill: '), "prefill");
  assert.equal(activeSlot('askDateTime "When?", prefill: '), "prefill");
  assert.equal(activeSlot('askText "Name?", hint: '), "hint");
  // A parenthesized ask's own parentheses hold its arguments.
  assert.equal(activeSlot('askText("Q", prefill: '), "prefill");
  assert.equal(activeSlot('askText("Q", hint: '), "hint");
  assert.equal(activeSlot('askText as mistress ("Q", prefill: '), "prefill");
  // So do the parentheses after the question's mode and its own parentheses.
  assert.equal(activeSlot('askText prose() ("Q", prefill: '), "prefill");
  assert.equal(activeSlot('askText as mistress prose(align: "left") ("Q", hint: '), "hint");
  assert.equal(activeSlot('let more = askText prose() ("Q") + '), null);
  assert.equal(activeSlot('askText prose "Q", hint: '), "hint");
  assert.equal(activeSlot('askText("Q"'), "question");
  assert.equal(activeSlot('askText("Q", prefill: pick(hint: 1'), "prefill");
  assert.equal(activeSlot('say "${askText("Q", hint: '), "hint");
  // Its `)` ends it, so what follows belongs to the enclosing construct, if any.
  assert.equal(activeSlot('let more = askInteger("How many?", prefill: 3) + '), null);
  assert.equal(activeSlot('let more = askInteger as mistress ("How many?") + '), null);
  assert.equal(activeSlot('askText("Q", prefill: askText("Default") + '), "prefill");
  assert.equal(activeSlot('say askText("Q") + '), "text");
  // Before its `)`, as an editor that closes brackets leaves the cursor, the ask is still open.
  assert.equal(activeSlot("askText(", ")"), "question");
  assert.equal(activeSlot('askText("Q", hint: ', ")"), "hint");
  assert.equal(activeSlot('askText("Q", prefill: askText(', "))"), "question");
  assert.equal(activeSlot('askText("Q", prefill: askText("D"', "))"), "question");
  assert.equal(activeSlot('askText("Q", prefill: askText("D")', ")"), "prefill");
  assert.equal(activeSlot('askInteger "How many?", hint: "1 to 10", prefill: '), "prefill");
  assert.equal(activeSlot('askText { default: "Name?" }.default'), "question");
  assert.equal(activeSlot('let answer = askText "${askNumber prefill: 3}"'), "question");
  assert.equal(activeSlot("showButton as mistress "), "label");
  assert.equal(activeSlot('showButton "Go", timeout: '), "timeout");
  assert.equal(
    activeSlot('let elapsed = showButton "Go", background: "gold", timeout: 5 s'),
    "timeout",
  );
  assert.equal(activeSlot('showButton "Go", timeout: 5 s, background: '), "background");
  // In its own parentheses a second value without a name is the timeout.
  assert.equal(activeSlot("showButton("), "label");
  assert.equal(activeSlot('showButton as mistress ("Go", '), "timeout");
  assert.equal(activeSlot('showButton("Go", 5 s, background: '), "background");
  assert.equal(activeSlot('let more = showButton("Go") + '), null);
  assert.equal(activeSlot('let e = { x: (showButton "A"), timeout: 3 s'), null);
  assert.equal(
    activeSlot('showButton "A", timeout: (askNumber "Seconds"), background: '),
    "background",
  );
  assert.equal(activeSlot("askChoice as mistress "), "options");
  assert.equal(activeSlot("askChoices as mistress "), "options");
  assert.equal(activeSlot('askChoices "A", "B", prefill: '), "prefill");
  // A choice's options go on after its question, also in its own parentheses, whose `)` ends it.
  assert.equal(activeSlot("askChoice message: "), "message");
  assert.equal(activeSlot('say "Hi"\naskChoice message: "Q", "A'), "options");
  assert.equal(activeSlot('askChoice("A", "B", prefill: '), "prefill");
  assert.equal(activeSlot('let more = askChoice("A", message: "Q") + '), null);
  assert.equal(activeSlot('say ["Hello", "there"]'), "text");
  // The parse ends the first text before its comma, also for a cursor before the quote that shows it.
  assert.equal(activeSlot('let n = "cat"\nsay "${n.replace("a, ', '"b")}"'), "replacement");
  assert.equal(activeSlot('let n = "cat"\nsay "${n.replace("a, "b', '")}"'), "replacement");
});

test("editor help reads only the statement the parser finds at the cursor", () => {
  // The signature slot and the context help's command; hover finds the command as context help does. `after` follows
  // the cursor.
  const help = (source: string, after = "") => {
    const document = createLanguageDocument("file:///main.tease", source + after);
    const position = languagePositionAt(document, source.length);
    const signature = languageSignatureHelp(document, position);
    const hover = languageHover(document, position);
    assert.equal(
      hover?.contents[0] ?? null,
      signature === null ? null : `**${signature.label.split(" ")[0]}**`,
    );
    return [
      signature === null ? null : signature.parameters[signature.activeParameter],
      languageContextHelp(document, position)?.command ?? null,
    ];
  };
  const ask = 'let answer = askText "Q", hint: 1';
  // A later statement, or a line between statements, is not part of an earlier command.
  assert.deepEqual(help(`${ask}\nlet y = `), [null, null]);
  assert.deepEqual(help(`${ask}\n`), [null, null]);
  assert.deepEqual(help(`if true {\n  ${ask}\n  let y = `, "\n}"), [null, null]);
  assert.deepEqual(help(`timer 5 s {\n  ${ask}\n  `, "\n}"), [null, null]);
  assert.deepEqual(help('let answer = askText "Q", hint:\nlet y = '), [null, null]);
  // The rest of the command's line, and every line the command continues on, keep its help.
  assert.deepEqual(help(`${ask} `), ["hint", "askText"]);
  assert.deepEqual(help('let answer = askText "Q", hint: (\n"a"\n) + '), ["hint", "askText"]);
  assert.deepEqual(help('let answer = askText "Q", hint: [\n"a"\n][0] + '), ["hint", "askText"]);
  assert.deepEqual(help('let answer = askText("Q"\n, prefill: "A"\n, hint: '), ["hint", "askText"]);
  assert.deepEqual(help("let answer = askText {\ntext: "), ["question", "askText"]);
  assert.deepEqual(
    help(
      'speaker narrator { alias: "A" }\nlet answer = askText as narrator "Q", hint: (\n speaker.alias + ',
      ")",
    ),
    ["hint", "askText"],
  );
  // An unfinished command also holds the line breaks after it, where the author completes it.
  assert.deepEqual(help('let answer = askText "Q",\n  ', "\nexit"), ["question", "askText"]);
  assert.deepEqual(help('let answer = askText "Q", hint:\n  ', "\nexit"), ["hint", "askText"]);
  assert.deepEqual(help('let pick = askChoice [\n  "a",\n  '), ["options", "askChoice"]);
});

/** Each token and comment of `source` with its class, as `text:class`. */
function tokenClasses(source: string): readonly string[] {
  return classifyTokens(source).map(
    ({ kind, span }) => `${source.slice(span.start.offset, span.end.offset)}:${kind}`,
  );
}

test("token classes are the compiler's reading of numbers, names, comments, and regexes", () => {
  // A hyphen subtracts (V30 §38), and a number may start with its dot or have an exponent.
  assert.deepEqual(tokenClasses("let n = x-1 + 1e3 * .5"), [
    "let:keyword",
    "n:name",
    "=:operator",
    "x:name",
    "-:operator",
    "1:number",
    "+:operator",
    "1e3:number",
    "*:operator",
    ".5:number",
  ]);
  // A block comment is one comment, also over several lines, and the code in it is no code.
  assert.deepEqual(tokenClasses('/* say "x"\n*/ exit // done'), [
    '/* say "x"\n*/:comment',
    "exit:keyword",
    "// done:comment",
  ]);
  // After a message mode the parser expects a value, so the slash starts a regex (V30 §8), also one whose class holds
  // what starts a comment elsewhere; a comment stays one right after an operator and before a division.
  assert.deepEqual(tokenClasses("say prose /[a-z]+/\nsay prose /[/*]/"), [
    "say:keyword",
    "prose:keyword",
    "/[a-z]+/:regex",
    "say:keyword",
    "prose:keyword",
    "/[/*]/:regex",
  ]);
  assert.deepEqual(tokenClasses("let x = /* c */ 6\nsay x /* c */ / 2"), [
    "let:keyword",
    "x:name",
    "=:operator",
    "/* c */:comment",
    "6:number",
    "say:keyword",
    "x:name",
    "/* c */:comment",
    "/:operator",
    "2:number",
  ]);
});

test("token classes take keywords, types, and commands from the language facts", () => {
  // Every grammar keyword (V30 §38), also the literals and the logical operators.
  assert.deepEqual(tokenClasses("if true and not null { break }"), [
    "if:keyword",
    "true:keyword",
    "and:keyword",
    "not:keyword",
    "null:keyword",
    "{:punctuation",
    "break:keyword",
    "}:punctuation",
  ]);
  // The words that the parser reads as commands or asks are commands; a built-in function, constant, or engine
  // reference has no colour of its own, so it is a name.
  assert.deepEqual(
    tokenClasses('let c = askChoice yes: "Yes"\nshowButton "Go"\nlet r = round(player.age * pi)'),
    [
      "let:keyword",
      "c:name",
      "=:operator",
      "askChoice:command",
      "yes:name",
      "::punctuation",
      '":string',
      "Yes:string",
      '":string',
      "showButton:command",
      '":string',
      "Go:string",
      '":string',
      "let:keyword",
      "r:name",
      "=:operator",
      "round:name",
      "(:punctuation",
      "player:name",
      ".:punctuation",
      "age:name",
      "*:operator",
      "pi:name",
      "):punctuation",
    ],
  );
  // So is every command and ask, and every built-in function that is no type name.
  const typeNames: readonly string[] = TEASESCRIPT_PROTECTED_TYPE_NAMES;
  for (const name of engineCommands) assert.deepEqual(tokenClasses(name), [`${name}:command`]);
  for (const name of CORE_RUNTIME_BUILTINS)
    if (!typeNames.includes(name)) assert.deepEqual(tokenClasses(name), [`${name}:name`]);
  assert.deepEqual(tokenClasses("let turn: angle = 90 deg"), [
    "let:keyword",
    "turn:name",
    "::punctuation",
    "angle:type",
    "=:operator",
    "90:number",
    "deg:name",
  ]);
});

test("token classes follow the parse where a word means something else", () => {
  // In a written type, `set` and `timer` are types; a function, a unit, also after a wait's length, and a property are
  // names.
  const source = [
    'let s: set[string] = set["a"]',
    "let t: timer? = null",
    "let m = min(1, 2)",
    "wait 2 min",
    "wait m min",
    "say [1, 2].random()",
  ].join("\n");
  assert.deepEqual(compileSource(`${source}\nexit`).diagnostics, []);
  assert.deepEqual(
    tokenClasses(source).filter((token) => /^(set|timer|min|random):/u.test(token)),
    ["set:type", "set:keyword", "timer:type", "min:name", "min:name", "min:name", "random:name"],
  );
  // A keyword after `.` names a property too.
  assert.deepEqual(compileSource("say {set: 1}.set\nexit").diagnostics, []);
  assert.equal(tokenClasses("say {set: 1}.set").at(-1), "set:name");
});

test("token classes take a message mode, a skip word, and instant from the parse", () => {
  // They are keywords where the parse reads them as a say's or a question's mode, a skip word, or the pacing, and
  // names where they are values.
  const source = [
    'say prose(align: "center") skippable "x", instant',
    'let line = say bubble unskippable ("y", instant)',
    'let name = askText prose "Name?"',
    'let pic = askImage bubble ("Image?")',
    "let prose = 3",
    'let skippable = "s"',
    "let instant = 2 s",
    "say prose",
    "say skippable, instant + 1 s",
  ].join("\n");
  assert.deepEqual(compileSource(`${source}\nexit`).diagnostics, []);
  assert.deepEqual(
    tokenClasses(source).filter((token) =>
      /^(prose|bubble|skippable|unskippable|instant):/u.test(token),
    ),
    [
      "prose:keyword",
      "skippable:keyword",
      "instant:keyword",
      "bubble:keyword",
      "unskippable:keyword",
      "instant:keyword",
      "prose:keyword",
      "bubble:keyword",
      "prose:name",
      "skippable:name",
      "instant:name",
      "prose:name",
      "skippable:name",
      "instant:name",
    ],
  );
});

test("token classes make a key or a label in name: a name, also a protected word", () => {
  const source = [
    'let o = { min: 1, set: 2, string: "s" }',
    "let d = dict{ max: 3, cap: 5 }",
    'let m = max(o.min, d.get("cap", default: 0))',
    'let n = load("count", default: 0)',
    'let c = load "count", default: 0',
    "switch m {",
    '  case 1 { say "one" }',
    '  default { say "other" }',
    "}",
  ].join("\n");
  assert.deepEqual(compileSource(`${source}\nexit`).diagnostics, []);
  assert.deepEqual(
    tokenClasses(source).filter((token) => /^(min|set|string|max|default):/u.test(token)),
    [
      "min:name",
      "set:name",
      "string:name",
      "max:name",
      "max:name",
      "min:name",
      "default:name",
      "default:name",
      "default:name",
      "default:keyword",
    ],
  );
});

test("token classes keep a string's text, its interpolations, and their code apart", () => {
  assert.deepEqual(tokenClasses('say "Hi ${name}!"'), [
    "say:keyword",
    '":string',
    "Hi :string",
    "${:interpolation",
    "name:name",
    "}:interpolation",
    "!:string",
    '":string',
  ]);
});

test("a problem the lexer reports leaves every other token its class", () => {
  // An invalid character, and a regex without its closing slash, which ends with its line.
  const source = 'let a = @ + 1\nlet r = /a(b\nshowButton "Go"';
  assert.ok(compileSource(source).diagnostics.some(({ code }) => code === "TSL001"));
  assert.deepEqual(tokenClasses(source), [
    "let:keyword",
    "a:name",
    "=:operator",
    "+:operator",
    "1:number",
    "let:keyword",
    "r:name",
    "=:operator",
    "/a(b:regex",
    "showButton:command",
    '":string',
    "Go:string",
    '":string',
  ]);
});

test("editor tooling formats nested media blocks, and handles them without native recursion where the analysis refuses their depth", () => {
  const media = (depth: number) =>
    `${'playAudio async "a" {\n'.repeat(depth)}${DEEP_SAY}\n${"}\n".repeat(depth)}exit\n`;
  assertDeepSayTooling(media(8));
  // Statements nested deeper than the analysis proves are refused with TSC012 and no plan (V30 §13).
  assertDeepSayTooling(media(2_500), "TSC012");
});
