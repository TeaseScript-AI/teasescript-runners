import { beforePlace, startedPlace } from "../../plan/instruction-places.js";
import type { Instruction } from "../../plan/model.js";
import type { Construct } from "../../plan/structure.js";
import type { ResumeDispatch } from "./resume-dispatch.js";
import {
  chained,
  chainOf,
  checkWithinBound,
  type ConstructLevels,
  constructLevels,
  type IfConstruct,
  REGION_DEPTH,
} from "./structure-depth.js";
import type { TraceSite } from "./trace-declarations.js";

/** What the construct walk asks of the instructions it meets. */
export interface ControlHooks {
  readonly instructions: readonly Instruction[];
  /** The statements of instruction `index`, which stands in `depth` constructs, in a switch's sequence if `switched`. */
  instruction(index: number, depth: number, switched: boolean): readonly string[];
  /** The test that the parameter whose default the `prepareParameterDefault` at `index` guards was left out. */
  omitted(index: number): string;
  /** The debug form's visit of the `prepareParameterDefault` at `index`, before its test, which a resume passes. */
  defaultVisit(index: number): readonly string[];
  /**
   * The debug form's visit of the structural instruction `index` (`elseJump`, `enterScope`, `leaveScope`,
   * `loopControl`), which the construct walk writes as `site`.
   */
  visit(index: number, site: TraceSite): readonly string[];
  /** The statements that open the record of the scope that instruction `index` opens, where a block shares one. */
  opens(index: number): readonly string[];
  /**
   * The statements that evaluate the condition of instruction `index` (a `jumpIfFalse`, a `while`'s `loopStart`) and
   * check that it is true or false, and the value they leave, a slot of theirs or a literal.
   */
  condition(
    index: number,
    depth: number,
  ): { readonly statements: readonly string[]; readonly value: string };
  /**
   * The due code of a head whose block starts at the way its test chose, `value` the test's: at the chosen way, at the
   * true way, at the false way; `null` for another head.
   */
  ways(
    index: number,
    value: string,
  ): {
    readonly selected: readonly string[];
    readonly whenTrue: readonly string[];
    readonly whenFalse: readonly string[];
  } | null;
  /** The positions of the destinations whose case the walk writes where it reaches them. */
  readonly destinations: ReadonlySet<number>;
  /** The case of the destination `2 * index`, written where the walk reaches instruction `index`, or `null`. */
  destination(index: number): { readonly place: number; readonly lines: readonly string[] } | null;
  /**
   * For the `loopStart` of a `repeat` or `for` loop at `index`, labelled `label`: `entry`, the statements that evaluate
   * its expression once and install the loop's state, and `round`, those at the top of each round that leave the loop
   * when no round is left, else take the round, each way with its due code where a block may start (`wayPlaces`).
   */
  loop(
    index: number,
    depth: number,
    label: string,
  ): { readonly entry: readonly string[]; readonly round: readonly string[] };
  /** The statements that unset the slots whose lifetime ends on the way from instruction `index` to `target`. */
  ended(index: number, target: number): readonly string[];
  /**
   * The case of the label before instruction `index`, at the position of its place `2 * index`, where its range's start
   * is not it.
   */
  label(index: number): { readonly place: number; readonly lines: readonly string[] } | null;
  /**
   * The mark or unit row before instruction `index` (the debug form's), or `null`: its position, and its enter path,
   * which asks the capability and stops there. The walk writes its continue case after it.
   */
  mark(index: number): { readonly position: number; readonly enter: readonly string[] } | null;
  /**
   * The mark inside the loop that starts at instruction `index` (the debug form's), or `null`: a `while`'s test, whose
   * enter path and continue case open its head's switch, or a round's, whose enter path stands at each `continue` of
   * the loop and its continue case at the round's top.
   */
  inside(index: number): { readonly position: number; readonly enter: readonly string[] } | null;
  /**
   * Whether the forwarding labels, the cases a construct holding entered places writes before it, stand at the walk's
   * own indentation rather than at each construct's: the debug form's, whose labels then grow by statements × depth.
   */
  readonly flatLabels: boolean;
  /** The call that stands for the form `refusal` names under `unadmitted: "stop"`, or rethrows it. */
  unadmitted(refusal: unknown): readonly string[];
  /** The places the region is entered at inside its constructs, where the dispatch reaches them. */
  readonly dispatch: ResumeDispatch;
}

