// Each position of `HANDLE_POSITIONS` (`src/type-inference/core/slice-syntax/handle-positions.ts`, #4478) with a message
// handle standing there: where the route takes it, V30 §37's answer (a plan, or the error V30 gives); elsewhere no plan.
// The family has one script per position, standing there, and each node of its scripts has its parts classed by exactly
// one position; a position no script reaches past a name check has that check's code (`EARLIER`).

import assert from "node:assert/strict";
import test from "node:test";

import type { Expression, Statement } from "../../../src/ast.js";
import { expressionParts, statementExpressions } from "../../../src/expression-children.js";
import { SliceIndex } from "../../../src/type-inference/core/check-result/slice-index.js";
import {
  type HandleArm,
  HANDLE_POSITIONS,
} from "../../../src/type-inference/core/slice-syntax/handle-positions.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles-publication.js";

const L = 'let line = say "A", instant\n';

/** A plan with no error; the error codes V30 gives (sorted); or, where the route keeps its refusal, no plan. */
type Answer = "plan" | readonly string[] | "no plan";

// (each script's answer by V30 §§13, 16, 25 and 37, stated before the route runs; "kind › position")
const FAMILY: Readonly<Record<string, readonly [source: string, answer: Answer]>> = {
  "sayExpression › text": [`${L}let again = say(line, instant)\nsay again == line`, "plan"],
  "sayExpression › presentation": [`${L}let m = say bubble(color: line) ("B", instant)`, "no plan"],
  "sayExpression › pacing": [`${L}let m = say("B", line)`, "no plan"],
  "sayStatement › text": [`${L}say line`, "plan"],
  "sayStatement › presentation": [`${L}say bubble(color: line) "B"`, "no plan"],
  "sayStatement › pacing": [`${L}say "B", line`, "no plan"],
  "stringLiteral › interpolations": [`${L}say "\${line}"`, "no plan"],
  "interactionExpression › operands": [`${L}let a = askText line`, "no plan"],
  "showButtonExpression › operands": [`${L}let b = showButton line`, "no plan"],
  "parenthesizedExpression › inner": [`${L}wait (line)`, "no plan"],
  "listLiteral › elements": [`${L}let xs = [line]\nxs[0].text = "B"`, "plan"],
  "setLiteral › elements": [`${L}let s = set[line]\nsay s.length`, "plan"],
  "objectLiteral › members": [`${L}let o = { m: line }\no.m.text = "B"`, "plan"],
  "objectLiteral › presentation options": [`${L}say bubble(color: line) "B"`, "no plan"],
  "dictLiteral › keys": [`${L}let d = dict{ [line]: 1 }`, "no plan"],
  "dictLiteral › values": [`${L}let d = dict{ a: line }\nsay d.length`, "plan"],
  "propertyAccessExpression › receiver": [`${L}say line.text`, "plan"],
  "indexExpression › receiver": [`${L}say line[0]`, "no plan"],
  "indexExpression › index": [`${L}let xs = [1]\nsay xs[line]`, "no plan"],
  "callExpression › a method's receiver": [`${L}line.remove(1)`, ["TSV020"]],
  "callExpression › an author function's argument": [
    `function upd(m) {\n  m.text = "B"\n}\n${L}upd(line)`,
    "plan",
  ],
  "callExpression › a method's argument": [`${L}let xs = [line]\nsay xs.contains(line)`, "plan"],
  "callExpression › a conversion's value": [`${L}say toString(line)`, ["TSV043"]],
  "callExpression › another function's argument": [`${L}say max(line, 1)`, "no plan"],
  "callExpression › presentation": [`${L}let p = askImage bubble(color: line) ("Pick")`, "no plan"],
  "showPopupExpression › operands": [`${L}let p = showPopup line`, "no plan"],
  "importTextExpression › operands": [`${L}let t = importText(title: line)`, "no plan"],
  "unaryExpression › operand": [`${L}say not line`, ["TSV043"]],
  "unitExpression › operands": [`${L}let durationValue = line s`, "no plan"],
  "angleExpression › operands": [`${L}say line deg`, "no plan"],
  "binaryExpression › left": [`${L}say line + 1`, ["TSV043"]],
  "binaryExpression › right": [`${L}say 1 < line`, ["TSV043"]],
  "rangeExpression › operands": [`${L}let r = line..3`, "no plan"],
  "playMediaExpression › operands": [`${L}let p = playAudio async line`, "no plan"],
  "typeTestExpression › value": [`${L}if line is messageHandle {\n  say "yes"\n}`, "plan"],
  "loadExpression › key": [`${L}let v = load line, default: 1`, "no plan"],
  "loadExpression › default": [`${L}let v = load "k", default: line`, ["TSV043"]],
  "tagQueryExpression › operands": [`${L}let i = findImages(where: "pic" >= line)`, "no plan"],
  "timerExpression › operands": [`${L}let t = timer async line`, "no plan"],
  "showPermanentButtonExpression › operands": [
    `${L}let b = showPermanentButton line {\n  say "x"\n}`,
    "no plan",
  ],
  "letStatement › start value": [`${L}let m = line\nm.text = "B"`, "plan"],
  "assignmentStatement › a plain store's value": [
    `${L}let o = { m: say("B", instant) }\no.m = line\no.m.text = "C"`,
    "plan",
  ],
  "assignmentStatement › a compound store's value": [`let n = 1\n${L}n += line`, ["TSV043"]],
  "assignmentStatement › a text store's receiver": [`${L}line.text = "B"`, "plan"],
  // (a member no handle has: the run's check with its warning, as a timer's store, #5699)
  "assignmentStatement › another store's receiver": [`${L}line.foo = 1`, "plan"],
  "assignmentStatement › an element store's index": [`${L}let xs = [1]\nxs[line] = 2`, "no plan"],
  "expressionStatement › a discarded value": [
    'let refs = [say("A", instant)]\nrefs.removeFirst()',
    "plan",
  ],
  "switchStatement › subject": [
    `${L}switch line {\n  case is messageHandle {\n    say line.text\n  }\n}`,
    "plan",
  ],
  "showButtonStatement › operands": [`${L}showButton line`, "no plan"],
  "waitStatement › operands": [`${L}wait line`, "no plan"],
  "timerStatement › operands": [`${L}timer async line {\n  say "x"\n}`, "no plan"],
  "showPermanentButtonStatement › operands": [
    `${L}showPermanentButton line {\n  say "x"\n}`,
    "no plan",
  ],
  "playMediaStatement › operands": [`${L}playAudio line`, "no plan"],
  "showImageStatement › operands": [`${L}showImage line`, "no plan"],
  "showPopupStatement › operands": [`${L}showPopup line`, "no plan"],
  "openUrlStatement › operands": [`${L}openUrl(line)`, "no plan"],
  "exportTextStatement › operands": [`${L}exportText(line)`, "no plan"],
  "saveStatement › value": [`${L}save line as "k"`, ["TSV043"]],
  "saveStatement › key": [`${L}save 1 as line`, "no plan"],
  "deleteStatement › operands": [`${L}delete line`, "no plan"],
  "ifStatement › condition": [`${L}if line {\n  say "x"\n}`, ["TSV043"]],
  "whileStatement › condition": [`${L}while line {\n  say "x"\n}`, ["TSV043"]],
  "repeatStatement › operands": [`${L}repeat line {\n  say "x"\n}`, "no plan"],
  "forStatement › operands": [`${L}for x in line {\n  say x\n}`, "no plan"],
  "returnStatement › value": [
    'function mk {\n  return say("A", instant)\n}\nlet h = mk()\nh.text = "B"',
    "plan",
  ],
  "gotoStatement › operands": [`${L}goto (line)`, "no plan"],
  "callFileStatement › operands": [`${L}call (line)`, "no plan"],
  "functionDeclaration › a parameter's default": [
    'global shown: messageHandle? = null\nfunction change(m = shown) {\n  if m != null {\n    m.text = "B"\n  }\n}\nshown = say("A", instant)\nchange()',
    "plan",
  ],
};

