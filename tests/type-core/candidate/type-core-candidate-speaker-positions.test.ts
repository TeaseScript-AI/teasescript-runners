// Each position of `SPEAKER_POSITIONS` (`src/type-inference/core/slice-syntax/speaker-positions.ts`, #5805) with a speaker
// standing there: where the route takes it, V30 §37's answer (a plan, or the error V30 gives); elsewhere no plan. The
// family has one script per position, and each node of its scripts has its parts classed by exactly one position; each
// position that takes a speaker into a part of a value arms `toJson`'s refusal of that value (#4553).

import assert from "node:assert/strict";
import test from "node:test";

import type { Expression, Statement } from "../../../src/ast.js";
import { expressionParts, statementExpressions } from "../../../src/expression-children.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import {
  type SpeakerArm,
  SPEAKER_POSITIONS,
} from "../../../src/type-inference/core/slice-syntax/speaker-positions.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";

const S = 'speaker vera { title: "V" }\n';

/** A plan with no error; the error codes V30 gives (sorted); or, where the route keeps its refusal, no plan. */
type Answer = "plan" | readonly string[] | "no plan";

// (each script's answer by V30 §§12, 13, 16, 25 and 37, stated before the route runs; "kind › position")
const FAMILY: Readonly<Record<string, readonly [source: string, answer: Answer]>> = {
  "stringLiteral › interpolations": [`${S}say "\${vera}"`, "no plan"],
  "interactionExpression › operands": [`${S}let a = askText vera`, "no plan"],
  "sayExpression › text": [`${S}let m = say(vera, instant)`, "plan"],
  "sayExpression › pacing": [`${S}let m = say("B", vera)`, "no plan"],
  "sayStatement › text": [`${S}say vera`, "plan"],
  "sayStatement › pacing": [`${S}say "B", vera`, "no plan"],
  "showButtonExpression › operands": [`${S}let b = showButton vera`, "no plan"],
  "parenthesizedExpression › inner": [`${S}wait (vera)`, "no plan"],
  "listLiteral › elements": [`${S}let xs = [vera]\nsay xs[0] == vera`, "plan"],
  "setLiteral › elements": [`${S}let s = set[vera, vera]\nsay s.length`, "plan"],
  "objectLiteral › members": [`${S}let o = { who: vera }\nsay o.who == vera`, "plan"],
  "dictLiteral › keys": [`${S}let d = dict{ [vera]: 1 }`, "no plan"],
  "dictLiteral › values": [`${S}let d = dict{ "a": vera }\nsay d.length`, "plan"],
  "propertyAccessExpression › receiver": [`${S}say vera.title`, "plan"],
  "indexExpression › receiver": [`${S}say vera[0]`, "no plan"],
  "indexExpression › index": [`${S}let xs = [1]\nsay xs[vera]`, "no plan"],
  "callExpression › a method's receiver": [`${S}say vera.trim()`, "no plan"],
  "callExpression › the player profile copy's receiver": ["player.copyFrom(playerProfile)", "plan"],
  "callExpression › an author function's argument": [
    `function same(x) {\n  return x\n}\n${S}say same(vera) == vera`,
    "plan",
  ],
  "callExpression › another argument": [`${S}say max(vera, 1)`, "no plan"],
  "showPopupExpression › operands": [`${S}let p = showPopup vera`, "no plan"],
  "importTextExpression › operands": [`${S}let t = importText(title: vera)`, "no plan"],
  "unaryExpression › operands": [`${S}say not vera`, "no plan"],
  "unitExpression › operands": [`${S}let d = vera s`, "no plan"],
  "angleExpression › operands": [`${S}say vera deg`, "no plan"],
  "binaryExpression › a comparison's or a fallback's operand": [`${S}say vera == player`, "plan"],
  "binaryExpression › another operator's operand": [`${S}say vera + 1`, "no plan"],
  "rangeExpression › operands": [`${S}let r = vera..3`, "no plan"],
  "playMediaExpression › operands": [`${S}let p = playAudio async vera`, "no plan"],
  "typeTestExpression › value": [`${S}if vera is speaker {\n  say "s"\n}`, "plan"],
  "loadExpression › operands": [`${S}let v = load "k", default: vera`, "no plan"],
  "tagQueryExpression › operands": [`${S}let i = findImages(where: "pic" >= vera)`, "no plan"],
  "timerExpression › operands": [`${S}let t = timer async vera`, "no plan"],
  "showPermanentButtonExpression › operands": [
    `${S}let b = showPermanentButton vera {\n  say "x"\n}`,
    "no plan",
  ],
  "letStatement › start value": [`${S}let w = vera\nsay w == vera`, "plan"],
  "globalStatement › start value": [`${S}global g = vera\nsay g == vera`, "plan"],
  "assignmentStatement › a plain store's value into a name": [
    `${S}let w = player\nw = vera\nsay w == vera`,
    "plan",
  ],
  "assignmentStatement › a plain store's value into an element or a dict value": [
    `${S}let xs = [player]\nxs[0] = vera\nsay xs[0] == vera`,
    "plan",
  ],
  "assignmentStatement › another store's value": [
    `${S}let o = { who: player }\no.who = vera`,
    "no plan",
  ],
  "assignmentStatement › a field store's receiver": [
    `${S}let w = vera\nplayer.alias = "pet"\nsay w == vera`,
    "plan",
  ],
  "assignmentStatement › another store's receiver": [`${S}let w = vera\nw.mood = 1`, "no plan"],
  "assignmentStatement › an element store's index": [`${S}let xs = [1]\nxs[vera] = 2`, "no plan"],
  "expressionStatement › a discarded value": [`${S}let xs = [vera]\nxs.removeFirst()`, "no plan"],
  "switchStatement › subject": [`${S}switch vera {\n  case player {\n    say "p"\n  }\n}`, "plan"],
  "switchStatement › a case's value": [
    `${S}switch vera {\n  case player {\n    say "p"\n  }\n}`,
    "plan",
  ],
  "speakerDeclaration › a property's value": [`${S}speaker a { lead: vera }\nsay a`, "plan"],
  "showButtonStatement › operands": [`${S}showButton vera`, "no plan"],
  "waitStatement › operands": [`${S}wait vera`, "no plan"],
  "timerStatement › operands": [`${S}timer async vera {\n  say "x"\n}`, "no plan"],
  "showPermanentButtonStatement › operands": [
    `${S}showPermanentButton vera {\n  say "x"\n}`,
    "no plan",
  ],
  "playMediaStatement › operands": [`${S}playAudio vera`, "no plan"],
  "showImageStatement › operands": [`${S}showImage vera`, "no plan"],
  "showPopupStatement › operands": [`${S}showPopup vera`, "no plan"],
  "openUrlStatement › operands": [`${S}openUrl(vera)`, "no plan"],
  "exportTextStatement › operands": [`${S}exportText(vera)`, "no plan"],
  "saveStatement › operands": [`${S}save vera as "k"`, "no plan"],
  "deleteStatement › operands": [`${S}delete vera`, "no plan"],
  "ifStatement › operands": [`${S}if vera {\n  say "x"\n}`, "no plan"],
  "whileStatement › operands": [`${S}while vera {\n  say "x"\n}`, "no plan"],
  "repeatStatement › operands": [`${S}repeat vera {\n  say "x"\n}`, "no plan"],
  "forStatement › operands": [`${S}for x in vera {\n  say x\n}`, "no plan"],
  "returnStatement › value": [`${S}function lead {\n  return vera\n}\nsay lead() == vera`, "plan"],
  "gotoStatement › operands": [`${S}goto (vera)`, "no plan"],
  "callFileStatement › operands": [`${S}call (vera)`, "no plan"],
  "functionDeclaration › a parameter's default": [
    `${S}function f(w = vera) {\n  return w == vera\n}\nsay f()`,
    "plan",
  ],
};

