import type {
  AssignmentStatement,
  Block,
  CallFileStatement,
  Expression,
  FunctionDeclaration,
  GotoStatement,
  ImportTextExpression,
  InteractionExpression,
  PlayMediaExpression,
  PlayMediaStatement,
  Program,
  SayParts,
  Statement,
  TypeAnnotation,
  UnionType,
} from "../../ast.js";
import type { SourceSpan } from "../../source.js";
import type { RunCheckRecord } from "../../diagnostics.js";
import {
  askParts,
  expressionChildren,
  expressionParts,
  handlerBlocks,
  isPlayerProfile,
  mediaOperands,
  nestedStatements,
  sayOperands,
  statementExpressions,
  staticText,
  unwrap,
} from "../../expression-children.js";
import { copiesPlayerProfile, sessionDeclarations } from "../../project-globals.js";
import {
  BUILT_IN_VALUES,
  CORE_RUNTIME_BUILTINS,
  PLATFORM_STANDARD_LIBRARY_PRELUDE,
} from "../../language-facts.js";
import { PERSON_FIELDS, PLAYER, SPEAKER_FIELD_DOMAINS } from "../../speaker-terms.js";
import { SLICE_DEPTH } from "./contract-descriptors.js";
import { ungroupedCall } from "./program-syntax.js";
import { FORM_FIELD_PROPERTIES, isFormFieldKind } from "../../form-fields.js";
import { holdsCollection, oneType, severalKinds } from "./written.js";
import type { CoreFile } from "./program.js";
import {
  type OperandCheck,
  OPERAND_POSITIONS,
  operandRules,
  unwrapped,
  sliceCall,
  askPrefill,
  computedPrefill,
  computedImportPrefill,
  importPrefill,
  visibleLiteralText,
} from "./slice-syntax/operand-rules.js";
import {
  rootLevel,
  isStatement,
  UNION_READ,
  type CalleeFacts,
  unionReads,
  writtenGlobals,
  unionReadRefused,
  UNION_NAMES,
  LET_UNION_NAMES,
  numberBesideOneFamily,
  authorCallee,
} from "./slice-syntax/union-reads.js";

/*
 * The candidate slice's syntax (`backend.ts`'s module comment): whether a program is inside it is a property of the
 * slice, read by the candidate route before its analysis (`CORE_BACKEND`) and by the analysis's capture of the stores'
 * contracts (#1526 phase B, `Consumers`), so both decide alike from one walk. A pure walk of the syntax: it reads no
 * answer of the analysis.
 */

/** A construct outside the slice: where it stands and what it is. */
export interface Outside {
  readonly file: number;
  readonly span: SourceSpan;
  readonly what: string;
  /** Test-only, for the count (`coreGates`): which of its gate's conditions refused it, where the gate names them. */
  readonly because?: () => string;
}

/**
 * A gate's refusal at a use the runtime checks whatever the plan carries (#5691, V30 "Valid code"): the route plans
 * past it with `TSV078` and `message` at its site, or the core's own warning there standing in, its `kind` recorded
 * (`backend.ts`'s `withRunChecked`), and never lists it as a gate; an error of the core's own there stands, with no
 * plan.
 */
export type RunChecked = Outside & {
  readonly checkedWhenRun: true;
  readonly message: string;
  readonly kind: RunCheckRecord["kind"];
  /** A run-checked site whose check replaces a fixed one: a `TSV041` warning there of that check goes (#3706). */
  readonly displacesFixed?: true;
};

/** A run-checked refusal; `kind` as `RunCheckRecord`'s, `checker lacks a rule` where the gate cannot tell. */
export function runChecked(
  outside: Outside,
  message: string,
  kind: RunCheckRecord["kind"] = "checker lacks a rule",
): RunChecked {
  return { ...outside, checkedWhenRun: true, message, kind };
}

export function isRunChecked(outside: Outside): outside is RunChecked {
  return "checkedWhenRun" in outside;
}

// ------------------------------------------------------------------------------------------------- the syntax

/** The types a written type nests: an optional's value, a collection's element, a union's members. */
function typeParts(type: TypeAnnotation): readonly TypeAnnotation[] {
  switch (type.kind) {
    case "namedType":
      return [];
    case "optionalType":
      return [type.value];
    case "listType":
    case "setType":
    case "dictType":
      return [type.element];
    case "unionType":
      return type.members;
  }
}

/**
 * A position of a written type whose only kind is `null`, or `null` where it has none: the type itself, or one inside
 * it, an optional's value, a collection's element, a union's member that is not `null` alone. A value read from such a
 * place is `null` to today's checker and `unknown` to the core where it enters from the host, so the slice takes no
 * such type where a place is declared. (Walked, not recursed: a written type nests without bound.)
 */
function nullOnlyPosition(annotation: TypeAnnotation): TypeAnnotation | null {
  // (each type before the types it nests)
  const nested: TypeAnnotation[] = [];
  const unwalked = [annotation];
  for (let type = unwalked.pop(); type !== undefined; type = unwalked.pop()) {
    nested.push(type);
    for (const part of typeParts(type)) unwalked.push(part);
  }
  // whether a type's values can only be `null`: the name `null`, an optional or a union of such types (a collection is
  // a value of its own), each judged after the types it nests
  const onlyNull = new Map<TypeAnnotation, boolean>();
  for (const type of nested.reverse())
    onlyNull.set(
      type,
      type.kind === "namedType"
        ? type.name === "null"
        : type.kind === "optionalType"
          ? onlyNull.get(type.value) === true
          : type.kind === "unionType" &&
            type.members.every((member) => onlyNull.get(member) === true),
    );
  // the first such position, outermost first, in written order
  const pending = [annotation];
  for (let type = pending.pop(); type !== undefined; type = pending.pop()) {
    if (onlyNull.get(type) === true) return type;
    // (a union's member that is `null` alone is the union's `null`, beside its other members)
    const parts = typeParts(type).filter(
      (part) => type.kind !== "unionType" || onlyNull.get(part) !== true,
    );
    for (let part = parts.pop(); part !== undefined; part = parts.pop()) pending.push(part);
  }
  return null;
}

