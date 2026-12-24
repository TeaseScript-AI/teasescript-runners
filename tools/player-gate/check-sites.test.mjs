/*
 * The check sites' and absence reads' census over the derivation modules in `MODULES` (#2122), whose contract is the
 * kit README's "Every check has a witness". A check key gives the file, declaration and message, with a suffix for
 * repeats. `SHARED` and `WEAK` use named rows, and `IMPLIED` names the preceding check and ordering row. Sites are read
 * from each module's syntax tree (TypeScript's parser) by their spelling, with no alias resolved.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { RELATIONS } from "./relations.mjs";

const MODULES = ["validate.mjs", "lib/measure.mjs", "scenarios/keep.mjs", "scenarios/taps.mjs"];
const PASS_THROUGH = new Set(["error.message", "...problems"]);
const EVIDENCE_ERRORS = new Set([
  "MissingEvidence",
  "ContradictoryEvidence",
  "ReversedInterval",
  "MalformedEvidence",
]);

/**
 * A module of `MODULES` parsed: its text, every node in source order (`nodes`), a position's line (`lineOf`) and the
 * top-level function or `const`/`let` declaration at or before it (`declarationOf`), and whether a node lies in an
 * import declaration (`imported`).
 */
function moduleOf(file) {
  const text = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const nodes = [];
  const visit = (node) => {
    nodes.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const declarations = source.statements.flatMap((statement) => {
    const name = ts.isFunctionDeclaration(statement)
      ? statement.name
      : ts.isVariableStatement(statement) &&
          statement.declarationList.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let)
        ? statement.declarationList.declarations[0].name
        : undefined;
    return name !== undefined && ts.isIdentifier(name)
      ? [{ index: statement.getStart(source), name: name.text }]
      : [];
  });
  return {
    text,
    nodes,
    lineOf: (index) => source.getLineAndCharacterOfPosition(index).line + 1,
    declarationOf: (index) =>
      declarations.findLast((declaration) => declaration.index <= index)?.name ?? "(module)",
    imported: (node) => ts.findAncestor(node, ts.isImportDeclaration) !== undefined,
  };
}

/** Each module of `MODULES`, parsed once for both censuses. */
const PARSED = new Map(MODULES.map((file) => [file, moduleOf(file)]));
const SCANNER = ts.createScanner(ts.ScriptTarget.Latest, true);

/** Whether `node` is the callee of a call, by itself or as the name of a property access. */
const isCallee = (node) => {
  const callee =
    ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
  return ts.isCallExpression(callee.parent) && callee.parent.expression === callee;
};

/**
 * A message expression's pattern, when the test can read it: a string literal, a template (each `${…}` any text), or
 * `<expression> ?? <literal>` (the literal, a double-quoted string or a template, is the site's own message). `null`
 * otherwise, and for a template that holds another.
 */
