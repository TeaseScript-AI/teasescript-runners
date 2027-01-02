// captured let value: integer? = hostValue if value != null { let local = value repeat local {} }; #1165.
export const cases = [
  [
    "original-1",
    "let value: integer? = hostValue\nif value != null { let local = value\nrepeat local {} }\nexit",
  ],
  [
    "original-2",
    "let value: list[integer]? = hostValue\nif value != null { let local = {rows: value}\nsay local.rows.first }\nexit",
  ],
  [
    "original-3",
    "function use(v: integer?) { if v != null { let local = v\nrepeat local {} } }\nuse(3)\nuse(null)\nexit",
  ],
];

export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "| `node geometry.mjs`; `node shared-index.mjs` | allowance and both shared builds |",
      "R/astra-m4-s8c-review-evidence/README.md:18",
    ],
    ["node shared-index.mjs", "R/astra-m4-s8c-review-evidence/worker/last-checks.sh:4"],
  ],
  sources: 3,
  sha256: "782bd2614c5283313c25b8f641a6bcea15963ad59e19f917dd53ce67f8a9adaf",
};