/** A dict's value type that is a union, or an optional one: the union, its members each a value type (V30 §40). */
function unionValue(element: TypeAnnotation): UnionType | null {
  const value = element.kind === "optionalType" ? element.value : element;
  return value.kind === "unionType" ? value : null;
}

/**
 * The slice's written types: names, `T?`, `T[]`, `T set`, `T dict`, a union of the names `unions` gives (#3965), a union
 * as a dict's value (none of several types with a whole collection) or of one type as it or its `?` (`oneType`), and at
 * a `root` a root union (`rootLevel`), with a whole collection only where the read screen's facts `reached` its
 * statement; none a position only `null` fills.
 */
function annotationOutside(
  annotation: TypeAnnotation,
  unions: ReadonlySet<string> | null = null,
  root = false,
  reached = false,
): TypeAnnotation | null {
  const nullOnly = nullOnlyPosition(annotation);
  if (nullOnly !== null) return nullOnly;
  const oneTyped = oneType(annotation);
  const several = severalKinds(annotation);
  // (a `let`'s and a result's own type, `root`, may be a root union, #3965 and #4795: its unions, each with whether
  // `null` is beside it; the walk judges their members as any type's. One with a whole collection is held where the
  // read screen's facts do not reach it, which would leave its reads unjudged)
  const level =
    root && (reached || !holdsCollection(annotation)) ? rootLevel(annotation) : undefined;
  const taken = new Map<UnionType, boolean>(
    (level?.unions ?? []).map((each) => [each, level!.nullable]),
  );
  // each type with its depth, whether it stands in a type beside `null`, and whether `unions`' names may take its
  // unions (not the members of a dict's own value union, `unionValue`, which the base's rules alone take)
  const pending: [TypeAnnotation, number, boolean, boolean][] = [[annotation, 0, false, true]];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const [type, depth, besideNullOf, named] = next;
    switch (type.kind) {
      case "namedType":
        break;
      case "optionalType":
        pending.push([type.value, depth, besideNullOf, named]);
        break;
      case "listType":
      case "setType":
      case "dictType": {
        // a collection at the facts' deepest depth (`SLICE_DEPTH`)
        if (depth + 1 >= SLICE_DEPTH) return type;
        const union = type.kind === "dictType" ? unionValue(type.element) : null;
        // (a value union of several kinds, in a type beside `null`: its cells' kinds are not one, #5684's final review)
        if (union !== null && besideNullOf && several.has(union)) return union;
        // (a value union of several types with a whole collection, in any spelling: no check yet guards its cell where a
        // literal receives its read, #5758)
        if (union !== null && several.has(union) && holdsCollection(union)) return union;
        // (the members last first, so the first outside one in source order is refused)
        for (const part of [...(union?.members ?? [type.element])].reverse())
          pending.push([part, depth + 1, besideNullOf, named && union === null]);
        break;
      }
      case "unionType": {
        const one = taken.has(type) ? { nullable: taken.get(type)! } : oneTyped.get(type);
        if (one === undefined && !(named && several.has(type) && namedUnion(type, unions)))
          return type;
        // (each member, as each spells the one type: no member's order decides the answer, #5684's round 5; a level
        // `oneType` takes with no `null` holds names alone, as does a union of `unions`' names)
        for (let at = type.members.length - 1; at >= 0; at -= 1)
          pending.push([type.members[at]!, depth, one?.nullable === true, named]);
        break;
      }
    }
  }
  return null;
}

/**
 * Whether a written union's members, through grouping and `?`, are each `null` or one of the names `unions` gives
 * (#3965): a written union of its own wherever the screen takes one, its reads the analysis's to answer.
 */
function namedUnion(union: UnionType, unions: ReadonlySet<string> | null): boolean {
  if (unions === null) return false;
  const pending: TypeAnnotation[] = [union];
  for (let next = pending.pop(); next !== undefined; next = pending.pop())
    if (next.kind === "unionType") for (const member of next.members) pending.push(member);
    else if (next.kind === "optionalType") pending.push(next.value);
    else if (next.kind !== "namedType" || (next.name !== "null" && !unions.has(next.name)))
      return false;
  return true;
}

/**
 * Whether the screen takes a written type by #3965's names alone, the base refusing it even reached, at a `let`'s or a
 * result's `root` or elsewhere (`keyDeclarations`' stores, the design report's clause 5; `screened`).
 */
export function namesOnly(annotation: TypeAnnotation, root = true): boolean {
  return annotationOutside(annotation, null, root, true) !== null;
}

/**
 * A type test's written type outside the slice: of `LET_UNION_NAMES`' unions, without a declaration's root union or
 * `numberBesideOneFamily`; one only `null` fills as a whole (`is null`, `is not null`, V30 §13) is taken, since a test
 * declares no place a value is read from (#6445).
 */
export function testedTypeOutside(type: TypeAnnotation): TypeAnnotation | null {
  return nullOnlyPosition(type) === type ? null : annotationOutside(type, LET_UNION_NAMES);
}

/** An AST kind: a row of the route's syntax table (`DISPOSITIONS`). */
export type SyntaxKind = Statement["kind"] | Expression["kind"];

type NodeOfKind<K extends SyntaxKind> = Extract<Statement | Expression, { readonly kind: K }>;

