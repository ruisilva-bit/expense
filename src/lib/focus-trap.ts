/**
 * Next index inside a focus trap with `count` focusable elements.
 * `current` is the index of the focused element (-1 when focus is outside the list).
 * Returns -1 when there is nothing to focus.
 */
export function nextFocusIndex(current: number, count: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return shift ? count - 1 : 0;
  if (shift) return current === 0 ? count - 1 : current - 1;
  return current === count - 1 ? 0 : current + 1;
}
