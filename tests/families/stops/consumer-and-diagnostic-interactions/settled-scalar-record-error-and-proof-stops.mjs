// 38 fixed settled sweep demand inputs; #1405.
export const cases = Object.entries({
  // an inferred scalar contract, a record's, a found error, a quiet proof
  scalar: 'let count = 1\ncount = hostValue\nlet n: integer = hostOther\nsay "DONE"\nexit\n',
  record:
    'let parcel = {count: 1}\nparcel = hostValue\nlet n: integer = hostOther\nsay "DONE"\nexit\n',
  error:
    'let good = {n:1}\nlet bad = {n:"x"}\nlet copy = good\ncopy = bad\nsay copy.n\nlet n: integer = hostValue\nexit\n',
  quiet: 'let count = 2\nrepeat count {}\nlet n: integer = hostValue\nsay "DONE"\nexit\n',
  // the earlier shapes
  inherited: 'let a: integer = 0\nlet b = a\nb = hostValue\nsay "DONE"\nexit\n',
  nestedRecord: 'let b = {stats: {n: 1}}\nb = hostValue\nsay "DONE"\nexit\n',
  fromJson: 'let b: integer = fromJson(hostValue, default: 0)\nsay b\nsay "DONE"\nexit\n',
  // #1172's explanations: a `missing` read's own-store question (`hasWriter`), a parameter's default (`defaultOf`)
  missingRead:
    'let flag: boolean = hostValue\nlet room = {n: 1}\nroom = {n: 1}\nif flag { room = {other: 0} }\nsay room.n\nsay room.n\nsay "DONE"\nexit\n',
  parameterRead:
    'function show(item) {\n  say item.name\n  say item.name\n}\nshow({name: "n0"})\nshow({name: "n1"})\nlet n: integer = hostValue\nsay "DONE"\nexit\n',
  nullDefault:
    'function show(item = null) {\n  say item.name\n}\nshow({name: "n0"})\nlet n: integer = hostValue\nexit\n',
  // the sweep's sources (`sweep.mjs`): a copied record, quiet uses, a default beside an `otherwise`, a copied
  // nested-field error, a missing property, an A6 cycle (functions below)
  aRecord:
    'let seed = {ticks: 2, title: "ok"}\nlet state = seed\nstate = hostValue\nrepeat state.ticks {}\nsay state.title\nexit\n',
  aQuiet:
    "let slots = [3, 7]\nlet index = 1\nlet rounds = 2\nrepeat rounds { say slots[index] }\nlet sentinel: integer = hostValue\nexit\n",
  aFallback:
    "let anchor = 4\nlet value = anchor otherwise hostValue\nlet items = [2, 3]\nsay items.get(hostOther, default: hostValue)\nsay value\nexit\n",
  aOtherwise:
    'let anchor = 4\nlet value = anchor otherwise hostValue\nsay value\nsay "AFTER"\nexit\n',
  // An `otherwise` whose left is an inferred list's element
  aElementOtherwise:
    'let items = [2, 3]\nlet value = items[0] otherwise hostValue\nsay value\nsay "AFTER"\nexit\n',
  // a settled contract and its copy/projection variants: a settled contract reached through copies, a field, a chain
  writtenCopy:
    'let items: list[integer] = [2, 3]\nlet alias = items\nsay alias.get(hostOther, default: hostValue)\nsay "AFTER"\nexit\n',
  copyChain:
    'let items: list[integer] = [2, 3]\nlet a = items\nlet b = a\nsay b.get(hostOther, default: hostValue)\nsay "AFTER"\nexit\n',
  fieldCopy:
    'let items: list[integer] = [2, 3]\nlet box = {xs: items}\nsay box.xs.get(hostOther, default: hostValue)\nsay "AFTER"\nexit\n',
  inferredCopy:
    'let items = [2, 3]\nlet alias = items\nsay alias.get(hostOther, default: hostValue)\nsay "AFTER"\nexit\n',
  nullableCopy:
    'let base: integer? = null\nlet copy = base\nlet v = copy otherwise hostValue\nsay v\nsay "AFTER"\nexit\n',
  nullableListCopy:
    'let base: list[integer]? = hostValue\nlet copy = base\nsay copy.length\nsay "AFTER"\nexit\n',
  // a fixed need read from a domain (S3 revision 15): a copied written list that may be empty, its selection
  emptyCopy:
    'let grow: boolean = hostValue\nlet a: list[integer] = []\nif grow { a.add(2) }\nlet b = a\nsay b.first\nsay "AFTER"\nexit\n',
  aWritten:
    'let items: list[integer] = [2, 3]\nsay items.get(hostOther, default: hostValue)\nsay "AFTER"\nexit\n',
  aInferred:
    'let items = [2, 3]\nsay items.get(hostOther, default: hostValue)\nsay "AFTER"\nexit\n',
  aError:
    'let original = {nested: {n: 1}}\nlet text = {nested: {n: "bad"}}\nlet copied = original\ncopied = text\nlet final = copied\nrepeat final.nested.n {}\nlet sink: integer = hostValue\nexit\n',
  aMissing:
    "let flag: boolean = hostValue\nlet state = {left: 1, right: 2}\nif flag { state = {other: 3} }\nlet first = state.left\nlet second = state.right\nsay first\nsay second\nexit\n",
  aCycle:
    'let a = 1\nlet b = a\na = b\nb = "bad"\na = hostValue\nrepeat a {}\nlet n: integer = hostOther\nexit\n',
  aDefaults:
    'function emit(item = null) {\n let alias = item\n say alias.title\n say item.title\n}\nemit({title: "one"})\nemit({title: "two"})\nlet sink: integer = hostValue\nexit\n',
  aMethod:
    'function read(item) {\n let alias = item\n say alias.get("name", default: "blank")\n say item.name\n}\nread({name: "one"})\nread({name: "two"})\nlet sink: integer = hostValue\nexit\n',
  // a property store's guard, and the guard beside a default a stop marks
  astraGuard: 'let vessel = hostValue\nvessel.amount = 4\nsay "AFTER"\nexit\n',
  astraMask:
    'let nums: list[number?] = [null,1.25]\nlet pack={nums:nums}\nlet twin=pack\nsay twin.nums.get(4, default:hostValue)\nlet vessel=hostOther\nvessel.amount=4\nsay "AFTER"\nexit\n',
  // C5's record at the literal the receiver copies
  astraAbsent: "let original = {kept:1}\nlet mirror = original\nmirror.absent = hostValue\nexit\n",
  // a host global the script writes; its reads' ingress is structural
  b1Field: "hostValue.n = 2\nexit\n",
  b1PathNull: 'hostValue.n = null\nsay hostValue.n otherwise "ok"\nexit\n',
  b1Below: "hostValue.n = 2\nsay hostValue.n.x\nexit\n",
  b1ReadThenField: "say hostValue.m\nhostValue.n = 2\nexit\n",
  // #1165's class, a typed parse's nested default
  n1Chunks:
    "let parsed = fromJson(hostValue, default: {chunks: [[{id: 5}]]})\nsay parsed.chunks.get(0, default: [{id: 4}])[0].id\nexit\n",
  // the nested typed default, whose route questions take more than 400 units past its analysis
  nestedDefault:
    'let value = fromJson(hostValue, default: {list: [{n: fromJson("3", default: 0), open: null}]})\nsay value.list.get(0, default: {n: 0, open: null}).n\nsay "DONE"\nexit\n',
}).map(([name, source]) => [`case/${name}/0`, source]);
export const checks = ["publication", "stops"];

// the globals the recorded run passed
export const globals = ["hostValue", "hostOther"];

/** The evidence run this generator reproduces, checked by `tests/families/check.mjs`. */
export const recorded = {
  commands: [
    [
      "node settled-sweep-demand.mjs (no command recorded: its run without arguments)",
      "D/1405/3627aa0f4/probe/settled-sweep-demand.mjs",
    ],
  ],
  sources: 38,
  sha256: "1232e5d53af2f94f141e78f344f8bdd7e5da56a18db710c49806cca19d05cdc2",
};
