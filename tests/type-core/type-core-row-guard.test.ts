import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import baseTest from "node:test";

import { DISPOSITIONS, type SyntaxKind } from "../../src/type-inference/core/slice-syntax.js";
import { HELD_MODES } from "../helpers/type-core-held-host.js";
import {
  checkKey,
  diagnosed,
  type DifferentialRecord,
  outcome,
  records,
  script,
} from "../helpers/type-core/row-guard-records.js";
import { DECLARED_REFUSALS, DECLARED_RUN_FAILURES } from "../helpers/type-core/declared-samples.js";
import {
  COMPILE_ERROR_SOURCES,
  filesOf,
  OPERAND_TEMPLATES,
  ROW_HOSTS,
  ROW_TEMPLATES,
  type Template,
  type TemplateFile,
} from "../helpers/type-core/row-templates.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * long-comment -- what the row guard compiles each open row by and what it requires of each, which the templates cannot show
 * The row guard (#2500; #2488's design, Addition 2, "The row guard"): every open row of the
 * candidate route's syntax table is compiled from its templates (`row-templates.ts`, a source or a project's files) by
 * the candidate route in the four held modes, through the differential record (`tests/families/differential.mjs`, on
 * this tree), and judged per source and mode: (1) the route publishes a plan, never refusing or throwing, except a
 * refusal `DECLARED_REFUSALS` names, which must occur (the route publishes nothing there); (2) each mode's plan carries
 * the first mode's checks, by path, offsets and field; (3) each run, with the host global at every value of the derived
 * domain, ends as the first mode's does (status and failure, with its site), and a failure `DECLARED_RUN_FAILURES`
 * names must occur. A source of `COMPILE_ERROR_SOURCES` gets its one compile error and no plan in every mode.
 */

interface GuardCase {
  readonly name: string;
  /** The project: `main.tease` first. */
  readonly files: readonly TemplateFile[];
  /** The host values its runs take after the domain's. */
  readonly hosts: readonly string[];
  /** The refusal the route must make in every mode, for a declared refusal's source. */
  readonly refusal?: string;
  /** The one compile error the route must give in every mode, with no plan (`COMPILE_ERROR_SOURCES`). */
  readonly erred?: string;
}

/** A template of `row` as the project the guard compiles: a source ends with `exit`, beside the row's destinations. */
const projectOf = (row: SyntaxKind, template: Template): readonly TemplateFile[] =>
  typeof template === "string" ? filesOf(row, script(template)) : template;

// EVIDENCE: invariant: the table's keys are exactly the AST kinds (its mapped type).
const OPEN = Object.keys(DISPOSITIONS) as SyntaxKind[];

/**
 * Every case of the guard: each template, and each declared refusal's source and its admitted twin, each admitted
 * project once (a nested operand's twin is its template).
 */
function guardCases(): GuardCase[] {
  const listed = new Set<string>();
  const once = (guardCase: GuardCase): boolean => {
    if (guardCase.refusal !== undefined || guardCase.erred !== undefined) return true;
    const key = JSON.stringify([guardCase.files, guardCase.hosts]);
    if (listed.has(key)) return false;
    listed.add(key);
    return true;
  };
  return [
    ...OPEN.flatMap((row) =>
      (ROW_TEMPLATES[row] ?? []).map((template, at) => ({
        name: `${row} ${at}`,
        files: projectOf(row, template),
        hosts: ROW_HOSTS[row] ?? [],
      })),
    ),
    ...DECLARED_REFUSALS.flatMap((declared) => [
      {
        name: `${declared.row} ${declared.position}, refused`,
        files: projectOf(declared.row, declared.refused),
        hosts: ROW_HOSTS[declared.row] ?? [],
        refusal: declared.text,
      },
      {
        name: `${declared.row} ${declared.position}, admitted`,
        files: projectOf(declared.row, declared.admitted),
        hosts: ROW_HOSTS[declared.row] ?? [],
      },
    ]),
    ...COMPILE_ERROR_SOURCES.map(([source, code]) => ({
      name: `a compile error: ${source}`,
      files: [{ path: "main.tease", source: script(source) }],
      hosts: [],
      erred: code,
    })),
  ].filter(once);
}

/** A run's failure as the record writes it: the code at the span of `at` in the source, or `null` without one. */
const failureAt = (source: string, code: string, at: string | null): string | null =>
  at === null ? null : `${code}@${source.indexOf(at)}:${source.indexOf(at) + at.length}`;

