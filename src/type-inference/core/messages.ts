import { duplicateEntryMessage } from "../../object-properties.js";
import type {
  Block,
  CallExpression,
  Expression,
  FunctionDeclaration,
  FunctionParameter,
  GlobalStatement,
  LetStatement,
  Program,
  ReturnStatement,
  Statement,
  TypeAnnotation,
} from "../../ast.js";
import { parse } from "../../parser.js";
import { someNode } from "../../project-globals.js";
import type { SourceSpan } from "../../source.js";
import { storageKeyReads } from "../../storage-key-reads.js";
import type { SourceSite } from "../graph.js";
import { CONVERSIONS } from "../../conversions.js";
import { assignedTypeCode, HANDLE_MEMBERS } from "../../handle-members.js";
import { localCalendarOffsetMessage } from "../../duration.js";
import { repeatCountFix, repeatCountMessage } from "../../loop-rules.js";
import { negativeListIndexMessage } from "../../operand-rules.js";
import { rangeCode } from "../../range-checks.js";
import { cannotConvert, describeShownValue } from "../../runtime/values/value-types.js";
import type { WorkLedger } from "./budget.js";
import type { ItemTag } from "./items.js";
import {
  type CheckedDiagnostic,
  type CoreDiagnostic,
  type CoreCode,
  type DiagnosticRule,
  ofWrittenRange,
  ofPossibleNull,
  type StaticRule,
  type StoreRoot,
  type StoreStep,
} from "./result.js";
import {
  type Charge,
  type Given,
  argumentsOf,
  type Arguments,
  givenBy,
  givenByCall,
  checkBeforeCoversUse,
  holds,
  changedBy,
  inTarget,
  keptBeforeSame,
  startOf,
  type Landing,
  landingOf,
  ownerOf,
  type LineStatements,
  type MessageSource,
  UNGUARDED,
} from "./messages/site.js";
import { type ProgramAsks, programAsks } from "./messages/asks.js";
import { type NameUses, nameUses, takesType } from "./messages/name-uses.js";
import { COUNT_RULES, ELEMENT_RULES, isLiteral, setsProperty } from "./messages/words.js";
import { type Diagnosed } from "./messages/code-forms.js";
import { numberBesideDuration } from "./messages/duration-numbers.js";
import { errorSentence, threeDotsAt, writtenTypeMessage } from "./messages/errors.js";
import {
  loopFix,
  nullDefaultFix,
  STOPS,
  warnedNullMessage,
  warningFix,
  warningSentence,
  type WarnedUse,
} from "./messages/warnings.js";
import {
  contextSentence,
  originSentence,
  outsideProperty,
  requiredSentence,
} from "./messages/causes.js";
import { storageMessage } from "./messages/storage.js";
import { storeSubject } from "./messages/stores.js";
import { literalCellMessage } from "./messages/literal-cells.js";
import { startValueMessage, type StartValueOwner } from "../../start-value-rules.js";
import { unusedFallbackMessage } from "./check-result/otherwise.js";
export type { Landing, MessageSource } from "./messages/site.js";
export { described, pathPhrase } from "./messages/words.js";

/*
 * The sentences of the coarse core's diagnostics: each diagnostic's code is its rule's (one code, both severities where
 * the rule warns), and its message is a first sentence per consumer and obligation, in the source's own text, and the
 * fix the current checker gives (#1195). A warning says what may go wrong, that the Tease then stops at its line, the
 * fix, and a last sentence per context word that says in the author's terms why the value may be of another type; the
 * word itself is never shown. Single quotes for code, no
 * semicolons, no implementation terms, and "type", never "kind" (`docs/DIAGNOSTICS.md`, "Messages").
 */

/**
 * The message source of a project's files and their diagnostics, each fact of a file worked out once, on first need.
 * `names`: the analysis's names for a kept value (`Answers.keptName`), else surveyed here; `charge`: where the walks to a
 * landing and an owner count their work, else nowhere; `paths`: the files' paths, without which a line of another file is
 * named by its number alone.
 */
