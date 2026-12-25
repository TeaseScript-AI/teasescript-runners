// The armed test of one script: the type checker's own answers put as checks on what it left unchecked, and the script played.
// What a run then shows needs no expected answer (`../armed-test.mjs`' header names the three questions).
import { builtModule } from "../probe/tree.mjs";
import { perCall } from "./calls.mjs";
import { MOST_MOVES, MOVE_MS, playerOf, runsOf, takesInputs } from "./play.mjs";
import { loadedKeys, READ_LEVELS, rootName, withReads } from "./syntax.mjs";

/** The runtime's stops on a value of a wrong kind. */
export const TYPE_STOPS = new Set(
  ["008", "009", "016", "017", "021", "024", "026", "027", "043", "044"]
    .concat(["054", "058", "060", "062", "065"])
    .map((number) => `TSR${number}`),
);
/** An armed check's place, by which a run's check is known as one: no variable's name has the space. */
const PLACE = "ARMED ";
const armedName = ({ place }) => (place.startsWith(PLACE) ? place.slice(PLACE.length) : null);
const READ = "zqRead";
/** The tree's own analysis, as it is: a planted fault (`faults.mjs`) gives another `outcome` or other `answers`. */
export const NO_FAULT = { outcome: (outcome) => outcome, answers: (answers) => answers };

/** What a run of the armed test watched. */
export const newCounts = () => ({
  scripts: 0,
  played: 0,
  runs: 0,
  stores: 0,
  "stores reached": 0,
  "stores of a place without a kind": 0,
  reads: 0,
  "reads reached": 0,
  "reads of a kind not known": 0,
  "scripts whose reads do not compile": 0,
});

