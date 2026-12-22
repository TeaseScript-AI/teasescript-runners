import assert from "node:assert/strict";
import test from "node:test";

import { compileProjectWithBackend } from "../../src/compiler.js";
import type {
  AssignmentStatement,
  Block,
  ImportTextExpression,
  ObjectLiteral,
} from "../../src/ast.js";
import { parse } from "../../src/parser.js";
import type { SourceSpan } from "../../src/source.js";
import { SLICE_DEPTH } from "../../src/type-inference/core/contract-descriptors.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../src/type-inference/core/backend.js";
import {
  DISPOSITIONS,
  outsideSyntax,
  speakerNames,
  speakerStore,
  syntaxRefusals,
  type SyntaxKind,
  type SyntaxRefusal,
} from "../../src/type-inference/core/slice-syntax.js";
import { HELD_MODES } from "../helpers/type-core-held-host.js";
import { planCheckList } from "../helpers/plan-checks.js";
import { REFUSED_SENTENCE, refusedExpression } from "../helpers/type-core/refused-marker.js";

/*
 * The candidate route's syntax table (`DISPOSITIONS`, #2498): an open construct is still refused when a construct it
 * holds, or one after it, is closed (refused at itself, as the marker of `refused-marker.ts` is); the refusal stands at
 * the closed construct, with its text. A step that opens the marker's form fails each case at the marker.
 */

interface Composite {
  readonly name: string;
  /** The project's files; the first is `main.tease`. */
  readonly files: readonly string[];
  /** The file of the closed construct, and its text, which starts where it stands. */
  readonly file: number;
  readonly at: string;
}

const MARKER = refusedExpression();