export function messageSource(
  sources: readonly string[],
  diagnostics: readonly CheckedDiagnostic[],
  names?: { keptName(base: string): string },
  charge?: Charge,
  paths: readonly string[] = [],
  givesField: (speakers: readonly string[], property: string) => boolean = () => false,
): MessageSource {
  const starts = new Map<number, number[]>();
  const programs = new Map<number, Program>();
  const programOf = (file: number): Program => {
    let found = programs.get(file);
    if (found === undefined) {
      found = parse(sources[file] ?? "").program;
      programs.set(file, found);
    }
    return found;
  };
  const statements = new Map<number, Map<number, LineStatements>>();
  const statementsOf = (file: number): Map<number, LineStatements> => {
    let found = statements.get(file);
    if (found === undefined) {
      found = lineStatements(programOf(file));
      statements.set(file, found);
    }
    return found;
  };
  const sites = new Map<number, Index>();
  const sitesOf = (file: number): Index => {
    let found = sites.get(file);
    if (found === undefined) {
      found = siteIndex(diagnostics, file);
      sites.set(file, found);
    }
    return found;
  };
  const linesOf = (file: number): number[] => {
    let found = starts.get(file);
    if (found === undefined) {
      found = [0];
      const text = sources[file] ?? "";
      for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1))
        found.push(at + 1);
      starts.set(file, found);
    }
    return found;
  };
  // the index of the last line start at or before the site, by binary search
  const lineIndex = (site: SourceSite): number => {
    const lines = linesOf(site.file);
    let low = 0;
    let high = lines.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (lines[middle]! <= site.start) low = middle;
      else high = middle;
    }
    return low;
  };
  const line = (site: SourceSite): number => lineIndex(site) + 1;
  const lineFrom = (site: SourceSite, from: number): string => {
    const path = site.file === from ? undefined : paths[site.file];
    return `line ${line(site)}${path === undefined ? "" : ` of ${path}`}`;
  };
  const statement = (use: SourceSite, read: SourceSite): SourceSite | null => {
    const found = statementsOf(use.file).get(line(use) - 1);
    if (found === undefined) return null;
    const held = innermost(found, use);
    return held === undefined || UNGUARDED.has(held.kind) || !checkBeforeCoversUse(held, use, read)
      ? null
      : { file: use.file, start: held.span.start.offset, end: held.span.end.offset };
  };
  // every statement of a file, on any number of lines, gathered once and uncharged, as the lines' are
  const nested = new Map<number, LineStatements>();
  const statementAround = (site: SourceSite): Statement | undefined => {
    let found = nested.get(site.file);
    if (found === undefined) nested.set(site.file, (found = allStatements(programOf(site.file))));
    return innermost(found, site);
  };
  const keptBefore = (use: SourceSite, read: SourceSite): boolean => {
    const held = statementAround(use);
    return held !== undefined && keptBeforeSame(held, use, read);
  };
  const startValue = (site: SourceSite): StartValueOwner | null => {
    const held = statementAround(site);
    return held === undefined ? null : startOf(held, site);
  };
  // the values a statement changes in place and the receivers on their paths, each file's by site, gathered once as
  // shared setup, as the statements are (#2752)
  const changed = new Map<number, Set<string>>();
  const changedOf = (file: number): Set<string> => {
    let found = changed.get(file);
    if (found === undefined) {
      const sites = new Set<string>();
      someNode(programOf(file), (node) => {
        // EVIDENCE: invariant: a parser-owned node of these kinds is the statement or expression its kind names.
        const value =
          node.kind === "assignmentStatement" || node.kind === "callExpression"
            ? changedBy(node as Statement | Expression)
            : null;
        for (let at = value; at !== null;) {
          sites.add(`${at.span.start.offset}:${at.span.end.offset}`);
          at =
            at.kind === "propertyAccessExpression" || at.kind === "indexExpression"
              ? at.object
              : at.kind === "parenthesizedExpression"
                ? at.expression
                : null;
        }
        return false;
      });
      changed.set(file, (found = sites));
    }
    return found;
  };
  // the values statements give their variables, each file's in start order, gathered once
  const givens = new Map<number, Given[]>();
  const givensOf = (file: number): Given[] => {
    let found = givens.get(file);
    if (found === undefined) givens.set(file, (found = givenValues(programOf(file))));
    return found;
  };
  // (each walk's units, counted once it ends: one charge per landing or owner asked)
  const metered = <T>(walk: (count: Charge) => T): T => {
    let units = 0;
    const value = walk((more) => {
      units += more;
    });
    if (units > 0) charge?.(units);
    return value;
  };
  // the values calls give functions' parameters and storing methods' receivers (#1763): setup work made once per file and
  // uncharged, as the statements' values above, where each landing's search is charged
  // (a call names its own file's function, else the project's `global function`; one declared twice names none, #1817)
  let functions: Functions | undefined;
  const calls = new Map<number, Arguments>();
  const callsOf = (file: number): Arguments => {
    if (functions === undefined) functions = declaredFunctions(sources, programOf);
    let found = calls.get(file);
    if (found === undefined)
      calls.set(file, (found = callArguments(programOf(file), functions, file)));
    return found;
  };
  const landing = (site: SourceSite): Landing | null =>
    metered((count) => landingOf(givensOf(site.file), site, count, callsOf(site.file)));
  // the values functions return and parameters' defaults give, each file's in start order, gathered once (#1749)
  const callables = new Map<number, Given[]>();
  const callableLanding = (site: SourceSite): Landing | null => {
    let found = callables.get(site.file);
    if (found === undefined)
      callables.set(site.file, (found = callableValues(programOf(site.file))));
    const given = found;
    return metered((count) => landingOf(given, site, count));
  };
  // (the kept variable's name: the analysis's, chosen once and charged as its question, else surveyed here once, uncharged)
  const surveyed = new Map<string, string>();
  const surveyedName = (base: string): string => {
    let name = surveyed.get(base);
    if (name === undefined) {
      name = keptVariableName(
        sources.map((_, file) => programOf(file)),
        [],
        base,
        null,
      );
      surveyed.set(base, name);
    }
    return name;
  };
  // the written type of each declaration (a `let`'s, a `global`'s, a parameter's) by its site, each file's gathered once
  const annotations = new Map<number, Map<string, TypeAnnotation | null>>();
  const declared = (site: SourceSite): TypeAnnotation | null => {
    let found = annotations.get(site.file);
    if (found === undefined) {
      const bySite = new Map<string, TypeAnnotation | null>();
      someNode(programOf(site.file), (node) => {
        if (
          node.kind === "letStatement" ||
          node.kind === "globalStatement" ||
          node.kind === "functionParameter"
        ) {
          // EVIDENCE: invariant: a parser-owned node of these kinds is the declaration its kind names.
          const { span, typeAnnotation } = node as
            LetStatement | GlobalStatement | FunctionParameter;
          bySite.set(`${span.start.offset}:${span.end.offset}`, typeAnnotation);
        }
        return false;
      });
      annotations.set(site.file, (found = bySite));
    }
    return found.get(`${site.start}:${site.end}`) ?? null;
  };
  const owner = (site: SourceSite, steps: readonly StoreStep[]): SourceSite =>
    metered((count) => ownerOf(givensOf(site.file), site, steps, count));
  const askedIn = new Map<number, ProgramAsks>();
  const asksOf = (file: number): ProgramAsks => {
    let found = askedIn.get(file);
    if (found === undefined) askedIn.set(file, (found = programAsks(programOf(file))));
    return found;
  };
  const uses = new Map<number, NameUses>();
  const usesOf = (file: number): NameUses => {
    let found = uses.get(file);
    if (found === undefined) uses.set(file, (found = nameUses(programOf(file))));
    return found;
  };
  // the properties storage keys read, each file's by site, gathered once
  const keyReads = new Map<number, Set<string>>();
  const isKeyRead = (site: SourceSite): boolean => {
    let found = keyReads.get(site.file);
    if (found === undefined) {
      const sites = new Set<string>();
      someNode(programOf(site.file), (node) => {
        // EVIDENCE: invariant: `storageKeyReads` reads only the kind of a node that is no save, delete or load.
        for (const { span } of storageKeyReads(node as Statement | Expression))
          sites.add(`${span.start.offset}:${span.end.offset}`);
        return false;
      });
      keyReads.set(site.file, (found = sites));
    }
    return found.has(`${site.start}:${site.end}`);
  };
  // the declarations of the variables that an error says a store does not fit, gathered once
  let refused: ReadonlySet<string> | undefined;
  const refusesStore = ({ site }: StoreRoot): boolean => {
    refused ??= refusedDeclarations(diagnostics);
    return site !== null && refused.has(declarationKey(site));
  };
  return {
    freeName: (base) => names?.keptName(base) ?? surveyedName(base),
    charge: (units) => {
      if (units > 0) charge?.(units);
    },
    text: (site) => (sources[site.file] ?? "").slice(site.start, site.end),
    landing,
    callableLanding,
    owner,
    ask: (site) => asksOf(site.file).asks.get(`${site.start}:${site.end}`) ?? null,
    inAsk: (site) => asksOf(site.file).places.get(`${site.start}:${site.end}`) ?? null,
    declaredKey: (key) => sources.some((_, file) => usesOf(file).keys.has(key)),
    takesType: (root) =>
      !refusesStore(root) &&
      takesType(
        sources.map((_, file) => usesOf(file)),
        root.name,
      ),
    keptBefore,
    startValue,
    declared,
    unquotedKey: (site, speakers, property) => isKeyRead(site) && !givesField(speakers, property),
    target: (site) =>
      statementsOf(site.file)
        .get(line(site) - 1)
        ?.statements.some((statement) => inTarget(statement, site)) === true,
    changedReceiver: (site) => changedOf(site.file).has(`${site.start}:${site.end}`),
    line,
    lineFrom,
    column: (site) => site.start - linesOf(site.file)[lineIndex(site)]!,
    statement,
    alone: (self, held, rulesOut) => aloneIn(sitesOf(held.file), self, held, rulesOut),
  };
}

