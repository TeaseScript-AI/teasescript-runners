// One shard of a play of planted plans (`run.mjs`' header says what is compared), in a checkout `plant.mjs` planted and
// the queue built:
//
//   node tools/kind-twins/play.mjs TREE FAMILY SHARD SHARDS CASES OUT
//
// The scripts are every string of twelve characters or more in the tree's tests, alone and after a prologue, its
// `.tease` files, and the cases of the module CASES (`export const cases`, script by title). SHARDS 0 takes the cases
// alone. Shard SHARD writes `OUT/twins.json`: `{ shard, shards, sources, plans, unplayed, rows, details }`, `unplayed`
// the titles of the cases that gave no plan or no code.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { FAMILIES } from "./families.mjs";
import { twinsOf } from "./plant.mjs";

/** Of a plan's nodes of one kind, how many are planted one at a time, after all of them at once. */
const SINGLES = 12;
/** The details kept per twin and difference; a row counts them all. */
const DETAILS = 4;
/** How each plan is played: from its first answers, from its last, and restored at every stop. */
const PLAYS = { plain: {}, last: { play: "last" }, restored: { restoreAtStops: true } };
/** What a case's place begins with, before its title. */
const CASE = "case: ";

/** Where `child` stands as `field` of `parent`, itself at `at`: a place of the family, or `null` for none to plant. */
function placeOf(family, parent, at, field, child) {
  const rule = family.places.find(
    ({ of, under, field: name, kind }) =>
      name === field &&
      (under === undefined ? of.includes(parent[family.key]) : under === at) &&
      (kind === undefined || child?.[family.key] === kind),
  );
  return rule === undefined ? "node" : rule.place;
}

/**
 * A copy of `plan` with its nodes planted as `pick(node, place)` names them: a twin `{ as, adds }`, or `null` to leave
 * the node.
 */
export function planted(plan, family, pick) {
  const visit = (value, place) => {
    if (Array.isArray(value)) return value.map((item) => visit(item, "node"));
    if (value === null || typeof value !== "object") return value;
    const copy = {};
    for (const [field, child] of Object.entries(value))
      copy[field] =
        field === "span" ? child : visit(child, placeOf(family, value, place, field, child));
    const twin = place !== null && family.isNode(value) ? pick(value, place) : null;
    return twin === null ? copy : { ...copy, [family.key]: twin.as, ...twin.adds };
  };
  return {
    ...plan,
    ...Object.fromEntries(family.within.map((part) => [part, visit(plan[part], "node")])),
  };
}

/** The plantings of `family` whose kinds are `kinds`: `{ row, place, twin(plan) }`, `twin` giving a node's twin or `null`. */
export function plantings(family, kinds) {
  const twins = twinsOf(family, kinds);
  const one = (place, twin, variant, fill) => ({
    row: `${place} ${twin.as}${variant === undefined ? "" : ` ${variant}`}`,
    singles: true,
    twin: (plan) => {
      const adds = fill?.(plan);
      return (node, at) =>
        at === place && node[family.key] === twin.of ? { as: twin.as, adds: adds?.(node) } : null;
    },
  });
  const list = Object.entries(family.planted).flatMap(([place, only]) =>
    twins
      .filter(({ of }) => (Array.isArray(only) ? only.includes(of) : !only?.except.includes(of)))
      .flatMap((twin) =>
        twin.fills === undefined
          ? [one(place, twin)]
          : Object.entries(twin.fills).map(([variant, fill]) => one(place, twin, variant, fill)),
      ),
  );
  const { every } = family;
  const all = new Map(twins.map((twin) => [twin.of, twin]));
  list.push({
    row: "every",
    singles: false,
    twin: (plan) => {
      const filled = new Map(
        [...all].map(([of, { as, fills }]) => [of, { as, adds: fills?.[every.fill](plan) }]),
      );
      return (node, at) => {
        const kind = node[family.key];
        const twin = filled.get(kind);
        if (
          twin === undefined ||
          every.except.some((e) => e.kind === kind && (e.place ?? at) === at)
        )
          return null;
        return { as: twin.as, adds: twin.adds?.(node) };
      };
    },
  });
  return list;
}

/** `pick` for the `only`th node it takes, or for all where `only` is `null`; `met()` tells how many it takes. */
export function counted(pick, only) {
  let met = 0;
  return {
    pick: (node, place) => {
      const twin = pick(node, place);
      if (twin === null) return null;
      met += 1;
      return only === null || only === met - 1 ? twin : null;
    },
    met: () => met,
  };
}