// (a speaker there fails the name check first, so no script reaches the route: a call of a speaker, TSV019)
const EARLIER: Readonly<Record<string, readonly [source: string, code: string]>> = {
  "callExpression › callee": [`${S}vera()`, "TSV019"],
};

// (a presentation is always an object literal of options, so no speaker stands there; one among its options stands at
// `objectLiteral › members`)
const PRESENTATIONS: Readonly<Record<string, string>> = {
  "sayExpression › presentation": `let m = say bubble(color: "red") ("B", instant)`,
  "sayStatement › presentation": `say bubble(color: "red") "B"`,
  "callExpression › presentation": `let p = askImage bubble(color: "red") ("Pick")`,
};

// (each position that takes a speaker into a part, with `toJson` of the value it is part of: refused, #4553)
const PARTS: Readonly<Record<string, string>> = {
  "listLiteral › elements": `${S}say toJson([vera])`,
  "setLiteral › elements": `${S}say toJson(set[vera])`,
  "objectLiteral › members": `${S}say toJson({ who: vera })`,
  "dictLiteral › values": `${S}say toJson(dict{ "a": vera })`,
  "assignmentStatement › a plain store's value into an element or a dict value": `${S}let xs = [player]\nxs[0] = vera\nsay toJson(xs)`,
};