function messagePattern(node) {
  if (node === undefined) return null;
  const text = node.getText();
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
    ((ts.isStringLiteral(node.right) && node.right.getText().startsWith('"')) ||
      ts.isTemplateLiteral(node.right))
  )
    return messagePattern(node.right);
  if (ts.isStringLiteral(node)) return { parts: [text.slice(1, -1)], text };
  if (ts.isNoSubstitutionTemplateLiteral(node)) return { parts: [node.rawText], text };
  if (
    !ts.isTemplateExpression(node) ||
    node.templateSpans.some((span) => span.expression.getText().includes("`"))
  )
    return null;
  return {
    parts: [node.head.rawText, ...node.templateSpans.map((span) => span.literal.rawText)],
    text,
  };
}
const escape = (literal) => literal.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** Every check site in `MODULES`, and every occurrence of the kinds' words that is no readable site. */
function checkSites() {
  const sites = new Map();
  const unreadable = [];
  for (const file of MODULES) {
    const { nodes, lineOf, declarationOf, imported } = PARSED.get(file);
    const site = (kind, index, message, written) => {
      const pattern = messagePattern(message);
      if (pattern === null) {
        unreadable.push(
          `${file}:${lineOf(index)}: ${kind} with the message ${written ?? message.getText()}`,
        );
        return;
      }
      const position = `${file} ${declarationOf(index)}`;
      const repeats = [...sites.values()].filter(
        (other) => other.position === position && other.text === pattern.text,
      ).length;
      const key = `${position} ${pattern.text}${repeats > 0 ? ` #${repeats + 1}` : ""}`;
      sites.set(key, {
        key,
        kind,
        position,
        regex: new RegExp(pattern.parts.map(escape).join(".+?"), "u"),
        literal: pattern.parts.join("").length,
        at: `${file}:${lineOf(index)}`,
        text: pattern.text,
      });
    };
    // Each kind's sites in source order, the kinds in this order: their repeats are numbered so.
    for (const node of nodes) {
      if (!ts.isIdentifier(node) || node.text !== "span" || imported(node)) continue;
      const index = node.getStart();
      if (!isCallee(node)) unreadable.push(`${file}:${lineOf(index)}: span, not called`);
      else {
        const call = (ts.isPropertyAccessExpression(node.parent) ? node.parent : node).parent;
        if (call.arguments.length !== 3)
          unreadable.push(`${file}:${lineOf(index)}: span with ${call.arguments.length} arguments`);
        else site("span", index, call.arguments[2]);
      }
    }
    for (const node of nodes) {
      if (
        !ts.isPropertyAssignment(node) ||
        node.name.getText() !== "ok" ||
        node.initializer.kind !== ts.SyntaxKind.FalseKeyword
      )
        continue;
      const reason = node.parent.properties.find(
        (property) => ts.isPropertyAssignment(property) && property.name.getText() === "reason",
      );
      if (reason === undefined)
        unreadable.push(`${file}:${lineOf(node.getStart())}: ok: false without a reason`);
      else site("ok: false", node.getStart(), reason.initializer);
    }
    for (const node of nodes) {
      if (
        !ts.isCallExpression(node) ||
        !ts.isPropertyAccessExpression(node.expression) ||
        node.expression.name.text !== "push"
      )
        continue;
      const owner = node.expression.expression;
      const problems = ts.isPropertyAccessExpression(owner) ? owner.name : owner;
      if (!ts.isIdentifier(problems) || problems.text !== "problems") continue;
      const [argument] = node.arguments;
      if (node.arguments.length === 1 && PASS_THROUGH.has(argument.getText())) continue;
      if (node.arguments.length === 1) site("problems.push", problems.getStart(), argument);
      else site("problems.push", problems.getStart(), undefined, "(not one argument)");
    }
    for (const node of nodes) {
      if (!ts.isThrowStatement(node)) continue;
      const thrown = node.expression;
      // A kit defect or a live run's failure, and a rethrow of a caught error: no evidence check.
      const name = (expression) =>
        ts.isIdentifier(expression) ||
        (ts.isPropertyAccessExpression(expression) && name(expression.expression));
      const constructed = ts.isNewExpression(thrown) && ts.isIdentifier(thrown.expression);
      if ((constructed && thrown.expression.text === "Error") || name(thrown)) continue;
      if (!constructed || !EVIDENCE_ERRORS.has(thrown.expression.text) || !thrown.arguments) {
        unreadable.push(`${file}:${lineOf(node.getStart())}: a throw of another form`);
        continue;
      }
      const [message] = thrown.arguments;
      site(
        `throw ${thrown.expression.text}`,
        node.getStart(),
        message,
        message === undefined ? "(none)" : undefined,
      );
    }
  }
  return { sites: [...sites.values()], unreadable };
}

/**
 * Every read of a value that may be absent, and every default applied where one may be, in `MODULES`: each occurrence
 * of `nullable` (a call, or the reader passed as a value), each `read(` call through such a value, and each `??` and
 * `||` (`??=` and `||=` too) in a module's code. Each is a position: its file, its top-level declaration and its
 * line's text (`#n` for a second on one line).
 */
function absenceSites() {
  const found = [];
  for (const file of MODULES) {
    const { text, nodes, lineOf, declarationOf, imported } = PARSED.get(file);
    const lines = text.split("\n");
    const operators = {
      [ts.SyntaxKind.QuestionQuestionToken]: "??",
      [ts.SyntaxKind.QuestionQuestionEqualsToken]: "??",
      [ts.SyntaxKind.BarBarToken]: "||",
      [ts.SyntaxKind.BarBarEqualsToken]: "||",
    };
    const occurrences = nodes.flatMap((node) => {
      if (ts.isBinaryExpression(node) && Object.hasOwn(operators, node.operatorToken.kind))
        return [{ index: node.operatorToken.getStart(), kind: operators[node.operatorToken.kind] }];
      if (!ts.isIdentifier(node) || imported(node)) return [];
      // (`(` the next token after the name, as a call, a declaration or a method has it)
      SCANNER.setText(text, node.end);
      const called = SCANNER.scan() === ts.SyntaxKind.OpenParenToken;
      if (node.text === "nullable")
        return [{ index: node.getStart(), kind: called ? "nullable" : "nullable as a value" }];
      return node.text === "read" && called ? [{ index: node.getStart(), kind: "read" }] : [];
    });
    for (const { index, kind } of occurrences.sort((a, b) => a.index - b.index)) {
      const line = lineOf(index);
      const base = `${file} ${declarationOf(index)} ${kind}: ${lines[line - 1].trim()}`;
      const repeats = found.filter(
        (site) => site.key === base || site.key.startsWith(`${base} #`),
      ).length;
      found.push({
        key: repeats > 0 ? `${base} #${repeats + 1}` : base,
        at: `${file}:${line}`,
        kind,
      });
    }
  }
  return found;
}