/** What the walk knows beside a node: its file's `let` names, the host values and the project's globals. */
interface SyntaxWalk {
  readonly lets: ReadonlySet<string>;
  readonly globals: ReadonlySet<string>;
  /** The functions the host declares (the request's `builtins`), each validated as the host's. */
  readonly hosts: ReadonlySet<string>;
  /** The names the project's `global` statements declare, in any file (`globalNames`). */
  readonly projectGlobals: ReadonlySet<string>;
  /** The functions the file's calls may name (`authorFunctions`). */
  readonly functions: ReadonlyMap<string, FunctionDeclaration>;
  /** The speakers' names: `player` and each one the project declares, at any depth. */
  readonly speakers: ReadonlySet<string>;
  /** The statements the read screen's facts reach (`unionReads`), where a root union with a whole collection stands. */
  readonly reached: ReadonlySet<Statement>;
  /** The file's stores into a play's own name inside its blocks (`ownNameStores`). */
  readonly ownNameStores: ReadonlySet<AssignmentStatement>;
}

/** A refusal a row places among its children, reached where it stands in source order: a part that is no expression. */
interface Refusal {
  readonly kind: "refusal";
  readonly span: SourceSpan;
  readonly what: string;
}

/** A child of a node the walk visits after it. */
type Child = Statement | Expression | Block | Refusal | null;

/** What a modelled row does at a node: the children walked after it, in source order, or its refusal there. */
type Visit =
  | { readonly walk: readonly Child[] }
  | { readonly refuse: { readonly span: SourceSpan; readonly what: string } };

/**
 * A row of the table: `modelled`, under the conditions its `visit` checks; or `pass`, a command whose own analysis
 * needs nothing beyond its operands: it stores into no place and moves no control, and its instruction checks each
 * operand (`operands`). A timer's block is walked apart, and its statements are judged as any others.
 */
type Disposition<K extends SyntaxKind> =
  | { readonly row: "modelled"; readonly visit: (node: NodeOfKind<K>, walk: SyntaxWalk) => Visit }
  | {
      readonly row: "pass";
      readonly operands: Readonly<Record<string, OperandCheck>>;
      readonly visit: (node: NodeOfKind<K>, walk: SyntaxWalk) => Visit;
    };

/** The children to walk, as one list: never spread into arguments, whose count is bounded below a source's width. */
const walk = (children: readonly Child[]): Visit => ({ walk: children });
const refuse = (span: SourceSpan, what: string): Visit => ({ refuse: { span, what } });
/** A construct of the slice under no condition of its own, with these children. */
const modelled = <K extends SyntaxKind>(
  children: (node: NodeOfKind<K>) => readonly (Statement | Expression | Block | null)[] = () => [],
): Disposition<K> => ({ row: "modelled", visit: (node) => walk(children(node)) });

/** A `pass` row whose children are its statement's own expressions (`statementExpressions`, in source order). */
const pass = <K extends Statement["kind"]>(
  operands: Readonly<Record<string, OperandCheck>>,
): Disposition<K> => ({
  row: "pass",
  operands,
  visit: (node) => {
    // EVIDENCE: invariant: `K` is a statement kind, so the node of its row is a statement.
    const statement = node as Statement;
    return walk([...statementExpressions(statement)]);
  },
});

/** The citations of a `pass` row's operands, read from the table. */
const checksOf = (row: keyof typeof OPERAND_POSITIONS): Readonly<Record<string, OperandCheck>> =>
  Object.fromEntries(
    Object.entries(operandRules(row) ?? {}).map(([name, rule]) => [name, rule.check]),
  );

/**
 * A `say`'s row, a statement's and a value's alike: its presentation, text and pacing walked in evaluation order
 * (`sayOperands`); `say as` names its speaker by an identifier that is no expression, so it is not walked.
 */
const SAY = { row: "modelled", visit: (node: SayParts) => walk([...sayOperands(node)]) } as const;

/**
 * A play's operands, its cue positions among them, and its blocks in source order. A block is a handler region of the
 * flow graph, run after the play is created; a play's count is a whole-number use, judged as a `repeat`'s, #3742.
 */
function playParts(node: PlayMediaStatement | PlayMediaExpression): Visit {
  return walk(
    [...mediaOperands(node), ...handlerBlocks(node)].sort(
      (a, b) => a.span.start.offset - b.span.start.offset,
    ),
  );
}

/**
 * A `goto` or a file `call` (V30 §26, §29): a label or a quoted path holds no expression; a tagged pick walks its bounds
 * and tag lists, its `from:` judged after the analysis (`check-result/query-from.ts`); any other computed target walks
 * its expression, `script(…)` included, at the transfer's `target` position.
 */
function transferVisit(node: GotoStatement | CallFileStatement): Visit {
  const target = node.target;
  if (target.kind !== "scriptTarget") return walk([]);
  const query = target.expression;
  return walk(query.kind === "tagQueryExpression" ? [...expressionChildren(query)] : [query]);
}

/**
 * The route's syntax table: a row for every AST kind (a kind without one, or a row for no kind, fails the build), so a
 * new construct is refused by its row, never by a default, and opening one is a change of its row.
 */
