// long-comment -- the contract of `probe.mjs --compare-route --warnings`: what it pairs, counts and prints
// `tools/probe.mjs --compare-route --warnings <base> <head>` (its header gives the exit statuses): two outputs of
// `probe.mjs --route [--run]` for one case file, base and head, read as `--compare-route` reads them (`compare.mjs`).
// Of each case and mode that plans at both, the warnings the head adds and those it drops, paired as `--compare-route`
// pairs diagnostics, by code and place, so a warning kept with another message is neither. A warning is one site per
// case, code, place and message, whichever modes give it. It prints a line per site, cases in the base's order, added
// before dropped: `"<case>" [<modes>]: + TSV041 at main.tease:3:5 «<words>»` (`-` for dropped), the modes that give it
// joined by ` / `, `<words>` the message's first eight words, `…` after them where it has more; then a line per sign,
// code and first words, the most sites first, `+ TSV041 ×10 «<words>»`; then `N cases plan at both in some mode: A
// warnings added in G of them, D dropped in L`. A case or mode only one output holds is not read; `--compare-route`
// names it. It judges nothing.
import { pairedDiagnostics, recordsOf } from "./compare.mjs";

const WORDS = 8;
const json = JSON.stringify;

/** The lines `--compare-route --warnings` prints for two outputs' texts (the header). */
export function warningsChanged(baseText, headText) {
  const base = recordsOf(baseText, "base");
  const head = recordsOf(headText, "head");
  const lines = [];
  const bySign = { "+": { warnings: 0, cases: 0 }, "-": { warnings: 0, cases: 0 } };
  const texts = new Map();
  let planned = 0;
  for (const [name, x] of base) {
    const y = head.get(name);
    if (y === undefined) continue;
    const sites = new Map();
    let both = false;
    for (const [mode, a] of Object.entries(x.route)) {
      const b = Object.hasOwn(y.route, mode) ? y.route[mode] : undefined;
      if (a.outcome !== "plan" || b?.outcome !== "plan") continue;
      both = true;
      const paired = pairedDiagnostics(a, b, 0);
      for (const [sign, list] of [
        ["+", paired.added],
        ["-", paired.lost],
      ]) {
        // (equal warnings at one place are as many sites as the mode that gives the most has)
        const seen = new Map();
        for (const d of list.filter((each) => each.severity === "warning")) {
          const words = firstWords(d.message);
          const key = json([sign, d.code, d.at, d.message]);
          const nth = (seen.get(key) ?? 0) + 1;
          seen.set(key, nth);
          const site = json([key, nth]);
          if (!sites.has(site)) sites.set(site, { sign, code: d.code, at: d.at, words, modes: [] });
          sites.get(site).modes.push(mode);
        }
      }
    }
    if (!both) continue;
    planned += 1;
    for (const sign of ["+", "-"]) {
      const own = [...sites.values()].filter((site) => site.sign === sign);
      if (own.length === 0) continue;
      bySign[sign].cases += 1;
      bySign[sign].warnings += own.length;
      for (const { code, at, words, modes } of own) {
        lines.push(`${json(name)} [${modes.join(" / ")}]: ${sign} ${code} at ${at} «${words}»`);
        const text = json([sign, code, words]);
        texts.set(text, (texts.get(text) ?? 0) + 1);
      }
    }
  }
  const counted = [...texts].sort(([, m], [, n]) => n - m);
  for (const [text, n] of counted) {
    const [sign, code, words] = JSON.parse(text);
    lines.push(`${sign} ${code} ×${n} «${words}»`);
  }
  const [added, dropped] = [bySign["+"], bySign["-"]];
  lines.push(
    `${planned} cases plan at both in some mode: ${added.warnings} warnings added in ${added.cases} of them, ${dropped.warnings} dropped in ${dropped.cases}`,
  );
  return lines;
}

/** A message's first `WORDS` words, with `…` where it has more. */
function firstWords(message) {
  const words = String(message)
    .split(/\s+/u)
    .filter((word) => word !== "");
  return `${words.slice(0, WORDS).join(" ")}${words.length > WORDS ? "…" : ""}`;
}
