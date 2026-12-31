/** A write into the value of a constant (V30 §12, Constants), as its sentences name it. */
export interface ConstantWrite {
  /**
   * What the write changes, for a sentence: `settings.locked`, or the list a method changes, as the source writes it,
   * or the constant's name where that is long or takes several lines.
   */
  readonly path: string;
  readonly name: string;
  /** The one-based line of the constant's declaration. */
  readonly line: number;
  /** The declaration's file, or `null` where the write stands in the same one. */
  readonly file: string | null;
  /** Whether the constant stands for an enum, which no line declares with `const`. */
  readonly ofEnum?: boolean;
}

const COPY = "Copy it into a 'let' variable to make changes.";

function declared({ name, line, file }: ConstantWrite): string {
  return `'${name}' was declared with 'const' on line ${line}${file === null ? "" : ` of ${file}`}`;
}

/** TSV004 for a write to a constant or into its ordinary data, the compiler's and the runtime's. */
export function constantWriteMessage(write: ConstantWrite): string {
  if (write.ofEnum === true)
    return `Cannot change '${write.path}', since the data of an enum never changes. Make your own copy of it, as in 'let mine = ${write.name}.toObject()', and change that.`;
  return `Cannot change '${write.path}' because ${declared(write)}. ${COPY}`;
}

/** TSV004's warning where only the run can tell whether the write reaches a speaker or a handle (V30 §12). */
export function constantWriteWarning(write: ConstantWrite): string {
  const { path, name } = write;
  const data = path === name ? `'${name}' is` : `'${path}' belongs to`;
  return `${declared(write)}, so only a speaker or a handle, such as a timer's, can change through it. If ${data} other data here, the Tease stops with an error at this line. Copy '${name}' into a 'let' variable to make changes.`;
}