const text = (value) =>
  JSON.stringify(value, (_key, x) => (x instanceof Map || x instanceof Set ? [...x] : x));

/** The surroundings of the first difference of `a` and `b`. */
function apart(a, b) {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  return [a, b].map((side) => side.slice(Math.max(0, at - 120), at + 160));
}

/** The scripts of `tree` and of `cases`, each once, by its text, with where it stands. */
function sourcesOf(tree, cases, corpus) {
  const sources = new Map(
    Object.entries(cases).map(([title, script]) => [script, `${CASE}${title}`]),
  );
  if (!corpus) return [...sources];
  const add = (script, from) =>
    sources.has(script) || sources.set(script, path.relative(tree, from));
  const files = (folder, each) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const at = path.join(folder, entry.name);
      if (!entry.isDirectory()) each(at);
      else if (entry.name !== "node_modules" && entry.name !== "dist") files(at, each);
    }
  };
  const strings =
    /"((?:[^"\\\n]|\\.){12,})"|'((?:[^'\\\n]|\\.){12,})'|`((?:[^`\\$]|\\.|\$(?!\{)){12,})`/gu;
  for (const folder of ["compiler-javascript", "runtime", "plan", "helpers"])
    files(path.join(tree, "tests", folder), (file) => {
      if (!file.endsWith(".ts")) return;
      for (const [, double, single, template] of readFileSync(file, "utf8").matchAll(strings)) {
        let script;
        try {
          script =
            template === undefined
              ? JSON.parse(`"${(double ?? single.replace(/"/gu, '\\"')).replace(/\\'/gu, "'")}"`)
              : template.replace(/\\([`$\\])/gu, "$1");
        } catch {
          continue;
        }
        add(script, file);
        add(`global h = 1\nglobal g = 0\n${script}\nexit`, file);
      }
    });
  files(tree, (file) => {
    if (file.endsWith(".tease")) add(readFileSync(file, "utf8"), file);
  });
  return [...sources];
}

/** What of `tree`'s build a play needs. */
async function engineOf(tree) {
  const at = (file) => import(pathToFileURL(path.join(tree, "dist", file)).href);
  const { compileSource, adoptMark } = await at("src/compiler.js");
  const { generateJavaScript } = await at("src/compiler/javascript/generate.js");
  const { playGenerated } = await at("tests/helpers/generated-play/generated-play.js");
  const { planWaits } = await at("src/plan/waits.js");
  const { resumePlaces } = await at("src/plan/resume-rows.js");
  const { instructionDraws, drawsByEffect, drawsTimerDuration } = await at(
    "src/plan/instruction-draws.js",
  );
  const { continuationAnalysis } = await at("src/plan/continuation-analysis.js");
  const { heldRootWrites, callFixedReferences } = await at("src/plan/held-roots.js");
  const thrown = (error) => `!${error.name}: ${error.message}`;
  const settled = (work) => {
    try {
      return work();
    } catch (error) {
      return thrown(error);
    }
  };
  return {
    compile: (script) => {
      try {
        return compileSource(script).plan;
      } catch {
        return null;
      }
    },
    adoptMark,
    facts: (plan) =>
      settled(() =>
        text({
          waits: planWaits(plan),
          places: [...resumePlaces(plan, planWaits(plan))],
          continuation: continuationAnalysis(plan),
          draws: plan.instructions.map((one) => [
            instructionDraws(one),
            drawsByEffect(one),
            drawsTimerDuration(one),
          ]),
        }),
      ),
    held: (plan) =>
      settled(() => text({ held: heldRootWrites(plan), fixed: callFixedReferences(plan) })),
    code: (plan, form) =>
      settled(() => {
        const { module, table } = generateJavaScript(plan, form);
        // (a digest of the plan stands in the module)
        return `${module}\n${text(table)}`.replace(/[0-9a-f]{64}/gu, "H");
      }),
    play: async (plan, how) => {
      const events = [];
      try {
        const { ended } = await playGenerated({ plan, events, end: { answers: 60 }, ...how });
        return text([ended, events]);
      } catch (error) {
        return `${thrown(error)} after ${text(events)}`;
      }
    },
  };
}

const NEW_ROW = () => ({
  programs: 0,
  nodes: 0,
  plants: 0,
  facts: 0,
  held: 0,
  code: 0,
  debug: 0,
  refused: 0,
  threw: 0,
  played: 0,
  differs: 0,
  unplanted: 0,
  reasons: {},
});

async function shard({ tree, family, kinds, shard, shards, cases }) {
  const engine = await engineOf(tree);
  const sources = sourcesOf(tree, cases, shards > 0);
  const own = shards > 0 ? sources.filter((_, index) => index % shards === shard) : sources;
  const all = plantings(family, kinds);
  const rows = Object.fromEntries(all.map(({ row }) => [row, NEW_ROW()]));
  const details = [];
  const unplayed = [];
  let plans = 0;
  for (const [script, from] of own) {
    const plan = engine.compile(script);
    const code = plan ? engine.code(plan) : "!";
    if (code.startsWith("!")) {
      if (from.startsWith(CASE)) unplayed.push(from.slice(CASE.length));
      continue;
    }
    plans += 1;
    const before = {
      facts: engine.facts(plan),
      held: engine.held(plan),
      debug: engine.code(plan, { form: "debug" }),
    };
    const plays = {};
    for (const planting of all) {
      const row = rows[planting.row];
      const pick = planting.twin(plan);
      const total = counted(pick, -1);
      planted(plan, family, total.pick);
      const met = total.met();
      if (met === 0) continue;
      row.programs += 1;
      row.nodes += met;
      const singles = planting.singles && met > 1 ? Math.min(met, SINGLES) : 0;
      if (planting.singles) row.unplanted += Math.max(0, met - SINGLES);
      for (const only of [null, ...Array.from({ length: singles }, (_, index) => index)]) {
        const copy = planted(plan, family, counted(pick, only).pick);
        engine.adoptMark(copy, plan);
        row.plants += 1;
        const note = (what, more) => {
          if (
            details.filter((one) => one.row === planting.row && one.what === what).length < DETAILS
          )
            details.push({
              row: planting.row,
              what,
              from,
              only,
              script: script.slice(0, 1500),
              ...more,
            });
        };
        const facts = engine.facts(copy);
        if (facts !== before.facts) {
          row.facts += 1;
          note("facts", { apart: apart(before.facts, facts) });
        }
        const held = engine.held(copy);
        if (held !== before.held) {
          row.held += 1;
          note("held", { apart: apart(before.held, held) });
        }
        const after = engine.code(copy);
        if (after === code) {
          const debug = engine.code(copy, { form: "debug" });
          if (debug !== before.debug) {
            row.debug += 1;
            note("debug", { apart: apart(before.debug, debug) });
          }
          if (facts === before.facts) continue;
        } else row.code += 1;
        if (after.startsWith("!")) {
          const refused = after.startsWith("!GenerationRefused");
          row[refused ? "refused" : "threw"] += 1;
          const reason = after
            .slice(1, 90)
            .replace(/\d+/gu, "N")
            .replace(/'[^']*'/gu, "'…'");
          row.reasons[reason] = (row.reasons[reason] ?? 0) + 1;
          note(reason, { after: after.slice(0, 300) });
          continue;
        }
        if (after !== code) note("code", { apart: apart(code, after) });
        let differs = false;
        for (const [name, how] of Object.entries(PLAYS)) {
          plays[name] ??= await engine.play(plan, how);
          const played = await engine.play(copy, how);
          if (played === plays[name]) continue;
          differs = true;
          note("play", { how: name, apart: apart(plays[name], played) });
        }
        row.played += 1;
        if (differs) row.differs += 1;
      }
    }
  }
  return { shard, shards, sources: own.length, plans, unplayed, rows, details };
}

if (import.meta.main) {
  const [tree, name, at, of, casesFile, out] = process.argv.slice(2);
  const family = FAMILIES[name];
  if (family === undefined || out === undefined) {
    process.stderr.write(
      `usage: node tools/kind-twins/play.mjs TREE ${Object.keys(FAMILIES).join("|")} SHARD SHARDS CASES OUT\n`,
    );
    process.exit(2);
  }
  // The planted model's own support lists the kinds, so that the plays and the plants know the same ones.
  const support = readFileSync(path.join(tree, "src/kind-twins-support.ts"), "utf8");
  const twins = Object.values(JSON.parse(/ = (\{.*\});$/mu.exec(support)[1]));
  const kinds = [...new Set(twins.map(([kind]) => kind))];
  const { cases } = await import(pathToFileURL(path.resolve(casesFile)).href);
  const result = await shard({ tree, family, kinds, shard: Number(at), shards: Number(of), cases });
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "twins.json"), JSON.stringify(result));
  process.stdout.write(
    `${JSON.stringify({ shard: result.shard, sources: result.sources, plans: result.plans })}\n`,
  );
}
