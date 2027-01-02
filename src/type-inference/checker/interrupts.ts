/** Reads buttons, timers, sound and video with their blocks, and what takes them away again (ADR 0044, rule 8). */
import type {
  Block,
  Expression,
  MediaParts,
  ShowPermanentButtonParts,
  TimerParts,
} from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import { unwrap } from "../../expression-children.js";
import { isStaticDuration, literalScalar } from "../../static-evaluation.js";
import type { SourceSpan } from "../../source.js";
import type { Body, Handle, Interrupt, Step } from "./graph.js";
import type { Scope } from "./making.js";
import type { Reader } from "./reader.js";

export type InterruptExpression = Extract<
  Expression,
  { kind: "showPermanentButtonExpression" | "timerExpression" | "playMediaExpression" }
>;
export const isInterrupt = (node: Expression): node is InterruptExpression =>
  node.kind === "showPermanentButtonExpression" ||
  node.kind === "timerExpression" ||
  node.kind === "playMediaExpression";
/** What is done with the handle before its blocks count: the block sees the name of its own. */
export type Keep = (handle: Handle) => void;
type Shown = { readonly body: Block; readonly interrupt: Interrupt };

export class Interrupts {
  readonly #reader: Reader;
  /** What does not go on by itself behind a `goto`, and of each file what an `end` in it takes away. */
  readonly passing: Body[] = [];
  readonly #ofFile = new Map<number, Body[]>();
  readonly #sounds: Body[] = [];
  readonly #videos: Body[] = [];

