/** Start the page over: the one way back from a data file that failed to
 * import (analysisData.ts). Its own module so that a test can watch it. */
export function reloadWindow(): void {
  window.location.reload();
}