export const DISPOSITIONS: { readonly [K in SyntaxKind]: Disposition<K> } = {
  // (a speaker is set up at the start of the session, storing its values into its own places, so not `pass`; each value
  // is judged by its own row, and the core judges its built-in fields' values, and a speaker's value in one, after the
  // analysis, `slice-answers.ts`'s `outsideAnswers`)
  speakerDeclaration: modelled((node) => node.properties.map((property) => property.value)),
  speakerSetterStatement: pass({}),
  sayStatement: SAY,
  // (`showButton as` names its speaker as `say as` does, not walked)
  showButtonStatement: pass(checksOf("showButtonStatement")),
  waitStatement: pass(checksOf("waitStatement")),
  // (a timer's operands, then its block, V30 §27)
  timerStatement: {
    row: "pass",
    operands: checksOf("timerStatement"),
    visit: (node) => walk([...statementExpressions(node), ...handlerBlocks(node)]),
  },
  showImageStatement: pass(checksOf("showImageStatement")),
  hideImageStatement: pass({}),
  showCameraStatement: pass({}),
  hideCameraStatement: pass({}),
  showPopupStatement: pass(checksOf("showPopupStatement")),
  openUrlStatement: pass(checksOf("openUrlStatement")),
  exportTextStatement: pass(checksOf("exportTextStatement")),
  // (its text, then its block, V30 §28)
  showPermanentButtonStatement: modelled((node) => [node.text, node.handler]),
  playMediaStatement: { row: "modelled", visit: playParts },
  stopAudioStatement: pass({}),
  saveStatement: pass(checksOf("saveStatement")),
  deleteStatement: pass(checksOf("deleteStatement")),
  exitStatement: modelled(),
  endStatement: modelled(),
  labelStatement: modelled(),
  gotoStatement: { row: "modelled", visit: (node) => transferVisit(node) },
  callFileStatement: { row: "modelled", visit: (node) => transferVisit(node) },
  letStatement: {
    row: "modelled",
    visit: (node, context) => {
      const written =
        node.typeAnnotation === null
          ? null
          : annotationOutside(
              node.typeAnnotation,
              LET_UNION_NAMES,
              true,
              context.reached.has(node),
            );
      return written !== null && !numberBesideOneFamily(node.typeAnnotation!)
        ? refuse(written.span, "this written type")
        : walk([node.initializer]);
    },
  },
  // (a start value is stored at the session's start, its check on `declareGlobal` (ADR 0022 §6.4); with `default:`, the
  // declaration's assignment runs where it stands and comes first in the source, §6.5)
  globalStatement: {
    row: "modelled",
    visit: (node) => {
      const written = node.typeAnnotation === null ? null : annotationOutside(node.typeAnnotation);
      if (written !== null) return refuse(written.span, "this written type");
      return walk(node.assignment === null ? [node.initial] : [node.assignment, node.initial]);
    },
  },
  assignmentStatement: {
    row: "modelled",
    // (`=`, `+=` and `-=` store into a variable, a property or an element: a variable or an element target is walked
    // whole, an element's receiver and index as a read's; a property target walks its receiver, or into a speaker's
    // field its value alone)
    visit: (node, context) => {
      if (context.ownNameStores.has(node))
        return refuse(node.span, "a store into a play's own name inside its block");
      if (node.target.kind !== "propertyAccessExpression") return walk([node.target, node.value]);
      switch (speakerStore(node, context.speakers)) {
        case "field":
          return walk([node.value]);
        case "own property":
          return refuse(node.target.span, "a store into a speaker's own property");
        case "compound":
          return refuse(node.span, "a compound store into a speaker's field");
        case null:
          return walk([node.target.object, node.value]);
      }
    },
  },
  ifStatement: modelled((node) => [node.condition, node.thenBlock, node.elseBlock]),
  switchStatement: {
    row: "modelled",
    visit: (node) =>
      walk([
        node.subject,
        ...node.cases.flatMap((switchCase): Child[] => {
          const written =
            switchCase.typeTest === null ? null : testedTypeOutside(switchCase.typeTest.type);
          return [
            ...switchCase.values,
            written !== null
              ? { kind: "refusal", span: written.span, what: "this written type" }
              : null,
            switchCase.body,
          ];
        }),
        node.defaultBlock,
      ]),
  },
  repeatStatement: modelled((node) => [node.count, node.body]),
  forStatement: modelled((node) => [node.iterable, node.body]),
  whileStatement: modelled((node) => [node.condition, node.body]),
  breakStatement: modelled(),
  continueStatement: modelled(),
  functionDeclaration: {
    row: "modelled",
    // (its written types are the slice's as a `let`'s, a union's names `UNION_NAMES`; its parameters' defaults, then its
    // body)
    visit: (node, context) => {
      for (const written of [
        ...node.parameters.map((parameter) => parameter.typeAnnotation),
        node.returnTypeAnnotation,
      ]) {
        const outside =
          written === null
            ? null
            : annotationOutside(
                written,
                UNION_NAMES,
                written === node.returnTypeAnnotation,
                context.reached.has(node),
              );
        if (outside !== null) return refuse(outside.span, "this written type");
      }
      return walk([...node.parameters.map((parameter) => parameter.defaultValue), node.body]);
    },
  },
  returnStatement: modelled((node) => [node.value]),
  // (a value the statement drops, judged by its own row: a call, an `askBooleans` or a tag query's list, the forms the
  // parser lets stand alone; `player.copyFrom(playerProfile)`, the one form of `copyFrom` (V30 §37), any part in
  // parentheses, has nothing to walk: its receiver is the name `player`, and the profile no value of its own)
  expressionStatement: modelled((node) =>
    copiesPlayerProfile(node.expression) ? [] : [node.expression],
  ),
  // ------------------------------------------------------------------------------------------- expressions
  identifier: {
    row: "modelled",
    // (a speaker's name and the contextual `speaker` too: the analysis judges where its value may stand,
    // `SPEAKER_POSITIONS`; a built-in value, which the collector types by its name)
    visit: (node, { lets, globals, projectGlobals, speakers }) =>
      lets.has(node.name) ||
      globals.has(node.name) ||
      projectGlobals.has(node.name) ||
      speakers.has(node.name) ||
      node.name === "speaker" ||
      BUILT_IN_VALUES.has(node.name)
        ? walk([])
        : refuse(node.span, `the name '${node.name}'`),
  },
  booleanLiteral: modelled(),
  nullLiteral: modelled(),
  numberLiteral: modelled(),
  // (a calendar amount that gives no whole days or months is V30 §35's error, `knownDurationErrors`; one too large to
  // represent, TSV050's, `knownOverflowErrors`; a literal of no finite amount, the parser's, TSC001)
  durationLiteral: modelled(),
  unitExpression: modelled((node) => expressionChildren(node)),
  angleExpression: modelled((node) => expressionChildren(node)),
  // (each `${…}` value, judged at the answers by the table's `interpolation` position)
  stringLiteral: modelled((node) =>
    node.parts.flatMap((part) => (part.kind === "stringInterpolation" ? [part.expression] : [])),
  ),
  regexLiteral: modelled(),
  listLiteral: modelled((node) => expressionChildren(node)),
  objectLiteral: modelled((node) => expressionChildren(node)),
  setLiteral: modelled((node) => expressionChildren(node)),
  dictLiteral: modelled((node) => expressionChildren(node)),
  parenthesizedExpression: modelled((node) => expressionChildren(node)),
  // (a person field of the player profile, V30 §37, is read as a whole: the profile is no value of its own; another
  // field of it walks the profile's name, which is refused)
  propertyAccessExpression: modelled((node) =>
    isPlayerProfile(node.object) && PERSON_FIELDS.has(node.property.name) ? [] : [node.object],
  ),
  indexExpression: modelled((node) => expressionChildren(node)),
  callExpression: {
    row: "modelled",
    // (a call of a function the script declares, `authorCallee`, else one of `sliceCall`'s, else of a function the host
    // declares, its arguments any values and its result outside data, #5697)
    // (a grouped method's call as its ungrouped twin, V30 §5: `ungroupedCall`, as the analysis's view reads it)
    visit: (node, { functions, hosts }) => {
      const call = ungroupedCall(node);
      return authorCallee(call, functions) === undefined &&
        sliceCall(call) === null &&
        !(call.callee.kind === "identifier" && hosts.has(call.callee.name))
        ? refuse(node.span, "this call expression")
        : walk([
            ...(call.callee.kind === "propertyAccessExpression" ? [call.callee.object] : []),
            ...(call.presentation === undefined ? [] : [call.presentation]),
            ...call.arguments.map((argument) => argument.value),
          ]);
    },
  },
  // (every operator: the core's condition and operator rules, C3 and C4, judge its operands, and the route reports
  // their diagnostics, `slice-answers.ts`'s `ROUTE_OPERAND_RULES`)
  unaryExpression: modelled((node) => expressionChildren(node)),
  binaryExpression: modelled((node) => expressionChildren(node)),
  rangeExpression: modelled((node) => expressionChildren(node)),
  interactionExpression: {
    row: "modelled",
    // (the asks of `SLICE_ASKS`, with a prefill `askPrefillAdmitted` admits, an `askBooleans`' lists and an `askForm`'s
    // fields as their checks admit; its parts in evaluation order, `askParts`: options, presentation, question, `hint:`
    // and `prefill:` as written, or the named arguments; `as` names its speaker by an identifier, not walked)
    visit: (node) =>
      !SLICE_ASKS.has(node.interactionKind) || !askPrefillAdmitted(node)
        ? refuse(node.span, "this ask")
        : (booleansLengthRefusal(node) ?? formRefusal(node) ?? walk([...askParts(node)])),
  },
  // (a say value's operands as the statement's; its value, the message handle, the analysis takes only where the route
  // answers it, `HANDLE_POSITIONS`)
  sayExpression: SAY,
  // (`showButton as` names its speaker as `say as` does, not walked)
  showButtonExpression: modelled((node) => expressionParts(node)),
  // (a popup's value, its duration: its operands as the statement's, V30 §31)
  showPopupExpression: modelled((node) => expressionParts(node)),
  // (an import's value, `string?`: its `title:` shown and its `prefill:` as `askText`'s, in written order, V30 §31)
  importTextExpression: {
    row: "modelled",
    visit: (node) =>
      importPrefillAdmitted(node)
        ? walk([...expressionParts(node)])
        : refuse(node.span, "this import text expression"),
  },
  // (an asynchronous timer's handle: its operands as the statement's, then its block, V30 §27)
  timerExpression: modelled((node) => [...expressionParts(node), ...handlerBlocks(node)]),
  // (an asynchronous play's handle: as the statement, V30 §22; a store into its own name in its blocks is the
  // assignment row's)
  playMediaExpression: { row: "modelled", visit: playParts },
  // (a camera view's handle, V30 §22: no operand)
  showCameraExpression: modelled(),
  // (a permanent button's handle: its text, then its block, V30 §28)
  showPermanentButtonExpression: modelled((node) => [node.text, node.handler]),
  // (a load without `default:` is ADR 0021 rule 6.1's error, which the name pass gives; the storage rules over a key's
  // loads, rules 6.2 and 6.3, are the analysis's: `storageKeyDiagnostics`)
  loadExpression: modelled((node) => [node.key, node.defaultValue]),
  // (a list of the matches, `findImages` or `findScripts`, or `showImage tagged`'s pick, its bounds and tag lists in
  // written order, which the table's `tagQueryExpression` positions judge; a script query's `from:`, judged after the
  // analysis, `check-result/query-from.ts`)
  tagQueryExpression: modelled((node) => [...expressionChildren(node)]),
  typeTestExpression: {
    row: "modelled",
    // (`x is T` and `x is not T`, the narrowing's type test, its type a written type of the slice)
    visit: (node) => {
      const written = testedTypeOutside(node.type);
      return written !== null ? refuse(written.span, "this written type") : walk([node.value]);
    },
  },
};