/** A part of the walk, in the order it writes: a construct, a while's condition, or a line already made. */
type Task =
  | {
      readonly kind: "construct";
      readonly construct: Construct;
      readonly indent: string;
      readonly depth: number;
      /** Whether an instruction's own case can stand directly in its sequence. */
      readonly switched: boolean;
    }
  | {
      readonly kind: "condition";
      readonly at: number;
      readonly label: string;
      readonly indent: string;
      readonly depth: number;
    }
  /** A line. */
  | { readonly kind: "line"; readonly text: string }
  /** Backfill this slot with descendant case labels. */
  | {
      readonly kind: "labels";
      readonly slot: number;
      readonly mark: number;
      readonly indent: string;
    }
  /**
   * The end of a sequence that ends before instruction `index`, inside its construct: a destination's case there; with
   * `mark`, instead, the mark before `index`, a `while`'s `loopStart`, whose condition follows its head's switch.
   */
  | {
      readonly kind: "end";
      readonly index: number;
      readonly indent: string;
      readonly switched: boolean;
      readonly mark?: true;
    }
  /**
   * The `if` at `index` of a chain (`chained`), written in its block `label` at the chain's `levels`. In
   * `dispatch.places`, `from` is the current cursor and `end` is the chain's exclusive limit.
   */
  | {
      readonly kind: "link";
      readonly chain: readonly IfConstruct[];
      readonly index: number;
      readonly label: string;
      readonly indent: string;
      readonly levels: ConstructLevels;
      readonly holds: boolean;
      readonly from: number;
      readonly end: number;
    };

/**
 * long-comment -- how the construct walk emits each construct and what it refuses, which the code cannot show in one place
 * The code of a region's constructs (`planStructure`), walked with an explicit stack, not by recursion, in plan
 * order. Each construct is JavaScript's own:
 * - an `if` is `if`/`else`; the `jump` that ends its true way is the `if` itself (a run holds no `jump`); a chain of
 *   them (`chained`) is one labelled block of its links' `if`s, a taken link's way leaving it by `break`, then the last
 *   `else`;
 * - a `while` is a labelled `while (true)` whose round runs the instructions of its head, then leaves when the
 *   condition is false, then runs its body, which ends in the `continue` back to the head;
 * - a `repeat` or `for` loop evaluates its expression once, in a block before its labelled `while (true)`, whose round
 *   leaves when no round is left, else takes the round, then runs its body, which ends in the `continue` back;
 * - a scope block is a block, its locals frame slots like every variable that is not a top-level one;
 * - `break` and `continue` name their loop's label, which plan validation holds to be the innermost loop's.
 *
 * A condition is evaluated in a block of its own that ends in the statement that reads it, so no slot of one
 * instruction is live in another. A parameter default is its `default` construct's guard, `if (<slot> === undefined)`
 * around its instructions (`if (p >= 0 || …)` when it holds a destination). Each construct's depths are
 * `constructLevels`', which the compile keeps within `STRUCTURE_DEPTH`.
 *
 * Where an `if`'s, `else if`'s or loop's head or a default's bind may make a block due (#3718), the due code stands
 * where the way is chosen or the slot bound (`ControlHooks.ways`, `ControlHooks.loop`'s round, the bind's own code), and
 * the case of the place it saves at stands where the walk reaches that place (`ControlHooks.destination`): before the
 * construct or instruction starting there, before a later link's mark, or at the end of the sequence it ends inside of;
 * so no head runs again.
 */
