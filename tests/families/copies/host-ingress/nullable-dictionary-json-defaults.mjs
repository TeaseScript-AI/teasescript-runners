// captured let parcel: dict[string, integer]? = fromJson(hostValue, default: null, files: false) say "complete" exit;
// #1253.
export const cases = [
  [
    "original-1",
    'let parcel: dict[string, integer]? = fromJson(hostValue, default: null, files: false)\nsay "complete"\nexit',
  ],
  [
    "original-2",
    'let parcel = fromJson(hostValue, default: dict {"a": 1}, files: false)\nsay "complete"\nexit',
  ],
];

export const checks = ["publication"];

// the globals the recorded run passed
export const globals = ["hostValue"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node union-selection.mjs <tree>",
      "R/astra-m4-i1253-review-evidence/queue-logs/2-20261028122503404113838-astra-i1253-union-selection.log:1",
    ],
  ],
  sources: 2,
  sha256: "627ad9a2b158b4cac294b13954c16238066bc7a80d6f94329b71a5a83e9a4f6d",
};
