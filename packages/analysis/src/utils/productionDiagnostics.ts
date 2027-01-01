/** Counts only stable producer labels. Never retain thrown values or input data. */
export class ProductionDiagnostics {
  readonly counts = new Map<string, number>();

  record(kind: string): void {
    this.counts.set(kind, (this.counts.get(kind) ?? 0) + 1);
  }

  /** Scope a synchronous producer only. Restore before any await or next owner. */
  run<T>(produce: () => T): T {
    const previous = scope.active;
    scope.active = this;
    try {
      return produce();
    } finally {
      scope.active = previous;
    }
  }

  assertComplete(): void {
    if (!this.counts.size) return;
    const summary = [...this.counts].map(([key, count]) => key + "=" + count);
    throw new Error("Incomplete analysis: " + summary.sort().join(", "));
  }
}

// Renderer and main-process consumers can inspect their own process totals.
// A corpus run always supplies an isolated collector.
export const runtimeDiagnostics = new ProductionDiagnostics();
const scope = { active: runtimeDiagnostics };

export function recordProductionFailure(kind: string): void {
  scope.active.record(kind);
}
