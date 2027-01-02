// G3 part 1: it replays a publication probe's additional, choice and valued-choice cases, and corrects the nullable-list
// case of `nested-carrier-selection-and-copy-product.mjs`'s run; the spot cases it sampled come from another run.

// The choice and valued-choice carriers: each leaf at depth 2, 3 and 5, each without and with a rejected write to
// the copy; a carrier differs only in how it wraps a level, its temporaries' prefix, the rejected text and the name.
const carriers = (item, temp, wrong, name) =>
  ["1", "seed", "hostValue", "null"].flatMap((leaf) =>
    [2, 3, 5].flatMap((depth) =>
      [false, true].map((rejected) => {
        let tree = `{q: ${leaf}}`;
        for (let i = 1; i < depth; i++) tree = `{q: [${item(tree)}]}`;
        const lines = ["let seed: integer = 1", `let tree = [${item(tree)}]`];
        for (let i = 0; i < depth; i++)
          lines.push(`let ${temp}${i} = (askChoice ${i ? temp + (i - 1) : "tree"}).q`);
        lines.push(
          `let copy = ${temp}${depth - 1}`,
          ...(rejected ? [`copy = ${wrong}`] : []),
          "say copy",
          "exit\n",
        );
        return [name(leaf, depth, rejected), lines.join("\n")];
      }),
    ),
  );
const nested = (leaf, depth, rejected) =>
  `nested-${rejected ? "rejected-" : ""}${leaf}-${depth}-choice-staged`;
const valued = (leaf, depth, rejected) =>
  `valued-choice-${leaf}-${depth}-${rejected ? "True" : "False"}`;
export const cases = [
  [
    "nullable-list-copy-own-syntax-corrected",
    "let src: list[integer?] = [1, null]\nlet box = {q: [src]}\nlet copy = box.q[0]\ncopy.add(2)\nsay copy[0]\nexit\n",
  ],
  ...carriers((t) => t, "part", '"wrong"', nested),
  ...carriers((t) => `{text: "Pick", value: ${t}}`, "step", '"bad"', valued),
];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node builder-probe/publication.mjs <tree>/dist <cases.json> <output.jsonl>",
      "R/astra-m4-g3-p1-review-evidence/README.md:20, R/astra-m4-g3-p1-review-evidence/README.md:21",
    ],
  ],
  sources: 73,
  sha256: "d44270000a4c9ff55469425eb96c45c2a6b8687ba8d30f67b763d19bbee28a37",
  dropped: [
    [
      "41dc44da92ee9a940d21f1baf0be7449056726593bfbdc134af9291f6b08106c",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "864125a670be37ecfdb5b40a614489d452bdf76ad0ac12533727f9c4bbbb0532",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "e6f74cf70ddbabedfe91f98133ae56df53cc7e55d9435f1342498bc971db21db",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "16cb0e80392d9ef3c4b0fc7989e5c6af5639f1355bff9625f2a9b48a9a7e176e",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "ac190967bd1c7a8db6628ccc558c2053428dca35cc302f93338e2113fb74cf1b",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "f4e0b676f4653c30e2e2ae8bd519d7ba20b952ab557c838e2b4fe3c5da43d916",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "b580fded78b7bfe108c2d67ed94ad3246c6249981ccf2fc125c30cbb893743ed",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "599cdf9a5438857e98a768ec3b1645b6e6a14c5bd15d3c744bcba38c53cb69c0",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "0a409d4ad414b8a2ec28cc679f96aa96e2cae85ab91a0181f2c9210dec6c7b97",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "16d1edc1d72aeecdc5a92cbf0f88ae64311a74e90fe46046f0e6de93c2c6c2d3",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "47de444477aee041ea9358322a1531332183eb252918c5814a76c5453960af0c",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "965bf7d4a4b40329e6a1fc833f2a33bb25cf3181bf59025c9a8e8c4d38d156ae",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "61742553bc189fac5ff43a3456fa0c8c562a113270d168a1cf093fd35e8ab96a",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "6cdcccef4abe3285fce6d98180dde498da62c4eb77178b0669cc81012f76b1d1",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "cf729e1768a97afb29e5973da6f62e0bef591bac30f80801f5ea46f28c09e80e",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "5aa34b9796424f3a2d47a290bb4af237484798421f87569737c5d5cff475c671",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "a23a2f808a3a204826b21cec66278146fd894d77b539f83f0372b2b92e20fd8f",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "a85152517bed5793cd28f12af09ff2a6fa761b26721f01127c91cfe9b52cdbdd",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "a8d567ae55fcf30f533ef4f0fab1635e2631d5ff82113a35088c38786851a20b",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "ede2bfdde3c824e809d337c54329915c0ae67396ea6815fb62c480286f62428f",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "f909b2ea2cdd8d4e77f1888078fd8524db753893fe8a22c5cef57694c65bd43b",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "54a5b5d893715aae216e39d70c10afdf061757a70a1a9d4128e511e690e175ee",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "d55ae89a56ab86e6e43ee40c2d090fb5bc23d9d94a947c37595b5fb1ccdebf43",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
    [
      "085d92f68a440be7dbbb95eaea7a0255e4bc5833bf53ef996770d4cf41cef871",
      "Unsupported syntax in an acknowledged invalid generator attempt, not the intended type-error condition. Main rejects TSP032.",
    ],
  ],
};