/** The guard's failures for one case's record; `seen` collects each declared failure that occurred, by mode. */
function judge(guardCase: GuardCase, record: DifferentialRecord, seen: Set<string>): string[] {
  const failures: string[] = [];
  const source = guardCase.files[0]!.source;
  const modes = record.candidate.modes.map((mode) => mode.mode);
  if (JSON.stringify(modes) !== JSON.stringify(HELD_MODES.map((mode) => mode.name)))
    failures.push(`${record.name}: the record's modes are ${modes.join(", ")}, not the held modes`);
  const first = record.candidate.modes[0];
  if (guardCase.erred !== undefined) {
    for (const mode of record.candidate.modes)
      if (
        mode.outside !== undefined ||
        mode.threw !== undefined ||
        mode.plan ||
        JSON.stringify(
          (mode.diagnostics ?? []).flatMap((each) =>
            each.severity === "error" ? [each.code] : [],
          ),
        ) !== JSON.stringify([guardCase.erred]) ||
        JSON.stringify(diagnosed(mode).sort()) !== JSON.stringify(diagnosed(first!).sort())
      )
        failures.push(
          `${record.name} [${mode.mode}]: not ${guardCase.erred} alone, as the first mode: ${mode.outside ?? mode.threw ?? JSON.stringify(diagnosed(mode))}`,
        );
    return failures;
  }
  // a declared refusal publishes nothing
  if (guardCase.refusal !== undefined) {
    for (const mode of record.candidate.modes)
      if (mode.outside !== guardCase.refusal)
        failures.push(
          `${record.name} [${mode.mode}]: the declared refusal "${guardCase.refusal}" no longer occurs`,
        );
    return failures;
  }
  const declared = DECLARED_RUN_FAILURES.find((failure) => script(failure.template) === source);
  for (const mode of record.candidate.modes) {
    const at = `${record.name} [${mode.mode}]`;
    if (mode.outside !== undefined || mode.threw !== undefined || !mode.plan) {
      failures.push(`${at}: rule 1, no plan: ${mode.outside ?? mode.threw ?? "an error"}`);
      continue;
    }
    if (mode === first) continue;
    const carried = new Set(mode.plan.checks.map(checkKey));
    for (const check of first?.plan?.checks.map(checkKey) ?? [])
      if (!carried.has(check))
        failures.push(`${at}: rule 2, the first mode's check missing: ${check}`);
    const [runs, firsts] = [mode.runs ?? [], first?.runs ?? []].map((each) => each.map(outcome));
    if (JSON.stringify(runs) !== JSON.stringify(firsts))
      failures.push(
        `${at}: rule 3, runs ${runs!.join(", ")}, the first mode's ${firsts!.join(", ")}`,
      );
  }
  if (declared !== undefined)
    for (const mode of record.candidate.modes)
      if (
        (mode.runs ?? []).some(
          (run) => run.failure === failureAt(source, declared.code, declared.at),
        ) &&
        mode.plan?.checks.some(
          (check) =>
            check.field === declared.field &&
            check.path === "main.tease" &&
            check.offset === source.indexOf(declared.checkAt) &&
            check.end === source.indexOf(declared.checkAt) + declared.checkAt.length,
        ) === true
      )
        seen.add(`${declared.template} [${mode.mode}]`);
  return failures;
}

test("every open row of the syntax table has templates, and the declared lists name only open rows and templates", () => {
  // EVIDENCE: invariant: the templates' keys are AST kinds (`ROW_TEMPLATES`' type).
  assert.deepEqual((Object.keys(ROW_TEMPLATES) as SyntaxKind[]).sort(), [...OPEN].sort());
  for (const declared of DECLARED_REFUSALS) assert.ok(OPEN.includes(declared.row), declared.row);
  // each `pass` row's operand position is a cited operand of its row, and each cited operand has a position
  for (const row of OPEN) {
    const disposition = DISPOSITIONS[row];
    if (disposition.row !== "pass") continue;
    assert.deepEqual(
      Object.keys(OPERAND_TEMPLATES[row] ?? {}).sort(),
      Object.keys(disposition.operands).sort(),
      row,
    );
  }
  for (const declared of DECLARED_RUN_FAILURES) {
    assert.ok(Object.values(ROW_TEMPLATES).flat().includes(declared.template), declared.template);
    for (const text of [declared.at, declared.checkAt]) {
      const at = declared.template.indexOf(text);
      assert.ok(at >= 0 && at === declared.template.lastIndexOf(text), declared.template);
    }
  }
});

test("each open row's templates publish on the route, with the same checks and runs in each mode", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "row-guard-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const cases = guardCases();
  const found = records(cases, folder);
  const seen = new Set<string>();
  const failures = cases.flatMap((guardCase, index) => judge(guardCase, found[index]!, seen));
  // each declared run failure occurs in every mode
  for (const declared of DECLARED_RUN_FAILURES)
    for (const mode of HELD_MODES.map((held) => held.name))
      if (!seen.has(`${declared.template} [${mode}]`))
        failures.push(`the declared run failure no longer occurs: ${declared.template} [${mode}]`);
  assert.deepEqual(failures, []);
});
