/**
 * Telling the page. The page may be gone while main still works: closing the
 * last window starts the quit, and the quit lets an answered AI call finish
 * and save. `send` on a destroyed window throws, and a throw on the way to
 * the save lost an answer that was paid for. So: save first, then tell; and a
 * failed telling never reaches the work it tells about.
 */
type Emit = (channel: string, payload: unknown) => void;

interface IDestroyable {
  isDestroyed(): boolean;
}

/** The window, unless it (or its page) is destroyed. */
export const liveWindow = <
  W extends IDestroyable & { webContents: IDestroyable },
>(
  win: W | null,
): W | null =>
  win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win : null;

/** `emit` that never throws. */
export const quietEmit =
  (emit: Emit): Emit =>
  (channel, payload) => {
    try {
      emit(channel, payload);
    } catch (e) {
      console.warn(`[page] ${channel} not delivered:`, e);
    }
  };
