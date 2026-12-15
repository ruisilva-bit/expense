export type ListboxNavKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

/**
 * Next active index for a listbox with `count` options.
 * Movement is clamped at both ends (no wrap). `current` may be -1 (no active option).
 * Returns -1 when the list is empty.
 */
export function nextIndex(current: number, count: number, key: ListboxNavKey): number {
  if (count <= 0) return -1;
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return count - 1;
    case "ArrowDown":
      return current < 0 ? 0 : Math.min(current + 1, count - 1);
    case "ArrowUp":
      return current < 0 ? count - 1 : Math.max(current - 1, 0);
  }
}

/**
 * Typeahead: index of the next option whose label starts with `buffer` (case-insensitive).
 * A single-character buffer searches after `from` (so repeated presses cycle through matches);
 * a longer buffer searches from `from` itself. Wraps around. Returns -1 when nothing matches.
 */
export function typeaheadIndex(options: string[], buffer: string, from: number): number {
  const needle = buffer.trim().toLowerCase();
  const count = options.length;
  if (count === 0 || needle === "") return -1;
  const start = needle.length === 1 ? from + 1 : Math.max(from, 0);
  for (let step = 0; step < count; step += 1) {
    const index = (((start + step) % count) + count) % count;
    if (options[index].toLowerCase().startsWith(needle)) return index;
  }
  return -1;
}
