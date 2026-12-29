import assert from "node:assert/strict";

import { CONTEXT_WORDS, type ContextWord } from "../../src/type-inference/core/items.js";
import type {
  CoreOutcome,
  CoreRecord,
  DiagnosticClass,
  ObligationKind,
  RecordDiagnostic,
} from "../../src/type-inference/core/result.js";

/** A site as records are compared: the file's path and the half-open span `[offset, end)` (S6's exact records). */
export interface CompactSite {
  readonly file: string;
  readonly offset: number;
  readonly end: number;
}

/** N10's payload of N3's error: its rule, the writer D′'s span, and the tests the read lacks, in their order. */
export interface CompactRequiredCheck {
  readonly rule: string;
  /** `null` where the route starts at a block's body with no store of its own (`block` then names the block). */
  readonly writer: CompactSite | null;
  readonly block?: CompactSite;
  readonly missingTests: readonly string[];
}

export interface CompactDiagnostic {
  readonly kind: RecordDiagnostic["kind"];
  readonly class: DiagnosticClass;
  readonly site: CompactSite;
  /** `null`: not asserted. */
  readonly context: ContextWord | null;
  /** The copy that brought a copied property's rejected kind, where the diagnostic has one. */
  readonly related?: CompactSite;
  /** N10's payload, where the diagnostic has one (the fixture's `requiredCheck`, `null` where it has none). */
  readonly requiredCheck?: CompactRequiredCheck;
}

export interface CompactCheck {
  readonly kind: ObligationKind;
  readonly target: string;
  readonly against: readonly string[];
  readonly boundary: boolean;
  readonly site: CompactSite;
}

/**
 * A record as the expectation set is compared with an analysis (with the check sites of the port
 * plan): the outcome, each diagnostic's kind, class, site, context and N10 payload, and each runtime check's kind,
 * target, required kinds, whether it is a boundary check, and site. This is the form of the fixture the core's cells
 * test reads, with N10's payload where the core's record carries one (the route rule's error, AD-1).
 */
export interface CompactRecord {
  readonly outcome: CoreOutcome;
  readonly diagnostics: readonly CompactDiagnostic[];
  readonly checks: readonly CompactCheck[];
}

export function compactRecord(record: CoreRecord): CompactRecord {
  const compactSite = ({ file, offset, end }: CompactSite): CompactSite => ({ file, offset, end });
  return {
    outcome: record.outcome,
    diagnostics: record.diagnostics.map((diagnostic) => ({
      kind: diagnostic.kind,
      class: diagnostic.class,
      site: compactSite(diagnostic.site),
      context: diagnostic.provenance?.context ?? null,
      ...(diagnostic.related === undefined ? {} : { related: compactSite(diagnostic.related) }),
      ...(diagnostic.requiredCheck === undefined
        ? {}
        : {
            requiredCheck: {
              rule: diagnostic.requiredCheck.rule,
              writer:
                diagnostic.requiredCheck.writer === null
                  ? null
                  : compactSite(diagnostic.requiredCheck.writer),
              ...(diagnostic.requiredCheck.block === undefined
                ? {}
                : { block: compactSite(diagnostic.requiredCheck.block) }),
              missingTests: [...diagnostic.requiredCheck.missingTests],
            },
          }),
    })),
    checks: record.runtimeChecks.map((check) => ({
      kind: check.kind,
      target: check.target,
      against: [...check.against],
      boundary: check.boundary === true,
      site: compactSite(check.site),
    })),
  };
}

// Every member of each union, so that the reader accepts exactly the record's values.
const OUTCOMES: Readonly<Record<CoreOutcome, true>> = {
  valid: true,
  "warning-runtime-check": true,
  warning: true,
  "compile-error": true,
};
const CLASSES: Readonly<Record<DiagnosticClass, true>> = {
  "warning-runtime-check": true,
  warning: true,
  "compile-error": true,
};
const DIAGNOSTIC_KINDS: Readonly<Record<RecordDiagnostic["kind"], true>> = {
  "written-target": true,
  "member-read": true,
  "integer-use": true,
  operator: true,
  "written-type": true,
  static: true,
};
const OBLIGATION_KINDS: Readonly<Record<ObligationKind, true>> = {
  "copy-type": true,
  "null-check": true,
  operand: true,
  "integer-check": true,
  "empty-check": true,
};

function object(value: unknown, where: string): Readonly<Record<string, unknown>> {
  assert.ok(
    typeof value === "object" && value !== null && !Array.isArray(value),
    `${where}: an object`,
  );
  // EVIDENCE: validation: the assertion above admits only plain non-array objects, read here by key.
  return value as Readonly<Record<string, unknown>>;
}

