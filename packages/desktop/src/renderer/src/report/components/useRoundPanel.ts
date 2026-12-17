import { useEffect, useState } from "react";

import type { ReportSource } from "../derive/types";

/** Panels may remount under the same match id with a different parsed source.
 * Never expose the previous snapshot while the new read is in flight. */
export function useRoundPanel<T>(
  source: ReportSource,
  inspect: (source: ReportSource) => Promise<T>,
  enabled = true,
) {
  const [result, setResult] = useState<{ source: ReportSource; data: T | null }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const settle = (data: T | null) => {
      if (active) setResult({ source, data: data ?? null });
    };
    void inspect(source).then(settle, () => settle(null));
    return () => {
      active = false;
    };
  }, [source, inspect, enabled, attempt]);
  return {
    data: result?.source === source ? result.data : undefined,
    retry() {
      setResult(undefined);
      setAttempt((n) => n + 1);
    },
  };
}
