/**
 * Two recursive walks and their repairs, reduced from the named commits: #2686's `qualifies` called itself per copy
 * of a chain (06d2078c7a; a list of places in a49b7162f6), #3058's `readsTemporary` through `.some` (03bdca5651; a
 * work list in 45bdc34823).
 */
export const QUALIFIES_REFUSED = `
declare function copiesOf(value: number): readonly { value: number }[];
export function followsItsCall(start: number): boolean {
  const seen = new Set<number>();
  const qualifies = (value: number): boolean => {
    if (seen.has(value)) return true;
    seen.add(value);
    return copiesOf(value).every((copy) => qualifies(copy.value));
  };
  return qualifies(start);
}
`;

export const QUALIFIES_ACCEPTED = `
declare function copiesOf(value: number): readonly { value: number }[];
export function followsItsCall(start: number): boolean {
  const seen = new Set<number>();
  const pending = [start];
  const qualifies = (value: number): boolean => {
    for (const copy of copiesOf(value)) pending.push(copy.value);
    return true;
  };
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    if (!qualifies(next)) return false;
  }
  return true;
}
`;

export const READS_TEMPORARY_REFUSED = `
/** Whether \`expression\` reads the prepared reference in temporary \`id\`. */
function readsTemporary(expression: ExpressionPlan, id: number): boolean {
  return (
    (expression.kind === "preparedReference" && expression.temporaryId === id) ||
    expressionPlanChildren(expression).some((child) => readsTemporary(child, id))
  );
}
`;

export const READS_TEMPORARY_ACCEPTED = `
/** Whether \`expression\` reads the prepared reference in temporary \`id\`, in work linear in its size. */
function readsTemporary(expression: ExpressionPlan, id: number): boolean {
  const pending = [expression];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.kind === "preparedReference" && next.temporaryId === id) return true;
    for (const child of expressionPlanChildren(next)) pending.push(child);
  }
  return false;
}
`;
