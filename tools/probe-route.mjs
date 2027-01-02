// `tools/probe.mjs --route` (its header gives the usage, the runs and the exit statuses): each case compiled as one
// project with the candidate route (`CORE_BACKEND`) in each of the four held modes (`HELD_MODES`), with the plan's
// checks as the type-core tests list them (`planCheckList`) and the items as they print them (`itemText`), all read
// from `dist/tests/helpers/`, so that the tool and those tests share one definition.
//
// A case file is a JSON array of cases `{ "name", "source" | "files": [{ "path", "source" }], "images"?, "inputs"?,
// "globals"?, "hostFunctions"?, "workLimit"?, "axes"?, "advice"? }`, a lone `source` being `main.tease`; `axes`, the
// case's place on named axes, `{ AXIS: "value" }`, each name without `,` or `:`, which `probe.mjs --matrix` lays an
// output out by (`probe/matrix.mjs`' header), and `advice`, how `probe.mjs --follow` puts a part of a line in
// (`probe/follow.mjs`' header), neither of which the route reads; `globals`, host globals' names it declares
// without a value (as the listed run writes its cases, #6730); `images`, the package's images with their tags, `[{
// "path", "keywords": ["bedroom", "punishment: 4"] }]` (the compiler's `ProjectImageFile`), is given to each compile;
// `hostFunctions`, `{ NAME: "argument" | { "value": value } }`, host functions, each call of which returns its first
// positional argument (`null` where it has none), as the tests' `pick` does, or that value; `workLimit`, a whole
// number from 1, the type analysis's work limit (`CompileOptions.typeAnalysisWorkLimit`) each compile of the case is
// given in place of `--work-limit`'s, with neither the compiler's own, so that a case file sweeps allowances as cases
// of one source, each played with its inputs' host values as any other case. A domain file is a JSON array of inputs
// `{ "label"?, "globals"?: { NAME: value }, "storage"?: [{ "key", "value" }], "answers"?: [payload],
// "hostFunctions"?, "readingMs"? }`: `readingMs` the time each message without a written one is read, in whole
// milliseconds, none without it; values in the runtime's encoding (`2.5`, a list `{ "kind": "list", "items": [...] }`,
// never a bare JSON array or object, which the runtime refuses as `not a JSON-safe runtime value`), each answer the
// `payload` of the completion of the next action that waits for one, an ask's or a button's (`{ "kind":
// "submittedText", "submittedText": "x" }`), a capture's, a lock's step or dialog (`{ "kind": "opened", "text": "x" }`,
// `{ "kind": "submitted" }`) or a file store's (`{ "kind": "read", "files": ["/9j/"] }`), with the payloads of
// `docs/runtime/VALUES-AND-STORAGE.md`; all are passed on unchecked, so the compiler or the runtime refuses one of
// another form in that case or run alone. An answer `{ "press": "TEXT" }` instead presses the shown permanent button
// of that text (the first such that takes a click), at the first wait where one does, before the clock moves on; a run
// that ends or stops before then refuses it, `summary` naming the button and why (`not shown`, `busy` or `not
// pressed`); a press is never passed on as a payload. With `"at": MS` beside it the press waits for that script time,
// to which the clock moves on, past an ask it leaves open too. A case's own `inputs` replace the domain's; without
// either, one run with no values. The host globals declared are `--globals`' names, a case's `globals` and every name
// its inputs give; the host functions declared to each compile are the names its case's and its inputs' `hostFunctions`
// give, and a run has its case's and its input's, the input's for a name both give. `--time` reads a domain file's
// inputs but not their `hostFunctions`.
//
// Each case gives one record, which `print` prints (as one JSON line, or as `--summary`'s lines):
// - `name`, `globals` (those declared), `hostFunctions` (those declared) where it declares one, and `workLimit` where
//   the compile was given one;
// - `route`, with an entry per mode by its name, each an answer: `outcome` `plan` or `errors`, with
//   `diagnostics` (`severity`, `code`, `message`, `at` its file:line:column, `text` its span's source) and, for a plan,
//   `checks` (`planCheckList`'s entries); or `refused`, with `refusal` (`what`, the route's sentence, `at`, `text`,
//   `limit`, `because`) and `shown`, the diagnostics a creator reads beside that refusal's own `TSC014` (`[]` for
//   none), from the same compile without the probe's backend: those found before the type analysis, such as `TSV055`;
//   an error of the analysis itself is in neither, as the refusal ended it (#7834, #7989);
//   or `threw`, with `error`, the class and message of anything else thrown. An answer with errors
//   in its diagnostics is `errors` whether or not a plan came with them. `because` is why, read in that mode:
//   `(the syntax screen)` for a refusal of the route's syntax screen, else its held gate's reason as the listed run and
//   `refusal-count.mjs --gates` read it (`refusalPlaces`: `(none named)` where the gate names none), or `(no reason
//   read: <class>)` where reading it threw; no `because` where the refusal came from no analysis;
// - with --at, in each route answer, `items`: of each flow node starting at that place, its `kind`, `end`, `route` (the
//   path that answered it), `items` (`itemText` of each), `marks` (of each item in that order, `t` where it is `tested`
//   and `p` where it is `proved`, `""` for neither) and `routeBrings` (for each kind among the items but `empty`, whether
//   a route brings it there without a check, `Answers.routeBrings`: the two facts that decide V30 §13's error against
//   its warning), from `analyseCore` over the request the route was given, past the route's refusal where it refused;
//   `items`, `marks` and `routeBrings` `null` where the node has no answer; `null` where the compile reached no
//   analysis, or `{ threw }`;
// - `modes`, the modes' names grouped by equal answers, runs included, in `HELD_MODES`' order: one group when all agree;
// - with --run, in each `plan` answer, `runs`: per input its `input` (label, else index), then `status`, `summary`,
//   `events`, `scriptTimeMs`, `checkpoints` (saves continued from), `answered` (answers given, a refused one counted)
//   and `storage` (the stored values at the end, `null` where the probe stopped the run or generated code did not admit
//   it), as `probe.mjs` plays it, or `threw` for an error the run threw. A refused answer ends the run; its kind and
//   message, and a save the runtime refused, are in `summary`. With --media-loaded, `probe.mjs` reports a play's
//   media loaded and its progress (its header), so a run goes on past a play; a refused report is in `summary` too.
//   With --every-path, each input is played once per path in `PATHS`' order, a build of the generated code (`release`,
//   or `debug`, its debug form) with a continuation at every wait (`restore` from the run's own save, as without the
//   option; `live`, the session itself; `fork`, `session.fork()`), each run also giving its `build` and
//   `continuation` after its `input`, `checkpoints` counting the restores or forks; without it a run has neither.
//   With --stepped, each input is played once per path in `STEPPED_PATHS`' order (after `PATHS`' with both options),
//   its `build` `step`, the debug form played with Debug's Step, which stops before each statement, or `event`, with its
//   Step to event, which stops where the next command can start after an event (the session's command alone, without the
//   `run` the Playroom gives after it, which stops before the next statement too); its `continuation` `live` or `restore`,
//   from the run's own save at every such stop and every wait. So `--compare-route`, `--judge` and `--summary` name
//   such a run `<input> (step live)`. Time moves only at a wait where no block can start. A run of 2,000 commands is
//   stopped as one that runs on.
//   With --message-times, each message of a run is `say at 1500 ms: <text>` in `events` in place of `say: <text>`, the
//   script time it was said at in whole milliseconds, on every path; the record is otherwise the same. `--judge` takes
//   an expected `say` so written. Without it a block that starts late in the same order shows only where it moves the
//   run's end.
// With --at, a case whose compile in the first mode has errors or warnings whose span does not hold that place (a span
// ends before its end place; one without a span holds none) also writes one line to standard error after its record,
// `"<case>": elsewhere: 1 error (TSV002), 2 warnings (TSV046 ×2)`, its name as a JSON string, so that a probe of one
// place does not pass for a clean compile (#5284); none where there are none.
// Standard output stays the records (or `--summary`'s lines) alone.
import { join } from "node:path";

