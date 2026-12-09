/**
 * Match-list readers for the built-app probes (T575). The list renders only
 * the rows in view, so the DOM no longer says how many matches it holds, which
 * is the N-th, or whether the backfill is over (the "loading more" row sits at
 * the list's end, so it is unmounted while the window is elsewhere). The list
 * states all three: `data-backfill` ("loading" | "done"), `data-rows` (match
 * rows in the filtered list) and each mounted row's `data-row` ordinal.
 *
 * All exports are page-side JavaScript as strings: tsx's keepNames helper does
 * not exist in the page, so the probes evaluate strings, not functions.
 */
const LIST = "document.querySelector('[data-testid=match-list]')";

/** true once the list's meta backfill has finished. */
export const LIST_BACKFILL_DONE = `${LIST}?.dataset.backfill === 'done'`;

/** The number of match rows the list holds (mounted or not). */
export const LIST_ROW_COUNT = `Number(${LIST}?.dataset.rows ?? 0)`;

/** The mounted `<li>` of the n-th match row (null when not mounted). */
export const listRow = (n: number): string =>
  `${LIST}?.querySelector('li[data-row="${n}"]')`;

/**
 * A promise that scrolls the list until the n-th match row is mounted and
 * stays in view; resolves true, or false when the list holds no such row.
 */
export const revealListRow = (n: number): string => `(async () => {
  const ul = ${LIST};
  if (!ul || !(${n} < Number(ul.dataset.rows ?? 0))) return false;
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  for (let k = 0; k < 2000; k++) {
    const li = ul.querySelector('li[data-row="${n}"]');
    if (li) {
      // rows measured on the way in can move it: settle until it stays in view
      li.scrollIntoView({ block: "nearest" });
      await frame();
      const box = ul.getBoundingClientRect();
      const r = li.isConnected ? li.getBoundingClientRect() : null;
      if (r && r.top >= box.top - 1 && r.bottom <= box.bottom + 1) return true;
      continue;
    }
    const shown = [...ul.querySelectorAll("li[data-row]")].map((e) => Number(e.dataset.row));
    if (!shown.length) return false;
    const step = Math.max(ul.clientHeight * 0.8, 1);
    ul.scrollTop += ${n} > Math.max(...shown) ? step : -step;
    await frame();
  }
  return false;
})()`;