/**
 * Every read of a value that may be absent and every default where one may be (`absenceSites`), by position: the
 * rows where its absence, in a context that requires the value, makes the cell incomplete, or why the absence is
 * permitted.
 */
const ABSENCE = {
  'validate.mjs framesComplete nullable: const drawn = (list) => gate[list].filter((record) => nullable(record, "frame") !== null);':
    { permitted: "the drawn records of a list: an absent frame is the rule's to judge" },
  'validate.mjs framesComplete nullable: const lastIndex = gate[list].findLastIndex((record) => nullable(record, "frame") !== null);':
    { permitted: "the last drawn record of a list: an absent frame is the rule's to judge" },
  'validate.mjs framesComplete nullable: nullable(record, "frame") === null &&': {
    rows: [
      "turn: a control state's frame lost before a later one",
      "turn: a control state's frame deleted before a later one",
      "turn: a row update's frame lost before a later one",
      "turn: a tied control state's frame lost before the next one's",
      "turn: a tied row update's frame lost before the next one's",
    ],
  },
  "validate.mjs framesComplete ||: (index < lastIndex || others.some((t) => t >= record.t))": {
    rows: [
      "turn: a control state's frame lost before a later one",
      "turn: a control state's frame deleted before a later one",
      "turn: a row update's frame lost before a later one",
      "turn: a tied control state's frame lost before the next one's",
      "turn: a tied row update's frame lost before the next one's",
    ],
  },

  "validate.mjs validateSample read: const found = read(sample);": {
    permitted:
      "a field's reader (`NUMBERS`), no record read: an absent result fails a required field",
  },
  'lib/measure.mjs turnSettlement read: const composer = read(state, "composer");': {
    permitted: "the page shows no composer",
  },
  'lib/measure.mjs turnSettlement read: read(state, "start") === null &&': {
    permitted: "no start button is shown",
  },
  'lib/measure.mjs turnSettlement read: read(state, "control") !== beforeControl &&': {
    rows: ["probe: a page's state with buttons without its controls' serial"],
  },
  'lib/measure.mjs turnSettlement read: read(state, "frame") !== null,': {
    // A frame lost before a later drawn record is refused first (`framesComplete`); one still pending settles nothing.
    rows: [
      "turn: a control state's frame lost before a later one",
      "turn: a control state's frame deleted before a later one",
      "turn: a row update's frame lost before a later one",
      "turn: a tied control state's frame lost before the next one's",
      "turn: a tied row update's frame lost before the next one's",
    ],
  },
  'lib/measure.mjs turnSettlement read: .map((state) => ({ by: "control", t: state.t, at: read(state, "frame") })),':
    { permitted: "the candidates were filtered to those holding the value just above" },
  'lib/measure.mjs turnSettlement read: .filter((row) => row.speaker !== "user" && row.t > after && read(row, "shownFrame") !== null)':
    {
      permitted:
        "a row not yet drawn with a positive opacity is not yet shown, so it settles nothing (H's rule)",
    },
  'lib/measure.mjs turnSettlement read: .map((row) => ({ by: "row", t: row.t, at: read(row, "shownFrame") })),':
    { permitted: "the candidates were filtered to those holding the value just above" },
  'lib/measure.mjs turnSettlement read: const shown = row === undefined ? null : read(row, "shownFrame");':
    { permitted: "a row not yet shown before the input: its update settles nothing" },
  'lib/measure.mjs turnSettlement read: read(change, "frame") !== null': {
    // A frame lost before a later drawn record is refused first (`framesComplete`); one still pending settles nothing.
    rows: [
      "turn: a control state's frame lost before a later one",
      "turn: a control state's frame deleted before a later one",
      "turn: a row update's frame lost before a later one",
      "turn: a tied control state's frame lost before the next one's",
      "turn: a tied row update's frame lost before the next one's",
    ],
  },
  'lib/measure.mjs turnSettlement read: .map((change) => ({ by: "row update", t: change.t, at: read(change, "frame") })),':
    { permitted: "the candidates were filtered to those holding the value just above" },
  'lib/measure.mjs turnTimes nullable as a value: const { submission, event } = turnSettlement(gate, sentAt, nullable(before, "control"), nullable);':
    {
      permitted:
        "`turnSettlement`'s reader: its reads through `read` are listed as sites of their own",
    },
  'validate.mjs stateComplete nullable: if (state.buttons.length > 0 && nullable(state, "control") === null)':
    {
      rows: [
        "turn: the state before without its controls' serial",
        "turn: the state before with its controls' serial deleted",
        "probe: a page's state with buttons without its controls' serial",
      ],
    },
  'validate.mjs sessionTiming nullable: if (nullable(turn, "sentAt") !== null)': {
    permitted:
      'a turn the driver could not send has no state before it; its absent send time fails the turn ("session: a turn without its records")',
  },
  'validate.mjs transactionsComplete nullable: const end = nullable(transaction, "end");': {
    rows: [
      "keep: a transaction with an outcome has its end",
      "keep: an ended transaction has its outcome",
    ],
  },
  'validate.mjs transactionsComplete nullable: const outcome = nullable(transaction, "outcome");': {
    rows: [
      "keep: a transaction with an outcome has its end",
      "keep: an ended transaction has its outcome",
    ],
  },
  'validate.mjs transactionsComplete nullable: if (nullable(put, "scope") === null)': {
    rows: ["keep: a committed session put without its scope"],
  },
  'validate.mjs transactionsComplete nullable: if (nullable(put, "observedMs") === null)': {
    rows: [
      "keep: a committed session put without its observation",
      "session: a page's committed session put without its observation",
    ],
  },
  'validate.mjs sessionTiming ??: if (save?.ok !== true) problems.push(`first save: ${save?.reason ?? "no playable cold page"}`);':
    {
      permitted:
        "the message of a first save already failed: its absence is reported, never a value",
    },
  'validate.mjs sessionTiming ||: if (cell.backend === "worker" && (worker === null || worker.readyMs === null))':
    { rows: ["Worker start: ready present"] },
  'validate.mjs sessionTiming nullable: nullable(turn, "sentAt") === null': {
    rows: ["session: a turn without its records"],
  },
  'validate.mjs sessionTiming nullable: ? { ok: false, reason: nullable(turn, "reason") ?? "no records of the turn" }':
    { rows: ["session: a turn without its records"] },
  'validate.mjs sessionTiming ??: ? { ok: false, reason: nullable(turn, "reason") ?? "no records of the turn" }':
    { rows: ["session: a turn without its records"] },
  'validate.mjs sessionTiming nullable: : turnTimes(repeat, turn.sentAt, turn.before, nullable(turn, "end")),':
    { rows: ["turn: neither settled nor ended"] },
  "validate.mjs keepTiming ??: return { outcome: derived.outcome, hiddenToCommitMs: derived.hiddenToCommitMs ?? null };":
    {
      permitted: "no capture while hidden: the interval does not exist, and its field is optional",
    },
  'validate.mjs BYTES ??: (r.bytes?.requests ?? []).filter((q) => q.target !== "page" && /engine/u.test(q.target))':
    {
      permitted:
        "the field applies only on a worker build on a CDP engine, where the byte part reads the byte account strictly",
    },
  "validate.mjs BYTES ||: .length || null,": {
    rows: ["session: a worker build without its engine Worker's requests"],
  },
  'validate.mjs KEEP_FIELDS ||: (r) => (r.outcome === "completed" || r.outcome === "durable after 1 s" ? 1 : 0),':
    { permitted: "a condition, no default" },
  "validate.mjs NUMBERS ??: (r) => summarize((r.turns ?? []).map((t) => t.feedbackMs)).median,": {
    permitted: "the part's sample always holds its turns; a failed part is never read",
  },
  "validate.mjs NUMBERS ??: (r) => summarize((r.turns ?? []).map((t) => t.settledMs)).median,": {
    permitted: "the part's sample always holds its turns; a failed part is never read",
  },
  "validate.mjs NUMBERS ??: (r) => (r.turns ?? []).filter((t) => t.ok !== false).length,": {
    permitted: "the part's sample always holds its turns; a failed part is never read",
  },
  "validate.mjs NUMBERS ??: (r) => (r.turns ?? []).filter((t) => t.end).length,": {
    permitted: "the part's sample always holds its turns; a failed part is never read",
  },
  "validate.mjs NUMBERS ??: (r) => summarize((r.diagnostics?.turns ?? []).filter(Boolean).map((t) => t.length)).median,":
    { permitted: "the part's sample always holds its turns; a failed part is never read" },
  "validate.mjs NUMBERS ??: (r.diagnostics?.gaps?.cold?.length ?? NaN) + (r.diagnostics?.gaps?.repeat?.length ?? NaN),":
    { rows: ["instrumented: the probe's gaps absent"] },
  "validate.mjs NUMBERS ??: (r.diagnostics?.gaps?.cold?.length ?? NaN) + (r.diagnostics?.gaps?.repeat?.length ?? NaN), #2":
    { rows: ["instrumented: the probe's gaps absent"] },
  "validate.mjs bytesOf ||: if (sample.bytes === null || sample.bytes === undefined) return null;":
    { permitted: "the byte fields apply only where the byte part reads the byte account strictly" },
  "validate.mjs bytesOf ||: (phase === null || inPhase(bytes, request, phase)),": {
    permitted: "a condition: no phase means every request",
  },
  'validate.mjs bytesOf nullable: nullable(request, "failed") !== null ? sum : sum + (request.finished ? request[field] : NaN),':
    { rows: ["byte account: every request finished or failed"] },
  'validate.mjs heapAt nullable: (worker) => worker.engine && nullable(worker, "usedBytes") !== null,':
    { rows: ["heap: the engine Worker's reading absent"] },
  'validate.mjs UNITS ||: ["boolean", { cell: "timing", domain: (v) => v === 0 || v === 1, what: "neither 0 nor 1" }],':
    { permitted: "a condition, no default" },
  "validate.mjs AGGREGATE ??: if (!Object.hasOwn(PARTS[scenario] ?? {}, part))": {
    permitted: "the table of parts, read at load: no record",
  },
  "validate.mjs runParts ??: ...(part.after ?? []).flatMap((before) => done[before].problems),": {
    permitted: "the table of parts: no record",
  },
  "validate.mjs validateSample ??: const out = (cells[cellOf(field)] ??= { values: [], problems: [] });":
    { permitted: "the cells' accumulator: no record" },
  "validate.mjs validateSample ||: if (found === null || found === undefined) {": {
    rows: ["a required field without a value"],
  },
  'lib/measure.mjs answerable nullable: const composer = nullable(state, "composer");': {
    permitted: "the page shows no composer",
  },
  'lib/measure.mjs answerable nullable: nullable(state, "start") === null &&': {
    permitted: "no start button is shown",
  },
  "lib/measure.mjs answerable ||: (state.buttons.some((button) => button.enabled) ||": {
    permitted: "a condition, no default",
  },
  'lib/measure.mjs frameOf nullable: const frame = nullable(record, "frame");': {
    rows: [
      "playable: Start enabled has no frame",
      "playable: the first control has no frame",
      "turn: no feedback frame",
    ],
  },
  "lib/measure.mjs firstControlAfter ??: return gate.states.find((state) => state.t > after && answerable(state)) ?? null;":
    { rows: ["playable: no control after the input"] },
  "lib/measure.mjs inputAfter ??: gate.inputs.find((input) => input.t >= after && input.trusted && types.includes(input.type)) ??":
    { rows: ["playable: no trusted input after Start"] },
  'lib/measure.mjs playable nullable: const start = nullable(state, "start");': {
    rows: ["playable: Start never shown enabled"],
  },
  "lib/measure.mjs turnSettlement ??: read = (record, key) => record[key] ?? null,": {
    permitted: "the page's own read in `SETTLED`; the derivations pass `nullable` (`turnTimes`)",
  },
  'lib/measure.mjs turnSettlement ||: (input.type === "pointerdown" || input.type === "touchstart" || input.type === "keydown"),':
    { permitted: "a condition, no default" },
  'lib/measure.mjs turnSettlement ||: (input.type === "pointerdown" || input.type === "touchstart" || input.type === "keydown"), #2':
    { permitted: "a condition, no default" },
  "lib/measure.mjs turnSettlement ??: ) ?? null;": { rows: ["turn: no input recorded"] },
  "lib/measure.mjs turnSettlement ||: (state.buttons.some((button) => button.enabled) ||": {
    permitted: "a condition, no default",
  },
  "lib/measure.mjs turnSettlement ??: const event = events[0] ?? null;": {
    rows: ["turn: neither settled nor ended"],
  },
  "lib/measure.mjs turnSettlement ??: return { submission, settledAt: event?.at ?? null, by: event?.by ?? null, event };":
    { permitted: "the page's wait reads `settledAt`; `turnTimes` reads the event itself" },
  "lib/measure.mjs turnSettlement ??: return { submission, settledAt: event?.at ?? null, by: event?.by ?? null, event }; #2":
    { permitted: "the page's wait reads `settledAt`; `turnTimes` reads the event itself" },
  'lib/measure.mjs turnTimes nullable: const { submission, event } = turnSettlement(gate, sentAt, nullable(before, "control"), nullable);':
    {
      // A state with buttons must hold its serial (`stateComplete`); one without buttons, such as a state still
      // showing Start, has no controls root (the complete variant "a turn sent from a state that still showed Start").
      rows: [
        "turn: the state before without its controls' serial",
        "turn: the state before with its controls' serial deleted",
      ],
    },
  'lib/measure.mjs turnTimes nullable: nullable(record, "shownFrame") !== null,': {
    permitted: "a row not yet drawn; the first row's time is no reported field",
  },
  'lib/measure.mjs publishesAfter nullable: nullable(transaction, "outcome") === "complete" &&': {
    permitted: "live code only, which no derivation calls",
  },
  'lib/measure.mjs firstSave nullable: const outcome = nullable(save, "outcome");': {
    rows: ["first save: still open"],
  },
  'lib/measure.mjs firstSave ??: return { ok: false, outcome, reason: `the first save ${outcome ?? "never ended"}` };':
    { rows: ["first save: still open"] },
  'lib/measure.mjs firstSave nullable: const longTasks = nullable(gate, "longTasks");': {
    rows: ["first save: long tasks absent where the engine reports them"],
  },
  'lib/measure.mjs firstSave nullable: scope: nullable(session, "scope"),': {
    permitted: "a scope the first save does not report",
  },
  'lib/measure.mjs firstSave nullable: planScope: nullable(plan, "scope"),': {
    permitted: "a scope the first save does not report",
  },
  "lib/measure.mjs firstSave ||: blocked === null || blocked.length === 0": {
    permitted: "the longest long task: no reported field",
  },
  'lib/measure.mjs firstSave nullable: longTasksUnavailable: nullable(gate, "longTasksUnavailable"),':
    { permitted: "the reason a browser gives: no reported field" },
  'lib/measure.mjs workerStart nullable: const ready = nullable(worker, "ready");': {
    rows: ["Worker start: ready present"],
  },
  'lib/measure.mjs requestsOf nullable: .filter((entry) => entry.dir === "reply" && nullable(entry, "id") !== null)':
    { permitted: "a message outside a request (the Worker's ready) has no ID" },
  'lib/measure.mjs requestsOf nullable: .filter((entry) => entry.dir === "post" && nullable(entry, "id") !== null)':
    {
      // Every post is a request, and `postsComplete` refuses one without its ID before this filter runs.
      rows: [
        "instrumented: a posted operation without its request ID",
        "instrumented: a posted operation with its request ID deleted",
      ],
    },
  'validate.mjs postsComplete nullable: if (entry.dir === "post" && nullable(entry, "id") === null)':
    {
      rows: [
        "instrumented: a posted operation without its request ID",
        "instrumented: a posted operation with its request ID deleted",
      ],
    },
  "lib/measure.mjs requestsOf ??: const reply = replies.get(post.id) ?? null;": {
    rows: ["instrumented: the start request's reply"],
  },
  'lib/measure.mjs requestsOf nullable: op: nullable(post, "op"),': {
    permitted:
      "a post without an op is no request the report names; a named op's missing reply fails its field",
  },
  'lib/measure.mjs requestsOf nullable: reply === null ? null : span(post.at, reply.at, `${nullable(post, "op")}\'s round trip`),':
    { permitted: "the label of a span only" },
  'lib/measure.mjs requestsOf nullable: replySize: reply === null ? null : nullable(reply, "size"),':
    { permitted: "only captureKeep's reply has a size, and its field is optional" },
  'lib/measure.mjs workerSideOf nullable: (entry) => entry.dir === "request" && nullable(entry, "id") === request.id,':
    { permitted: "a message outside a request (the Worker's ready) has no ID" },
  'lib/measure.mjs workerSideOf nullable: (entry) => entry.dir === "reply" && nullable(entry, "id") === request.id,':
    { permitted: "a message outside a request (the Worker's ready) has no ID" },
  "lib/measure.mjs workerSideOf ||: receipt === undefined || reply === undefined": {
    rows: ["instrumented: the Worker's reply absent"],
  },
  'scenarios/keep.mjs storedObservedMs ??: read.result?.snapshotJson ?? "",': {
    permitted: "live code only, which no derivation calls",
  },
  'scenarios/keep.mjs hiddenCapture ||: (event.type === "resume" ||': {
    permitted: "a condition, no default",
  },
  'scenarios/keep.mjs hiddenCapture nullable: const end = (transaction) => nullable(transaction, "end");':
    {
      permitted:
        "an open transaction committed nothing; an end without its outcome is refused first (`transactionsComplete`)",
    },
  'scenarios/keep.mjs hiddenCapture nullable: transaction.puts.some((put) => put.store === "sessions" && nullable(put, "scope") === scope),':
    { rows: ["keep: a committed session put without its scope"] },
  'scenarios/keep.mjs hiddenCapture nullable: nullable(transaction, "outcome") === "complete" &&': {
    permitted:
      "an open transaction committed nothing; an end without its outcome is refused first (`transactionsComplete`)",
  },
  'scenarios/keep.mjs hiddenCapture nullable: (put) => put.store === "sessions" && (nullable(put, "observedMs") ?? -Infinity) > baselineMs,':
    { rows: ["keep: a committed session put without its observation"] },
  'scenarios/keep.mjs hiddenCapture ??: (put) => put.store === "sessions" && (nullable(put, "observedMs") ?? -Infinity) > baselineMs,':
    { rows: ["keep: a committed session put without its observation"] },
  'scenarios/keep.mjs hiddenCapture nullable: const outcome = nullable(transaction, "outcome");': {
    permitted:
      "an open transaction committed nothing; an end without its outcome is refused first (`transactionsComplete`)",
  },
  'scenarios/keep.mjs hiddenCapture ||: return (outcome === "abort" || outcome === "error") && end(transaction) <= boundary;':
    { permitted: "a condition, no default" },
  'scenarios/keep.mjs keepOutcome nullable: const storedMs = nullable(record, "storedMs");': {
    permitted: "the store held no snapshot: an observed negative",
  },
  'scenarios/keep.mjs keepOutcome nullable: const found = hiddenCapture(record, hiddenAt, nullable(record, "scope"), record.baselineMs);':
    { rows: ["keep: the trial without its scope"] },
  "scenarios/taps.mjs calibrate ||: if (element === null || element.closest(interactive) !== null) return false;":
    { permitted: "live code only, which no derivation calls" },
  "scenarios/taps.mjs tapCounts ||: if (!Array.isArray(ledger) || !Array.isArray(deliveries) || !(window?.toMs >= window?.fromMs))":
    {
      permitted:
        "the shapes make both lists arrays, and the taps window's span orders the window first (`IMPLIED`)",
    },
  "scenarios/taps.mjs tapCounts ||: if (!Array.isArray(ledger) || !Array.isArray(deliveries) || !(window?.toMs >= window?.fromMs)) #2":
    {
      permitted:
        "the shapes make both lists arrays, and the taps window's span orders the window first (`IMPLIED`)",
    },
  "scenarios/taps.mjs tapCounts ||: sent === undefined ||": {
    rows: ["taps: a delivery no send has"],
  },
  "scenarios/taps.mjs tapCounts ||: Math.abs(tap.x - sent.x) > TAP_SPACING / 2 ||": {
    rows: ["taps: a tap off its grid point"],
  },
};