import { caseList, compileOptionsFor, domainInputs, shardOf } from "./probe/cases.mjs";
import { builtModule as load, namedExports } from "./probe/tree.mjs";
import { refusalPlaces } from "./refusal-count.mjs";

/**
 * Prints each case's line. `caseFile` is a case file's text, of which `shard` gives a part (`shardOf`), else `one` the
 * one case; `workLimit` `--work-limit`'s; `play(plan, input, path)` a run of a plan on an input, `null` without --run;
 * `paths` the paths each input is played on (`PATHS`), `null` for one run, `path` then `undefined`; `print(record)`
 * prints a case's record.
 */
export async function probeRoute({
  dist,
  caseFile,
  shard = undefined,
  one,
  domain,
  globals,
  workLimit,
  at,
  play,
  paths = null,
  print,
  fail,
}) {
  const helpers = join(dist, "..", "tests", "helpers");
  const { compileProjectWithBackend } = await load(dist, "compiler.js");
  const { CandidateOutsideSlice, CORE_BACKEND } = await load(
    dist,
    "type-inference/core/backend.js",
  );
  const { analyseCore } = await load(dist, "type-inference/core/answers.js");
  const { HELD_MODES } = await load(helpers, "type-core-held-host.js");
  const { planCheckList } = await load(helpers, "plan-checks.js");
  const { itemText } = await load(helpers, "type-core-oracles-answers.js");
  const { hostFunctions, outsideSyntax } = await load(dist, "type-inference/core/slice-syntax.js");
  const placed = await refusalPlaces(
    join(dist, "..", ".."),
    (file) => load(dist, file),
    (tree) => namedExports(tree, dist, "the modules `refusal-count.mjs` reads (`treeOf`)"),
  );
  /** Why the route refused `error` for `request` (the header's `because`), read in the refusing compile's mode. */
  const because = (request, error) => {
    try {
      return outsideSyntax(
        request.files,
        new Set(request.options.globals ?? []),
        hostFunctions(request.options.builtins ?? []),
      ) !== null
        ? "(the syntax screen)"
        : placed(request, error, "answers").because;
    } catch (failure) {
      return `(no reason read: ${failure?.constructor?.name ?? typeof failure})`;
    }
  };

  /** Of each flow node starting at `at`, what the analysis gives there; `null` without a request. */
  const itemsAt = (request) => {
    if (request === null) return null;
    let answers;
    try {
      answers = analyseCore(request);
    } catch (error) {
      return { threw: `${error?.name}: ${error?.message}` };
    }
    const position = (point) => `${point.line + 1}:${point.column + 1}`;
    return answers.graph.nodes
      .filter(
        (node) =>
          node.span !== null &&
          `${answers.graph.files[node.file].path}:${position(node.span.start)}` === at,
      )
      .map((node) => {
        const occurrence = answers.at(node);
        const kinds = [...new Set(occurrence?.items.map((item) => item.tag))].filter(
          (tag) => tag !== "empty",
        );
        return {
          kind: node.kind,
          end: position(node.span.end),
          route: occurrence?.route ?? null,
          items: occurrence === null ? null : occurrence.items.map(itemText),
          marks:
            occurrence === null
              ? null
              : occurrence.items.map(
                  (item) => `${item.tested === true ? "t" : ""}${item.proved === true ? "p" : ""}`,
                ),
          routeBrings:
            occurrence === null
              ? null
              : Object.fromEntries(kinds.map((tag) => [tag, answers.routeBrings(node, tag)])),
        };
      });
  };

  const cases = caseFile === undefined ? [one] : shardOf(caseList(caseFile, fail), shard, fail);
  const domainList = domain === undefined ? undefined : domainInputs(domain, "--domain", fail);
  for (const each of cases) {
    const inputs = each.inputs ?? domainList ?? [{}];
    const compileOptions = compileOptionsFor(each, inputs, globals, workLimit);

    const listed = (diagnostics) =>
      diagnostics.map((d) => {
        const source = sourceOf(each.files, d.path);
        return {
          severity: d.severity,
          code: d.code,
          message: d.message,
          at: place(d.path, source, d.span?.start?.offset),
          text: d.span ? (source?.slice(d.span.start.offset, d.span.end.offset) ?? null) : null,
        };
      });
    // An answer, and the plan it gives where its outcome is `plan`; `beside` a refusal's `shown`.
    const answerOf = (compile, reasons, beside) => {
      let compiled;
      try {
        compiled = compile();
      } catch (error) {
        if (error instanceof CandidateOutsideSlice) {
          const source = sourceOf(each.files, error.path);
          const reason = reasons.get(error);
          return [
            {
              outcome: "refused",
              refusal: {
                what: error.what,
                at: place(error.path, source, error.site.start),
                text: source?.slice(error.site.start, error.site.end) ?? null,
                limit: error.limit,
                ...(reason === undefined ? {} : { because: reason }),
              },
              shown: listed(beside()),
            },
            null,
          ];
        }
        return [{ outcome: "threw", error: `${error?.name}: ${error?.message}` }, null];
      }
      const diagnostics = listed(compiled.diagnostics);
      if (compiled.plan === null || diagnostics.some((d) => d.severity === "error"))
        return [{ outcome: "errors", diagnostics }, null];
      return [
        { outcome: "plan", diagnostics, checks: planCheckList(compiled.plan) },
        compiled.plan,
      ];
    };
    const runsOf = async (plan) => {
      const runs = [];
      for (const [index, input] of inputs.entries())
        for (const path of paths ?? [undefined]) {
          const named = { input: input.label ?? index, ...path };
          try {
            const host = { ...each.hostFunctions, ...input.hostFunctions };
            runs.push({
              ...named,
              ...(await play(
                plan,
                Object.keys(host).length === 0 ? input : { ...input, hostFunctions: host },
                path,
              )),
            });
          } catch (error) {
            // (each run on its own: a value the session refuses ends that run alone)
            runs.push({ ...named, threw: `${error?.name}: ${error?.message}` });
          }
        }
      return runs;
    };
    const played = async ([answer, plan]) =>
      play === null || plan === null ? answer : { ...answer, runs: await runsOf(plan) };

    // (the first mode's diagnostics, a refusal's `shown` among them, for --at's line; none where it threw)
    let shown = null;
    const route = {};
    for (const mode of HELD_MODES) {
      // (the route's own request, taken on its way in for --at, and each refusal's reason, read in this mode)
      let request = null;
      const reasons = new WeakMap();
      const backend = {
        name: CORE_BACKEND.name,
        analyze: (received) => {
          request = received;
          try {
            return CORE_BACKEND.analyze(received);
          } catch (error) {
            if (error instanceof CandidateOutsideSlice)
              reasons.set(error, because(received, error));
            throw error;
          }
        },
      };
      const [answer, plan] = answerOf(
        () =>
          mode.run(() => {
            const compiled = compileProjectWithBackend(each.files, compileOptions, backend);
            if (mode === HELD_MODES[0]) shown = compiled.diagnostics;
            return compiled;
          }),
        reasons,
        () =>
          mode.run(() => {
            const { diagnostics } = compileProjectWithBackend(each.files, compileOptions);
            const beside = diagnostics.filter((d) => d.code !== "TSC014");
            if (mode === HELD_MODES[0]) shown = beside;
            return beside;
          }),
      );
      const withItems =
        at === undefined ? answer : { ...answer, items: mode.run(() => itemsAt(request)) };
      route[mode.name] = await played([withItems, plan]);
    }
    print({
      name: each.name,
      globals: compileOptions.globals,
      ...(compileOptions.builtins === undefined ? {} : { hostFunctions: compileOptions.builtins }),
      ...(compileOptions.typeAnalysisWorkLimit === undefined
        ? {}
        : { workLimit: compileOptions.typeAnalysisWorkLimit }),
      route,
      modes: groups(route),
    });
    const outside = at === undefined || shown === null ? null : elsewhere(shown, at);
    if (outside !== null) process.stderr.write(`${JSON.stringify(each.name)}: ${outside}\n`);
  }
}

