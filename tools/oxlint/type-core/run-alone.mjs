/**
 * Refuses a run of a type-core check module by itself, which would exit 0 having checked nothing (#6076): with
 * `meta.main`, prints how the check runs and sets exit status 2; imported, as `run.mjs` does, it does nothing.
 */
export function refuseRunAlone(meta, name) {
  if (!meta.main) return;
  console.error(
    `${name}: this file only exports its check; run it with node tools/oxlint/run.mjs --type-core ${name}`,
  );
  process.exitCode = 2;
}