const CASES: readonly Composite[] = [
  {
    name: "a closed expression in an open statement's block",
    files: [`if hostValue == null {\n  let c = ${MARKER}\n}\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression as an open list's element",
    files: [`let xs = [1, ${MARKER}]\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression as an open element store's receiver",
    files: [`(${MARKER})[0] = 2\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression as an open call's argument",
    files: [`let text = toJson(${MARKER})\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression inside an open text's `${…}`",
    files: [`say "\${toJson(${MARKER})}"\nexit\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression two open constructs deep",
    files: [`let o = {k: [hostValue, {m: "a" otherwise ${MARKER}}]}\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression after an open statement in the same list",
    files: [`let a = hostValue\nlet c = ${MARKER}\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression as a command's operand",
    files: [`showButton "Go", timeout: ${MARKER}\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression as a show button expression's option",
    files: [`let d = showButton "Go", timeout: ${MARKER}\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a show button expression's closed label before its closed option",
    files: [
      `let d = showButton ${refusedExpression("label")}, timeout: ${refusedExpression("option")}\n`,
    ],
    file: 0,
    at: refusedExpression("label"),
  },
  {
    name: "a closed expression as a command's only operand",
    files: [`showImage ${MARKER}\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed expression as a say's pacing",
    files: [`say "a", ${MARKER}\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "the first of two closed constructs in source order, the later one deeper",
    files: [`let a = [${MARKER}, [-2 s]]\n`],
    file: 0,
    at: MARKER,
  },
  {
    // (wider than the engine's argument count: a list of children is never spread into arguments)
    name: "a closed element after 150,000 open ones",
    files: [`let xs = [${"0, ".repeat(150_000)}${MARKER}]\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed initializer after 150,000 open statements in a play's block",
    files: [`playAudio "a.mp3" {\n${"hideCamera\n".repeat(150_000)}let c = ${MARKER}\n}\n`],
    file: 0,
    at: MARKER,
  },
  {
    name: "a closed statement in a later file after an open file",
    files: ["let a = hostValue\n", `let b = 1\nlet c = ${MARKER}\n`],
    file: 1,
    at: MARKER,
  },
];

test("an open construct holding or followed by a closed one is refused at the closed one, with its text", () => {
  for (const composite of CASES) {
    const files = composite.files.map((source, index) => ({
      path: index === 0 ? "main.tease" : `part${index}.tease`,
      source,
    }));
    const source = composite.files[composite.file]!;
    assert.equal(source.indexOf(composite.at), source.lastIndexOf(composite.at), composite.name);
    let refused: unknown = null;
    try {
      compileProjectWithBackend(files, { globals: ["hostValue"] }, CORE_BACKEND);
    } catch (error) {
      refused = error;
    }
    assert.ok(refused instanceof CandidateOutsideSlice, `${composite.name}: refused`);
    assert.deepEqual(
      { path: refused.path, start: refused.site.start, what: refused.what },
      {
        path: files[composite.file]!.path,
        start: source.indexOf(composite.at),
        what: REFUSED_SENTENCE,
      },
      composite.name,
    );
  }
});

/**
 * An open row's own condition, on its refusing side: the source, the refused construct's whole text (its offsets),
 * and the row's words.
 */
interface Condition {
  readonly row: SyntaxKind;
  /** What the row checks, in words. */
  readonly condition: string;
  readonly source: string;
  readonly at: string;
  readonly what: string;
  /** The route gives the call's shape errors ahead of the screen (`callShapeResult`, #5697); the screen alone refuses. */
  readonly early?: true;
}

/**
 * The open rows' own conditions, with those of the predicates they call (`annotationOutside`, `testedTypeOutside`, `sliceCall`, `sliceMethod`): a source for each operand, comparison and unwrapping that, weakened, would admit a refused source.
 */
const CONDITIONS: readonly Condition[] = [
  {
    row: "switchStatement",
    condition: "a case's type test of a written type of the slice",
    source:
      "switch hostValue {\n  case 1 {\n    exit\n  }\n  case is integer | range {\n    exit\n  }\n}",
    at: "integer | range",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "a written type of the slice",
    source: "let x: integer | range = 1",
    at: "integer | range",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "a union with no `null` that writes a collection twice (`oneType`)",
    source: "let x: integer dict | integer dict = hostValue",
    at: "integer dict | integer dict",
    what: "this written type",
  },
  // (a root union, `rootLevel` and `rootTaken`, #3965 and #4795, beside `namedUnion`'s: two distinct members, a V30
  // scalar name but `number`, or a whole collection, of one element type, a bare one's being its own)
  ...[
    ["integer | script"],
    ["regex | string"],
    ["integer[] | string[]"],
    ["list | integer[]"],
    ["number | integer[]"],
  ].map(([type]): Condition => ({
    row: "letStatement",
    condition: "a root union's members (`rootLevel`, `rootTaken`)",
    source: `let x: ${type!} = hostValue`,
    at: type!,
    what: "this written type",
  })),
  {
    row: "letStatement",
    condition:
      "a dict's value union of several types with a whole collection (`severalKinds`, `holdsCollection`)",
    source: "let x: (integer[] | string[]) dict = hostValue",
    at: "integer[] | string[]",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "a written type only `null` fills (`onlyNull`, `nullOnlyPosition`)",
    source: "let x: null = hostValue",
    at: "null",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "an optional of a type only `null` fills is one",
    source: "let x: null? = hostValue",
    at: "null?",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "an optional of a union only `null` fills is one, at the optional",
    source: "let x: (null | null)? = hostValue",
    at: "(null | null)?",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "a type nested deeper than the host's call stack is walked, not recursed",
    source: `let x: null${"[]".repeat(10_000)} = hostValue`,
    at: "null",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "a list's element only `null` fills",
    source: "let x: null[] = hostValue",
    at: "null",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "an optional's value with a position only `null` fills",
    source: "let x: null[]? = hostValue",
    at: "null",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "a set's element only `null` fills",
    source: "let x: null set = hostValue",
    at: "null",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "a union's member `null` is the union's own `null`, not a position",
    source: "let x: range | string | null = 1",
    at: "range | string | null",
    what: "this written type",
  },
  {
    row: "letStatement",
    condition: "a written list type above the facts' deepest depth (`SLICE_DEPTH`)",
    source: `let x: integer${"[]".repeat(SLICE_DEPTH)} = []`,
    at: "integer[]",
    what: "this written type",
  },
  {
    row: "globalStatement",
    condition: "a written type of the slice",
    source: "global g: integer | string = 1",
    at: "integer | string",
    what: "this written type",
  },
  {
    row: "globalStatement",
    condition: "with `default:`, the assignment it performs where it stands, walked by its own row",
    source: `global g = ${MARKER}, default: 0`,
    at: MARKER,
    what: REFUSED_SENTENCE,
  },
  {
    row: "assignmentStatement",
    condition:
      "a property target walks its receiver; an element target is walked whole, its index too",
    source: `let xs = [1]\nxs[${MARKER}] = 2`,
    at: MARKER,
    what: REFUSED_SENTENCE,
  },
  {
    row: "sayStatement",
    condition: "a shown value other than a text literal is walked",
    source: `say ${MARKER}`,
    at: MARKER,
    what: REFUSED_SENTENCE,
  },
  {
    row: "sayExpression",
    condition: "a shown value other than a text literal is walked",
    source: `let m = say ${MARKER}`,
    at: MARKER,
    what: REFUSED_SENTENCE,
  },
  {
    row: "expressionStatement",
    condition: "`player.copyFrom(playerProfile)` alone walks nothing",
    source: 'speaker vera {\n  title: "V"\n}\nvera.copyFrom(playerProfile)\nexit',
    at: "vera.copyFrom(playerProfile)",
    what: "this call expression",
  },
  {
    row: "identifier",
    condition: "one of its file's variables, a host value or a built-in value",
    source: "let x = playerProfile.mood\nexit",
    at: "playerProfile",
    what: "the name 'playerProfile'",
  },
  {
    row: "propertyAccessExpression",
    condition:
      "a person field of the player profile, through its parentheses, is read without its receiver",
    source: "say (playerProfile).firstname\nexit",
    at: "playerProfile",
    what: "the name 'playerProfile'",
  },
  {
    row: "typeTestExpression",
    condition:
      "a written type of the slice: a union of V30's scalar names but `number`, and `object` (`namedUnion`, #3965)",
    source: "let b = hostValue is integer | timer",
    at: "integer | timer",
    what: "this written type",
  },
  {
    row: "typeTestExpression",
    condition:
      "a written type with a position only `null` fills below its top (`testedTypeOutside`, #6445)",
    source: "let b = hostValue is null[]",
    at: "null",
    what: "this written type",
  },
  {
    row: "functionDeclaration",
    condition:
      "a parameter's written type of the slice: a union of V30's scalar names but `number` (`namedUnion`, #3965)",
    source: "function f(x: integer | object) {\n  say x\n}",
    at: "integer | object",
    what: "this written type",
  },
  {
    row: "functionDeclaration",
    condition: "a result's written type of the slice",
    source: "function f: integer | object {\n  return 1\n}",
    at: "integer | object",
    what: "this written type",
  },
  {
    row: "callExpression",
    condition: "one of `sliceCall`'s shapes",
    source: "let n = randomWeighted(hostValue, weight: hostValue)",
    at: "randomWeighted(hostValue, weight: hostValue)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a method of `sliceMethod`'s shapes: one a value's contract names",
    source: "let xs = [1]\nlet r = xs.size()",
    at: "xs.size()",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a method's receiver is walked",
    source: `let n = [${MARKER}].get(0, default: 1)`,
    at: MARKER,
    what: REFUSED_SENTENCE,
  },
  {
    row: "callExpression",
    condition: "a method other than `get` takes no named argument",
    source: "let xs = [1]\nlet b = xs.contains(1, default: false)",
    at: "xs.contains(1, default: false)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a method other than `get` takes no named argument, also in its contract's count",
    source: "let xs = [1]\nlet b = xs.contains(other: 1)",
    at: "xs.contains(other: 1)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a method takes no more arguments than its contract",
    source: "let xs = [1]\nlet b = xs.contains(1, 2)",
    at: "xs.contains(1, 2)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a method takes its contract's required arguments",
    source: "let xs = [1]\nlet b = xs.contains()",
    at: "xs.contains()",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "`get` with `default:` alone",
    source: "let xs = [1]\nlet n = xs.get(0, default: 1, other: 2)",
    at: "xs.get(0, default: 1, other: 2)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "`toJson` of one value",
    source: "let t = toJson(hostValue, hostValue)",
    early: true,
    at: "toJson(hostValue, hostValue)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "`toJson` with no named argument but `files:`",
    source: 'let t = toJson(hostValue, default: "")',
    at: 'toJson(hostValue, default: "")',
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a built-in with its contract's positional arguments",
    source: "let n = sqrt(hostValue, hostValue)",
    early: true,
    at: "sqrt(hostValue, hostValue)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a built-in with its own named arguments alone",
    source: "let n = sqrt(hostValue, decimals: 1)",
    at: "sqrt(hostValue, decimals: 1)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a built-in with the named arguments it requires",
    source: "let t = fromBase64(hostValue)",
    early: true,
    at: "fromBase64(hostValue)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "one positional argument beside `default:`",
    source: "let n = toInteger(hostValue, hostValue, default: 0)",
    early: true,
    at: "toInteger(hostValue, hostValue, default: 0)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a conversion with `default:` alone",
    source: "let n = toInteger(hostValue, default: 0, other: 1)",
    at: "toInteger(hostValue, default: 0, other: 1)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a conversion of one value",
    source: "let n = toInteger()",
    early: true,
    at: "toInteger()",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "two values only for a conversion of a pair",
    source: "let n = toInteger(3, 3)",
    early: true,
    at: "toInteger(3, 3)",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a pair of two values",
    source: "let d = toDateTime(getDate(), getTime(), getTime())",
    early: true,
    at: "toDateTime(getDate(), getTime(), getTime())",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a pair without named arguments",
    source: "let d = toDateTime(getDate(), getTime(), default: getDateTime())",
    at: "toDateTime(getDate(), getTime(), default: getDateTime())",
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a conversion's only named argument is `default:`",
    source: 'let n = toInteger("3", files: false)',
    at: 'toInteger("3", files: false)',
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a conversion of a value (not of text)",
    source: 'let t = toBase64("a", default: "")',
    at: 'toBase64("a", default: "")',
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "`toRegex` with `default:` alone",
    source: 'let r = toRegex("a", default: null, other: 1)',
    at: 'toRegex("a", default: null, other: 1)',
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "one positional argument beside `default:`, past the conversions",
    source: 'let v = fromJson("1", "2", default: 0)',
    early: true,
    at: 'fromJson("1", "2", default: 0)',
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "`default:`, past the conversions",
    source: 'let v = fromJson("1")',
    early: true,
    at: 'fromJson("1")',
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "`fromJson` with `files:` alone beside `default:`",
    source: 'let v = fromJson("1", default: 0, other: 1)',
    at: 'fromJson("1", default: 0, other: 1)',
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "`fileFromBase64` with `default:` alone",
    source: 'let f = fileFromBase64("YQ==", default: hostValue, other: 1)',
    at: 'fileFromBase64("YQ==", default: hostValue, other: 1)',
    what: "this call expression",
  },
  {
    row: "callExpression",
    condition: "a decryption with `password:`, `key:`, both or neither",
    source: 'let t = decryptText("x", default: "", other: "p")',
    at: 'decryptText("x", default: "", other: "p")',
    what: "this call expression",
  },
  // (a goto's or a call's computed target and a tagged pick's bounds and lists, V30 §29, §41)
  ...(["goto", "call"] as const).flatMap((keyword): Condition[] => {
    const row = keyword === "goto" ? "gotoStatement" : "callFileStatement";
    return [
      {
        row,
        condition: "a tagged pick's parts are walked",
        source: `${keyword} tagged "a" > ${MARKER}`,
        at: MARKER,
        what: REFUSED_SENTENCE,
      },
      {
        row,
        condition: "a computed target is walked",
        source: `${keyword} (${MARKER})`,
        at: MARKER,
        what: REFUSED_SENTENCE,
      },
    ];
  }),
  // (`askBooleans`' lists written in place, of lengths V30 §20 does not take: one non-zero length)
  {
    row: "interactionExpression",
    condition: "askBooleans' texts written empty",
    source: 'let r = askBooleans "q", texts: [], prefill: [true]',
    at: "[]",
    what: "this list, of a length askBooleans does not take",
  },
  {
    row: "interactionExpression",
    condition: "askBooleans' texts written empty in parentheses",
    source: 'let r = askBooleans "q", texts: ([]), prefill: [true]',
    at: "[]",
    what: "this list, of a length askBooleans does not take",
  },
  {
    row: "interactionExpression",
    condition: "askBooleans' prefill written empty beside computed texts",
    source: 'let ts = ["a"]\nlet r = askBooleans "q", texts: ts, prefill: []',
    at: "[]",
    what: "this list, of a length askBooleans does not take",
  },
  {
    row: "interactionExpression",
    condition: "askBooleans' two written lists of other lengths",
    source: 'let r = askBooleans "q", texts: ["a"], prefill: [true, false]',
    at: "[true, false]",
    what: "this list, of a length askBooleans does not take",
  },
  // (`askForm`'s refusals at the ask, `formRefusal`, #5696: each condition that refuses it)
  {
    row: "interactionExpression",
    condition: "askForm: `fields:` an object written in place with no field",
    source: 'let r = askForm "q", fields: {}',
    at: 'askForm "q", fields: {}',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "askForm: a descriptor property V30 does not give",
    source: 'let r = askForm "q", fields: { n: { type: "integer", label: "N" } }',
    at: 'askForm "q", fields: { n: { type: "integer", label: "N" } }',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "askForm: a `type:` text that names no field kind",
    source: 'let r = askForm "q", fields: { n: { type: "intger" } }',
    at: 'askForm "q", fields: { n: { type: "intger" } }',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "no `prefill:` on `askPassword`",
    source: 'let r = askPassword("q", prefill: hostValue)',
    at: 'askPassword("q", prefill: hostValue)',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "a literal prefill in parentheses is read as the literal",
    source: 'let r = askText("q", prefill: (null))',
    at: 'askText("q", prefill: (null))',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "a text literal prefill only on `askText`",
    source: 'let r = askNumber("q", prefill: "2")',
    at: 'askNumber("q", prefill: "2")',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "a text literal prefill that is not blank",
    source: 'let r = askText("q", prefill: "  ")',
    at: 'askText("q", prefill: "  ")',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "a number literal prefill only on `askNumber` or `askInteger`",
    source: 'let r = askText("q", prefill: 2)',
    at: 'askText("q", prefill: 2)',
    what: "this ask",
  },
  // (`importText`'s prefill as `askText`'s, `importPrefillAdmitted`, V30 §31)
  {
    row: "importTextExpression",
    condition: "an import's literal prefill is text",
    source: "let r = importText(prefill: 2)",
    at: "importText(prefill: 2)",
    what: "this import text expression",
  },
  {
    row: "importTextExpression",
    condition: "an import's literal text prefill that is not blank",
    source: 'let r = importText(title: "t", prefill: "  ")',
    at: 'importText(title: "t", prefill: "  ")',
    what: "this import text expression",
  },
  {
    row: "importTextExpression",
    condition: "an import's literal prefill in parentheses is read as the literal",
    source: "let r = importText(prefill: (null))",
    at: "importText(prefill: (null))",
    what: "this import text expression",
  },

  {
    row: "interactionExpression",
    condition: "a number literal prefill of `askInteger` written as a whole number",
    source: 'let r = askInteger("q", prefill: 2.0)',
    at: 'askInteger("q", prefill: 2.0)',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "a number literal prefill of `askInteger` in the safe range",
    source: 'let r = askInteger("q", prefill: 9007199254740993)',
    at: 'askInteger("q", prefill: 9007199254740993)',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "a truth value literal prefill only on `askBoolean`",
    source: 'let r = askText("q", prefill: true)',
    at: 'askText("q", prefill: true)',
    what: "this ask",
  },
  {
    row: "interactionExpression",
    condition: "its parts are walked",
    source: `let r = askText(${MARKER})`,
    at: MARKER,
    what: REFUSED_SENTENCE,
  },
  // (a list query or an image pick, V30 §41; its bounds and lists are walked)
  {
    row: "tagQueryExpression",
    condition: "its parts are walked",
    source: `let r = findImages(where: "a" > 1, any: ${MARKER})`,
    at: MARKER,
    what: REFUSED_SENTENCE,
  },
];

test("a grouped scalar union nested deeper than the analysis walks, or under as many `?`, is its distinct members, planned with their check in every mode, never thrown", () => {
  // (V30 §13: a repeated member adds no value; the screen takes a union of #3965's names at any depth, decision 90254,
  // and the route reads it without native recursion)
  const nested = (depth: number, inner = "string"): string => {
    let type = "integer";
    for (let level = 0; level < depth; level += 1)
      type = `(${level % 2 === 0 ? inner : "integer"} | ${type})`;
    return type;
  };
  for (const [type, members] of [
    [nested(10_000), "integer|string"],
    [`(integer | string)${"?".repeat(10_000)}`, "integer|null|string"],
  ] as const) {
    const source = `let x: ${type} = hostValue\nexit\n`;
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() =>
        compileProjectWithBackend(
          [{ path: "main.tease", source }],
          { globals: ["hostValue"] },
          CORE_BACKEND,
        ),
      );
      assert.deepEqual(
        plan === null ? null : planCheckList(plan).map((check) => check.type),
        [members],
        `${type.length} characters [${mode.name}]`,
      );
    }
  }
  // (one type written to that depth is that type, #5684's round 5: it plans with its check)
  for (const depth of [2_000, 10_000])
    for (const mode of HELD_MODES) {
      const { plan } = mode.run(() =>
        compileProjectWithBackend(
          [
            {
              path: "main.tease",
              source: `let x: ${nested(depth, "integer")} = hostValue\nexit\n`,
            },
          ],
          { globals: ["hostValue"] },
          CORE_BACKEND,
        ),
      );
      assert.deepEqual(plan === null ? null : planCheckList(plan).map((check) => check.type), [
        "integer",
      ]);
    }
});

test("each open row refuses where its own condition fails, at its construct, with its text", () => {
  for (const condition of CONDITIONS) {
    const name = `${condition.row}, ${condition.condition}: ${condition.source}`;
    assert.notEqual(DISPOSITIONS[condition.row].row, "refused", name);
    const source = `${condition.source}\n`;
    assert.equal(source.indexOf(condition.at), source.lastIndexOf(condition.at), name);
    let refused: unknown = null;
    let codes: readonly string[] = [];
    try {
      codes = compileProjectWithBackend(
        [{ path: "main.tease", source }],
        { globals: ["hostValue"] },
        CORE_BACKEND,
      ).diagnostics.map((diagnostic) => diagnostic.code);
    } catch (error) {
      refused = error;
    }
    const start = source.indexOf(condition.at);
    const expected = { start, end: start + condition.at.length, what: condition.what };
    if (condition.early === true)
      assert.ok(
        refused === null && codes.some((code) => code === "TSV020" || code === "TSV022"),
        `${name}: its shape errors first`,
      );
    else {
      assert.ok(refused instanceof CandidateOutsideSlice, `${name}: refused`);
      assert.deepEqual(
        { start: refused.site.start, end: refused.site.end, what: refused.what },
        expected,
        name,
      );
    }
    // the syntax rule alone, as the contract capture reads it (`consumers.ts`): a refusal the route makes after the
    // analysis (`outsideAnswers`) at the same construct cannot stand in for the row's own
    const file = { path: "main.tease", program: parse(source).program, source, picks: new Map() };
    const own = outsideSyntax([file], new Set(["hostValue"]));
    assert.deepEqual(
      { start: own?.span.start.offset, end: own?.span.end.offset, what: own?.what },
      expected,
      `${name}: the syntax rule`,
    );
  }
});

/**
 * A kind's forms: `^` where its node starts, `@` a marker, `#` a block of two marker statements, `&` a name it
 * declares, `%` a refusal its row places among its parts, `~` the copy's suffix, and before `¦` what the copy declares
 * at its file's top level. A marker, a call of no function holding a timer whose block declares a name (a `let` stores
 * it as a statement), is refused once where it stands; the walk knows its name and each `&` as the file's variables.
 */
interface Forms {
  /** Forms where the node itself is refused, so the walk goes on into its parts (`refusedParts`). */
  readonly refused?: readonly string[];
  /** Forms where its row walks it open. */
  readonly open?: readonly string[];
}

const FORMS: { readonly [K in SyntaxKind]: Forms } = {
  speakerDeclaration: { open: ["^speaker s~ {\n  mood: @\n  alias: @\n}"] },
  speakerSetterStatement: { open: ["speaker t~ {\n  mood: 1\n}¦^speaker t~"] },
  sayStatement: { open: ["^say bubble(color: @, background: @) @, (@) s"] },
  showButtonStatement: { open: ["^showButton @, background: @, timeout: @"] },
  waitStatement: { open: ["^wait @"] },
  timerStatement: {
    open: [
      "^timer(duration: @, label: @, display: @, async: true) #",
      "^timer(duration: @, label: @, display: @, async: true)",
    ],
  },
  showImageStatement: { open: ["^showImage @"] },
  hideImageStatement: { open: ["^hideImage"] },
  showCameraStatement: { open: ["^showCamera stage"] },
  hideCameraStatement: { open: ["^hideCamera"] },
  showPopupStatement: { open: ["^showPopup(@, @)"] },
  openUrlStatement: { open: ["^openUrl(@, buttonText: @)"] },
  exportTextStatement: { open: ["^exportText(@, title: @, fileName: @)"] },
  showPermanentButtonStatement: { open: ["^showPermanentButton @ #"] },
  playMediaStatement: {
    open: [
      "^playAudio(file: @, repeat: @, startAt: @, endAt: @, volume: @)",
      "^playAudio(file: @, repeat: @ times, startAt: @, endAt: @, volume: @) #",
      "^playVideo(file: @, startAt: @, endAt: @, volume: @) {\n  at @ #\n  beforeEnd @ #\n  finish #\n}",
    ],
  },
  stopAudioStatement: { open: ["^stopAudio"] },
  saveStatement: { open: ["^save @ as @"] },
  deleteStatement: { open: ["^delete @"] },
  exitStatement: { open: ["^exit"] },
  endStatement: { open: ["^end"] },
  labelStatement: { open: ["^label l~"] },
  gotoStatement: {
    open: [
      "^goto (@)",
      '^goto tagged "a" > @, none: [@, @]',
      '^goto tagged "a" > @, none: [@, @], from: "x.tease"',
    ],
  },
  callFileStatement: {
    open: [
      "^call (@)",
      '^call tagged "a" > @, none: [@, @]',
      '^call tagged "a" > @, none: [@, @], from: "x.tease"',
    ],
  },
  letStatement: { refused: ["^let &: integer | range = @"], open: ["^let & = @"] },
  globalStatement: {
    refused: ["^global &: integer | string = @"],
    open: ["^global & = @, default: @", "^global & = @"],
  },
  assignmentStatement: {
    refused: [
      "speaker s~ {\n  mood: 1\n}¦^s~.own = @",
      "speaker u~ {\n  mood: 1\n}¦^u~.alias += @",
    ],
    open: ["^(@)[@] = @", "speaker r~ {\n  mood: 1\n}¦^r~.alias = @"],
  },
  ifStatement: { open: ["^if @ #\nelse if @ #\nelse #"] },
  switchStatement: {
    open: [
      "^switch @ {\n  case @, @ #\n  case is integer | range% #\n  default #\n}",
      "^switch @ {\n  case is not null #\n  case is null #\n}",
    ],
  },
  repeatStatement: { open: ["^repeat @ #"] },
  forStatement: { open: ["^for & in @ #", "^for &, & in @ #"] },
  whileStatement: { open: ["^while @ #"] },
  breakStatement: { open: ["while true {\n  ^break\n}"] },
  continueStatement: { open: ["while true {\n  ^continue\n}"] },
  functionDeclaration: {
    refused: ["^function f~(&: integer | range = @, & = @) #"],
    open: ["^function h~(& = @, & = @) #"],
  },
  returnStatement: { open: ["function r~ {\n  ^return @\n}"] },
  expressionStatement: {
    open: [
      '^findImages(where: "a" > @, none: [@, @])',
      "function e~(a, b) {\n  return a\n}¦^e~(@, @)",
    ],
  },
  identifier: { refused: ["let v~ = ^nope~"], open: ["let w~ = 1¦let v~ = ^w~"] },
  booleanLiteral: { open: ["let v~ = ^true"] },
  nullLiteral: { open: ["let v~ = ^null"] },
  numberLiteral: { open: ["let v~ = ^1"] },
  durationLiteral: { open: ["let v~ = ^1 s", "let v~ = ^1.5 calendar months"] },
  unitExpression: { open: ["let v~ = ^(@) s"] },
  angleExpression: { open: ["let v~ = ^(@) deg"] },
  stringLiteral: { open: ['let v~ = ^"a${@}b${@}"'] },
  regexLiteral: { open: ["let v~ = ^/a/"] },
  listLiteral: { open: ["let v~ = ^[@, @]"] },
  objectLiteral: { open: ["let v~ = ^{ a: @, b: @ }"] },
  setLiteral: { open: ["let v~ = ^set[@, @]"] },
  dictLiteral: { open: ["let v~ = ^dict { [@]: @, [@]: @ }"] },
  parenthesizedExpression: { open: ["let v~ = ^(@)"] },
  propertyAccessExpression: { open: ["let v~ = ^[@, @].size", "let v~ = ^(@).size"] },
  indexExpression: { open: ["let v~ = ^(@)[@]"] },
  callExpression: {
    refused: ["let v~ = ^nope~(@, @, k: @)", "let v~ = ^[@, @].nope~(@, @)", "let v~ = ^(@)(@, @)"],
    open: [
      "function c~(a, b) {\n  return a\n}¦let v~ = ^c~(@, @)",
      "let v~ = ^askImage bubble(color: @, background: @) (@, allowSkip: @)",
    ],
  },
  unaryExpression: { open: ["let v~ = ^not @"] },
  binaryExpression: { open: ["let v~ = ^@ + @"] },
  rangeExpression: { open: ["let v~ = ^@..@"] },
  interactionExpression: {
    refused: ["let v~ = ^askPassword(@, prefill: @)"],
    open: [
      "let v~ = ^askChoice a: @, b: @, prefill: @",
      "let v~ = ^askForm @, fields: { a: @, b: @ }, cancel: @",
      "let v~ = ^askText(@, hint: @)",
      "let v~ = ^askText bubble(color: @, background: @) @, hint: @, prefill: @",
    ],
  },
  sayExpression: { open: ["let v~ = ^say bubble(color: @, background: @) @, (@) s"] },
  showButtonExpression: { open: ["let v~ = ^showButton @, background: @, timeout: @"] },
  showPopupExpression: { open: ["let v~ = ^showPopup(@, @)"] },
  importTextExpression: {
    refused: ["let v~ = ^importText(title: @, prefill: 2)"],
    open: ["let v~ = ^importText(title: @, prefill: @)"],
  },
  timerExpression: { open: ["let v~ = ^timer(duration: @, label: @, display: @, async: true) #"] },
  playMediaExpression: {
    open: [
      "let v~ = ^playAudio(file: @, async: true, startAt: @, endAt: @, volume: @)",
      "let v~ = ^playAudio(file: @, async: true, startAt: @, endAt: @, volume: @) #",
    ],
  },
  showCameraExpression: { open: ["let v~ = ^showCamera stage"] },
  showPermanentButtonExpression: { open: ["let v~ = ^showPermanentButton @ #"] },
  loadExpression: { open: ["let v~ = ^load @, default: @", "let v~ = ^load @"] },
  tagQueryExpression: {
    open: [
      'let v~ = ^findImages(where: "a" > @, none: [@, @])',
      'showImage ^tagged "a" > @, none: [@, @]',
      'let v~ = ^findScripts(where: "a" > @, none: [@, @], from: "x.tease")',
    ],
  },
  typeTestExpression: {
    refused: ["let v~ = ^@ is integer | range"],
    open: ["let v~ = ^@ is integer", "let v~ = ^@ is null"],
  },
};

/** The callee of the markers and of the refused calls: no file declares a function of this name. */
const NO_FUNCTION = "noFunction";

/**
 * A form written out: its declarations, its text, where its node starts, its markers (where each refused call starts,
 * its kind, and where its statement starts) and the parts its row refuses.
 */
interface Copy {
  readonly prelude: string;
  readonly body: string;
  readonly start: number;
  readonly markers: readonly (readonly [number, SyntaxKind, number])[];
  readonly parts: number;
  readonly names: readonly string[];
}

function copyOf(form: string, suffix: number, counter: { next: number }): Copy {
  const split = form.indexOf("¦");
  const prelude = form.slice(0, Math.max(split, 0)).replaceAll("~", String(suffix));
  let body = "";
  let start = -1;
  let parts = 0;
  const markers: [number, SyntaxKind, number][] = [];
  const names: string[] = [];
  const marker = (statement: boolean) => {
    counter.next += 1;
    names.push(`q${counter.next}`);
    const stored = statement ? `let m${counter.next} = ` : "";
    markers.push([body.length + stored.length, "callExpression", body.length]);
    body += stored;
    body += `${NO_FUNCTION}(timer async 1 s { let q${counter.next} = 1 })`;
  };
  for (const char of form.slice(split + 1))
    if (char === "^") start = body.length;
    else if (char === "%") parts += 1;
    else if (char === "~") body += String(suffix);
    else if (char === "&") {
      counter.next += 1;
      names.push(`d${counter.next}`);
      body += `d${counter.next}`;
    } else if (char === "@") marker(false);
    else if (char === "#") {
      body += "{\n";
      marker(true);
      body += "\n";
      marker(true);
      body += "\n}";
    } else body += char;
  return { prelude, body, start, markers, parts, names };
}

interface AnyNode {
  readonly kind: string;
  readonly span: SourceSpan;
}
const ROW_KINDS: ReadonlySet<string> = new Set(Object.keys(DISPOSITIONS));
const isAssignment = (node: AnyNode): node is AssignmentStatement =>
  node.kind === "assignmentStatement";
const isBlock = (node: AnyNode): node is Block => node.kind === "block";
const isObjectLiteral = (node: AnyNode): node is ObjectLiteral => node.kind === "objectLiteral";
const isImport = (node: AnyNode): node is ImportTextExpression =>
  node.kind === "importTextExpression";
/** An import's literal number `prefill:`, the scalar its refused form needs (`importPrefillAdmitted`). */
const refusedPrefill = (node: AnyNode, held: AnyNode): boolean =>
  isImport(node) &&
  held.kind === "numberLiteral" &&
  node.arguments.some(
    (given) =>
      given.kind === "namedArgument" && given.name.name === "prefill" && given.value === held,
  );
const isNode = (value: unknown): value is AnyNode =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  "span" in value &&
  typeof value.kind === "string" &&
  (ROW_KINDS.has(value.kind) || value.kind === "block");

/** The nodes a value holds, by key path, through lists and records that are no nodes; and its lists of one node. */
function holdings(
  value: unknown,
  path: string,
  lists: string[],
  held: (readonly [string, AnyNode])[] = [],
): (readonly [string, AnyNode])[] {
  if (path !== "" && isNode(value)) held.push([path, value]);
  else if (Array.isArray(value)) {
    const before = held.length;
    value.forEach((item: unknown, index) => holdings(item, `${path}[${index}]`, lists, held));
    if (value.length === 1 && held.length > before) lists.push(path);
  } else if (typeof value === "object" && value !== null)
    for (const [key, child] of Object.entries(value))
      if (key !== "span") holdings(child, path === "" ? key : `${path}.${key}`, lists, held);
  return held;
}

// (the positions no row walks: a name a construct declares or reads by, a call's named callee, a duration's amount,
// a presentation's mode, which the parser writes as a property of its word alone, and a store's target that is a
// global's own or a speaker's)
const NAMES =
  /(^|\.)(name|property|speaker|variable|valueVariable)$|^target\.label$|^options\[\d+\]\.value$/;

/**
 * Where a node falls short of a marker in each position it holds, at any depth.
 */
function shortfalls(
  node: AnyNode,
  owner: string | null,
  markers: ReadonlySet<number>,
  speakers: ReadonlySet<string>,
  found: { readonly gaps: string[] },
): void {
  const lists: string[] = [];
  const store =
    isAssignment(node) && (owner === "globalStatement" || speakerStore(node, speakers) !== null);
  for (const [path, held] of holdings(node, "", lists)) {
    const where = `${node.kind} at ${node.span.start.offset}, ${path}`;
    if (
      (held.kind === "identifier" &&
        (NAMES.test(path) || (node.kind === "callExpression" && path === "callee"))) ||
      (node.kind === "durationLiteral" && path === "amount") ||
      refusedPrefill(node, held) ||
      modeWord(node, path, held) ||
      (store && path === "target")
    )
      continue;
    if (
      markers.has(held.span.start.offset) &&
      (held.kind === "letStatement" || held.kind === "callExpression")
    )
      continue;
    if (isBlock(held)) {
      const { statements } = held;
      if (
        statements.length < 2 ||
        statements.some((statement) => !markers.has(statement.span.start.offset))
      )
        found.gaps.push(`${where}: a block not of two markers or more`);
      continue;
    }
    if (holdings(held, "", []).length === 0) found.gaps.push(`${where}: ${held.kind}`);
    else shortfalls(held, node.kind, markers, speakers, found);
  }
  for (const list of lists)
    found.gaps.push(`${node.kind} at ${node.span.start.offset}, ${list}: a list of one`);
}

/** A refusal as the walk past the first sorts it: its file, where its node starts, the node's kind, and a part. */
const refusalKey = (file: number, start: number, kind: string, part: boolean) =>
  `${file} ${String(start).padStart(7, "0")} ${kind}${part ? " part" : ""}`;

/**
 * Every form at its file's top level and inside the block of a timer value a refused call holds (a `let` storing it),
 * over three files, the first opening with an open block of markers, each ending in such a block that reads every name
 * its forms declare, and a host value: the sources, the refusals expected, each file's markers, and each form's node
 * (file, start, kind, whether refused).
 */
function formsProject(kinds: readonly SyntaxKind[]) {
  const sources = ["", "", ""];
  const expected: string[] = [];
  const names: string[][] = [[], [], []];
  const markerStarts = [new Set<number>(), new Set<number>(), new Set<number>()];
  const nodes: (readonly [number, number, SyntaxKind, boolean])[] = [];
  const counter = { next: 0 };
  // (a refused call's opening, stored where a statement stands, up to its timer's block: the refusal it expects, at
  // the call)
  const refusedCall = (file: number, name: string) => {
    const stored = `let ${name} = `;
    expected.push(refusalKey(file, sources[file]!.length + stored.length, "callExpression", false));
    sources[file] += `${stored}${NO_FUNCTION}(timer async 1 s {\n`;
  };
  // (the first file opens with an open block of two markers, its earliest refusals, ahead of every form)
  const opening = copyOf("if true #", 0, counter);
  sources[0] = `${opening.body}\n`;
  for (const [at, markerKind, statement] of opening.markers) {
    expected.push(refusalKey(0, at, markerKind, false));
    markerStarts[0]!.add(at).add(statement);
  }
  names[0]!.push(...opening.names);
  let suffix = 0;
  for (const kind of kinds)
    for (const [refused, forms] of [
      [true, FORMS[kind].refused ?? []],
      [false, FORMS[kind].open ?? []],
    ] as const)
      for (const form of forms)
        for (const wrapped of [false, true]) {
          suffix += 1;
          const file = suffix % 3;
          const copy = copyOf(form, suffix, counter);
          if (copy.prelude !== "") sources[file] += `${copy.prelude}\n`;
          if (wrapped) refusedCall(file, `wrapper${suffix}`);
          const base = sources[file]!.length;
          sources[file] += `${copy.body}\n${wrapped ? "})\n" : ""}`;
          nodes.push([file, base + copy.start, kind, refused]);
          if (refused) expected.push(refusalKey(file, base + copy.start, kind, false));
          for (let part = 0; part < copy.parts; part += 1)
            expected.push(refusalKey(file, base + copy.start, kind, true));
          for (const [at, markerKind, statement] of copy.markers) {
            expected.push(refusalKey(file, base + at, markerKind, false));
            markerStarts[file]!.add(base + at).add(base + statement);
          }
          names[file]!.push(...copy.names);
        }
  for (const [file, declared] of names.entries()) {
    refusedCall(file, `r${file}`);
    sources[file] += `  say "\${hostValue}${declared.map((name) => `\${${name}}`).join("")}"\n})\n`;
  }
  return { sources, expected, markerStarts, nodes };
}

test("past a refusal the walk refuses each position a construct holds once, file by file, and knows the names they declare", () => {
  const globals: ReadonlySet<string> = new Set(["hostValue"]);
  // (a kind refuses its own node where one of its conditions' sources is refused at it)
  const refusing = new Set<SyntaxKind>();
  for (const condition of CONDITIONS) {
    const source = `${condition.source}\n`;
    const first = syntaxRefusals(
      [{ path: "main.tease", program: parse(source).program, source, picks: new Map() }],
      globals,
    ).next();
    if (first.done !== true && !first.value.part && first.value.node.kind === condition.row)
      refusing.add(condition.row);
  }
  // EVIDENCE: invariant: the table's keys are exactly the AST kinds (its mapped type).
  const kinds = Object.keys(DISPOSITIONS) as SyntaxKind[];
  for (const kind of kinds)
    if (refusing.has(kind))
      assert.ok((FORMS[kind].refused?.length ?? 0) > 0, `${kind}: a refused form`);
  const { sources, expected, markerStarts, nodes } = formsProject(kinds);
  const files = sources.map((source, index) => {
    const parsed = parse(source);
    assert.deepEqual(parsed.diagnostics, [], `file ${index}`);
    return { path: `part${index}.tease`, program: parsed.program, source, picks: new Map() };
  });
  // every position of each form's node holds a marker, at any depth
  const speakers = speakerNames(files);
  for (const [file, start, kind, refused] of nodes) {
    const node = nodeAt(files[file]!.program, kind, start);
    assert.ok(node !== null, `${kind} at ${start} in file ${file}`);
    const found: { readonly gaps: string[] } = { gaps: [] };
    shortfalls(node, null, markerStarts[file]!, speakers, found);
    assert.deepEqual(found.gaps, [], `${kind}${refused ? ", refused" : ""}`);
  }
  const refusals = [...syntaxRefusals(files, globals)];
  assert.deepEqual(
    refusals.map((refusal) => refusal.file),
    refusals.map((refusal) => refusal.file).sort((a, b) => a - b),
    "file by file",
  );
  const keyOf = (refusal: SyntaxRefusal) =>
    refusalKey(refusal.file, refusal.node.span.start.offset, refusal.node.kind, refusal.part);
  // up to its first refusal the walk is in source order: the first is the first file's earliest refused node, in its
  // opening block
  const earliest = [...expected].sort()[0]!;
  const first = syntaxRefusals(files, globals).next();
  assert.equal(first.done === true ? null : keyOf(first.value), earliest, "the walk's first");
  const outside = outsideSyntax(files, globals);
  assert.deepEqual(
    outside && [outside.file, outside.span.start.offset],
    earliest.split(" ").slice(0, 2).map(Number),
    "the screen's",
  );
  assert.deepEqual(refusals.map(keyOf).sort(), [...expected].sort());
});

/** Whether a presentation's property is its mode, which starts where its value does (`bubble`, `prose`). */
function modeWord(node: AnyNode, path: string, held: AnyNode): boolean {
  const at = /^properties\[(\d+)\]\.value$/.exec(path);
  const property =
    at !== null && isObjectLiteral(node) ? node.properties[Number(at[1])] : undefined;
  return property?.span.start.offset === held.span.start.offset;
}

/** The node of a kind that starts at an offset, in a program. */
function nodeAt(program: unknown, kind: string, start: number): AnyNode | null {
  const pending: unknown[] = [program];
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    if (isNode(value) && value.kind === kind && value.span.start.offset === start) return value;
    if (typeof value === "object" && value !== null)
      for (const [name, child] of Object.entries(value)) if (name !== "span") pending.push(child);
  }
  return null;
}
