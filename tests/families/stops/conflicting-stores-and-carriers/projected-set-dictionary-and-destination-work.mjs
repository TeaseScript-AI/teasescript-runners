// projected set/dict/store/alias cases at 4/64/128/256; #1249.
export const cases = [4, 64, 128, 256].flatMap((k) => {
  const lines = (f) => Array.from({ length: k }, (_, i) => f(i)).join("\n");
  const record = (last) =>
    `{${Array.from({ length: k }, (_, i) => `p${i}:${i === k - 1 ? last : "1"}`).join(",")}}`;
  const setup = `let bundle={left:${record("1")},right:${record('"bad"')}}\n`;
  return [false, true].flatMap((reverse) => {
    const elements = Array(k).fill("bundle.left");
    elements.splice(reverse ? 0 : k, 0, "bundle.right");
    const [a, b] = reverse ? ["bundle.right", "bundle.left"] : ["bundle.left", "bundle.right"];
    return [
      ["projected-set", `let result=set[${elements.join(",")}]`],
      ["projected-dict", `let result=dict{${elements.map((e, i) => `"k${i}":${e}`).join(",")}}`],
      ["projected-destinations", lines((i) => `let dest${i}=${a}\ndest${i}=${b}`)],
      [
        "two-alias-literals",
        lines((i) => `let alias${i}=${a}\nlet relay${i}=alias${i}\nlet pair${i}=[relay${i},${b}]`),
      ],
    ].map(([name, body]) => [`${name}/${reverse}/${k}`, `${setup}${body}\nexit\n`]);
  });
});
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    ["python3 make-growth.py", "R/astra-m4-i1249-review-evidence/REPRODUCE.md:16"],
    [
      'node run.mjs "$review_tree" growth.json out/growth-new.jsonl',
      "R/astra-m4-i1249-review-evidence/REPRODUCE.md:18",
    ],
    [
      "node run.mjs <evidence>/head growth-quick.json out/growth-quick.jsonl",
      "R/astra-m4-i1249-review-evidence/jobs.json#<evidence>/5-20261028212728676889041-astra1293-growth-quick.job:4",
    ],
    [
      "node run.mjs <evidence>/base growth.json out/growth-base.jsonl",
      "R/astra-m4-i1249-review-evidence/jobs.json#<evidence>/5-20261028212806895422027-astra1293-growth-base.job:4",
    ],
    [
      "node run.mjs <evidence>/head growth.json out/growth-head.jsonl",
      "R/astra-m4-i1249-review-evidence/jobs.json#<evidence>/5-20261028212806889924098-astra1293-growth-head.job:4",
    ],
  ],
  sources: 32,
  sha256: "2d3419b4586a6b16ae29448680bf2e6370b41e51dbd43282de765cd585fc3c98",
};
