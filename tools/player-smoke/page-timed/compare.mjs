// The baseline's comparison (`baseline.mjs compare`), apart from the phone: a measurement's figures against the baseline
// file's limits, and the verdict of one call from its measurements. The baseline file (`baseline.json`) holds, for each
// kind (`figures.mjs`) and figure (`reaction`, `effect`), its `median` over the sittings' medians, its `spread` between
// them (greatest − least) and its `margin`; a figure's limit is median + margin. A measurement is `{ failure, browser,
// battery, kinds }`, `kinds` as `figures.mjs`' `byKind`.
import { KINDS } from "./figures.mjs";

/** Each verdict's exit status; 1 is the tool's own fault and 2 a usage error. */
export const STATUS = { within: 0, above: 3, "browser-changed": 4, failed: 5 };
const FIGURES = ["reaction", "effect"];
const major = (version) => /^(\d+)\./u.exec(version ?? "")?.[1] ?? null;

/** Why `baseline` is not a baseline file's content, or null: its figures name exactly the fixture's kinds (`KINDS`). */
export function malformedBaseline(baseline) {
  if (baseline === null || typeof baseline !== "object") return "not a JSON object";
  for (const key of ["commit", "loaded", "browser"])
    if (typeof baseline[key] !== "string") return `no string ${key}`;
  if (major(baseline.browser) === null)
    return `browser ${JSON.stringify(baseline.browser)} has no major version`;
  const named = Object.keys(baseline.figures ?? {});
  const fixture = new Set(Object.values(KINDS));
  if (named.length !== fixture.size || !named.every((kind) => fixture.has(kind)))
    return `figures for ${JSON.stringify(named)}, not for ${JSON.stringify([...fixture])}`;
  for (const [kind, figures] of Object.entries(baseline.figures))
    for (const figure of FIGURES)
      for (const key of ["median", "margin"])
        if (!Number.isFinite(figures?.[figure]?.[key]))
          return `no number figures.${kind}.${figure}.${key}`;
  return null;
}

/**
 * `measurement`'s kinds with each figure's `limit` and whether its median is `above` it, and `above`: whether any is.
 * A kind the baseline has and the measurement lacks has no figures and counts as no turn played (`count` 0).
 */
export function judged(measurement, baseline) {
  const kinds = {};
  let above = false;
  for (const [kind, limits] of Object.entries(baseline.figures)) {
    const own = measurement.kinds?.[kind];
    kinds[kind] = { count: own?.count ?? 0 };
    for (const figure of FIGURES) {
      const limit = Math.round((limits[figure].median + limits[figure].margin) * 10) / 10;
      const spread = own?.[figure] ?? null;
      const over = spread !== null && spread.median > limit;
      above ||= over;
      kinds[kind][figure] = spread === null ? null : { ...spread, limit, above: over };
    }
  }
  return { ...measurement, kinds, above };
}

/** Whether one figure of one kind is above its limit in both `first` and `second` (`judged`'s). */
const confirmed = (first, second) =>
  Object.keys(first.kinds).some((kind) =>
    FIGURES.some((figure) => first.kinds[kind][figure]?.above && second.kinds[kind][figure]?.above),
  );

/**
 * One call's verdict against `baseline`, measuring with `measure(n)` (n = 1, 2): a failure wins; then a browser whose
 * major version differs from the baseline's; then the comparison, where a first measurement above the baseline is
 * measured again and is `above` only where the same figure is above in both. Returns `{ verdict, failure, browser,
 * measurements }`, `browser` the last measurement's. Throws where a measurement that played has no browser version.
 */
export async function compare(baseline, measure) {
  const measurements = [];
  const verdict = (name, failure = null) => ({
    verdict: name,
    failure,
    browser: measurements.at(-1).browser,
    measurements,
  });
  for (let n = 1; n <= 2; n++) {
    const measurement = judged(await measure(n), baseline);
    measurements.push(measurement);
    if (measurement.failure !== null) return verdict("failed", measurement.failure);
    if (major(measurement.browser) === null)
      throw new Error(
        `measurement ${n} read no Chrome version (${JSON.stringify(measurement.browser)})`,
      );
    if (major(measurement.browser) !== major(baseline.browser)) return verdict("browser-changed");
    if (!measurement.above) return verdict("within");
  }
  return verdict(confirmed(measurements[0], measurements[1]) ? "above" : "within");
}
