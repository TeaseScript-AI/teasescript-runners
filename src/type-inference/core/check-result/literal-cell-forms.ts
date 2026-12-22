/**
 * The expression forms a literal cell's check may stand on: shared by the cell rules (`literal-cell-checks.ts`,
 * `literal-cell-rule.ts`) and the reservation before any pass (`reserve.ts`), which the rules' own imports reach.
 */
/** The value forms a cell's check is carried on (`cellCheck`; the lowering's `#chooseCheck` puts one on a read too). */
export const CARRIED: ReadonlySet<string> = new Set([
  "identifier",
  "propertyAccessExpression",
  "indexExpression",
  "callExpression",
  "loadExpression",
  "binaryExpression",
  "unaryExpression",
  "unitExpression",
  "angleExpression",
  "stringLiteral",
  "numberLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "regexLiteral",
  "rangeExpression",
  "typeTestExpression",
]);
/** The forms whose evaluation runs a cell's check where V30 §12 puts it on both engines (the region's closed list). */
export const ORDERED: ReadonlySet<string> = new Set([
  "identifier",
  "numberLiteral",
  "booleanLiteral",
  "nullLiteral",
  "durationLiteral",
  "regexLiteral",
  "parenthesizedExpression",
  "listLiteral",
  "setLiteral",
  "dictLiteral",
  "objectLiteral",
  "propertyAccessExpression",
  "indexExpression",
  "binaryExpression",
  "unaryExpression",
  "unitExpression",
  "angleExpression",
  "rangeExpression",
  "typeTestExpression",
]);