// (a handle there fails an earlier check, so no script reaches the route: a call of a local, TSV019; a speaker's field
// naming a local, TSV055; a case value that is no literal, numeric range or speaker, TSV047)
const EARLIER: Readonly<Record<string, readonly [source: string, code: string]>> = {
  "callExpression › callee": [`${L}line()`, "TSV019"],
  "speakerDeclaration › operands": [`${L}speaker s { mood: line }`, "TSV055"],
  "switchStatement › case values": [`${L}switch 1 {\n  case line {\n    say "x"\n  }\n}`, "TSV047"],
};

type Node = Expression | Statement;
/** The expressions of a statement, a parameter's default among them, which its call evaluates and not the statement. */
const evaluated = (statement: Statement): readonly Expression[] =>
  statement.kind === "functionDeclaration"
    ? statement.parameters.flatMap(({ defaultValue }) => defaultValue ?? [])
    : statementExpressions(statement);
// EVIDENCE: invariant: `HANDLE_POSITIONS` is keyed by node kind, and each arm of a row takes a node of that row's kind.
const ROWS = HANDLE_POSITIONS as Readonly<Record<string, Readonly<Record<string, HandleArm>>>>;
const armsOf = (kind: string): Readonly<Record<string, HandleArm>> => ROWS[kind] ?? {};

