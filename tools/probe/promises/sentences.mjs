// What a published warning's sentence promises about a run-time check: whether it promises one, for which place and for
// which kinds. Read from the words alone, so a sentence worded anew has to be taught here.

const KIND_WORDS = [
  ["integer", /whole numbers?\b/g],
  ["duration", /calendar durations?|durations?/g],
  ["string", /\btexts?\b/g],
  ["boolean", /true or false( values)?/g],
  ["temporal", /absolute dates? and times?|dates? and times?|\bdates?\b|\btimes?\b/g],
  ["number", /\bnumbers?\b/g],
  ["angle", /\bangles?\b/g],
  ["null", /\bnulls?\b/g],
  ["list", /\blists?\b/g],
  ["set", /\bsets?\b/g],
  ["dict", /\bdicts?\b/g],
  ["object", /\bobjects?\b/g],
  ["regex", /\bregex(es)?\b/g],
  ["range", /\branges?\b/g],
  ["script", /script references?/g],
  ["handle", /handles?\b|speakers?\b|camera views?|permanent buttons?/g],
];
/** The kinds a sentence's words name; `null` where it names none. */
function kindsIn(words) {
  // (a type in parentheses, `(dict[string, number | string])`, names no further kind)
  let rest = words.replace(/\((?:[^()]|\([^()]*\))*\)/g, " ");
  const found = new Set();
  for (const [kind, form] of KIND_WORDS) rest = rest.replace(form, () => (found.add(kind), " "));
  return found.size === 0 ? null : found;
}

/** The place that words name, `'n' of a value of 'd.xs'`: its variable and its steps; `null` for other words. */
export function placeIn(words) {
  let [rest, path] = [words, ""];
  for (let m; (m = /^(?:'([^']*)'|an element|a value) of /i.exec(rest)) !== null;) {
    path = (m[1] === undefined ? "[]" : `.${m[1]}`) + path;
    rest = rest.slice(m[0].length);
  }
  const m = /^'([^'.]*)([^']*)'$/.exec(rest);
  return m === null ? null : { root: m[1], path: m[2] + path };
}

/**
 * What a published diagnostic promises, by its code and its sentence's form; `null` where it promises no check. `into`
 * is the place its sentence names, with `parts` where it says "the parts of" that place and not which, or `list` where
 * it gives the elements of a list stored there, and `allowed` the kinds it says that place takes, each only where it
 * names them; a sentence whose place or kinds these words no longer give is `unread`.
 */
export function promiseOf(d) {
  if (d.severity !== "warning") return null;
  const m = d.message;
  if (/^This (range )?case can never match/.test(m)) return null; // (valid code that may not do what is meant)
  if (/This code cannot run yet/.test(m)) return null; // (rule 1.11 parks an error: code that cannot run)
  if (d.code === "TSV078") {
    if (/has no written type; it is checked where it is used/.test(m)) return { form: "uses" };
    if (/has the types the earlier items of/.test(m)) return { form: "add" };
    if (
      /it is compared when the script runs|check here yet that .*(?:\(\.\.\.\) converts| has ')/.test(
        m,
      )
    )
      return { form: "operation" };
    if (/cannot check the type of .* here yet; it is checked when the script runs/.test(m))
      return { form: "value" };
    if (/ of another type here\. If it is, the Tease stops with an error at this line\./.test(m))
      return { form: "operation" };
    return { form: "unread" };
  }
  if (
    /checked when the\s+script runs|are checked here when the script runs/.test(m) &&
    !/the Tease stops with an error at this line/.test(m)
  )
    return /another type than its collection holds/.test(m)
      ? { form: "store", cell: true, allowed: null }
      : { form: "value" };
  if (!/the Tease stops with an error at this line/.test(m))
    return /stops|checked|when the script runs/.test(m) &&
      d.code.startsWith("TSV04") &&
      !m.startsWith("This range contains no numbers")
      ? { form: "unread" }
      : null;
  let found =
    /^.*? of another type than this (?:list|set|dict|object) holds here, (.*?)\. If it is/s.exec(m);
  if (found) return naming({ form: "store", cell: true, allowed: kindsIn(found[1]) });
  found = /^(.*?) has the type each call gives it, (.*?) from (?:line|the calls)/s.exec(m);
  if (found) {
    const into = placeIn(found[1]);
    return naming({ form: "store", chosen: true, into, allowed: kindsIn(found[2]) });
  }
  found = /^The (?:fallback|default) '.*?' stands in for (.*?), but (?:'|the value )/s.exec(m);
  if (found) return naming({ form: "fallback", allowed: kindsIn(found[1]) });
  found =
    /^(.*?)(?:, declared on line \d+(?: of .+?)?,)? (?:is declared as|holds?|hold) (.*?), but '/s.exec(
      m,
    );
  if (found && (d.code === "TSV041" || d.code === "TSV044")) {
    const [, holder] = /^the parts of (.*)$/s.exec(found[1]) ?? [];
    const into = placeIn(holder ?? found[1]);
    if (into !== null && holder !== undefined) into.parts = true;
    // (`'xs' holds whole numbers (list[integer])`: the collection stands for its elements)
    if (into !== null && /(?:list|set|dict)\[[^()]*\]\)/.test(found[2])) into.path += "[]";
    // (`'xs' holds a list of whole numbers`, with no type in parentheses: a store of a list written with its elements)
    const [, elements] = /^a list of ([^()]*)$/.exec(found[2]) ?? [];
    if (into !== null && elements !== undefined) into.list = true;
    const allowed = kindsIn(elements ?? found[2].replace(/ (?:since|because)\b.*$/s, ""));
    return naming({ form: "store", into, allowed });
  }
  // (a camera view's placement, whose sentence names the texts it takes and not the place)
  if (m.startsWith("Camera placement must be "))
    return { form: "store", allowed: new Set(["string"]) };
  if (m.startsWith("A list index must be ")) return { form: "index" };
  found =
    /^'([^']+)' was declared with 'const' on line (\d+)(?: of (.+?))?, so only .* If '(.+)' (?:is|belongs to) other data here,/s.exec(
      m,
    );
  if (found) {
    const [, name, line, file = null, path] = found;
    return { form: "constant", write: { path, name, line: Number(line), file } };
  }
  if (d.code === "TSV004") return { form: "unread" };
  // (what a member's holder may be or lack: a store's own check, where a store writes that member)
  const member = /^'[^']*' may (?:not have|hold an object without|be) /.test(m);
  return { form: member ? "member" : "operation" };
}

const naming = (promise) =>
  promise.allowed === null || promise.into === null ? { form: "unread" } : promise;
