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
 * origin and scheme (Vite's reloads — a blob: document reports its creator's
 * origin, so the scheme is compared too); a file app only to the same file
 * (any query or hash; the path compared decoded, with only a Windows drive
 * letter's case folded — the rest of the path keeps its case, as a
 * case-sensitive volume may hold a `gladlog.app` beside `Gladlog.app`).
 * Unparseable URLs are refused.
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
    return t.protocol === a.protocol && t.origin === a.origin;
  return false;
}

const filePath = (pathname: string): string => {
  let p = pathname;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    // keep the escaped spelling
  }
  return p.replace(/^\/([A-Za-z]):/, (_m, d: string) => `/${d.toLowerCase()}:`);
};

/** The navigation event the guard reads (Electron's `will-navigate` /
 * `will-redirect` details). */
export interface NavigationEvent {
  preventDefault(): void;
  /** `will-redirect`: false for a subframe's redirect */
  isMainFrame?: boolean;
}

/** The part of Electron's WebContents the guard uses. */
export interface NavigationSource {
  on(
    event: "will-navigate",
    listener: (event: NavigationEvent, url: string) => void,
  ): unknown;
  on(
    event: "will-redirect",
    listener: (event: NavigationEvent, url: string) => void,
  ): unknown;
}

/**
 * Refuse every navigation of `contents` outside the app document at
 * `appUrl`; a refused http(s) link goes to `openExternal`. A main-frame
 * server redirect off the app document (a dev URL answering 302 elsewhere)
 * is refused the same way, without opening anything: no one clicked it.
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
  contents.on("will-redirect", (event, url) => {
    if (event.isMainFrame === false) return;
    if (isAllowedNavigation(url, appUrl)) return;
    event.preventDefault();
    onRefused?.(url);
  });
}