const main = (source: string) => [{ path: "main.tease", source: `${source}\nexit\n` }];

/** The plan and the distinct error codes of `source` on the route, in `mode`. */
const routed = (mode: (typeof HELD_MODES)[number], source: string) => {
  const { plan, diagnostics } = mode.run(() => publishedRoute(main(source), ["hostValue"]));
  return {
    plan,
    errors: [...new Set(diagnostics.filter((d) => d.severity === "error").map((d) => d.code))],
  };
};

test("every position of the table has its script in the family, and no script stands for another", () => {
  const positions = Object.keys(ROWS).flatMap((kind) =>
    Object.keys(armsOf(kind)).map((arm) => `${kind} › ${arm}`),
  );
  assert.deepEqual([...Object.keys(FAMILY), ...Object.keys(EARLIER)].sort(), positions.sort());
});

test("a handle at each position gets V30's answer where the route takes it, and no plan where it does not", () => {
  const failing: string[] = [];
  const played = new Set<string>();
  for (const [position, [source, answer]] of Object.entries(FAMILY)) {
    const [kind, arm] = position.split(" › ");
    const taken = armsOf(kind!)[arm!]?.takes;
    assert.equal(taken, answer !== "no plan", `${position}: its answer is not of its row`);
    // (a script two positions share, with their one answer, is played once)
    if (played.has(source)) continue;
    played.add(source);
    for (const mode of HELD_MODES) {
      const { plan, errors } = routed(mode, source);
      const got: Answer =
        plan === "outside" || (plan === null && errors.length === 0)
          ? "no plan"
          : errors.length > 0
            ? errors.sort()
            : "plan";
      const fits =
        answer === "no plan"
          ? got === "no plan" || Array.isArray(got)
          : got === answer || JSON.stringify(got) === JSON.stringify(answer);
      if (!fits)
        failing.push(
          `${position} [${mode.name}]: ${JSON.stringify(got)}, not ${JSON.stringify(answer)}`,
        );
    }
  }
  for (const [position, [source, code]] of Object.entries(EARLIER)) {
    const [kind, arm] = position.split(" › ");
    assert.equal(armsOf(kind!)[arm!]?.takes, false, `${position}: its row takes a handle`);
    for (const mode of HELD_MODES) {
      const { plan, errors } = routed(mode, source);
      if (plan !== null || !errors.includes(code))
        failing.push(`${position} [${mode.name}]: ${JSON.stringify(errors)}, not ${code}`);
    }
  }
  assert.deepEqual(failing, []);
});

test("each script stands at its position, and each node of the scripts has each part classed by exactly one position", () => {
  const failing: string[] = [];
  const walked = new Set<string>();
  for (const [position, [source]] of Object.entries(FAMILY)) {
    const [kind, arm] = position.split(" › ");
    const request = coreRequest(main(source));
    if (request === null) {
      failing.push(`${position}: its script reaches no route`);
      continue;
    }
    const index = new SliceIndex(request.files.map((file) => file.program));
    const nodes: (readonly [Node, readonly Expression[]])[] = [
      ...index.statements.map((node) => [node, evaluated(node)] as const),
      ...index.expressions.map((node) => [node, expressionParts(node)] as const),
    ];
    const { of } = armsOf(kind!)[arm!]!;
    const stands = nodes.some(
      ([node]) => node.kind === kind && of(node, index).some((part) => part !== null),
    );
    if (!stands) failing.push(`${position}: its script has nothing there`);
    // (a script two positions share is walked once)
    if (walked.has(source)) continue;
    walked.add(source);
    for (const [node, dispatched] of nodes) {
      // (the slice reads a method call's receiver, not its callee, `SliceIndex`)
      const parts = dispatched.map((part) =>
        node.kind === "callExpression" &&
        part === node.callee &&
        part.kind === "propertyAccessExpression"
          ? part.object
          : part,
      );
      const classed = Object.values(armsOf(node.kind)).flatMap((arm) =>
        arm.of(node, index).filter((part) => part !== null),
      );
      const key = (list: readonly Expression[]) =>
        list.map((part) => `${part.span.start.offset}:${part.span.end.offset}:${part.kind}`).sort();
      if (JSON.stringify(key(classed)) !== JSON.stringify(key(parts)))
        failing.push(
          `${position}: ${node.kind} classes ${key(classed).join(" ")}, has ${key(parts).join(" ")}`,
        );
    }
  }
  assert.deepEqual(failing, []);
});