function list(value: unknown, where: string): readonly unknown[] {
  assert.ok(Array.isArray(value), `${where}: a list`);
  return value;
}

function text(value: unknown, where: string): string {
  assert.equal(typeof value, "string", `${where}: a text`);
  return String(value);
}

function member<T extends string>(
  members: Readonly<Record<T, true>>,
  value: unknown,
  where: string,
): T {
  // EVIDENCE: invariant: the keys of a `Record<T, true>` are the members of `T`.
  const found = (Object.keys(members) as T[]).find((name) => name === value);
  assert.ok(found !== undefined, `${where}: one of ${Object.keys(members).join(", ")}`);
  return found;
}

function site(value: unknown, where: string): CompactSite {
  const fields = object(value, where);
  assert.ok(Number.isSafeInteger(fields["offset"]), `${where}.offset: an offset`);
  assert.ok(
    Number.isSafeInteger(fields["end"]) && Number(fields["end"]) >= Number(fields["offset"]),
    `${where}.end: an offset at or after the start`,
  );
  return {
    file: text(fields["file"], `${where}.file`),
    offset: Number(fields["offset"]),
    end: Number(fields["end"]),
  };
}

/** A diagnostic's N10 payload, or `undefined` for `null` or none. */
function requiredCheck(value: unknown, where: string): CompactRequiredCheck | undefined {
  if (value === undefined || value === null) return undefined;
  const fields = object(value, where);
  const missingTests = list(fields["missingTests"], `${where}.missingTests`).map((test, index) =>
    text(test, `${where}.missingTests[${index}]`),
  );
  assert.ok(missingTests.length > 0, `${where}.missingTests: at least one test`);
  return {
    rule: text(fields["rule"], `${where}.rule`),
    writer: fields["writer"] === null ? null : site(fields["writer"], `${where}.writer`),
    ...(fields["block"] === undefined ? {} : { block: site(fields["block"], `${where}.block`) }),
    missingTests,
  };
}

/** One fixture line, parsed, as a compact record: every field checked, so a malformed line fails where it is. */
export function readCompactRecord(value: unknown, where = "record"): CompactRecord {
  const fields = object(value, where);
  return {
    outcome: member(OUTCOMES, fields["outcome"], `${where}.outcome`),
    diagnostics: list(fields["diagnostics"], `${where}.diagnostics`).map((entry, index) => {
      const at = `${where}.diagnostics[${index}]`;
      const diagnostic = object(entry, at);
      const context =
        diagnostic["context"] === null
          ? null
          : CONTEXT_WORDS.find((word) => word === diagnostic["context"]);
      assert.ok(context !== undefined, `${at}.context: a context word or null`);
      const required = requiredCheck(diagnostic["requiredCheck"], `${at}.requiredCheck`);
      return {
        kind: member(DIAGNOSTIC_KINDS, diagnostic["kind"], `${at}.kind`),
        class: member(CLASSES, diagnostic["class"], `${at}.class`),
        site: site(diagnostic["site"], `${at}.site`),
        context,
        ...(diagnostic["related"] === undefined
          ? {}
          : { related: site(diagnostic["related"], `${at}.related`) }),
        ...(required === undefined ? {} : { requiredCheck: required }),
      };
    }),
    checks: list(fields["checks"], `${where}.checks`).map((entry, index) => {
      const at = `${where}.checks[${index}]`;
      const check = object(entry, at);
      assert.equal(typeof check["boundary"], "boolean", `${at}.boundary: true or false`);
      return {
        kind: member(OBLIGATION_KINDS, check["kind"], `${at}.kind`),
        target: text(check["target"], `${at}.target`),
        against: list(check["against"], `${at}.against`).map((kind, position) =>
          text(kind, `${at}.against[${position}]`),
        ),
        boundary: check["boundary"] === true,
        site: site(check["site"], `${at}.site`),
      };
    }),
  };
}

/** The entries one multiset has more often than the other, with the count by which it exceeds. */
function excess(more: readonly string[], fewer: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const entry of more) counts.set(entry, (counts.get(entry) ?? 0) + 1);
  for (const entry of fewer) counts.set(entry, (counts.get(entry) ?? 0) - 1);
  return [...counts].filter(([, count]) => count > 0).map(([entry, count]) => `${entry} ×${count}`);
}

/**
 * How `actual` differs from `expected`: the outcome; the diagnostics as a multiset of kind, class, site and related
 * site, and each context `expected` asserts at least as often; N10's payloads as a multiset of the diagnostic's kind
 * and site with the rule, the writer's span and the missing tests in order (as `compare-r410.py`); the checks as a
 * multiset, each one's `against` in order. Sites compare whole (D2). Entry order never matters, multiplicity does.
 */