const declarationKey = ({ file, start }: SourceSite): string => `${file}:${start}`;

/** The declarations of the variables that an error says a store does not fit. */
function refusedDeclarations(diagnostics: readonly CheckedDiagnostic[]): ReadonlySet<string> {
  const refused = new Set<string>();
  for (const diagnostic of diagnostics) {
    if (diagnostic.class !== "compile-error" || !("rule" in diagnostic)) continue;
    const { rule } = diagnostic;
    const site = rule.rule === "store" ? rule.root?.site : undefined;
    if (site != null) refused.add(declarationKey(site));
  }
  return refused;
}

function lineStatements(program: Program): Map<number, LineStatements> {
  const found = new Map<number, LineStatements>();
  const byLine = found;
  someNode(program, (node) => {
    if (node.kind !== "program" && node.kind !== "block") return false;
    // EVIDENCE: invariant: a parser-owned node whose kind is `program` or `block` holds its statements.
    for (const statement of (node as Program | Block).statements) {
      const { start, end } = statement.span;
      if (start.line !== end.line) continue;
      const line = byLine.get(start.line);
      if (line === undefined) byLine.set(start.line, { statements: [statement], around: [] });
      else line.statements.push(statement);
    }
    return false;
  });
  for (const line of byLine.values()) nest(line);
  return found;
}

