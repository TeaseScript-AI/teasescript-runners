// named-parse, named-load and related fixed cases; #1165 (`edges.mjs`).
export const cases = (() => {
  const cases = [
    ["named-parse", "let fallback: integer = 3\nsay fromJson(hostValue, default: fallback)\nexit"],
    ["named-load", 'let fallback: boolean = false\nsay load("key", default: fallback)\nexit'],
    [
      "named-parse-list",
      "let fallback: list[integer] = [3]\nsay fromJson(hostValue, default: fallback)\nexit",
    ],
    [
      "named-load-object",
      'let fallback: object = {amount: 3}\nsay load("key", default: fallback)\nexit',
    ],
    ["unrestricted-element", "let bag: list = [hostValue]\nsay bag\nexit"],
    ["unrestricted-add", "let bag: list = []\nbag.add(hostValue)\nsay bag\nexit"],
    ["own-ingress-store", "let quantity: integer = hostValue\nrepeat quantity {}\nexit"],
    ["same-source", "let quantity: integer = 3\nsay [quantity, quantity]\nexit"],
    ["own-parse", "say fromJson(hostValue, default: false)\nexit"],
    ["untyped-load", 'say load("key", default: null)\nexit'],
    ["boundary-own-read", "say 1 otherwise hostValue\nexit"],
    ["boundary-consumer", "repeat hostValue {}\nexit"],
  ];
  return cases.map(([name, source]) => [name, source]);
})();
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ['node <evidence>/probe/"$kind".mjs "$name" "$mode"', "R/astra-m4-s8b-r6-evidence/job.sh:8"],
  ],
  sources: 12,
  sha256: "03c76ac0fadceac2a19febb5374cc84c2e09a601818f973758dafb9049081700",
};