/** `(files, inputs, options) => { finds, missed }` over the build at `dist`, which the caller has built. */
export async function lookOver(dist, moveMs = MOVE_MS) {
  const src = `${dist}/src`;
  const { compileProjectWithBackend } = await builtModule(src, "compiler.js");
  const { parse } = await builtModule(src, "parser.js");
  const core = await builtModule(src, "type-inference/core/backend.js");
  const { analyseCore } = await builtModule(src, "type-inference/core/answers.js");
  const { kindsPlan } = await builtModule(
    src,
    "type-inference/core/check-result/store-contracts.js",
  );
  const { isHandleKind } = await builtModule(src, "handle-members.js");
  const play = await playerOf(dist, armedName, moveMs);

  const compile = (files, options, analyze) => {
    try {
      return compileProjectWithBackend(files, options, {
        name: "core",
        analyze: (request) => analyze(request, core.CORE_BACKEND.analyze(request)),
      });
    } catch (error) {
      if (error instanceof core.CandidateOutsideSlice) return null;
      throw error;
    }
  };

  /** The kinds the checker knows for a read, none where it holds that nothing comes; `null`: it does not know. */
  const heldBy = (answers, node) => {
    if (!node.mayRun || node.dead) return [];
    const tags = (answers.at(node)?.items ?? []).map(({ tag }) => tag);
    if (tags.includes("unknown")) return null;
    return tags.filter((tag) => tag !== "empty");
  };
  /** The kinds a store's place takes; `null` where nothing the checker knows decides one. */
  const takenBy = (answers, node) => {
    const place = answers.storedPlace(node);
    if (place === null) return null;
    const admitted = answers.admittedType(place.id, place.path);
    return admitted.by === "undecided" ? null : admitted.kinds;
  };

  /** `files` compiled with a check at each store that has none, or where `reads` are given at each of those. */
  const armed = (files, options, reads, fault, counts) => {
    const sites = new Map();
    const made = compile(files, options, (request, whole) => {
      const outcome = fault.outcome(whole);
      const { checked } = outcome;
      if (checked.diagnostics.flat().some(({ severity }) => severity === "error")) return outcome;
      const answers = fault.answers(analyseCore(request));
      const ofCalls = perCall(request.files.map(({ program }) => program));
      const { nodes } = answers.graph;
      const expressions = new Map();
      for (const node of nodes)
        if (node.kind === "expression" && node.span !== null)
          expressions.set(placeKey(node.file, node.span), node);
      const checks = new Map();
      const arm = (statement, kinds, site) => {
        const name = `${site.question}${sites.size}`;
        const type = kinds.length === 0 ? { kind: "never" } : kindsPlan(kinds);
        if (type === null) return;
        checks.set(statement, { type, place: `${PLACE}${name}` });
        sites.set(name, { ...site, kinds: kinds.length === 0 ? "nothing" : kinds.join(" or ") });
      };
      const seen = new Set();
      for (const node of nodes) {
        const statement = node.kind === "statement" ? node.statement : null;
        if (!/^(let|assignment)Statement$/.test(statement?.kind ?? "") || node.span === null)
          continue;
        if (seen.has(statement)) continue;
        seen.add(statement);
        const { path } = request.files[node.file];
        const read = reads?.get(statement.name?.name);
        if (reads !== null) {
          if (read === undefined) continue;
          const value = expressions.get(placeKey(node.file, statement.initializer.span));
          const kinds = value === undefined ? null : heldBy(answers, value);
          if (kinds === null) counts["reads of a kind not known"] += 1;
          else
            arm(statement, kinds, {
              question: "read",
              ...read,
              perCall: ofCalls(node.file, statement, /^\w+/.exec(read.text)?.[0]),
            });
          continue;
        }
        if ((statement.operator ?? "=") !== "=" || node.dead || !node.mayRun) continue;
        const { target } = statement;
        if (isChecked(checked, statement) || writesHandle(answers, expressions, node, target))
          continue;
        const kinds = takenBy(answers, node);
        if (kinds === null) counts["stores of a place without a kind"] += 1;
        else
          arm(statement, kinds, {
            question: "store",
            path,
            line: node.span.start.line,
            text: files
              .find((file) => file.path === path)
              .source.split("\n")
              [node.span.start.line].trim(),
            perCall: ofCalls(node.file, statement, target ? rootName(target) : statement.name.name),
          });
      }
      return {
        ...outcome,
        checked: { ...checked, runtimeChecks: new Map([...checked.runtimeChecks, ...checks]) },
      };
    });
    return { made, sites };
  };
  /** A handle's field, such as a timer's `display`: its store checks itself and warns. */
  const writesHandle = (answers, expressions, node, target) =>
    target?.kind === "propertyAccessExpression" &&
    (
      answers.at(expressions.get(placeKey(node.file, target.object.span)) ?? node)?.items ?? []
    ).some(({ tag }) => isHandleKind(tag));

  /**
   * What `files` show with `inputs` over their runs: a find has its `question`, `path`, `line` from 0, `text`, `why`,
   * `perCall` and the `run` that showed it. `missed` says why a script was not played, or what of it was not, `[]` for one
   * played whole; `errors` names the compile errors of one that has any. `counts` grows.
   */
  return function look(files, inputs, { fault = NO_FAULT, counts = newCounts(), runs } = {}) {
    counts.scripts += 1;
    const passedOver = (why) => ({ finds: [], missed: [why] });
    if (!takesInputs(inputs)) return passedOver("it has inputs this test does not play");
    const hostNames = Object.keys(inputs.globals ?? {});
    const options = { globals: hostNames, ...(inputs.images ? { images: inputs.images } : {}) };
    const plain = armed(files, options, null, fault, counts);
    if (plain.made?.plan == null) {
      const { diagnostics = [] } = plain.made ?? {};
      const refused = diagnostics.length === 0 || diagnostics.some(({ code }) => code === "TSC014");
      if (refused) return passedOver("the compiler refuses it by name");
      const errors = diagnostics
        .filter(({ severity }) => severity === "error")
        .map((told) =>
          nameOf({
            question: "error",
            path: pathOf(told),
            line: told.span.start.line,
            text: told.code,
          }),
        );
      return { ...passedOver("it has a compile error"), errors };
    }
    const missed = new Set();
    let withRead = null;
    let hasReads = false;
    for (const level of READ_LEVELS) {
      const added = withReads(files, parse, hostNames, level, READ);
      if (added.reads.size === 0) break;
      hasReads = true;
      const tried = newCounts();
      const one = armed(added.files, options, added.reads, fault, tried);
      if (one.made?.plan == null) continue;
      withRead = one;
      if (added.leftOut > 0) missed.add("some of its reads were left out");
      counts["reads of a kind not known"] += tried["reads of a kind not known"];
      break;
    }
    if (hasReads && withRead === null) counts["scripts whose reads do not compile"] += 1;

    const finds = new Map();
    const add = (find) => {
      const name = nameOf(find);
      if (!finds.has(name)) finds.set(name, find);
    };
    const reached = { store: new Set(), read: new Set() };
    const keys = loadedKeys(files.map((file) => parse(file.source).program));
    for (const run of runs ?? runsOf(inputs, keys)) {
      let endless = false;
      for (const one of [plain, withRead]) {
        if (one === null) continue;
        const played = play(one.made.plan, run);
        counts.runs += 1;
        endless ||= played.endless;
        if (played.cut) missed.add(`a play of it was cut off after ${MOST_MOVES} moves`);
        for (const name of played.reached) reached[one === plain ? "store" : "read"].add(name);
        for (const [name, why] of played.wrong) add({ ...one.sites.get(name), why, run });
        if (one === plain && untold(played.stop, plain.made.diagnostics))
          add({ ...stopOf(played.stop, files), run });
      }
      if (!endless) continue;
      // (each further one would take as long)
      missed.add("a play of it does not end");
      break;
    }
    counts.played += 1;
    counts.stores += plain.sites.size;
    counts.reads += withRead?.sites.size ?? 0;
    counts["stores reached"] += reached.store.size;
    counts["reads reached"] += reached.read.size;
    const inOrder = (a, b) =>
      a.path.localeCompare(b.path) || a.line - b.line || nameOf(a).localeCompare(nameOf(b));
    return { finds: [...finds.values()].sort(inOrder), missed: [...missed] };
  };
}
/** A find as a list names it: `store 4`, `read 5 x`, `untold b.tease:7`, `error 6 TSV041`, its line from 1. */
export function nameOf({ question, path, line, text }) {
  const file = path === "main.tease" ? "" : `${path}:`;
  const more = question === "read" || question === "error" ? ` ${text}` : "";
  return `${question} ${file}${line + 1}${more}`;
}
const placeKey = (file, { start, end }) => `${file}:${start.offset}:${end.offset}`;
const pathOf = ({ path }) => path ?? "main.tease";

/** Whether the analysis gave a store a check already. */
function isChecked({ runtimeChecks, coreChecks = {} }, statement) {
  const { partChecks, chosenChecks } = coreChecks;
  return [runtimeChecks, partChecks, chosenChecks].some((checks) => checks?.has(statement));
}

/** Whether a run stopped on a wrong kind where no diagnostic names a line of the stop. */
function untold(stop, diagnostics) {
  if (stop === null || !TYPE_STOPS.has(stop.code) || !stop.span) return false;
  return !diagnostics.some(
    (told) =>
      pathOf(told) === pathOf(stop) &&
      told.span.start.line <= stop.span.end.line &&
      told.span.end.line >= stop.span.start.line,
  );
}
const stopOf = (stop, files) => {
  const { line } = stop.span.start;
  const { source } = files.find(({ path }) => path === pathOf(stop));
  return {
    question: "untold",
    path: pathOf(stop),
    line,
    text: source.split("\n")[line].trim(),
    why: `${stop.code}: ${stop.message}`,
    perCall: false,
  };
};