/** The speakers' names of a project: `player` and each one it declares, wherever (V30 §37, `sessionDeclarations`). */
export function speakerNames(files: readonly CoreFile[]): ReadonlySet<string> {
  return new Set([
    PLAYER,
    ...sessionDeclarations(files.map(({ program }) => program)).flatMap(({ declaration }) =>
      declaration.kind === "speakerDeclaration" ? [declaration.name.name] : [],
    ),
  ]);
}

/**
 * The globals' names of a project, wherever declared: each is visible in every file and nothing shadows it (V30 §12
 * "Global variables", V30 §14), a binding of the project apart from a host value.
 */
function globalNames(files: readonly CoreFile[]): ReadonlySet<string> {
  return new Set(
    sessionDeclarations(files.map(({ program }) => program)).flatMap(({ declaration }) =>
      declaration.kind === "globalStatement" ? [declaration.name.name] : [],
    ),
  );
}

/**
 * A store through a speaker's name as written (#2819): `field`, `=` into a built-in field, judged by its domain;
 * `own property`; `compound` into a built-in field; `null` otherwise (a receiver in parentheses too), which the row
 * walks. The gate publishes a `speakerField` operand diagnostic only of a `field` store (`outsideAnswers`). No variable
 * or parameter bears a speaker's name: today's checker refuses that first, TSV001.
 */
