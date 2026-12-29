declare const sourcePositionBrand: unique symbol;
declare const sourceSpanBrand: unique symbol;

export interface SourcePosition {
  readonly offset: number;
  readonly line: number;
  readonly column: number;
  readonly [sourcePositionBrand]: true;
}

export interface SourceSpan {
  readonly start: SourcePosition;
  readonly end: SourcePosition;
  readonly [sourceSpanBrand]: true;
}

/**
 * Creates a zero-based source position. Offsets count UTF-16 code units.
 */
export function createSourcePosition(offset: number, line: number, column: number): SourcePosition {
  assertNonNegativeInteger(offset, "offset");
  assertNonNegativeInteger(line, "line");
  assertNonNegativeInteger(column, "column");

  // EVIDENCE: invariant: the checked integer coordinates establish this constructor-only, compile-time brand.
  return Object.freeze({ offset, line, column }) as SourcePosition;
}

/** Creates a half-open source span from start inclusive to end exclusive. */
export function createSourceSpan(start: SourcePosition, end: SourcePosition): SourceSpan {
  if (end.offset < start.offset) {
    throw new RangeError("A source span cannot end before it starts.");
  }

  // EVIDENCE: invariant: ordered endpoints are copied through the branded position constructor below.
  return Object.freeze({
    start: copySourcePosition(start),
    end: copySourcePosition(end),
  }) as SourceSpan;
}

function copySourcePosition(position: SourcePosition): SourcePosition {
  return createSourcePosition(position.offset, position.line, position.column);
}

function assertNonNegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer.`);
  }
}
