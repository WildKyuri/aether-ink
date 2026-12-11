export type InsertionSide = 'before' | 'after';
export type LibraryPlacement = InsertionSide | 'inside';

export function insertRelative(
  order: readonly string[], id: string, anchor: string | null, side: InsertionSide,
): string[] {
  if (id === anchor) return [...order];
  const result = order.filter((other) => other !== id);
  const index = anchor === null ? result.length : result.indexOf(anchor);
  if (index < 0) throw new Error('El elemento de destino ya no existe.');
  result.splice(index + (anchor !== null && side === 'after' ? 1 : 0), 0, id);
  return result;
}