/** Every statement of a program's file and blocks, as `lineStatements` gives one line's. */
function allStatements(program: Program): LineStatements {
  const all: LineStatements = { statements: [], around: [] };
  someNode(program, (node) => {
    if (node.kind === "program" || node.kind === "block")
      // EVIDENCE: invariant: a parser-owned node whose kind is `program` or `block` holds its statements.
      for (const statement of (node as Program | Block).statements) all.statements.push(statement);
    return false;
  });
  nest(all);
  return all;
}

/** Puts statements in start order, the outer first, and finds the next one around each. */
function nest({ statements, around }: LineStatements): void {
  statements.sort(
    (a, b) => a.span.start.offset - b.span.start.offset || b.span.end.offset - a.span.end.offset,
  );
  // (statements nest: the next one around each is on the stack of those it starts inside)
  const open: number[] = [];
  statements.forEach((statement, index) => {
    while (open.length > 0 && statements[open.at(-1)!]!.span.end.offset < statement.span.end.offset)
      open.pop();
    around.push(open.at(-1) ?? -1);
    open.push(index);
  });
}

/** The innermost of nested statements around a site: from the last that starts at or before it, out. */
function innermost(
  { statements, around }: LineStatements,
  site: SourceSite,
): Statement | undefined {
  let low = 0;
  let high = statements.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (statements[middle]!.span.start.offset <= site.start) low = middle + 1;
    else high = middle;
  }
  let at = low - 1;
  while (at !== -1 && !holds(statements[at]!.span, site)) at = around[at]!;
  return at === -1 ? undefined : statements[at];
}

// what each diagnostic covers for `alone`: its site. Each file's in start order, with the furthest end among those
// before each.
type Covered = {
  readonly diagnostic: CheckedDiagnostic;
  readonly start: number;
  readonly end: number;
};
// (with the furthest end before each and the one that reaches it, and the furthest of the others, so that a text in
// `self`'s own site, as an operand of it, is judged by the others)
type Index = {
  readonly sorted: Covered[];
  readonly reach: number[];
  readonly reacher: number[];
  readonly next: number[];
};

function siteIndex(diagnostics: readonly CheckedDiagnostic[], file: number): Index {
  const sorted = diagnostics
    .flatMap((diagnostic): Covered[] => {
      const covers = diagnostic.site;
      // (what these warn about compiles the same where a fix quotes it)
      return covers.file !== file || ofWrittenRange(diagnostic) || ofPossibleNull(diagnostic)
        ? []
        : [{ diagnostic, start: covers.start, end: covers.end }];
    })
    .sort((a, b) => a.start - b.start);
  const reach = [-1];
  const reacher = [-1];
  const next = [-1];
  sorted.forEach(({ end }, at) => {
    const furthest = reach.at(-1)!;
    reach.push(Math.max(furthest, end));
    reacher.push(end > furthest ? at : reacher.at(-1)!);
    next.push(end > furthest ? furthest : Math.max(next.at(-1)!, end));
  });
  return { sorted, reach, reacher, next };
}

/**
 * The values functions return, each to its innermost function's result, and parameters' defaults, each to its
 * parameter, in start order (#1749).
 */
function callableValues(program: Program): Given[] {
  const functions: FunctionDeclaration[] = [];
  const returns: ReturnStatement[] = [];
  someNode(program, (node) => {
    if (node.kind === "functionDeclaration") {
      // EVIDENCE: invariant: a parser-owned node whose kind is `functionDeclaration` is one.
      functions.push(node as FunctionDeclaration);
    } else if (node.kind === "returnStatement") {
      // EVIDENCE: invariant: a parser-owned node whose kind is `returnStatement` is one.
      returns.push(node as ReturnStatement);
    }
    return false;
  });
  const list: Given[] = [];
  for (const declared of functions)
    for (const parameter of declared.parameters)
      if (parameter.defaultValue !== null)
        list.push({
          value: parameter.defaultValue,
          root: parameter.name.name,
          steps: [],
          callable: "default",
        });
  // (a return's function: the innermost declaration around it, by a sweep over both in start order)
  const start = (span: SourceSpan): number => span.start.offset;
  functions.sort((a, b) => start(a.span) - start(b.span));
  returns.sort((a, b) => start(a.span) - start(b.span));
  const open: FunctionDeclaration[] = [];
  let next = 0;
  for (const statement of returns) {
    while (next < functions.length && start(functions[next]!.span) <= start(statement.span))
      open.push(functions[next++]!);
    while (open.length > 0 && open.at(-1)!.span.end.offset < statement.span.end.offset) open.pop();
    const declared = open.at(-1);
    if (declared !== undefined && statement.value !== null)
      list.push({
        value: statement.value,
        root: declared.name.name,
        steps: [],
        callable: "result",
      });
  }
  list.sort((a, b) => start(a.value.span) - start(b.value.span));
  return list;
}