type Node = Expression | Statement;
// EVIDENCE: invariant: `SPEAKER_POSITIONS` is keyed by node kind, and each arm of a row takes a node of that row's kind.
const ROWS = SPEAKER_POSITIONS as Readonly<Record<string, Readonly<Record<string, SpeakerArm>>>>;
const armsOf = (kind: string): Readonly<Record<string, SpeakerArm>> => ROWS[kind] ?? {};
const positions = Object.keys(ROWS).flatMap((kind) =>
  Object.keys(armsOf(kind)).map((arm) => `${kind} › ${arm}`),
);
const armAt = (position: string): SpeakerArm | undefined => {
  const [kind, arm] = position.split(" › ");
  return armsOf(kind!)[arm!];
};

const main = (source: string) => [{ path: "main.tease", source: `${source}\nexit\n` }];

/** The route's answer to `source` in `mode`: a plan, its distinct error codes (sorted), or no plan. */
function routed(mode: (typeof HELD_MODES)[number], source: string): Answer {
  const { plan, diagnostics } = mode.run(() => publishedRoute(main(source), []));
  const errors = [
    ...new Set(diagnostics.filter((d) => d.severity === "error").map((d) => d.code)),
  ].sort();
  if (plan === "outside" || (plan === null && errors.length === 0)) return "no plan";
  return errors.length > 0 ? errors : "plan";
}

/** A speaker's own parts: what a node evaluates, a global's start value and a parameter's default included. */
function partsOf(node: Node, statement: boolean): readonly Expression[] {
  if (node.kind === "globalStatement") return [node.initial];
  if (node.kind === "functionDeclaration")
    return node.parameters.flatMap((parameter) =>
      parameter.defaultValue === null ? [] : [parameter.defaultValue],
    );
  if (node.kind === "callExpression")
    // (the slice reads a method call's receiver, not its callee, `SliceIndex`)
    return expressionParts(node).map((part) =>
      part === node.callee && part.kind === "propertyAccessExpression" ? part.object : part,
    );
  // EVIDENCE: invariant: `statement` says which of the index's lists `node` comes from.
  return statement ? statementExpressions(node as Statement) : expressionParts(node as Expression);
}

test("every position of the table has its script in the family, and no script stands for another", () => {
  assert.deepEqual(
    [...Object.keys(FAMILY), ...Object.keys(EARLIER), ...Object.keys(PRESENTATIONS)].sort(),
    [...positions].sort(),
  );
  for (const position of Object.keys(PRESENTATIONS))
    assert.equal(armAt(position)?.takes, false, `${position}: its row takes a speaker`);
  assert.deepEqual(
    Object.keys(PARTS).sort(),
    positions.filter((position) => armAt(position)?.part === true).sort(),
  );
});