export function speakerStore(
  store: AssignmentStatement,
  speakers: ReadonlySet<string>,
): "field" | "own property" | "compound" | null {
  if (store.target.kind !== "propertyAccessExpression") return null;
  const { object, property } = store.target;
  if (object.kind !== "identifier" || !speakers.has(object.name)) return null;
  if (!SPEAKER_FIELD_DOMAINS.has(property.name)) return "own property";
  return store.operator === "=" ? "field" : "compound";
}

/**
 * The first construct of the files outside the slice's syntax, `syntaxRefusals`' first: a statement, an expression, a
 * written type, a name that is no variable of its file, host value, project global or speaker (`player`, a declared
 * one, or the contextual `speaker`). Each node is judged by its row of `DISPOSITIONS`, then its children, so an open
 * construct is refused at a closed one it holds.
 */
export function outsideSyntax(
  files: readonly CoreFile[],
  globals: ReadonlySet<string>,
  hosts: ReadonlySet<string> = NO_HOSTS,
): Outside | null {
  const first = syntaxRefusals(files, globals, hosts).next();
  if (first.done === true) return null;
  const { file, span, what } = first.value;
  return { file, span, what };
}

/**
 * The reads of a root union the screen's rule does not admit (`syntaxRefusals`' `liftable`), each unwrapped: the
 * analysis judges them (#3965, ruling 91623). The rule reads no global or host function, so neither is given.
 */
export function screenReads(files: readonly CoreFile[]): ReadonlySet<Expression> {
  const found = new Set<Expression>();
  for (const refusal of syntaxRefusals(files, new Set(), NO_HOSTS, true))
    if (refusal.what === UNION_READ && !isStatement(refusal.node))
      found.add(unwrapped(refusal.node));
  return found;
}

/** A refusal of the screen: where and what, with the node refused, or for a part its row refuses, that row's node. */
export interface SyntaxRefusal extends Outside {
  readonly node: Statement | Expression;
  /** Whether the row of `node` refuses one of its parts (a `Refusal` among its children), not `node` itself. */
  readonly part: boolean;
}

/**
 * Every refusal of the screen's rows, file by file: to the first, `outsideSyntax`'s, in source order. Past it the walk
 * goes on after each refusal and into a refused construct's parts (`refusedParts`) as they evaluate, expressions before
 * blocks, a name declared anywhere in the file a variable, a play's handler's too (`declaredNames`).
 */
export function* syntaxRefusals(
  files: readonly CoreFile[],
  globals: ReadonlySet<string>,
  hosts: ReadonlySet<string> = NO_HOSTS,
  /** With it, also each read `screenReads` gives the analysis. */
  liftable = false,
): Generator<SyntaxRefusal, void, undefined> {
  const functionsOf = authorFunctions(files.map((file) => file.program));
  const speakers = speakerNames(files);
  const projectGlobals = globalNames(files);
  const globalsWritten = writtenGlobals(files.map(({ program }) => program));
  const callees: CalleeFacts = { namedParameters: new Map(), unionResults: new Map() };
  for (const [file, { program }] of files.entries()) {
    const reads = unionReads(program, callees);
    const context: SyntaxWalk = {
      lets: declaredNames(program),
      globals,
      hosts,
      projectGlobals,
      functions: functionsOf(file),
      speakers,
      reached: reads.reached,
      ownNameStores: ownNameStores(program),
    };
    // each node with the node whose visit placed it
    const pending: [Statement | Expression | Refusal, Statement | Expression | null][] = [];
    const push = (children: readonly Child[], row: Statement | Expression | null) => {
      // children are pushed last to first, so they are visited in source order
      for (let position = children.length - 1; position >= 0; position -= 1) {
        const child = children[position];
        if (child === null || child === undefined) continue;
        if (child.kind === "block")
          for (let at = child.statements.length - 1; at >= 0; at -= 1)
            pending.push([child.statements[at]!, row]);
        else pending.push([child, row]);
      }
    };
    for (let at = program.statements.length - 1; at >= 0; at -= 1)
      pending.push([program.statements[at]!, null]);
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [node, row] = next;
      if (node.kind === "refusal") {
        // EVIDENCE: invariant: a refusal is a child a row's visit placed, so it has that row's node.
        yield { file, span: node.span, what: node.what, node: row!, part: true };
        continue;
      }
      if (liftable && unionReadRefused(node, row, reads, globalsWritten, context.functions))
        yield { file, span: node.span, what: UNION_READ, node, part: false };
      // EVIDENCE: invariant: a node's row is the row of its own kind, so its `visit` takes that node.
      const disposition = DISPOSITIONS[node.kind] as Disposition<SyntaxKind>;
      const visit = disposition.visit(node, context);
      if ("walk" in visit) {
        push(visit.walk, node);
        continue;
      }
      yield { file, ...visit.refuse, node, part: false };
      push(refusedParts(node, speakers), node);
    }
  }
}

