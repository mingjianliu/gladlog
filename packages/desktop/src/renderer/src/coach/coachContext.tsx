import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

import type { CoachScope } from "../../../shared/globalCoach";

/** "dock": beside the page; "page": in its place. */
export type CoachMode = "closed" | "dock" | "page";

/** Narrower than this, the coach and the page do not fit side by side. */
const NARROW = "(max-width: 1023px)";

/** What another part of the app opened the coach with. */
export interface CoachRequest {
  scope?: CoachScope;
  /** Added to what is already typed. */
  draft?: string;
  nonce: number;
}

interface CoachContextValue {
  mode: CoachMode;
  /** It is in the page's place: asked for, or no room beside the page. */
  page: boolean;
  /** No room beside the page. */
  narrow: boolean;
  setMode(mode: CoachMode): void;
  /** Open it (as it was last seen) and put the cursor in the question. */
  open(request?: Omit<CoachRequest, "nonce">): void;
  request: CoachRequest | null;
}

const CoachContext = createContext<CoachContextValue>({
  mode: "closed",
  page: false,
  narrow: false,
  setMode: () => {},
  open: () => {},
  request: null,
});
export const useCoach = () => useContext(CoachContext);

/** Only how the coach is shown lives here. The conversation and the draft are
 * the panel's own, so that typing does not render the whole app. */
export function CoachProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<CoachMode>("closed");
  const [request, setRequest] = useState<CoachRequest | null>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const q = window.matchMedia?.(NARROW);
    if (!q) return;
    const apply = () => setNarrow(q.matches);
    apply();
    q.addEventListener("change", apply);
    return () => q.removeEventListener("change", apply);
  }, []);
  const page = mode === "page" || (mode === "dock" && narrow);
  const open = useCallback((r: Omit<CoachRequest, "nonce"> = {}) => {
    setMode((m) => (m === "closed" ? "dock" : m));
    setRequest((old) => ({ ...r, nonce: (old?.nonce ?? 0) + 1 }));
  }, []);
  const value = useMemo(
    () => ({ mode, page, narrow, setMode, open, request }),
    [mode, page, narrow, open, request],
  );
  return (
    <CoachContext.Provider value={value}>{children}</CoachContext.Provider>
  );
}
