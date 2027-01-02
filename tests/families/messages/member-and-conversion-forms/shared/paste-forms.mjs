// The programs #1241's and #1310's paste runs built from a list's join and from list additions, at each use, which
// three of the runs' generators replay.

// the paste runs' uses, each a program around `@`
const USES = {
  say: "say @\nexit\n",
  declaration: "let v = @\nsay v\nexit\n",
  "string declaration": "let v: string = @\nexit\n",
  "integer declaration": "let v: integer = @\nexit\n",
  "number declaration": "let v: number = @\nexit\n",
  "boolean declaration": "let v: boolean = @\nexit\n",
  "list[string] declaration": "let v: list[string] = @\nexit\n",
  "list[integer] declaration": "let v: list[integer] = @\nexit\n",
  "text store": 'let v = "x"\nv = @\nexit\n',
  "text join": 'say "a" + @\nexit\n',
  "text argument": "function show(p: string) {\n  say p\n}\nshow(@)\nexit\n",
  interpolation: 'say "${@}"\nexit\n',
  receiver: "say @.length\nexit\n",
  "untyped argument": "function show(p) {\n  say p\n}\nshow(@)\nexit\n",
  "untyped returned argument":
    "function id(p) {\n  return p\n}\nlet w: string = id(@)\nsay w\nexit\n",
  "interpolation divisor": 'say 1 / toInteger("${@}", default: 1)\nexit\n',
  sum: "say @ + 1\nexit\n",
  product: "say 2 * @\nexit\n",
  comparison: "say @ > 2\nexit\n",
  negation: "say not @\nexit\n",
  logic: "say @ and true\nexit\n",
  "integer argument": "function count(p: integer) {\n  say p\n}\ncount(@)\nexit\n",
  condition: 'if @ {\n  say "yes"\n}\nexit\n',
  element: "let ws = [@]\nsay ws.length\nexit\n",
  count: 'repeat @ {\n  say "x"\n}\nexit\n',
  wait: "wait @\nexit\n",
  iteration: "for v in @ {\n  say v\n}\nexit\n",
  "range bound": "for i in 1..@ {\n  say i\n}\nexit\n",
  "object store": 'let o = {n: "x"}\no = @\nexit\n',
  "untyped variable's trim": "let v = @\nsay v.trim()\nexit\n",
  "untyped trim argument": "function use(p) {\n  say p.trim()\n}\nuse(@)\nexit\n",
  "untyped sum argument": "function count(p) {\n  return p + 1\n}\nsay count(@)\nexit\n",
  "untyped compound": 'let v = @\nv += "x"\nsay v\nexit\n',
  "untyped compound argument": 'function f(p) {\n  p += "x"\n  say p\n}\nf(@)\nexit\n',
  fallback: "let n: integer? = null\nsay n otherwise @\nexit\n",
  default: 'let ys = ["x"]\nsay ys.get(9, default: @)\nexit\n',
  divisor: "say 1 / @\nexit\n",
  "literal divisor": "say 1 / [@][0]\nexit\n",
  "property divisor": "say 1 / ({n: @}).n\nexit\n",
};
// the uses the mutant run compiled without globals, its form not compiling
const UNCOMPILED = new Set([
  "string declaration",
  "integer declaration",
  "number declaration",
  "boolean declaration",
  "list[string] declaration",
  "list[integer] declaration",
  "text store",
  "sum",
  "product",
  "comparison",
  "negation",
  "logic",
  "text join",
  "text argument",
  "integer argument",
  "condition",
  "count",
  "wait",
  "iteration",
  "range bound",
  "object store",
  "divisor",
  "literal divisor",
  "property divisor",
]);
const pasted = (name, source, uncompiled) => (uncompiled ? [name, source, []] : [name, source]);

// a list's join of each item type, the list alone or a property, at each use: `uses` lists them, or gives them from the
// item type's place (0 to 4) and the shape's (0 the list, 1 the property)
export const joins = (uses, mutant = false) =>
  [
    ["text", '"a"'],
    ["integer", "1"],
    ["number", "1.5"],
    ["boolean", "true"],
    ["duration", "1 s"],
  ].flatMap(([type, item], typePlace) =>
    [
      [`join of ${type}`, `let items = [${item}]`, "items.join()"],
      [`nested join of ${type}`, `let box = {items: [${item}]}`, "box.items.join()"],
    ].flatMap(([subject, declaration, join], shape) =>
      (typeof uses === "function" ? uses(typePlace, shape) : uses).map((use) =>
        pasted(
          `${subject} at ${use}/${join}`,
          `${declaration}\n${USES[use].replaceAll("@", join)}`,
          mutant && UNCOMPILED.has(use),
        ),
      ),
    ),
  );

// a list operation at each use, an operator's operand in parentheses; where it has one, its `add` form as well, the
// call just before the line that uses the list
const PARENTHESIZED = {
  receiver: "say (@).length\nexit\n",
  sum: "say (@) + 1\nexit\n",
  product: "say 2 * (@)\nexit\n",
  "text join": 'say "a" + (@)\nexit\n',
  divisor: "say 1 / (@)\nexit\n",
};
const range = "((1..3).toList())";
export const additions = (uses, mutant = false) =>
  [
    // [subject, the list's item, the operation, its add form, a declared type that takes it]
    ["list of text + text", '"a"', 'xs + ["a"]', 'xs.add("a")', "list[string]"],
    ["list of integer + integer", "1", "xs + [1]", "xs.add(1)", "list[integer]"],
    ["integer + list of integer", "1", "[1] + xs", null, "list[integer]"],
    ["list of number + integer", "1.5", "xs + [1]", "xs.add(1)", null],
    ["integer + list of number", "1.5", "[1] + xs", null, null],
    ["list of number + number", "1.5", "xs + [1.5]", "xs.add(1.5)", null],
    ["number + list of number", "1.5", "[1.5] + xs", null, null],
    ["list + range", "1", `xs + ${range}`, null, "list[integer]"],
    ["range + list", "1", `${range} + xs`, null, "list[integer]"],
  ].flatMap(([subject, item, operation, add, typed]) =>
    uses(typed).flatMap((use) => {
      const template = PARENTHESIZED[use] ?? USES[use];
      const ranged = operation.includes(range);
      const value = !ranged && PARENTHESIZED[use] ? `(${operation})` : operation;
      const forms = [[ranged ? "(1..3).toList()" : value, template.replaceAll("@", value)]];
      if (add) {
        const lines = template.split("\n");
        lines.splice(
          lines.findIndex((line) => line.includes("@")),
          0,
          add,
        );
        forms.push([add, lines.join("\n").replaceAll("@", "xs")]);
      }
      return forms.map(([shown, body]) =>
        pasted(
          `${subject} at ${use}/${shown}`,
          `let xs = [${item}]\n${body}`,
          mutant && (UNCOMPILED.has(use) || use === "untyped variable's trim"),
        ),
      );
    }),
  );