  constructor(reader: Reader) {
    this.#reader = reader;
  }
  ofFile(file: number): Body[] {
    let own = this.#ofFile.get(file);
    if (own === undefined) this.#ofFile.set(file, (own = []));
    return own;
  }
  gone(of: Step | null, blocks: readonly Body[], span: SourceSpan): void {
    this.#reader.making.add("gone", span, { of, blocks });
  }
  stopAudio(span: SourceSpan): void {
    this.gone(null, this.#sounds, span);
  }

  *button(parts: ShowPermanentButtonParts, scope: Scope, keep?: Keep): CompileTask<Handle> {
    const { making } = this.#reader;
    const caption = yield* compileChild(this.#reader.give(parts.text, scope));
    making.out(parts.text, caption);
    if (parts.background !== null) yield* compileChild(this.#reader.give(parts.background, scope));
    const isHigh = parts.priorityInterrupt;
    const interrupt: Interrupt = { of: "button", isHigh, isOnce: false, isNow: false };
    const blocks = yield* this.#blocks([{ body: parts.handler, interrupt }], scope);
    if (!parts.persist) this.#passes(blocks);
    return this.#show("permanentButton", blocks, caption, true, parts.span, keep);
  }
  *timer(parts: TimerParts, scope: Scope, keep?: Keep): CompileTask<Handle> {
    const { making } = this.#reader;
    yield* compileChild(this.lengthOf(parts.duration, scope));
    if (parts.label !== null) yield* compileChild(this.#reader.give(parts.label, scope));
    const isNow = parts.unit === null ? mayBeNothing(parts.duration) : isNothing(parts.duration);
    const interrupt: Interrupt = {
      of: "timer",
      isHigh: parts.priorityInterrupt,
      isOnce: !parts.repeat,
      isNow,
    };
    const own = parts.handler === null ? [] : [{ body: parts.handler, interrupt }];
    const blocks = yield* this.#blocks(own, scope);
    if (!parts.persist) this.#passes(blocks);
    const handle = this.#show("timer", blocks, null, parts.async, parts.span, keep);
    if (!parts.async) {
      making.add("wait", parts.span, { length: null, isNothing: false });
      this.gone(null, blocks, parts.span);
    }
    return handle;
  }
  *media(parts: MediaParts, scope: Scope, keep?: Keep): CompileTask<Handle> {
    const { making } = this.#reader;
    yield* compileChild(this.#reader.give(parts.file, scope));
    for (const each of [parts.startAt, parts.endAt, parts.volume])
      if (each !== null) yield* compileChild(this.#reader.give(each, scope));
    if (parts.repeat?.kind === "value")
      yield* compileChild(this.#reader.give(parts.repeat.value, scope));
    if (parts.repeat?.kind === "times")
      yield* compileChild(this.#reader.give(parts.repeat.count, scope));
    const blocks = yield* this.#blocks(cuesOf(parts), scope);
    const isVideo = parts.media === "video";
    // (one video at a time)
    if (isVideo) this.gone(null, [...this.#videos], parts.span);
    (isVideo ? this.#videos : this.#sounds).push(...blocks);
    // (and it waits until it is loaded)
    making.add("wait", parts.span, { length: null, isNothing: false });
    const handle = this.#show("media", blocks, null, parts.async, parts.span, keep);
    if (!parts.async) {
      making.add("wait", parts.span, { length: null, isNothing: false });
      this.gone(null, blocks, parts.span);
    }
    return handle;
  }
  *give(node: InterruptExpression, scope: Scope, keep?: Keep): CompileTask<Handle> {
    switch (node.kind) {
      case "showPermanentButtonExpression":
        return yield* compileChild(this.button(node, scope, keep));
      case "timerExpression":
        return yield* compileChild(this.timer(node, scope, keep));
      case "playMediaExpression":
        return yield* compileChild(this.media(node, scope, keep));
    }
  }

  *#blocks(shown: readonly Shown[], scope: Scope): CompileTask<readonly Body[]> {
    const { making } = this.#reader;
    const blocks: Body[] = [];
    for (const { body, interrupt } of shown) {
      const name =
        interrupt.of === "button" || interrupt.of === "timer"
          ? `the ${interrupt.of}'s block`
          : `the block of the ${interrupt.of}`;
      const own = making.newBody({
        kind: "block",
        name,
        node: body,
        shownIn: making.body,
        interrupt,
      });
      yield* compileChild(making.inBody(own, this.#reader.block(body, scope)));
      blocks.push(own);
    }
    return blocks;
  }
  #passes(blocks: readonly Body[]): void {
    this.passing.push(...blocks);
    this.ofFile(this.#reader.making.file).push(...blocks);
  }
  #show(
    side: Handle["side"],
    blocks: readonly Body[],
    caption: Step | null,
    isAsync: boolean,
    span: SourceSpan,
    keep: Keep | undefined,
  ): Handle {
    const { making } = this.#reader;
    const handle = making.add("handle", span, { side, blocks: isAsync ? blocks : [] });
    keep?.(handle);
    for (const block of blocks) {
      // EVIDENCE: invariant: a block's node is the syntax of its lines.
      const node = block.node as Block;
      making.add("show", span, { caption, block, node });
    }
    return handle;
  }

  /** The number of a length; null where nothing is asked of it, as where a unit stands behind it. */
  *lengthOf(whole: Expression, scope: Scope): CompileTask<Step | null> {
    const node = unwrap(whole);
    if (node.kind === "durationLiteral") return null;
    const own = node.kind === "unitExpression" ? node.operand : node;
    const given = yield* compileChild(this.#reader.give(own, scope));
    return node.kind === "rangeExpression" ? null : given;
  }
}
function cuesOf({ handlers, media, priorityInterrupt, repeat }: MediaParts): readonly Shown[] {
  if (handlers === null) return [];
  const interrupt = { of: media, isHigh: priorityInterrupt, isOnce: repeat === null, isNow: false };
  if (handlers.kind === "compact") return [{ body: handlers.body, interrupt }];
  return handlers.cues.map(({ kind, body, offset }) => ({
    body,
    interrupt: {
      ...interrupt,
      isOnce: kind === "finish" || repeat === null,
      isNow: kind === "at" && offset !== null && mayBeNothing(offset),
    },
  }));
}
/** Whether a length is surely 0, and whether it may be. */
export function isNothing(whole: Expression): boolean {
  const node = unwrap(whole);
  const written = literalScalar(node);
  return written === 0 || (isStaticDuration(written) && written.milliseconds === 0);
}
const mayBeNothing = (whole: Expression): boolean =>
  unwrap(whole).kind !== "durationLiteral" || isNothing(whole);