export function recordDifferences(expected: CompactRecord, actual: CompactRecord): string[] {
  const at = (site: CompactSite): string => `${site.file}:${site.offset}-${site.end}`;
  const span = (entry: CompactDiagnostic | CompactCheck): string => at(entry.site);
  const diagnostic = (entry: CompactDiagnostic): string =>
    `${entry.kind} ${entry.class} ${span(entry)}` +
    (entry.related === undefined ? "" : ` related ${at(entry.related)}`);
  const withContext = (entry: CompactDiagnostic): string => `${diagnostic(entry)} ${entry.context}`;
  const check = (entry: CompactCheck): string =>
    `${entry.kind} ${entry.target} [${entry.against.join("|")}]${entry.boundary ? " boundary" : ""} ${span(entry)}`;
  const differences: string[] = [];
  if (expected.outcome !== actual.outcome)
    differences.push(`outcome ${expected.outcome}, got ${actual.outcome}`);
  const wanted = expected.diagnostics.map(diagnostic);
  const got = actual.diagnostics.map(diagnostic);
  differences.push(...excess(wanted, got).map((entry) => `missing diagnostic ${entry}`));
  differences.push(...excess(got, wanted).map((entry) => `extra diagnostic ${entry}`));
  differences.push(
    ...excess(
      expected.diagnostics.filter((entry) => entry.context !== null).map(withContext),
      actual.diagnostics.map(withContext),
    ).map((entry) => `missing context ${entry}`),
  );
  const required = (entry: CompactDiagnostic): string[] =>
    entry.requiredCheck === undefined
      ? []
      : [
          `${entry.kind} ${span(entry)} ${entry.requiredCheck.rule} writer ` +
            `${entry.requiredCheck.writer === null ? "none" : at(entry.requiredCheck.writer)}` +
            `${entry.requiredCheck.block === undefined ? "" : ` block ${at(entry.requiredCheck.block)}`} ` +
            JSON.stringify(entry.requiredCheck.missingTests),
        ];
  const wantedRequired = expected.diagnostics.flatMap(required);
  const gotRequired = actual.diagnostics.flatMap(required);
  differences.push(
    ...excess(wantedRequired, gotRequired).map((entry) => `missing required check ${entry}`),
  );
  differences.push(
    ...excess(gotRequired, wantedRequired).map((entry) => `extra required check ${entry}`),
  );
  const checks = expected.checks.map(check);
  const gotChecks = actual.checks.map(check);
  differences.push(...excess(checks, gotChecks).map((entry) => `missing check ${entry}`));
  differences.push(...excess(gotChecks, checks).map((entry) => `extra check ${entry}`));
  return differences;
}

/**
 * A compact record written as lines, the carrier witnesses' notation: `outcome …`; a diagnostic per `D kind class
 * start:end context`, with ` related start:end` after it where it has one (`class` `warning` or `error`, `context` `-`
 * where none is asserted); a check per `B kind target [against] start:end`, a boundary check, or `C …` for any other;
 * every site in `main.tease`. Read as a fixture's record is, each field checked (`readCompactRecord`).
 */
export function recordOf(text: string): CompactRecord {
  const [head, ...lines] = text
    .trim()
    .split("\n")
    .map((line) => line.trim());
  const outcome = /^outcome (\S+)$/u.exec(head ?? "");
  assert.ok(outcome !== null, `an outcome line: ${head}`);
  const site = (start: string, end: string) => ({
    file: "main.tease",
    offset: Number(start),
    end: Number(end),
  });
  const diagnostics: unknown[] = [];
  const checks: unknown[] = [];
  for (const line of lines) {
    const diagnostic = /^D (\S+) (warning|error) (\d+):(\d+) (\S+)(?: related (\d+):(\d+))?$/u.exec(
      line,
    );
    if (diagnostic !== null) {
      const [, kind, severity, start, end, context, from, to] = diagnostic;
      diagnostics.push({
        kind,
        class: severity === "warning" ? "warning-runtime-check" : "compile-error",
        site: site(start!, end!),
        context: context === "-" ? null : context,
        ...(from === undefined ? {} : { related: site(from, to!) }),
      });
      continue;
    }
    const check = /^([BC]) (\S+) (.+) \[([^\]]*)\] (\d+):(\d+)$/u.exec(line);
    assert.ok(check !== null, `a diagnostic or a check: ${line}`);
    const [, boundary, kind, target, against, start, end] = check;
    checks.push({
      kind,
      target,
      against: against!.split("|"),
      boundary: boundary === "B",
      site: site(start!, end!),
    });
  }
  return readCompactRecord({ outcome: outcome[1], diagnostics, checks }, text);
}
