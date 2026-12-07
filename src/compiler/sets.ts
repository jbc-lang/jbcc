// Set operations for the compiler's assignment tracking. The in-place
// ones keep the same Set object, which other lists may hold.

/** A new set of the values in a or b. */
export function union<T>(a: Iterable<T>, b: Iterable<T>): Set<T> {
  const result = new Set<T>(a);
  for (const value of b) result.add(value);
  return result;
}

/** A new set of the values of a that b has. */
export function intersection<T>(a: Iterable<T>, b: { has(value: T): boolean }): Set<T> {
  const result = new Set<T>();
  for (const value of a) if (b.has(value)) result.add(value);
  return result;
}

/** A new set of the values of a that b does not have. */
export function difference<T>(a: Iterable<T>, b: { has(value: T): boolean }): Set<T> {
  const result = new Set<T>();
  for (const value of a) if (!b.has(value)) result.add(value);
  return result;
}

/** Add values to a, in place. */
export function addAll<T>(a: Set<T>, values: Iterable<T>): void {
  for (const value of values) a.add(value);
}

/** Remove from a, in place, the values b does not have. */
export function retainAll<T>(a: Set<T>, b: { has(value: T): boolean }): void {
  for (const value of [...a]) if (!b.has(value)) a.delete(value);
}