test("a speaker at each position gets V30's answer where the route takes it, and no plan where it does not", () => {
  const failing: string[] = [];
  const played = new Set<string>();
  for (const [position, [source, answer]] of Object.entries(FAMILY)) {
    assert.equal(
      armAt(position)?.takes,
      answer !== "no plan",
      `${position}: its answer is not of its row`,
    );
    // (a script two positions share, with their one answer, is played once)
    if (played.has(source)) continue;
    played.add(source);
    for (const mode of HELD_MODES) {
      const got = routed(mode, source);
      const fits =
        answer === "no plan"
          ? got === "no plan" || Array.isArray(got)
          : JSON.stringify(got) === JSON.stringify(answer);
      if (!fits)
        failing.push(
          `${position} [${mode.name}]: ${JSON.stringify(got)}, not ${JSON.stringify(answer)}`,
        );
    }
  }
  for (const [position, [source, code]] of Object.entries(EARLIER)) {
    assert.equal(armAt(position)?.takes, false, `${position}: its row takes a speaker`);
    for (const mode of HELD_MODES) {
      const got = routed(mode, source);
      if (!Array.isArray(got) || !got.includes(code))
        failing.push(`${position} [${mode.name}]: ${JSON.stringify(got)}, not ${code}`);
    }
  }
  for (const [position, source] of Object.entries(PARTS))
    for (const mode of HELD_MODES) {
      const got = routed(mode, source);
      if (got !== "no plan")
        failing.push(`${position}'s toJson [${mode.name}]: ${JSON.stringify(got)}`);
    }
  assert.deepEqual(failing, []);
});

test("each script stands at its position, and each node of the scripts has each part classed by exactly one position", () => {
  const failing: string[] = [];
  const walked = new Set<string>();
  const scripts: [string, string][] = [
    ...Object.entries(FAMILY).map(([position, [source]]): [string, string] => [position, source]),
    ...Object.entries(PRESENTATIONS),
  ];
  for (const [position, source] of scripts) {
    const [kind] = position.split(" › ");
    const request = coreRequest(main(source));
    if (request === null) {
      failing.push(`${position}: its script reaches no route`);
      continue;
    }
    const index = new SliceIndex(request.files.map((file) => file.program));
    // (each node's parts are classed by exactly one position whichever stores are `field` stores)
    const contexts = [true, false].map((field) => ({ index, fieldStore: () => field }));
    const nodes: (readonly [Node, boolean])[] = [
      ...index.statements.map((node) => [node, true] as const),
      ...index.expressions.map((node) => [node, false] as const),
    ];
    const { of } = armAt(position)!;
    if (
      !contexts.some((context) =>
        nodes.some(
          ([node]) => node.kind === kind && of(node, context).some((part) => part !== null),
        ),
      )
    )
      failing.push(`${position}: its script has nothing there`);
    // (a script two positions share is walked once)
    if (walked.has(source)) continue;
    walked.add(source);
    for (const context of contexts)
      for (const [node, statement] of nodes) {
        const classed = Object.values(armsOf(node.kind)).flatMap((arm) =>
          arm.of(node, context).filter((part) => part !== null),
        );
        const key = (list: readonly Expression[]) =>
          list
            .map((part) => `${part.span.start.offset}:${part.span.end.offset}:${part.kind}`)
            .sort();
        if (JSON.stringify(key(classed)) !== JSON.stringify(key(partsOf(node, statement))))
          failing.push(
            `${position}: ${node.kind} classes ${key(classed).join(" ")}, has ${key(partsOf(node, statement)).join(" ")}`,
          );
      }
  }
  assert.deepEqual(failing, []);
});
