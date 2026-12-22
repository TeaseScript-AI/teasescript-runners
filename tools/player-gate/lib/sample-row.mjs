// The JSON line `drive.mjs` appends for each sample, which `parseRow` (`records.mjs`) reads against its scenario's
// shape.
import { HOST_POLICY } from "./host.mjs";

/**
 * The row of one sample of `cell` on `build` (`{ playerApp, commit }`): the cell's axes, the run's facts, whether the
 * scenario's `result` is ok, and that result.
 */
export const sampleRow = ({ cell, sample, build, version, battery, result }) => ({
  ...cell,
  sample,
  build: build.playerApp ?? "dist/player-app",
  commit: build.commit,
  version,
  battery,
  hostPolicy: HOST_POLICY,
  ok: result.ok === true,
  result,
});
