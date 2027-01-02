// the written domain at every level through copies and cycles (S9b's shape 2): 11 written types, held in a field, a
// nested field, an element, behind an empty or null intermediate or a projection, reached through one copy, a chain, a
// fan-out, a cycle or a self store, with nothing, a fitting, wrong, null, host or host-list content stored at the
// copy's field, read or not (`gen-domains.py`; F1's third corpus's fixture, family and case lists not copied).
export const cases = (() => {
  const TYPES = [
    ["integer", "1"],
    ["integer?", "null"],
    ["null", "null"],
    ["number", "1.5"],
    ["list", "[1]"],
    ["list[integer]", "[1]"],
    ["list[integer?]", "[null]"],
    ["list[integer | string]", '["s"]'],
    ["list[list[integer]]", "[[1]]"],
    ["object", "{v: 1}"],
    ["string | integer", '"s"'],
  ];
  // how the written binding reaches the record whose field the copies carry
  const HOLDERS = [
    ["field", ["let root = {f: typed, g: 1}"]],
    ["nested", ["let root = {h: {f: typed}}"]],
    ["element", ["let root = {f: [typed]}"]],
    ["empty-intermediate", ["let mid = {}", "mid = {f: typed}", "let root = mid"]],
    ["null-intermediate", ["let mid = null", "mid = {f: typed}", "let root = mid"]],
    ["projection", ["let wrap = {r: {f: typed}}", "let root = wrap.r"]],
  ];
  const FIELD = { nested: "h.f" };
  const COPIES = [
    ["one", ["let a = root"]],
    ["chain", ["let a0 = root", "let a1 = a0", "let a = a1"]],
    ["fan-out", ["let a = root", "let b = root"]],
    ["cycle", ["let a = root", "let b = a", "a = b"]],
    ["self", ["root.q = root", "let a = root.q"]],
  ];
  const STORES = [
    ["nothing", null],
    ["fitting", "VALUE"],
    ["wrong", '"wrong"'],
    ["null", "null"],
    ["host", "hostValue"],
    ["list-host", "[hostValue]"],
  ];
  const cases = [];
  for (const [type, value] of TYPES)
    for (const [holder, made] of HOLDERS)
      for (const [copy, lines] of COPIES)
        for (const [store, stored] of STORES)
          for (const read of [true, false]) {
            const field = FIELD[holder] ?? "f";
            const body = [`let typed: ${type} = ${value}`, ...made, ...lines];
            if (stored !== null)
              body.push(
                `a.${field}${holder === "element" ? "[0]" : ""} = ${stored === "VALUE" ? value : stored}`,
              );
            // a read at the copy's field, as an author's would be, or none
            if (read) body.push(`let seen = a.${field}`);
            body.push("exit");
            cases.push([
              `${type} | ${holder} | ${copy} | ${store} | ${read ? "read" : "unread"}`,
              body.join("\n") + "\n",
            ]);
          }
  return cases;
})();

// the globals the recorded run passed
export const globals = ["hostValue", "hostInit"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node corpus.mjs $PWD/base $PWD/head 0/1 corpus.json shapes1.json shapes2.json shapes3.json shapes4.json shapes5.json domains.json rv-cases.json",
      "<evidence>/review/r3/report.md:90",
    ],
  ],
  sources: 3840,
  sha256: "e1829b4eb246b5e90fbe26389a53199ad3174d5710d363095aeb03e431edef75",
};