test("every absence read and default in the derivation modules is witnessed or permitted, by position", () => {
  const rows = new Set(RELATIONS.map(([name]) => name));
  const keys = absenceSites().map((site) => site.key);
  assert.deepEqual(
    keys.filter((key) => !Object.hasOwn(ABSENCE, key)),
    [],
    "absence sites without an entry",
  );
  assert.deepEqual(
    Object.keys(ABSENCE).filter((key) => !keys.includes(key)),
    [],
    "entries without their site",
  );
  for (const [key, entry] of Object.entries(ABSENCE))
    if (entry.rows !== undefined)
      for (const name of entry.rows) assert.ok(rows.has(name), `${key}: no row ${name}`);
    else assert.ok(entry.permitted.length > 0, key);
});

/**
 * The sites whose message has little literal text, witnessed only by the rows named here (their own reasons), so a
 * loose pattern cannot be matched by another site's message.
 */
const WEAK = {
  "`the sends ${index - 1} → ${index}`": ["taps: the sends in order"],
  '"the taps window"': ["taps: the window"],
  '`first save: ${save?.reason ?? "no playable cold page"}`': ["first save: no publish"],
  '"a turn"': ["session: no turn"],
  "`turn ${index}: ${turn.reason}`": ["session: a turn without its records"],
  "`${label} (${unit})`": ["a required field without a value"],
  "`${label}: ${found} is ${what}`": ["byte account: every request finished or failed"],
  '`the first save ${outcome ?? "never ended"}`': ["first save: not complete"],
  '"no input recorded"': ["turn: no input recorded"],
  '`${nullable(post, "op")}\'s round trip`': ["instrumented: a post → its reply"],
};