/** What a refused construct evaluates (a call's presentation and callee too), walked on for what it refuses. */
function refusedParts(
  node: Statement | Expression,
  speakers: ReadonlySet<string>,
): readonly Child[] {
  switch (node.kind) {
    case "callExpression": {
      const callee = node.callee;
      const computed =
        callee.kind === "identifier"
          ? []
          : [callee.kind === "propertyAccessExpression" ? callee.object : callee];
      return [
        ...computed,
        node.presentation ?? null,
        ...node.arguments.map((argument) => argument.value),
      ];
    }
    case "functionDeclaration":
      return [...node.parameters.map((parameter) => parameter.defaultValue), node.body];
    // (`statementExpressions` lists neither of a global's values, and with `default:` `nestedStatements` gives the
    // line's store of its value into the global's name: the case walks the two values alone)
    case "globalStatement":
      return [node.initial, node.assignment?.value ?? null];
    // (a store through a speaker's name walks its value alone, as its row does)
    case "assignmentStatement":
      return speakerStore(node, speakers) === null ? [node.target, node.value] : [node.value];
  }
  return isStatement(node)
    ? [...statementExpressions(node), ...nestedStatements(node), ...handlerBlocks(node)]
    : [...expressionParts(node), ...handlerBlocks(node)];
}

/**
 * Every name a `let`, a `for` or a parameter declares anywhere in a program, through the parts the screen's walk reaches
 * (`refusedParts`), a play's blocks among them.
 */
function declaredNames(program: Program): Set<string> {
  const names = new Set<string>();
  const pending: (Statement | Expression)[] = [...program.statements];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (node.kind === "letStatement") names.add(node.name.name);
    else if (node.kind === "forStatement") {
      names.add(node.variable.name);
      if (node.valueVariable !== null) names.add(node.valueVariable.name);
    } else if (node.kind === "functionDeclaration")
      for (const parameter of node.parameters) names.add(parameter.name.name);
    for (const part of refusedParts(node, NO_SPEAKERS))
      if (part === null || part.kind === "refusal") continue;
      else if (part.kind === "block")
        for (const statement of part.statements) pending.push(statement);
      else pending.push(part);
  }
  return names;
}

/**
 * The stores into a play's own name in its blocks, nested ones included: each block of `let NAME = play… {…}` sees
 * `NAME` as its own handle (V30 §22), and a store there is #6421's open question. No block redeclares a name it sees
 * (§14). A block among the play's operands, run before `NAME` exists, may declare its own `NAME` in a function; at a
 * file's top level it sees the file's `NAME`, whose stores are the variable's (§14).
 */
function ownNameStores(program: Program): ReadonlySet<AssignmentStatement> {
  const found = new Set<AssignmentStatement>();
  // the own names of the plays whose blocks the walk is in, and each play's own name before the walk reaches it
  const owned = new Set<string>();
  const named = new Map<Statement | Expression, string>();
  type Mark = { readonly enter: string } | { readonly leave: string };
  const pending: (Statement | Expression | Mark)[] = [...program.statements];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (!("kind" in node)) {
      if ("enter" in node) owned.add(node.enter);
      else owned.delete(node.leave);
      continue;
    }
    if (node.kind === "assignmentStatement" && node.target.kind === "identifier")
      if (owned.has(node.target.name)) found.add(node);
    // (a global's play as a `let`'s, as the collector gives it its own handle)
    const stored =
      node.kind === "letStatement"
        ? { name: node.name.name, value: node.initializer }
        : node.kind === "globalStatement"
          ? { name: node.name.name, value: node.initial }
          : null;
    const play = stored === null ? null : unwrap(stored.value);
    if (play?.kind === "playMediaExpression") named.set(play, stored!.name);
    const name = named.get(node);
    // (its blocks between the marks that make its name its own; only the enclosing names apply to its operands)
    if (name !== undefined && node.kind === "playMediaExpression") {
      pending.push({ leave: name });
      for (const block of handlerBlocks(node))
        for (const statement of block.statements) pending.push(statement);
      pending.push({ enter: name });
      for (const part of expressionParts(node)) pending.push(part);
      continue;
    }
    for (const part of refusedParts(node, NO_SPEAKERS))
      if (part === null || part.kind === "refusal") continue;
      else if (part.kind === "block")
        for (const statement of part.statements) pending.push(statement);
      else pending.push(part);
  }
  return found;
}
const NO_SPEAKERS: ReadonlySet<string> = new Set();
const NO_HOSTS: ReadonlySet<string> = new Set();

/**
 * The functions the host declares among a request's `builtins`, which the compiler gives with the language's own
 * (`CORE_RUNTIME_BUILTINS`) ahead of the host's registration; a prelude function is the language's, in its own shape.
 */
