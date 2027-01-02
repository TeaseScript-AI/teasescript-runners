// 1 fixed written span source input; #1165.
export const cases = (() => {
  const source = "let reading = 2.75\nlet samples: list[integer] = [0]\nsamples = [reading]\nexit";
  return [["source", source]];
})();
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["node <evidence>/probe/written-span.mjs", "R/astra-m4-s8b-r7-evidence/scripts/controls.sh:8"],
  ],
  sources: 1,
  sha256: "e0090436291983b89e18d6f2a1132bb780fc147522b14c088a0a48420a84419b",
};
