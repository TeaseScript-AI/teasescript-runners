import type { Construct } from "../../plan/structure.js";

/**
 * The scale a region's dispatch compares: the release form's resume places, or the debug form's positions, which add
 * a mark's between them (README, "The debug form"). Every `case` label and bound of the dispatch comes from here.
 */
export interface Positions {
  /** The position of the resume place `place`. */
  of(place: number): number;
  /** The position of the mark before instruction `index`; in the release form, no mark has one, and it throws. */
  mark(index: number): number;
  /**
   * The position of the mark inside the loop that starts at instruction `index`: a `while`'s test at its head's start,
   * a `repeat`'s or `for`'s round at its `loopStart`. The release form has none, and it throws.
   */
  inside(index: number): number;
  /** The last position before the construct that starts at instruction `index`: it holds the positions above it. */
  before(index: number): number;
  /** The last position of the head of the `while` whose `loopStart` is instruction `at`. */
  head(at: number): number;
  /**
   * The statement that makes `p`, a region's entry address, its position, as `of` and a mark's saved address
   * `-1 - position` say; `null` for the places themselves.
   */
  readonly entry: string | null;
}

/** The release form's scale: the places themselves. */
export const PLACES: Positions = {
  of: (place) => place,
  mark(index) {
    throw new Error(`The release form has no mark before instruction ${index}.`);
  },
  inside(index) {
    throw new Error(`The release form has no mark inside the loop at instruction ${index}.`);
  },
  before: (index) => 2 * index,
  head: (at) => 2 * at,
  entry: null,
};

/**
 * The debug form's: `2i` at `4i`, `2i + 1` at `4i + 3`, the mark before instruction `i` at `4i + 1`, and the mark
 * inside a loop that starts at `i` at `4i + 2`, the top of a `while`'s head or of a round.
 */
export const POSITIONS: Positions = {
  of: (place) => 2 * place + (place & 1),
  mark: (index) => 4 * index + 1,
  inside: (index) => 4 * index + 2,
  before: (index) => 4 * index + 1,
  head: (at) => 4 * at + 2,
  entry: "p = p < 0 ? -1 - p : 2 * p + (p & 1);",
};

/**
 * Where a region's entered places stand among its constructs (`planStructure`), which a region in the waiting form
 * dispatches on: each sequence around a place has a `case` label for it before the construct that holds it, and the
 * code reaches the place where it stands. A place `q` is inside `c` when `before(c.from) < q < of(2·c.to)`, so a place
 * at a construct's first instruction stands before it, in the sequence around it.
 */
export interface ResumeDispatch {
  /** The entered places, ascending, each once, on the scale of `positions`. */
  readonly places: readonly number[];
  readonly positions: Positions;
  /**
   * The places inside `construct`, an `if`, loop, parameter default or scope block, as the range of `places` from
   * `first` up to `end`: empty when it holds none. A run is no construct a place is inside.
   */
  inside(construct: Construct): { readonly first: number; readonly end: number };
  /**
   * Whether `place`, inside the `if` `construct`, is on its true way: below `of(2(elseJump + 1))`, where its false way
   * starts, or anywhere inside an `if` without one.
   */
  onTrueWay(construct: Extract<Construct, { kind: "if" }>, place: number): boolean;
}

/**
 * The dispatch of the region of `constructs`, instructions `start` up to `end`, entered at `entered` (`positions`').
 * An entered position outside the region, or that of `2i + 1` of an instruction a construct writes as its own head (an
 * `if`'s `jumpIfFalse` or its `jump`, a `loopStart`, a `prepareParameterDefault`, an `enterScope` or a `leaveScope`),
 * where no code stands, is a defect of its caller and throws.
 */
export function resumeDispatch(
  constructs: readonly Construct[],
  region: { readonly start: number; readonly end: number },
  entered: Iterable<number>,
  positions: Positions = PLACES,
): ResumeDispatch {
  const places = [...new Set(entered)].sort((left, right) => left - right);
  const [low, high] = [positions.of(2 * region.start), positions.of(2 * region.end)];
  for (const place of places)
    if (!Number.isSafeInteger(place) || place < low || place >= high)
      throw new Error(
        `The entered place ${place} lies outside the region of instructions ${region.start} to ${region.end}.`,
      );
  // The instructions the constructs write as their own heads, walked with a stack: constructs nest with the source.
  const heads = new Set<number>();
  const pending: Construct[] = [];
  // One push per construct: a sequence grows with the source, beyond what one call's arguments hold.
  const visit = (list: readonly Construct[]): void => {
    for (const construct of list) pending.push(construct);
  };
  visit(constructs);
  while (pending.length > 0) {
    const construct = pending.pop()!;
    switch (construct.kind) {
      case "run":
        break;
      case "if":
        heads.add(construct.at);
        if (construct.elseJump !== null) heads.add(construct.elseJump);
        visit(construct.whenTrue);
        if (construct.whenFalse !== null) visit(construct.whenFalse);
        break;
      case "loop":
        heads.add(construct.at);
        visit(construct.head);
        visit(construct.body);
        break;
      case "default":
        heads.add(construct.at);
        visit(construct.body);
        break;
      case "scope":
        heads.add(construct.from);
        heads.add(construct.to - 1);
        visit(construct.body);
        break;
      default:
        construct satisfies never;
    }
  }
  const started = new Map([...heads].map((head) => [positions.of(2 * head + 1), head]));
  for (const place of places)
    if (started.has(place))
      throw new Error(
        `The entered place ${place} is after instruction ${started.get(place)} started, which a construct writes as its head.`,
      );
  /** The index of the first place at or above `bound`. */
  const firstFrom = (bound: number): number => {
    let low = 0;
    let high = places.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (places[middle]! < bound) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return {
    places,
    positions,
    inside(construct) {
      if (construct.kind === "run")
        throw new Error(
          `A run (instructions ${construct.from} to ${construct.to}) holds no place inside it.`,
        );
      return {
        first: firstFrom(positions.before(construct.from) + 1),
        end: firstFrom(positions.of(2 * construct.to)),
      };
    },
    onTrueWay(construct, place) {
      if (!(positions.before(construct.from) < place && place < positions.of(2 * construct.to)))
        throw new Error(`The place ${place} is not inside the if at instruction ${construct.at}.`);
      return construct.elseJump === null || place < positions.of(2 * (construct.elseJump + 1));
    },
  };
}