export function hostFunctions(builtins: Iterable<string>): ReadonlySet<string> {
  const language = new Set<string>([
    ...CORE_RUNTIME_BUILTINS,
    ...PLATFORM_STANDARD_LIBRARY_PRELUDE,
  ]);
  return new Set([...builtins].filter((name) => !language.has(name)));
}

/**
 * The asks of the slice, those whose answer the core gives a kind (`interactionCategory`); an `askForm` but where
 * `formRefusal` refuses it (V30 §20).
 */
const SLICE_ASKS: ReadonlySet<InteractionExpression["interactionKind"]> = new Set([
  "text",
  "number",
  "integer",
  "date",
  "time",
  "datetime",
  "password",
  "boolean",
  "choice",
  "booleans",
  "form",
]);

/**
 * The prefills of an ask the slice holds (V30 §19, §20): none, any on `askChoice` or `askBooleans` (judged at its
 * position), a computed one of `PREFILL_RULES` (`computedPrefill`), or a scalar literal the request takes as written.
 * Held: but on `askPassword`, a literal `null` or blank text, V30's warning (#5696); any other literal, and any prefill
 * on `askPassword`, V30's error (TSV039, TSV043).
 */
function askPrefillAdmitted(ask: InteractionExpression): boolean {
  const written = askPrefill(ask);
  // (`askBooleans`' `prefill:` is a list, judged at its position in `OPERAND_POSITIONS`; `askChoice`'s preselects the
  // first button of its value, none where no button has it, so the run takes any, V30 §19, owner 2026-10-08)
  if (written === null || ask.interactionKind === "booleans" || ask.interactionKind === "choice")
    return true;
  if (ask.interactionKind === "password") return false;
  if (computedPrefill(ask) !== null) return true;
  const prefill = unwrapped(written);
  switch (prefill.kind) {
    case "stringLiteral":
      return ask.interactionKind === "text" && visibleLiteralText(prefill);
    case "numberLiteral":
      return (
        ask.interactionKind === "number" ||
        (ask.interactionKind === "integer" &&
          prefill.numericType === "integer" &&
          Number.isSafeInteger(prefill.value))
      );
    case "booleanLiteral":
      return ask.interactionKind === "boolean";
    default:
      return false;
  }
}

/**
 * `importText`'s prefill, held as `askText`'s (`askPrefillAdmitted`, V30 §31): none, a computed one, or literal text
 * with a non-whitespace character.
 */
function importPrefillAdmitted(node: ImportTextExpression): boolean {
  const written = importPrefill(node);
  if (written === null || computedImportPrefill(node) !== null) return true;
  const prefill = unwrapped(written);
  return prefill.kind === "stringLiteral" && visibleLiteralText(prefill);
}

/**
 * An `askBooleans` whose lists, written in place, have lengths it does not take (V30 §20: one non-zero length), refused
 * at the list: `texts:` when it is empty, else `prefill:` when empty or of another length; `null` for any other ask.
 */
function booleansLengthRefusal(ask: InteractionExpression): Visit | null {
  if (ask.interactionKind !== "booleans") return null;
  const list = (name: string) => {
    const value = ask.formArguments.find((argument) => argument.name.name === name)?.value;
    const written = value === undefined ? undefined : unwrapped(value);
    return written?.kind === "listLiteral" ? written : null;
  };
  const texts = list("texts");
  const prefill = list("prefill");
  if (texts !== null && texts.elements.length === 0)
    return refuse(texts.span, "this list, of a length askBooleans does not take");
  if (
    prefill !== null &&
    (prefill.elements.length === 0 ||
      (texts !== null && prefill.elements.length !== texts.elements.length))
  )
    return refuse(prefill.span, "this list, of a length askBooleans does not take");
  return null;
}

/**
 * The functions each file's calls may name: the file's own, declared among its statements, and every file's
 * `global function` (V30 §11), by name; a file's own function before a global one of the same name.
 */
export function authorFunctions(
  programs: readonly Program[],
): (file: number) => ReadonlyMap<string, FunctionDeclaration> {
  const global = new Map<string, FunctionDeclaration>();
  for (const program of programs)
    for (const statement of program.statements)
      if (statement.kind === "functionDeclaration" && statement.global)
        global.set(statement.name.name, statement);
  const files = programs.map((program) => {
    const visible = new Map(global);
    for (const statement of program.statements)
      if (statement.kind === "functionDeclaration") visible.set(statement.name.name, statement);
    return visible;
  });
  return (file) => files[file] ?? global;
}

/**
 * An `askForm` refused at the ask: where V30 §20 makes it a compile error (#2720), no `fields:`, an object of no field
 * written in place, a descriptor written in place with a property V30 does not give or a `type:` text naming no field
 * kind. `null` for any other ask.
 */
function formRefusal(ask: InteractionExpression): Visit | null {
  if (ask.interactionKind !== "form") return null;
  const fields = ask.formArguments.find((argument) => argument.name.name === "fields")?.value;
  if (fields === undefined) return refuse(ask.span, "this ask");
  const object = unwrapped(fields);
  if (object.kind !== "objectLiteral") return null;
  const wrong =
    object.properties.length === 0 ||
    object.properties.some((field) => !descriptorShown(unwrapped(field.value)));
  return wrong ? refuse(ask.span, "this ask") : null;
}

/** Whether a field, unwrapped, is no descriptor written in place, or one whose properties and written type V30 gives. */
function descriptorShown(field: Expression): boolean {
  if (field.kind !== "objectLiteral") return true;
  const type = field.properties.find((property) => property.name.name === "type")?.value;
  const text = type === undefined ? undefined : staticText(type);
  return (
    field.properties.every((property) => FORM_FIELD_PROPERTIES.includes(property.name.name)) &&
    (text === undefined || isFormFieldKind(text))
  );
}
