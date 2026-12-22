/*
 * long-comment -- invariant: what the list holds, how a listed scenario runs, and how to count the list
 * The browser smoke's scenarios that do not pass since the type core became the compiler's checker (#5692), in the
 * form `tests/helpers/core-refusals.ts` lists the tests (#5762): each scenario by its name (`PLAYER_SMOKE_ONLY`'s), a
 * script it plays that gets `TSC014` (`package`: a test package, `waiting`: a waiting fixture, `dev`: a development
 * scenario), and the issue whose landing lifts that refusal. A listed scenario is left out
 * of the verdict while one of its scripts still gets `TSC014` (`script-refusal.mjs`), without running; once none does,
 * it runs and fails the smoke either way. One literal array, read as text; by issue:
 * `rg -o 'issue: [0-9]+' tools/player-smoke/core-refusals.mjs | sort | uniq -c | sort -rn`.
 */
// prettier-ignore
const LISTED = [
];

const LIST_FILE = "tools/player-smoke/core-refusals.mjs";

const SCRIPT = /^(package|waiting|dev) [a-z][a-z0-9-]*$/u;

/**
 * The entries of each listed scenario, by name; throws where an entry names none of `names`, names its script in no
 * form above, or repeats a scenario's script.
 */
export function listedEntries(names, listed = LISTED) {
  const known = new Set(names);
  const entries = new Map();
  for (const entry of listed) {
    const { scenario, script } = entry;
    if (!known.has(scenario))
      throw new Error(`${LIST_FILE} lists ${scenario}, which names no scenario of the smoke`);
    if (!SCRIPT.test(script))
      throw new Error(
        `${LIST_FILE} lists ${scenario} with the script "${script}", of no known kind`,
      );
    const own = entries.get(scenario) ?? [];
    if (own.some((other) => other.script === script))
      throw new Error(`${LIST_FILE} lists ${scenario}'s ${script} twice`);
    entries.set(scenario, [...own, entry]);
  }
  return entries;
}

/**
 * Runs `run`, the scenario `name` with its list `entries` (none where it is not listed), and gives the entries it is
 * left out under: each whose script `refusal` still finds refused (its message as `refused`), without running. A listed
 * scenario none of whose scripts is refused runs, and throws whether it passes or fails.
 */
export async function runListed(name, entries, run, refusal) {
  if (entries === undefined) {
    await run();
    return [];
  }
  const refused = [];
  for (const entry of entries) {
    const message = await refusal(entry.script);
    if (message !== null) refused.push({ ...entry, refused: message });
  }
  if (refused.length > 0) return refused;
  await run();
  const issues = [...new Set(entries.map(({ issue }) => `#${issue}`))].join(", ");
  throw new Error(`${name}: listed under ${issues} in ${LIST_FILE} but passes: remove its entry`);
}

/**
 * The failure of a list that has gone stale: each entry whose script `refusal` no longer finds refused, as it stands in
 * the list, for its pull request to remove; null where every listed script is still refused. Compiles each script once.
 */
export async function staleEntriesText(refusal, listed = LISTED) {
  const compiles = new Map();
  for (const { script } of listed)
    if (!compiles.has(script)) compiles.set(script, (await refusal(script)) === null);
  const stale = listed.filter(({ script }) => compiles.get(script));
  if (stale.length === 0) return null;
  const lines = stale.map(
    ({ scenario, script, issue }) =>
      `  { scenario: "${scenario}", script: "${script}", issue: ${issue} },`,
  );
  return `${LIST_FILE}: remove these entries, whose script no longer gets TSC014:\n${lines.join("\n")}`;
}

/** The PASS or FAIL line's account of the left-out entries (`runListed`'s), by issue; empty where none was. */
export function leftOutText(leftOut) {
  if (leftOut.length === 0) return "";
  const byIssue = new Map();
  for (const { scenario, issue } of leftOut) {
    const names = byIssue.get(issue) ?? [];
    if (!names.includes(scenario)) names.push(scenario);
    byIssue.set(issue, names);
  }
  const scenarios = new Set(leftOut.map(({ scenario }) => scenario)).size;
  const issues = [...byIssue].sort(([a], [b]) => a - b);
  return `; left out ${scenarios} listed in ${LIST_FILE}: ${issues
    .map(([issue, names]) => `#${issue} ${names.join(", ")}`)
    .join("; ")}`;
}
