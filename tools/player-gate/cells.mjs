// The cells `drive.mjs` can run: one value of each axis, which every row it writes names.

const AXES = {
  scenario: [
    "session",
    "sessionInstrumented",
    "aa",
    "taps",
    "keepHandler",
    "keepCompletion",
    "keepDurable",
    "demo",
    "keys",
  ],
  script: ["CelebWorship", "DisciplineClinic", "demo", "answer-flight"],
  route: ["source"],
  backend: ["main", "worker"],
  engine: ["chromium", "firefox", "webkit", "pixel"],
};

/** Throws when `cell` has a value outside the axes, naming the axis. */
export function requireCell(cell) {
  for (const [axis, values] of Object.entries(AXES))
    if (!values.includes(cell[axis]))
      throw new Error(`'${cell[axis]}' is no value of the axis '${axis}'`);
}
