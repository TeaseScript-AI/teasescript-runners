// S8c: a value chain at 18 and 42 with a repeat demand, independent or not.
const independent = "let independent = 2\nindependent = 0.25\nrepeat independent {}\n";
export const cases = [17, 41]
  .flatMap((last) =>
    ["", independent].map(
      (between) =>
        `let seed = 1.75\nlet value0 = seed\n${Array.from({ length: last }, (_, k) => `let value${k + 1} = value${k}\n`).join("")}repeat value${last} {}\n${between}repeat value${last} {}\nvalue${last} = 3\nsay "DONE"\nexit\n`,
    ),
  )
  .map((source, i) => [`087-0-${i + 1}`, source]);

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "| `node read-stops.mjs`; `node runtime-read.mjs` | later-demand, independent-proof, duplicate-check and runtime controls |",
      "R/astra-m4-s8c-review-evidence/README.md:17",
    ],
    [
      "SX_HEAVY_MEM=2G sx-queue add --name astra-s8c-read-stops -- timeout 180m node read-stops.mjs",
      "R/astra-m4-s8c-review-evidence/worker/last-checks.sh:3",
    ],
  ],
  sources: 4,
  sha256: "9d92d9dd5e8ae4ef83670ebfb307212bfa41a323626d87e260c7f69817e5ad79",
};