function givenValues(program: Program): Given[] {
  const list: Given[] = [];
  someNode(program, (node) => {
    if (node.kind !== "program" && node.kind !== "block") return false;
    // EVIDENCE: invariant: a parser-owned node whose kind is `program` or `block` holds its statements.
    for (const statement of (node as Program | Block).statements)
      // (a global with `default:` gives its value through the assignment it holds)
      for (const each of statement.kind === "globalStatement" && statement.assignment !== null
        ? [statement, statement.assignment]
        : [statement]) {
        const given = givenBy(each);
        if (given !== null) list.push(given);
      }
    return false;
  });
  list.sort((a, b) => a.value.span.start.offset - b.value.span.start.offset);
  return list;
}

type Functions = {
  byFile: Map<string, FunctionDeclaration | null>[];
  global: Map<string, FunctionDeclaration | null>;
};

function declaredFunctions(
  sources: readonly string[],
  programOf: (file: number) => Program,
): Functions {
  const byFile: Map<string, FunctionDeclaration | null>[] = [];
  const declared = { byFile, global: new Map<string, FunctionDeclaration | null>() };
  const add = (
    map: Map<string, FunctionDeclaration | null>,
    declaration: FunctionDeclaration,
  ): void => {
    const name = declaration.name.name;
    map.set(name, map.has(name) ? null : declaration);
  };
  for (let at = 0; at < sources.length; at += 1) {
    const own = new Map<string, FunctionDeclaration | null>();
    declared.byFile.push(own);
    someNode(programOf(at), (node) => {
      if (node.kind === "functionDeclaration") {
        // EVIDENCE: invariant: a parser-owned node whose kind is `functionDeclaration` is one.
        const declaration = node as FunctionDeclaration;
        add(own, declaration);
        if (declaration.global) add(declared.global, declaration);
      }
      return false;
    });
  }
  return declared;
}

function callArguments(program: Program, functions: Functions, file: number): Arguments {
  const { byFile, global } = functions;
  const resolve = (name: string): FunctionDeclaration | null =>
    byFile[file]!.has(name) ? byFile[file]!.get(name)! : (global.get(name) ?? null);
  const list: Given[] = [];
  someNode(program, (node) => {
    if (node.kind === "callExpression")
      // EVIDENCE: invariant: a parser-owned node whose kind is `callExpression` is one.
      givenByCall(node as CallExpression, resolve, list);
    return false;
  });
  return argumentsOf(list);
}

function aloneIn(
  index: Index,
  self: CheckedDiagnostic,
  held: SourceSite,
  rulesOut: ((kind: ItemTag) => boolean) | null,
): boolean {
  const { sorted, reach, reacher, next } = index;
  // (one that starts before the text and reaches into it, then those that start in it, until another)
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]!.start < held.start) low = middle + 1;
    else high = middle;
  }
  if ((sorted[reacher[low]!]?.diagnostic === self ? next[low]! : reach[low]!) > held.start)
    return false;
  for (let at = low; at < sorted.length && sorted[at]!.start < held.end; at += 1) {
    const other = sorted[at]!.diagnostic;
    const ruledOut =
      other === self ||
      (rulesOut !== null &&
        other.site.start === self.site.start &&
        other.site.end === self.site.end &&
        other.kind !== "written-type" &&
        other.kind !== "static" &&
        other.kinds.length > 0 &&
        other.kinds.every(rulesOut));
    if (!ruledOut) return false;
  }
  return true;
}

/** The code of a rule: its one code in the registry, a warning's too; a proved error's is `errorCodeOf`. */
export function codeOf(rule: DiagnosticRule): CoreCode {
  switch (rule.rule) {
    case "store":
      return rule.handleStore === undefined
        ? "TSV041"
        : assignedTypeCode(rule.handleStore.kind, rule.handleStore.name);
    case "fallback":
      return "TSV041";
    case "count":
      return COUNT_RULES[rule.use].code;
    case "shown":
      return "TSV042";
    case "speakerField":
      // (today's codes: a list, a known value text cannot show; a value that may be one, as a value of another kind)
      return rule.takes !== "text"
        ? "TSV043"
        : rule.list
          ? "TSV040"
          : rule.known
            ? "TSV042"
            : "TSV043";
    case "iterable":
      return "TSV012";
    case "mixed":
    case "mixed-choice":
      return "TSV044";
    case "choice":
      return "TSV029";
    case "elements":
      return ELEMENT_RULES[rule.callee].code;
    case "operator":
      return rule.proved?.assignment === true ? "TSV041" : "TSV043";
    case "member":
      return rule.arguments !== undefined
        ? "TSV020"
        : rule.handle === undefined
          ? "TSV043"
          : HANDLE_MEMBERS[rule.handle].code;
    case "boolean":
    case "key":
    case "argument":
    case "json":
    case "absent":
    case "selection":
      return "TSV043";
    case "run-checked":
      return rule.warned === "range" ? "TSV010" : "TSV043";
  }
}

