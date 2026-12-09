import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";

/**
 * Windowed rendering for a long scrolling list (T575, GH #226.4 / #218 9.5):
 * only the entries that intersect the scroll viewport, plus `overscanPx` above
 * and below, are rendered; the scroller's padding stands in for the rest, so
 * the scroll height and the scrollbar stay those of the whole list and no
 * spacer element joins the list's children.
 *
 * Heights: each rendered entry is measured after it commits (its
 * `data-vkey` child of the scroller) and remembered by key; an entry never
 * rendered counts `estimate(i)`. Until the scroller has had a non-zero
 * height (jsdom, a list mounted inside a hidden page) every entry is
 * rendered, as before windowing; once it has, a hidden scroller (height 0,
 * e.g. the parked match page) keeps the last window.
 */
export function useListWindow(
  scrollerRef: RefObject<HTMLElement | null>,
  keys: readonly string[],
  estimate: (i: number) => number,
  overscanPx = 600,
): {
  start: number;
  end: number;
  padTop: number;
  padBottom: number;
} {
  // key → measured height; replaced (not mutated) when a height changes, so
  // the offsets below recompute
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [view, setView] = useState<{ top: number; height: number } | null>(
    null,
  );

  const read = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const height = el.clientHeight;
    if (height <= 0) return; // hidden: keep the last window
    const top = el.scrollTop;
    setView((v) =>
      v && v.top === top && v.height === height ? v : { top, height },
    );
  }, [scrollerRef]);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;
    const raf =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (cb: () => void) => setTimeout(cb, 16) as unknown as number;
    const cancel =
      typeof cancelAnimationFrame === "function"
        ? cancelAnimationFrame
        : (id: number) => clearTimeout(id);
    let pending = 0;
    const schedule = () => {
      if (pending) return;
      pending = raf(() => {
        pending = 0;
        read();
      });
    };
    read();
    el.addEventListener("scroll", schedule, { passive: true });
    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(schedule)
        : null;
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", schedule);
      ro?.disconnect();
      if (pending) cancel(pending);
    };
  }, [scrollerRef, read]);

  const offsets = useMemo(() => {
    const out = new Float64Array(keys.length + 1);
    for (let i = 0; i < keys.length; i++)
      out[i + 1] = out[i]! + (heights.get(keys[i]!) ?? estimate(i));
    return out;
  }, [keys, estimate, heights]);

  const n = keys.length;
  let start = 0;
  let end = n;
  if (view) {
    const lo = Math.max(0, view.top - overscanPx);
    const hi = view.top + view.height + overscanPx;
    start = firstEndingAfter(offsets, lo);
    end = Math.max(start, firstStartingAtOrAfter(offsets, hi));
  }

  // Measure what was rendered; a changed height re-lays the window out.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    let next: Map<string, number> | null = null;
    for (const child of Array.from(el.children)) {
      const key = (child as HTMLElement).dataset?.vkey;
      if (key === undefined) continue;
      const h = child.getBoundingClientRect().height;
      if (h <= 0) continue; // not laid out (hidden page, jsdom)
      if (Math.abs((heights.get(key) ?? -1) - h) > 0.01) {
        next ??= new Map(heights);
        next.set(key, h);
      }
    }
    if (next) setHeights(next);
    // The list may have shrunk (a filter) and the browser clamped scrollTop
    // with no scroll event yet: re-read so the window follows at once.
    read();
  }, [scrollerRef, read, heights, keys, start, end]);

  return {
    start,
    end,
    padTop: offsets[start]!,
    padBottom: offsets[n]! - offsets[end]!,
  };
}

/** The first index whose entry ends after `y` (n when none). */
function firstEndingAfter(offsets: Float64Array, y: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1]! > y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** The first index whose entry starts at or after `y` (n when none). */
function firstStartingAtOrAfter(offsets: Float64Array, y: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid]! >= y) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}