/**
 * The positions that share a message, each with the rows that reach it (a scenario whose parts run that declaration).
 */
const SHARED = {
  "validate.mjs sessionTiming `cold playable: ${coldPlayable.reason}`": {
    rows: ["playable: Start enabled has no frame"],
  },
  "validate.mjs PARTS `cold playable: ${cold.reason}`": {
    rows: ["aa: Start enabled has no frame"],
  },
};

/**
 * The sites an earlier check of the same records always precedes, so that no row can reach them alone: each with that
 * earlier site (`by`) and its ordering row (`row`), which breaks both checks and expects the earlier one's reason, so
 * a reorder fails a test. Weakening an implied site lets no wrong value through.
 */
const IMPLIED = {
  // The first save is the first transaction to start after the press, and every transaction is ordered first.
  "\"Start's input → the first save's commit\"": {
    by: "`${where} transaction ${index}: its start → its end`",
    row: "first save: a commit before the press (ordering)",
  },
  '"the first save\'s transaction"': {
    by: "`${where} transaction ${index}: its start → its end`",
    row: "first save: its start → its commit",
  },
  // A capture counts only when it started after the hiding (`hiddenCapture`), and every transaction is ordered first.
  '"hidden → the commit"': {
    by: "`${where} transaction ${index}: its start → its end`",
    row: "keep: a commit before the hiding (ordering)",
  },
  // `tapCounts` refuses only an unordered window, which the taps window's span refuses first.
  '"the send ledger, the deliveries and the window"': {
    by: '"the taps window"',
    row: "taps: the window",
  },
};