/** The code of a rule's proved error: `codeOf`'s, but a number beside a duration has a code of its own, for errors only. */
export function errorCodeOf(rule: DiagnosticRule): CoreCode {
  return rule.rule === "operator" && numberBesideDuration(rule) ? "TSV035" : codeOf(rule);
}

/**
 * The code of a static diagnostic (`StaticRule`), one that owes the runtime nothing: the code its sentence has, the
 * runtime's where the runtime checks the same rule.
 */
export function staticCode(rule: StaticRule): CoreCode {
  switch (rule.rule) {
    case "operand":
      return rule.code;
    case "dict-key":
      return "TSV007";
    case "changed-copy":
      return "TSV067";
    case "constant-write":
    case "checked-constant-write":
      return "TSV004";
    case "literal-cell":
      return "TSV041";
    case "repeat-count":
      return "TSV011";
    case "negative-index":
      return "TSV045";
    case "length":
      return rule.code;
    case "media":
      return "TSV036";
    case "from-path":
    case "from-list":
    case "from-transfer":
      return "TST006";
    case "empty-pick":
      return "TST002";
    case "replaceable-button":
      return "TSV029";
    case "conversion":
    case "text-argument":
    case "element-read":
      return "TSV043";
    case "empty-range":
    case "answer-comparison":
      return "TSV046";
    case "unused-fallback":
      return "TSV062";
    case "empty-prefill":
      return "TSV039";
    case "calendar-offset":
      return "TSV043";
    case "storage-declared":
    case "storage-null-default":
    case "storage-agreement":
    case "storage-save":
      return "TSV041";
    case "storage-session-default":
    case "storage-session-save":
      return "TSV043";
    case "start-value":
      return "TSV055";
  }
}

/** The text of a static diagnostic: its rule's sentence, the runtime check's where the runtime checks the same rule. */
function staticMessage(rule: StaticRule, site: SourceSite, source: MessageSource): string {
  switch (rule.rule) {
    case "dict-key":
      return duplicateEntryMessage("dict", rule.key);
    case "changed-copy":
      return rule.message;
    case "literal-cell":
      return literalCellMessage(rule, site, source);
    case "repeat-count":
      return repeatCountMessage("this", describeShownValue(rule.value), repeatCountFix(rule.value));
    case "negative-index":
      return negativeListIndexMessage(rule.value, null, rule.list);
    case "conversion": {
      const conversion = CONVERSIONS[rule.conversion];
      if (conversion.takes !== "value") throw new Error(`${rule.conversion} converts no value.`);
      return cannotConvert(rule.conversion, conversion, rule.text);
    }
    case "calendar-offset":
      return localCalendarOffsetMessage(rule.target, rule.duration);
    case "from-path":
      return `from: '${rule.pattern}' is not a package file path or glob: ${rule.problem}.`;
    case "from-list":
    case "from-transfer":
      return rule.reason === "no file"
        ? `from: '${rule.pattern}' matches no file of the project.`
        : `Every file matching '${rule.pattern}' holds declarations only and runs nothing, so there is nothing to pick.`;
    case "empty-pick":
      return `No photo in the package matches '${source.text(site)}' yet. Until you add one, showImage shows no image here and the script goes on.`;
    case "replaceable-button":
      return `${rule.message} Unless a later entry has the same key and replaces this one, ${STOPS}`;
    case "text-argument":
    case "element-read":
    case "length":
    case "media":
    case "operand":
    case "constant-write":
    case "checked-constant-write":
    case "answer-comparison":
      return rule.message;
    case "empty-range": {
      // (the current checker's sentence, V30 §6)
      const { start, end, inclusive, use } = rule;
      const threeDots = threeDotsAt(end, { ...site, start: site.end - end.length }, source);
      if (threeDots !== null) return `This range contains no numbers. ${threeDots}`;
      // (the single number by the bounds' values, as written, so `007..7` gets advice that holds: `007..=7`)
      const reason =
        Number(start) === Number(end)
          ? `'${rangeCode(start, end, false)}' excludes its end. Write '${rangeCode(start, end, true)}' for the single number ${Number(start)}.`
          : `a range never counts down. Write '${rangeCode(end, start, inclusive)}' to count up.`;
      const effect =
        use === null
          ? ""
          : {
              loop: ", so the loop never runs",
              list: ", so toList() returns []",
              draw: ", so randomInteger(...) stops the script when it draws",
            }[use];
      return `This range contains no numbers${effect}: ${reason}`;
    }
    case "unused-fallback":
      return unusedFallbackMessage(rule);
    case "empty-prefill":
      if (rule.submits)
        return `The ${rule.option} of ${rule.name} is ${rule.empty}, but onTimeout: "submit" needs a value in every field, so the Tease stops with an error at this line. Give the field a start value.`;
      return `The ${rule.option} of ${rule.name} is ${rule.empty}, so ${
        rule.name === "askChoice" ? "no button is preselected" : "the field starts empty"
      }, as without '${rule.option}:'. Remove '${rule.option}:', or fill it in.`;
    case "storage-declared":
    case "storage-null-default":
    case "storage-agreement":
    case "storage-session-default":
    case "storage-save":
    case "storage-session-save":
      return storageMessage(rule, source);
    case "start-value":
      return startValueMessage(rule.owner, rule.use);
  }
}

