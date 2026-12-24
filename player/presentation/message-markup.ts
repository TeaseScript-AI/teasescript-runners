import { canonicalWebUrl } from "../../src/web-url.js";
import type {
  MessageMarkup,
  MessageMarkupBlock,
  MessageMarkupLine,
  MessageMarkupLinkSpan,
  MessageMarkupPlainSpan,
  MessageMarkupSpan,
} from "../../src/message-markup.js";

export interface PlayerMarkupPiece {
  readonly text: string;
  readonly classes: readonly string[];
  readonly style: Readonly<Record<string, string>>;
  readonly href: string | null;
  /** The link's whole address where its label does not show it, else `null`: a bare address shows it itself. */
  readonly address: string | null;
}

export interface PlayerMarkupLine {
  readonly pieces: readonly PlayerMarkupPiece[];
  readonly ending: MessageMarkupLine["ending"];
}

export type PlayerMarkupBlock =
  | { readonly kind: "paragraph"; readonly lines: readonly PlayerMarkupLine[] }
  | { readonly kind: "quote"; readonly lines: readonly PlayerMarkupLine[] }
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly line: PlayerMarkupLine }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly items: readonly {
        readonly ordinal: string | null;
        readonly line: PlayerMarkupLine;
      }[];
    };

export function preparePlayerMessageMarkup(message: MessageMarkup): readonly PlayerMarkupBlock[] {
  return Object.freeze(message.blocks.map(prepareBlock));
}

function prepareBlock(block: MessageMarkupBlock): PlayerMarkupBlock {
  switch (block.kind) {
    case "paragraph":
    case "quote":
      return Object.freeze({
        kind: block.kind,
        lines: Object.freeze(block.lines.map(prepareLine)),
      });
    case "heading":
      return Object.freeze({ kind: "heading", level: block.level, line: prepareLine(block.line) });
    case "list":
      return Object.freeze({
        kind: "list",
        ordered: block.ordered,
        items: Object.freeze(
          block.items.map((item) =>
            Object.freeze({ ordinal: item.ordinal, line: prepareLine(item.line) }),
          ),
        ),
      });
  }
}

function prepareLine(line: MessageMarkupLine): PlayerMarkupLine {
  const boundaries = new Map<
    number,
    { readonly starting: MessageMarkupSpan[]; readonly ending: MessageMarkupSpan[] }
  >();
  boundaryAt(boundaries, 0);
  boundaryAt(boundaries, line.text.length);
  for (const span of line.spans) {
    if (span.start === span.end) continue;
    // Invalid colours contribute no override; retain the enclosing authored style.
    if ((span.kind === "color" || span.kind === "backgroundColor") && span.value === "inherit")
      continue;
    boundaryAt(boundaries, span.start).starting.push(span);
    boundaryAt(boundaries, span.end).ending.push(span);
  }

  const bareLinks = new Set(
    line.spans.filter(
      (span) =>
        span.kind === "link" &&
        canonicalWebUrl(line.text.slice(span.start, span.end)) === span.target,
    ),
  );
  const positions = [...boundaries.keys()].sort((left, right) => left - right);
  const active = new Map<MessageMarkupSpan["kind"], MessageMarkupSpan[]>();
  const pieces: PlayerMarkupPiece[] = [];
  for (let index = 0; index < positions.length - 1; index += 1) {
    const position = positions[index]!;
    const boundary = boundaries.get(position)!;
    boundary.ending.sort((left, right) => right.depth - left.depth);
    for (const span of boundary.ending) {
      const spans = active.get(span.kind);
      spans?.pop();
      if (spans?.length === 0) active.delete(span.kind);
    }
    boundary.starting.sort((left, right) => left.depth - right.depth);
    for (const span of boundary.starting) {
      const spans = active.get(span.kind) ?? [];
      spans.push(span);
      active.set(span.kind, spans);
    }

    const next = positions[index + 1]!;
    if (next === position) continue;
    const piece = pieceFor(line.text.slice(position, next), active, bareLinks);
    pieces.push(piece);
  }

  return Object.freeze({ pieces: Object.freeze(pieces), ending: line.ending });
}

function boundaryAt(
  boundaries: Map<
    number,
    { readonly starting: MessageMarkupSpan[]; readonly ending: MessageMarkupSpan[] }
  >,
  position: number,
): { readonly starting: MessageMarkupSpan[]; readonly ending: MessageMarkupSpan[] } {
  const existing = boundaries.get(position);
  if (existing !== undefined) return existing;
  const created = { starting: [], ending: [] };
  boundaries.set(position, created);
  return created;
}

type SpanKind = MessageMarkupSpan["kind"];

/** The innermost span of `kind` around a piece, or `undefined` outside every one. */
type Innermost = <Kind extends SpanKind>(
  kind: Kind,
) => (MessageMarkupSpan & { readonly kind: Kind }) | undefined;

interface PieceMarks {
  readonly classes: string[];
  readonly style: Record<string, string>;
  link: MessageMarkupLinkSpan | null;
}

function plainClass(kind: MessageMarkupPlainSpan["kind"]) {
  return (marks: PieceMarks, innermost: Innermost) => {
    if (innermost(kind) !== undefined) marks.classes.push(`markup-${kind}`);
  };
}

/**
 * How each span kind marks the text inside it, in the order a piece lists its classes and styles: the innermost span
 * of a kind decides, and a `weight` inside `bold` decides the weight.
 */
const SPAN_MARKS: Readonly<Record<SpanKind, (marks: PieceMarks, innermost: Innermost) => void>> = {
  italic: plainClass("italic"),
  bold: plainClass("bold"),
  strikethrough: plainClass("strikethrough"),
  code: plainClass("code"),
  underline: plainClass("underline"),
  size: (marks, innermost) => {
    const size = innermost("size");
    if (size !== undefined) marks.classes.push(`markup-size-${size.value}`);
  },
  color: (marks, innermost) => {
    const color = innermost("color");
    if (color !== undefined) marks.style.color = color.value;
  },
  backgroundColor: (marks, innermost) => {
    const background = innermost("backgroundColor");
    if (background !== undefined) marks.style.backgroundColor = background.value;
  },
  weight: (marks, innermost) => {
    const weight = innermost("weight");
    const bold = innermost("bold");
    if (weight !== undefined && (bold === undefined || weight.depth > bold.depth)) {
      marks.style.fontWeight = weightValue(weight.value);
    } else if (bold !== undefined) {
      marks.style.fontWeight = "700";
    }
  },
  link: (marks, innermost) => {
    marks.link = innermost("link") ?? null;
  },
};

function pieceFor(
  text: string,
  active: ReadonlyMap<SpanKind, readonly MessageMarkupSpan[]>,
  bareLinks: ReadonlySet<MessageMarkupSpan>,
): PlayerMarkupPiece {
  // EVIDENCE: invariant: `prepareLine` files each span under its own kind.
  const innermost = ((kind) => active.get(kind)?.at(-1)) as Innermost;
  const marks: PieceMarks = { classes: [], style: {}, link: null };
  for (const mark of Object.values(SPAN_MARKS)) mark(marks, innermost);
  const { link } = marks;
  return Object.freeze({
    text,
    classes: Object.freeze(marks.classes),
    style: Object.freeze(marks.style),
    href: link?.target ?? null,
    address: link === null || bareLinks.has(link) ? null : link.target,
  });
}

function weightValue(value: Extract<MessageMarkupSpan, { kind: "weight" }>["value"]): string {
  return {
    thin: "100",
    light: "300",
    normal: "400",
    medium: "500",
    semibold: "600",
    bold: "700",
    black: "900",
  }[value];
}