test("every check site in the derivation modules is readable and has a row that fails when it is weakened", () => {
  const { sites, unreadable } = checkSites();
  assert.deepEqual(unreadable, [], "occurrences that are no readable site");
  const rows = new Map(RELATIONS.map((row) => [row[0], row]));
  const byKey = new Map(sites.map((site) => [site.key, site]));
  const sharing = (site) => sites.filter((other) => other.regex.source === site.regex.source);
  const texts = new Set(sites.map((site) => site.text));
  const implied = Object.values(IMPLIED).map(({ by }) => by);
  for (const text of [...Object.keys(WEAK), ...Object.keys(IMPLIED), ...implied])
    assert.ok(texts.has(text), `no site ${text}`);
  for (const key of Object.keys(SHARED)) {
    assert.ok(byKey.has(key), `no site ${key}`);
    assert.ok(sharing(byKey.get(key)).length > 1, `${key} shares its message with no other site`);
  }
  const named = (site, names) =>
    names.length > 0 && names.every((name) => rows.has(name) && site.regex.test(rows.get(name)[4]));
  const witnessed = (site) => {
    if (sharing(site).length > 1) {
      const entry = SHARED[site.key];
      return entry !== undefined && named(site, entry.rows);
    }
    if (Object.hasOwn(IMPLIED, site.text)) {
      const { by, row } = IMPLIED[site.text];
      const earlier = sites.find((other) => other.text === by);
      return witnessed(earlier) && rows.has(row) && earlier.regex.test(rows.get(row)[4]);
    }
    if (Object.hasOwn(WEAK, site.text)) return named(site, WEAK[site.text]);
    return site.literal >= 16 && RELATIONS.some((row) => site.regex.test(row[4]));
  };
  assert.deepEqual(
    sites.filter((site) => !witnessed(site)).map((site) => `${site.at}: ${site.kind} ${site.key}`),
    [],
    "check sites without a row",
  );
  assert.ok(sites.length > 50, `only ${sites.length} sites`);
});