/** A diagnostic's message: its first sentence, and a warning's consequence, fix and cause after it. */
export function coreMessage(diagnostic: CheckedDiagnostic, source: MessageSource): string {
  const alone = aloneOf(diagnostic, source);
  if (diagnostic.kind === "written-type")
    return writtenTypeMessage(diagnostic, source, {
      present: "unproved",
      severity: "error",
      alone,
    });
  if (diagnostic.kind === "static") return staticMessage(diagnostic.rule, diagnostic.site, source);
  const text = source.text(diagnostic.site);
  const { rule, kinds } = diagnostic;
  if (rule.rule === "run-checked" && rule.warned !== undefined)
    return warnedNullMessage(text, rule.warned);
  const diagnosed = diagnosedOf(diagnostic, text, alone);
  // (the route rule's error: its first sentence, and the fix of the warning it stands in for)
  if (diagnostic.class === "compile-error" && diagnostic.requiredCheck !== undefined) {
    const { fits, provenance } = diagnostic.requiredCheck;
    const fix = warningFix(
      {
        rule,
        text,
        kinds,
        fits,
        besides: [],
        detail: provenance.detail,
        context: provenance.context,
        site: diagnostic.site,
        expects: diagnostic.expects,
      },
      source,
      // (its fix is the warning's, whose own reads its program performs where they stand, #1296)
      { ...diagnosed, severity: "warning" },
    );
    const nullDefault = nullDefaultFix(rule, kinds, text, diagnostic.site, source, diagnosed);
    if (nullDefault !== null && rule.rule === "store")
      return (
        `${storeSubject(rule, source, diagnostic.site)}, but 'default: null' gives null when nothing is saved under ` +
        `the key. ${nullDefault}`
      ).trimEnd();
    return [requiredSentence(kinds, diagnostic.requiredCheck, source), fix]
      .filter((sentence) => sentence !== "")
      .join(" ");
  }
  if (diagnostic.class === "compile-error")
    return errorSentence(rule, text, kinds, source, diagnostic.site, diagnostic.expects, diagnosed);
  const { context, detail } = diagnostic.provenance;
  // a member's context is its receiver's: `value` in `value[0]` comes from outside the script; a selection's, its
  // collection's
  const name =
    rule.rule === "member" || rule.rule === "elements"
      ? rule.receiver
      : rule.rule === "selection"
        ? rule.collection
        : rule.rule === "choice" && rule.member !== undefined && rule.within !== true
          ? `${text}.${rule.member}`
          : text;
  const sentences = [
    warningSentence(rule, text, kinds, source, diagnostic.site, context, detail),
    runtimeWarningFix(diagnostic, text, source, diagnosed) ||
      loopFix(warnedUse(diagnostic, text), source, diagnosed),
  ];
  // a warning whose value has no word of its own (an exact value the rule still checks) has no cause; `later`'s first
  // sentence names the deciding line; and a member's missing property is its first sentence, which another rule's
  // warning at that read repeats
  const missing = context === "missing" && (rule.rule === "member" || detail.direct);
  // (a literal subject has no origin of its own: its warning is its receiver's, `0` in `value.get(0, ...)`)
  const literal = rule.rule !== "member" && isLiteral(text);
  // (a speaker alone: a property store's first sentence says what happens, and a method call's fix that a speaker has
  // none, which no cause changes)
  const holder = detail.receiver?.kinds ?? kinds;
  const speaker =
    rule.rule === "member" &&
    (setsProperty(rule) || rule.member.endsWith("()")) &&
    holder.length > 0 &&
    holder.every((kind) => kind === "speaker");
  // (the elements a call reads have their own origins, which the receiver's name does not carry)
  if (
    !(context === "unknown" && !detail.outside) &&
    context !== "later" &&
    !missing &&
    !speaker &&
    !literal &&
    rule.rule !== "elements"
  )
    // a word that came with a value from another line speaks of that value's origin, never of this line's names
    sentences.push(
      context === "unknown" &&
        rule.rule === "member" &&
        rule.use === "read" &&
        !rule.tested &&
        rule.member.startsWith(".") &&
        source.alone(diagnostic, diagnostic.site, null)
        ? outsideProperty(rule.receiver, rule.member.slice(1), text)
        : detail.direct
          ? contextSentence(context, name, detail, rule.rule === "selection" ? ["empty"] : kinds)
          : // (a member's `missing` is the member's own value, from a property read elsewhere)
            originSentence(context, context === "missing" ? text : name),
    );
  return sentences.filter((sentence) => sentence !== "").join(" ");
}

/**
 * Whether a diagnostic is a warning whose message tells its author how to let the compiler check the value now (its
 * fix, `warningFix`): where it stands in for `TSV078`, the author can act (ruling 76394 on #5691).
 */
