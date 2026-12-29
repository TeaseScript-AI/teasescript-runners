// Where a run threw, as the evidence command compares it (#2796): the error's class and the function and file of the
// first frame of its stack, the file as its path below the tree's `dist/`, so that the same throw on two trees reads the
// same. Never the message, which can quote a source, also in a line that reads as a frame; never the line, which moves
// between trees; never how the function was called (`Module.`).

/**
 * `<class> at <function> (<file>)` of an error; `<class>` alone where its stack holds no frame, or not its message;
 * `thrown` for a value that is no error. A message replaced by a part of itself after the stack was made is not told
 * from the whole one: nothing in `src` sets one.
 */
export function throwPlace(thrown) {
  if (!(thrown instanceof Error)) return "thrown";
  const { name } = thrown;
  const text = String(thrown.stack ?? "");
  const message = String(thrown.message);
  const at = text.indexOf(message);
  if (at === -1) return name;
  const frame = text
    .slice(at + message.length)
    .split("\n")
    .map((line) => /^\s*at (?:(.+?) \()?(.+?):\d+:\d+\)?$/u.exec(line))
    .find(Boolean);
  if (frame === undefined) return name;
  const [, called = "<anonymous>", file] = frame;
  // (V8 names a function called through a module namespace `Module.<name>`: the caller's way, not the place)
  const fn = called.replace(/^Module\./u, "");
  const below = /\/dist\/(.+)$/u.exec(file.replace(/^file:\/\//u, ""))?.[1];
  return `${name} at ${fn} (${below ?? file.split("/").at(-1)})`;
}