export function constructCode(
  constructs: readonly Construct[],
  hooks: ControlHooks,
  indent: string,
): { readonly lines: string[]; readonly written: readonly number[] } {
  // The shapes above are those of a construct holding no entered place; README, "The module", gives those of one that
  // holds a place.
  const lines: string[] = [];
  const written: number[] = [];
  const seen = new Set<number>();
  const labels = new Map<number, string[]>();
  /** The IDs of the loops being written. */
  const loops = new Set<number>();
  /** The enter path of each loop's round mark, by the loop's ID, which its `continue`s write. */
  const rounds = new Map<number, readonly string[]>();
  const tasks: Task[] = [];
  /** Writes the visit of structural instruction `index` at `indent` after what is pushed next (a way's or body's tail). */
  const tail = (index: number, indent: string, site: TraceSite): void => {
    const visit = hooks.visit(index, site);
    for (let line = visit.length - 1; line >= 0; line -= 1)
      tasks.push({ kind: "line", text: `${indent}${visit[line]!}` });
  };
  /** A condition's code, with the due code of the way its test chose (`ControlHooks.ways`). */
  const selected = (at: number, depth: number) => {
    const condition = hooks.condition(at, depth);
    const due = hooks.ways(at, condition.value);
    return due === null
      ? condition
      : { ...condition, statements: [...condition.statements, ...due.selected] };
  };
  const sequence = (
    list: readonly Construct[],
    at: string,
    depth: number,
    switched: boolean,
    end: number,
  ): void => {
    const last = list.at(-1);
    if (last !== undefined && last.to < end)
      tasks.push({ kind: "end", index: last.to, indent: at, switched });
    for (let index = list.length - 1; index >= 0; index -= 1)
      tasks.push({ kind: "construct", construct: list[index]!, indent: at, depth, switched });
  };
  const { dispatch } = hooks;
  const { positions } = dispatch;
  const entered = new Set(dispatch.places);
  const held = (construct: Construct): readonly number[] => {
    const { first, end } = dispatch.inside(construct);
    return dispatch.places.slice(first, end);
  };
  /**
   * A label stands only between statements of its file's outer scope, so its case is written at the top level, before
   * the instruction or construct it stands before; none where the instruction before it wrote that place's case.
   */
  const labelCase = (index: number, at: string, depth: number, switched: boolean): void => {
    const found = depth === 0 ? hooks.label(index) : null;
    if (found === null || seen.has(found.place)) return;
    if (!switched || !entered.has(found.place) || found.place !== positions.of(beforePlace(index)))
      throw new Error(`The label at ${index} writes case ${found.place} where no frame enters it.`);
    seen.add(found.place);
    written.push(found.place);
    for (const line of found.lines) lines.push(`${at}${line}`);
  };
  /** Records the continue case of the mark at instruction `index`, at `position`, once, where a frame enters it. */
  const marked = (index: number, position: number, switched: boolean): void => {
    if (!switched || !entered.has(position) || seen.has(position))
      throw new Error(`The mark at ${index} writes case ${position} where no frame enters it.`);
    seen.add(position);
    written.push(position);
  };
  /**
   * The mark before instruction `index` in a sequence: after a label's case and the cases the instruction before it
   * wrote, before the instruction's code or the construct and its labels.
   */
  const markCase = (index: number, at: string, switched: boolean): void => {
    const found = hooks.mark(index);
    if (found === null) return;
    marked(index, found.position, switched);
    for (const line of found.enter) lines.push(`${at}${line}`);
    lines.push(`${at}case ${String(found.position)}:`, `${at}p = -1;`);
  };
  /** The case of the destination before instruction `index`, once, where a frame enters it. */
  const destinationCase = (index: number, at: string, switched: boolean, body = at): void => {
    const found = hooks.destination(index);
    if (found === null || seen.has(found.place)) return;
    if (!switched || !entered.has(found.place))
      throw new Error(
        `The destination before ${index} writes case ${found.place} where no frame enters it.`,
      );
    seen.add(found.place);
    written.push(found.place);
    const [label, ...rest] = found.lines;
    lines.push(`${at}${label!}`);
    for (const line of rest) lines.push(`${body}${line}`);
  };
  sequence(constructs, indent, REGION_DEPTH, true, Infinity);
  while (tasks.length > 0) {
    const task = tasks.pop()!;
    if (task.kind === "end") {
      if (task.mark === true) markCase(task.index, task.indent, task.switched);
      else destinationCase(task.index, task.indent, task.switched);
      continue;
    }
    if (task.kind === "labels") {
      const at = hooks.flatLabels ? indent : task.indent;
      labels.set(
        task.slot,
        written.slice(task.mark).map((place) => `${at}case ${String(place)}:`),
      );
      continue;
    }
    if (task.kind === "line") {
      lines.push(task.text);
      continue;
    }
    if (task.kind === "condition") {
      const condition = hooks.condition(task.at, task.depth);
      undeclared(condition.statements, task.at);
      const inner = `${task.indent}  `;
      // One push per line: a condition's statements grow with its expression, beyond what one call's arguments hold.
      lines.push(`${task.indent}{`);
      for (const line of condition.statements) lines.push(`${inner}${line}`);
      // A `while` has no state, and its body's locals end with its round, so its exit ends nothing.
      const due = hooks.ways(task.at, condition.value);
      if (due === null) lines.push(`${inner}if (!${condition.value}) break ${task.label};`);
      else {
        lines.push(`${inner}if (!${condition.value}) {`);
        for (const line of due.whenFalse) lines.push(`${inner}  ${line}`);
        lines.push(`${inner}  break ${task.label};`, `${inner}}`);
      }
      // An admitted round's record, before its body binds a variable.
      for (const line of hooks.opens(task.at)) lines.push(`${inner}${line}`);
      for (const line of due?.whenTrue ?? []) lines.push(`${inner}${line}`);
      lines.push(`${task.indent}}`);
      continue;
    }
    if (task.kind === "link") {
      const { chain, index, label, indent: at, levels, holds, end } = task;
      const link = chain[index]!;
      const inner = `${at}  `;
      const condition = selected(link.at, levels.condition);
      undeclared(condition.statements, link.at);
      // A later link's mark has a switch of its own before its `if`, which a resume deeper in the chain skips.
      const found = index > 0 ? hooks.mark(link.from) : null;
      // A later link the way before it leads to has its case first, before its mark.
      const destination = index > 0 ? hooks.destination(link.from) : null;
      if (found !== null || destination !== null) {
        lines.push(`${at}switch (p) {`, `${at}  case -1:`);
        if (destination !== null) destinationCase(link.from, `${at}  `, true, `${inner}  `);
        if (found !== null) {
          marked(link.from, found.position, true);
          for (const line of found.enter) lines.push(`${inner}  ${line}`);
          lines.push(`${at}  case ${String(found.position)}:`, `${inner}  p = -1;`);
        }
        for (const line of condition.statements) lines.push(`${inner}  ${line}`);
        lines.push(`${at}}`);
      } else if (condition.statements.length > 0) {
        lines.push(holds ? `${at}if (p < 0) {` : `${at}{`);
        for (const line of condition.statements) lines.push(`${inner}${line}`);
        lines.push(`${at}}`);
      }
      // One pass over the chain's ascending places: the link's start where the last link's true way ended, then its
      // own true way's end, which the next link starts from.
      const { places } = dispatch;
      let first = task.from;
      while (first < end && places[first]! <= positions.before(link.from)) first += 1;
      let trueEnd = first;
      const falseWay =
        link.elseJump === null ? Infinity : positions.of(beforePlace(link.elseJump + 1));
      while (trueEnd < end && places[trueEnd]! < falseWay) trueEnd += 1;
      const total = end - first;
      const onTrue = trueEnd - first;
      const resumed =
        onTrue === 0 ? "false" : onTrue === total ? "true" : `p < ${String(falseWay)}`;
      const way = (list: readonly Construct[], indent: string, wayHolds: boolean): void => {
        if (wayHolds) tasks.push({ kind: "line", text: `${indent}}` });
        if (list === link.whenTrue && link.elseJump !== null)
          tail(link.elseJump, wayHolds ? `${indent}  ` : indent, LINK_TAIL);
        sequence(list, wayHolds ? `${indent}    ` : indent, levels.inner, wayHolds, link.to);
        if (wayHolds)
          tasks.push(
            { kind: "line", text: `${indent}  case -1:` },
            { kind: "line", text: `${indent}switch (p) {` },
          );
      };
      if (index + 1 < chain.length) tasks.push({ ...task, index: index + 1, from: trueEnd });
      else if (link.whenFalse !== null) way(link.whenFalse, at, onTrue < total);
      tasks.push(
        { kind: "line", text: `${at}}` },
        { kind: "line", text: `${inner}break ${label};` },
      );
      way(link.whenTrue, inner, onTrue > 0);
      lines.push(
        holds
          ? `${at}if (p < 0 ? ${condition.value} : ${resumed}) {`
          : `${at}if (${condition.value}) {`,
      );
      continue;
    }
    const { construct, indent: at, depth, switched } = task;
    const inner = `${at}  `;
    if (construct.kind === "run") {
      for (let index = construct.from; index < construct.to; index += 1) {
        const instruction = hooks.instructions[index]!;
        destinationCase(index, at, switched);
        labelCase(index, at, depth, switched);
        markCase(index, at, switched);
        let own: readonly string[];
        try {
          own =
            instruction.kind === "loopControl"
              ? loopControlCode(instruction, index, loops, rounds, hooks)
              : hooks.instruction(index, depth, switched);
        } catch (refusal) {
          own = hooks.unadmitted(refusal);
        }
        undeclared(own, index);
        for (const text of own)
          for (const line of text.split("\n")) {
            const found = /^case (\d+):$/u.exec(line)?.[1];
            if (found !== undefined) {
              const place = Number(found);
              if (
                !switched ||
                !entered.has(place) ||
                (place !== positions.of(startedPlace(index)) &&
                  place !== positions.of(beforePlace(index + 1))) ||
                seen.has(place)
              )
                throw new Error(
                  `Instruction ${index} writes case ${found} where no frame enters it.`,
                );
              seen.add(place);
              written.push(place);
            }
            lines.push(`${at}${line}`);
          }
      }
      continue;
    }
    destinationCase(construct.from, at, switched);
    labelCase(construct.from, at, depth, switched);
    markCase(construct.from, at, switched);
    const levels = constructLevels(construct, hooks.instructions, depth);
    checkWithinBound(levels.inner, construct.from);
    // A default runs only when its parameter was left out, its slot unset at the function's entry. Its
    // `bindDefaultParameter` writes the slot after its last place but the one past it, only its temporaries' clears
    // following, so a resume there passes the guard to its case.
    if (construct.kind === "default") {
      const places = held(construct).length > 0;
      if (places) {
        tasks.push({ kind: "labels", slot: lines.length, mark: written.length, indent: at });
        lines.push("");
      }
      // A resume past its bind, the slot set, enters it too (`ControlHooks.destinations`).
      const resumed = held(construct).some((place) => hooks.destinations.has(place));
      for (const line of hooks.defaultVisit(construct.at)) lines.push(`${at}${line}`);
      lines.push(`${at}if (${resumed ? "p >= 0 || " : ""}${hooks.omitted(construct.at)}) {`);
      tasks.push({ kind: "line", text: `${at}}` });
      if (places) {
        lines.push(`${at}  switch (p) {`, `${at}    case -1:`);
        tasks.push({ kind: "line", text: `${at}  }` });
      }
      sequence(
        construct.body,
        places ? `${at}      ` : `${at}  `,
        levels.inner,
        places,
        construct.to,
      );
      continue;
    }
    if (construct.kind === "scope" && held(construct).length > 0) {
      // Its body's own cases stand in the enclosing switch, so it has no block of its own.
      const ended = hooks.ended(construct.to - 1, construct.to);
      for (let index = ended.length - 1; index >= 0; index -= 1)
        tasks.push({ kind: "line", text: `${at}${ended[index]!}` });
      tail(construct.to - 1, at, SCOPE_CLOSING);
      // Before the body's first case: a resume uses the record in the frame.
      for (const line of hooks.visit(construct.from, SCOPE_OPENING)) lines.push(`${at}${line}`);
      for (const line of hooks.opens(construct.from)) lines.push(`${at}${line}`);
      sequence(construct.body, at, levels.inner, switched, construct.to);
      continue;
    }
    if (construct.kind === "scope") {
      lines.push(`${at}{`);
      for (const line of hooks.visit(construct.from, SCOPE_OPENING)) lines.push(`${inner}${line}`);
      for (const line of hooks.opens(construct.from)) lines.push(`${inner}${line}`);
      tasks.push({ kind: "line", text: `${at}}` });
      // Falling off its end, from its `leaveScope`, ends its locals.
      const ended = hooks.ended(construct.to - 1, construct.to);
      for (let index = ended.length - 1; index >= 0; index -= 1)
        tasks.push({ kind: "line", text: `${inner}${ended[index]!}` });
      tail(construct.to - 1, inner, SCOPE_CLOSING);
      sequence(construct.body, inner, levels.inner, false, construct.to);
      continue;
    }
    if (construct.kind === "if") {
      if (chained(construct) !== null) {
        // A chain is one block of its links' `if`s, a taken link's way leaving it by `break`, so it nests as one `if`:
        // its block and a link's `if` are an unheld `if`'s two blocks, a held way's `switch` its scope's.
        const chain = chainOf(construct);
        const { first, end } = dispatch.inside(construct);
        const holds = end > first;
        if (holds) {
          tasks.push({ kind: "labels", slot: lines.length, mark: written.length, indent: at });
          lines.push("");
        }
        const label = `C${String(construct.at)}`;
        lines.push(`${at}${label}: {`);
        tasks.push(
          { kind: "line", text: `${at}}` },
          { kind: "link", chain, index: 0, label, indent: inner, levels, holds, from: first, end },
        );
        continue;
      }
      const condition = selected(construct.at, levels.condition);
      undeclared(condition.statements, construct.at);
      const places = held(construct);
      if (places.length > 0) {
        tasks.push({ kind: "labels", slot: lines.length, mark: written.length, indent: at });
        lines.push("");
        if (condition.statements.length > 0) {
          lines.push(`${at}if (p < 0) {`);
          for (const line of condition.statements) lines.push(`${inner}${line}`);
          lines.push(`${at}}`);
        }
        const onTrue = places.filter((place) => dispatch.onTrueWay(construct, place)).length;
        const resumed =
          onTrue > 0 && onTrue < places.length
            ? `p < ${String(positions.of(beforePlace(construct.elseJump! + 1)))}`
            : String(onTrue > 0);
        lines.push(`${at}if (p < 0 ? ${condition.value} : ${resumed}) {`);
        tasks.push({ kind: "line", text: `${at}}` });
        const way = (list: readonly Construct[], holds: boolean): void => {
          if (holds) tasks.push({ kind: "line", text: `${inner}}` });
          if (list === construct.whenTrue && construct.elseJump !== null)
            tail(construct.elseJump, holds ? `${inner}  ` : inner, TRUE_TAIL);
          sequence(list, holds ? `${inner}    ` : inner, levels.inner, holds, construct.to);
          if (holds)
            tasks.push(
              { kind: "line", text: `${inner}  case -1:` },
              { kind: "line", text: `${inner}switch (p) {` },
            );
        };
        if (construct.whenFalse !== null) {
          way(construct.whenFalse, onTrue < places.length);
          tasks.push({ kind: "line", text: `${at}} else {` });
        }
        way(construct.whenTrue, onTrue > 0);
        continue;
      }
      lines.push(`${at}{`);
      for (const line of condition.statements) lines.push(`${inner}${line}`);
      lines.push(`${inner}if (${condition.value}) {`);
      tasks.push({ kind: "line", text: `${at}}` }, { kind: "line", text: `${inner}}` });
      if (construct.whenFalse !== null) {
        sequence(construct.whenFalse, `${inner}  `, levels.inner, false, construct.to);
        tasks.push({ kind: "line", text: `${inner}} else {` });
      }
      if (construct.elseJump !== null) tail(construct.elseJump, `${inner}  `, TRUE_TAIL);
      sequence(construct.whenTrue, `${inner}  `, levels.inner, false, construct.to);
      continue;
    }
    const start = hooks.instructions[construct.at]!;
    if (start.kind !== "loopStart") throw new Error(`Instruction ${construct.at} starts no loop.`);
    const label = `L${start.loopId}`;
    loops.add(start.loopId);
    if (start.loopKind !== "while") {
      // The plan gives a `repeat` or `for` loop no head: its round starts at its `loopStart`, which evaluates the
      // expression only when the loop starts. A round's variables are bound for its body.
      const code = hooks.loop(construct.at, levels.condition, label);
      undeclared(code.entry, construct.at);
      undeclared(code.round, construct.at);
      const places = held(construct);
      if (places.length > 0) {
        tasks.push({ kind: "labels", slot: lines.length, mark: written.length, indent: at });
        lines.push("");
      }
      lines.push(places.length > 0 ? `${at}if (p < 0) {` : `${at}{`);
      for (const line of code.entry) lines.push(`${inner}${line}`);
      lines.push(`${at}}`, `${at}${label}: while (true) {`);
      // A round's mark asks at each `continue` (`loopControlCode`); a resume there skips the entry, `p` being set, and
      // admits one round at its case.
      const round = hooks.inside(construct.at);
      if (round !== null) {
        marked(construct.at, round.position, true);
        rounds.set(start.loopId, round.enter);
        lines.push(
          `${inner}switch (p) {`,
          `${inner}  case -1:`,
          `${inner}  case ${String(round.position)}:`,
          `${inner}    p = -1;`,
        );
        for (const line of code.round) lines.push(`${inner}    ${line}`);
        lines.push(`${inner}}`);
      } else {
        if (places.length > 0) lines.push(`${inner}if (p < 0) {`);
        for (const line of code.round)
          lines.push(`${places.length > 0 ? `${inner}  ` : inner}${line}`);
        if (places.length > 0) lines.push(`${inner}}`);
      }
      if (places.length > 0) lines.push(`${inner}switch (p) {`, `${inner}  case -1:`);
      tasks.push({ kind: "line", text: `${at}}` });
      if (places.length > 0) tasks.push({ kind: "line", text: `${inner}}` });
      sequence(
        construct.body,
        places.length > 0 ? `${inner}    ` : inner,
        levels.inner,
        places.length > 0,
        construct.to,
      );
      continue;
    }
    // A `while`: its head holds the places up to `positions.head(at)`, `at` its `loopStart`. With places only in the
    // body, head and condition stand in `if (p < 0)`, which a body resume skips; with one in the head, in that bound's
    // `if` around the head's switch, which a fresh round (`p` -1) enters at its start and a head resume at its case.
    // `held` gives the places in ascending order, so its first is the head's if any, its last the body's if any.
    const places = held(construct);
    const inHead = places.length > 0 && places[0]! <= positions.head(construct.at);
    const inBody = places.length > 0 && places.at(-1)! > positions.head(construct.at);
    // Its test's mark, the first position of its head, asks at each round's start, before the head.
    const test = hooks.inside(construct.from);
    if (places.length > 0) {
      tasks.push({ kind: "labels", slot: lines.length, mark: written.length, indent: at });
      lines.push("");
    }
    lines.push(`${at}${label}: while (true) {`);
    tasks.push({ kind: "line", text: `${at}}` });
    const guarded = places.length > 0 ? `${inner}  ` : inner;
    if (inBody) {
      tasks.push({ kind: "line", text: `${inner}}` });
      sequence(construct.body, `${inner}    `, levels.inner, true, construct.to);
      tasks.push(
        { kind: "line", text: `${inner}  case -1:` },
        { kind: "line", text: `${inner}switch (p) {` },
        { kind: "line", text: `${inner}}` },
      );
    } else if (places.length > 0) {
      sequence(construct.body, inner, levels.inner, false, construct.to);
      tasks.push({ kind: "line", text: `${inner}}` });
    } else sequence(construct.body, inner, levels.inner, false, construct.to);
    tasks.push({
      kind: "condition",
      at: construct.at,
      label,
      indent: guarded,
      depth: levels.condition,
    });
    if (inHead) {
      tasks.push(
        { kind: "line", text: `${inner}  }` },
        { kind: "end", index: construct.at, indent: `${inner}      `, switched: true, mark: true },
      );
      sequence(construct.head, `${inner}      `, levels.inner, true, construct.at);
      lines.push(
        `${inner}if (p <= ${String(positions.head(construct.at))}) {`,
        `${inner}  switch (p) {`,
        `${inner}    case -1:`,
      );
      if (test !== null) {
        marked(construct.from, test.position, true);
        for (const line of test.enter) lines.push(`${inner}      ${line}`);
        lines.push(`${inner}    case ${String(test.position)}:`, `${inner}      p = -1;`);
      }
    } else {
      if (test !== null)
        throw new Error(`The test mark of the loop at ${construct.from} is not in its head.`);
      sequence(construct.head, guarded, levels.inner, false, construct.at);
      if (places.length > 0) lines.push(`${inner}if (p < 0) {`);
    }
  }
  return { lines: lines.flatMap((line, at) => labels.get(at) ?? [line]), written };
}