export function warningGivesFix(diagnostic: CheckedDiagnostic, source: MessageSource): boolean {
  if (diagnostic.class !== "warning-runtime-check") return false;
  const text = source.text(diagnostic.site);
  const diagnosed = diagnosedOf(diagnostic, text, aloneOf(diagnostic, source));
  return runtimeWarningFix(diagnostic, text, source, diagnosed) !== "";
}

/**
 * Whether the values a diagnostic names and its store's declaration reads are there when the script runs, unproved where
 * it does not say; whether its program runs at all; and whether an author's text a form holds lies clear of the other
 * diagnostics.
 */
function aloneOf(diagnostic: CheckedDiagnostic, source: MessageSource): Diagnosed["alone"] {
  return (held, rulesOut) => source.alone(diagnostic, held, rulesOut);
}

/** What a fix of an operation's or a member's diagnostic reads of it (`Diagnosed`). */
function diagnosedOf(
  diagnostic: Exclude<CoreDiagnostic, { readonly kind: "written-type" }>,
  text: string,
  alone: Diagnosed["alone"],
): Diagnosed {
  return {
    present: diagnostic.present ?? "unproved",
    severity: diagnostic.class === "compile-error" ? "error" : "warning",
    alone,
    // (a warning whose facts were not asked, as after a stop, proves no plain kept `let` where its text holds an
    // askChoice, whose answer reaches it only through its own operands: #1352)
    ...(diagnostic.class !== "warning-runtime-check" &&
    !(diagnostic.class === "compile-error" && diagnostic.requiredCheck !== undefined)
      ? {}
      : diagnostic.keeps !== undefined
        ? { keeps: diagnostic.keeps }
        : diagnostic.present === undefined && text.includes("askChoice")
          ? { keeps: "unproved" as const }
          : {}),
  };
}

/** A runtime-check warning's fix (`warningFix`), empty where it has none. */
function runtimeWarningFix(
  diagnostic: Extract<CoreDiagnostic, { readonly class: "warning-runtime-check" }>,
  text: string,
  source: MessageSource,
  diagnosed: Diagnosed,
): string {
  return warningFix(warnedUse(diagnostic, text), source, diagnosed);
}

/** What a runtime-check warning's fix is for (`WarnedUse`). */
function warnedUse(
  diagnostic: Extract<CoreDiagnostic, { readonly class: "warning-runtime-check" }>,
  text: string,
): WarnedUse {
  const { context, detail } = diagnostic.provenance;
  return {
    rule: diagnostic.rule,
    text,
    kinds: diagnostic.kinds,
    fits: diagnostic.fits,
    besides: diagnostic.besides,
    detail,
    context,
    site: diagnostic.site,
    expects: diagnostic.expects,
  };
}

/** The property names of objects, speakers, reads and arguments: no variable a fix declares can clash with them. */
const PROPERTY_NAMES: Readonly<Record<string, string>> = {
  objectProperty: "name",
  speakerProperty: "name",
  propertyAccessExpression: "property",
  namedArgument: "name",
  formArgument: "name",
};

/**
 * A name a fix may declare anywhere in a project (#1274): `base`, else `base2`, `base3`, …, the first no identifier of
 * the programs spells (a property's name aside) and `reserved` (the host globals and built-ins) does not hold. One
 * walk of every node, by an explicit worklist (no native call depth), and one selection. Each reserved name,
 * each syntax node (a file's root among them) and each name tried is charged one `indexSteps` unit to `work` where it
 * is given (#1715: the survey grows with the program and its host names). A node's spans and
 * field lists, a bounded constant per node, take no charge of their own.
 */
export function keptVariableName(
  programs: readonly Program[],
  reserved: Iterable<string>,
  base: string,
  work: WorkLedger | null,
): string {
  const taken = new Set<string>();
  for (const name of reserved) {
    work?.charge("indexSteps");
    taken.add(name);
  }
  for (const program of programs) {
    work?.charge("indexSteps");
    const pending: Readonly<Record<string, unknown>>[] = [{ statements: program.statements }];
    while (pending.length > 0) {
      const node = pending.pop()!;
      const kind = node["kind"];
      for (const [key, value] of Object.entries(node)) {
        if (value === null || typeof value !== "object") continue;
        // EVIDENCE: invariant: the parser builds its nodes, their lists and their spans of plain objects and arrays.
        const items: readonly unknown[] = Array.isArray(value) ? value : [value];
        for (const item of items) {
          if (item === null || typeof item !== "object") continue;
          // EVIDENCE: invariant: an object the parser built is a plain record of its fields.
          const fields = item as Readonly<Record<string, unknown>>;
          if (typeof fields["kind"] === "string") work?.charge("indexSteps");
          if (fields["kind"] !== "identifier") pending.push(fields);
          else if (
            typeof fields["name"] === "string" &&
            !(typeof kind === "string" && PROPERTY_NAMES[kind] === key)
          )
            taken.add(fields["name"]);
        }
      }
    }
  }
  work?.charge("indexSteps");
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}${suffix}`)) {
    work?.charge("indexSteps");
    suffix += 1;
  }
  return `${base}${suffix}`;
}