/**
 * The errors and warnings of `diagnostics` whose span does not hold the place `at` (`path:line:column`, counted from 1)
 * or that have none, counted by severity and code; `null` where there are none.
 */
function elsewhere(diagnostics, at) {
  const [, path, line, column] = /^(.+):(\d+):(\d+)$/u.exec(at);
  const point = { line: Number(line) - 1, column: Number(column) - 1 };
  const notAfter = (a, b) => a.line < b.line || (a.line === b.line && a.column <= b.column);
  // (a span is half-open: its end is the first place past it; an empty span holds its one place)
  const before = (a, b) => notAfter(a, b) && !(a.line === b.line && a.column === b.column);
  const holds = (d) =>
    d.path === path &&
    d.span != null &&
    notAfter(d.span.start, point) &&
    (before(point, d.span.end) ||
      (notAfter(d.span.end, d.span.start) && notAfter(point, d.span.start)));
  const outside = diagnostics.filter((d) => !holds(d));
  const counted = (severity) => {
    const codes = outside.filter((d) => d.severity === severity).map((d) => d.code);
    if (codes.length === 0) return null;
    const byCode = new Map();
    for (const code of codes) byCode.set(code, (byCode.get(code) ?? 0) + 1);
    const listed = [...byCode].map(([code, n]) => (n === 1 ? code : `${code} ×${n}`)).join(", ");
    return `${codes.length} ${severity}${codes.length === 1 ? "" : "s"} (${listed})`;
  };
  const parts = [counted("error"), counted("warning")].filter((part) => part !== null);
  return parts.length === 0 ? null : `elsewhere: ${parts.join(", ")}`;
}

