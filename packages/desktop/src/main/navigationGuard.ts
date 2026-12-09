/**
 * The main window's navigation allowlist (T578, GH #151.5). The window shows
 * one document — the renderer's index.html (or the dev server in
 * development) — and switches views inside it by state and URL hash. A
 * navigation anywhere else (a plain <a href> to a web page, a dropped file,
 * a script setting location) would replace the whole app with that page and
 * strand the player outside it, with the preload bridge exposed to whatever
 * loaded. So only the app's own document may load; a web link opens in the
 * system browser instead, the same rule as the openExternal IPC.
 */

/** A URL the system browser may open: http(s) only (never file:, javascript:,
 * custom schemes). Shared with ipc.ts's `gladlog:app:openExternal`. */
export function isExternalWebUrl(url: string): boolean {
  return /^https?:\/\//.test(url);
}

/**
 * Whether the main window may navigate to `target`, given the URL of the app
 * document it loaded (`appUrl`): a dev-server app may go anywhere on its own
 * origin (Vite's reloads); a file app only to the same file (any query or
 * hash; the path compared decoded and case-insensitively, as a Windows drive
 * letter or an escaped space may be spelled either way). Unparseable URLs are
 * refused.
 */
export function isAllowedNavigation(target: string, appUrl: string): boolean {
  let t: URL;
  let a: URL;
  try {
    t = new URL(target);
    a = new URL(appUrl);
  } catch {
    return false;
  }
  if (a.protocol === "file:")
    return (
      t.protocol === "file:" &&
      t.host === a.host &&
      filePath(t.pathname) === filePath(a.pathname)
    );
  if (a.protocol === "http:" || a.protocol === "https:")
    return t.origin === a.origin;
  return false;
}

const filePath = (pathname: string): string => {
  try {
    return decodeURIComponent(pathname).toLowerCase();
  } catch {
    return pathname.toLowerCase();
  }
};

/** The part of Electron's WebContents the guard uses. */
export interface NavigationSource {
  on(
    event: "will-navigate",
    listener: (event: { preventDefault(): void }, url: string) => void,
  ): unknown;
}

/**
 * Refuse every navigation of `contents` outside the app document at
 * `appUrl`; a refused http(s) link goes to `openExternal`.
 */
export function installNavigationGuard(
  contents: NavigationSource,
  appUrl: string,
  openExternal: (url: string) => unknown,
  onRefused?: (url: string) => void,
): void {
  contents.on("will-navigate", (event, url) => {
    if (isAllowedNavigation(url, appUrl)) return;
    event.preventDefault();
    onRefused?.(url);
    if (isExternalWebUrl(url))
      Promise.resolve()
        .then(() => openExternal(url))
        .catch(() => {});
  });
}
