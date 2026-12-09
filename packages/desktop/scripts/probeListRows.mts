/**
 * Match-list readers for the built-app probes (T575). The list renders only
 * the rows in view, so the DOM no longer says how many matches it holds, which
 * is the N-th, or whether the backfill is over (the "loading more" row sits at
 * the list's end, so it is unmounted while the window is elsewhere). The list
 * states all three: `data-backfill` ("loading" | "done"), `data-rows` (match
 * rows in the filtered list) and each mounted row's `data-row` ordinal.
 *
 * A build from before T575 has none of the three and mounts every row: each
 * reader falls back to the old DOM reading when the list lacks `data-rows`,
 * so a before/after run can still measure the older build.
 *
 * All exports are page-side JavaScript as strings: tsx's keepNames helper does
 * not exist in the page, so the probes evaluate strings, not functions.
 */
const LIST = "document.querySelector('[data-testid=match-list]')";
/** Rows of a pre-T575 build, where every row is mounted. */
const OLD_ROWS = `${LIST}?.querySelectorAll("li:not(.mlr-group):not(.loading-more)")`;
/** true when the list states its rows (T575 and later). */
const WINDOWED = `(${LIST}?.dataset.rows !== undefined)`;

/** true once the list's meta backfill has finished. */
export const LIST_BACKFILL_DONE = `(${WINDOWED} ? ${LIST}.dataset.backfill === 'done' : !!${LIST} && !document.querySelector('.loading-more'))`;

/** The number of match rows the list holds (mounted or not). */
export const LIST_ROW_COUNT = `(${WINDOWED} ? Number(${LIST}.dataset.rows) : (${OLD_ROWS}?.length ?? 0))`;

/** The mounted `<li>` of the n-th match row (null when not mounted). */
export const listRow = (n: number): string =>
  `(${WINDOWED} ? ${LIST}.querySelector('li[data-row="${n}"]') : (${OLD_ROWS}?.[${n}] ?? null))`;

/**
 * A promise that scrolls the list until the n-th match row is mounted and
 * stays in view; resolves true, or false when the list holds no such row.
 * It first jumps to the row's proportional position (rows * n / count), so
 * the walk that follows is a few screens whatever the list's length.
 */
export const revealListRow = (n: number): string => `(async () => {
  const ul = ${LIST};
  if (!ul) return false;
  if (!${WINDOWED}) {
    const li = ${OLD_ROWS}[${n}];
    if (!li) return false;
    li.scrollIntoView({ block: "nearest" });
    return true;
  }
  const count = Number(ul.dataset.rows);
  if (!(${n} < count)) return false;
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  if (!ul.querySelector('li[data-row="${n}"]')) {
    ul.scrollTop = Math.max(0, (ul.scrollHeight * ${n}) / count - ul.clientHeight / 2);
    await frame();
  }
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