/** The modes' names grouped by equal answers, each group in the order of its first member. */
function groups(route) {
  const byAnswer = Map.groupBy(Object.entries(route), ([, answer]) => JSON.stringify(answer));
  return [...byAnswer.values()].map((group) => group.map(([name]) => name));
}

function sourceOf(files, path) {
  return files.find((file) => file.path === path)?.source;
}

/** `path:line:column` of an offset, counted from 1 as editors count; the path alone where the offset is unknown. */
function place(path, source, offset) {
  if (source === undefined || offset === undefined) return path;
  const before = source.slice(0, offset).split("\n");
  return `${path}:${before.length}:${before.at(-1).length + 1}`;
}

/** The session's host builtins for a run's `hostFunctions` (the header's), `undefined` where it has none. */
export function hostBuiltins(hostFunctions) {
  if (hostFunctions === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(hostFunctions).map(([name, gives]) => [
      name,
      gives === "argument" ? (call) => call.positional[0] ?? null : () => gives.value,
    ]),
  );
}

/** The paths `--every-path` plays each input on (the header), today's single run's first. */
export const PATHS = ["release", "debug"].flatMap((build) =>
  ["restore", "live", "fork"].map((continuation) => ({ build, continuation })),
);

/** The paths `--stepped` plays each input on (the header). */
export const STEPPED_PATHS = ["step", "event"].flatMap((build) =>
  ["live", "restore"].map((continuation) => ({ build, continuation })),
);