const TRUE_TAIL: TraceSite = { of: "construct", kind: "if", variant: "true way's tail" };
const LINK_TAIL: TraceSite = { of: "construct", kind: "if", variant: "link's true way's tail" };
const SCOPE_OPENING: TraceSite = { of: "construct", kind: "scope", variant: "opening" };
const SCOPE_CLOSING: TraceSite = { of: "construct", kind: "scope", variant: "fall-through" };

/** Cases share bindings; a flattened scope adds none. */
function undeclared(code: readonly string[], index: number): void {
  for (const text of code)
    for (const line of text.split("\n"))
      if (/^(?:const|let|var|class|function|async\s+function)\b/u.test(line))
        throw new Error(`Instruction ${index}'s code declares a name at its top level: ${line}`);
}

/**
 * `if (condition) break label;`, the statements `before` written before the `break`: the slots it ends, if any, then
 * the due question, where the head may make a block due.
 */
export function exitCode(condition: string, label: string, before: readonly string[]): string[] {
  if (before.length === 0) return [`if (${condition}) break ${label};`];
  return [`if (${condition}) {`, ...before.map((line) => `  ${line}`), `  break ${label};`, "}"];
}

/**
 * A `break` or `continue`, by its loop's label, after the slots it ends are unset; a `continue` of a loop with a round
 * mark (`rounds`) asks it there. Plan validation holds that its loop is the innermost one it is in, that a `continue`
 * goes to the loop's head, and that a `break` goes to the loop's end or past instructions there that only clear
 * temporaries, as JavaScript's `break` and `continue` do.
 */
function loopControlCode(
  instruction: Extract<Instruction, { kind: "loopControl" }>,
  index: number,
  loops: ReadonlySet<number>,
  rounds: ReadonlyMap<number, readonly string[]>,
  hooks: ControlHooks,
): string[] {
  if (!loops.has(instruction.loopId))
    throw new Error(`Instruction ${index} leaves a loop it is not in.`);
  return [
    ...hooks.visit(index, { of: "construct", kind: "run", variant: "loop control" }),
    ...hooks.ended(index, instruction.target),
    ...(instruction.action === "continue" ? (rounds.get(instruction.loopId) ?? []) : []),
    `${instruction.action} L${instruction.loopId};`,
  ];
}
