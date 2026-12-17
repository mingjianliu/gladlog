/** Offline reference for the live health contract. Keep this dependency-free:
 * the replay implementation is the subject of this check. Raw rows have an
 * absolute millisecond timestamp and a zero-based line within the round. */
type Moment = { timestamp: number; lineIndex: number };
export type HealthRow = Moment & { hp: number; maxHp: number; correctedMax?: number };
type Life = { deaths: readonly Moment[]; resurrected: readonly Moment[] };

function order(a: Moment, b: Moment) {
  return a.timestamp - b.timestamp || a.lineIndex - b.lineIndex;
}

// Independent of query order, including when a capture is replayed backwards.
function split(rows: readonly Moment[], ms: number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (rows[mid].timestamp <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function healthWitness(
  raw: readonly HealthRow[],
  life?: Life,
  legacyCaps = false,
) {
  const samples = [...raw].sort(order);
  // The last transition wins, including a later positive row in the same ms.
  // Even an unusable cap can accompany positive evidence of life.
  const transitions = life?.deaths.length ? [
    ...life.deaths.map(r => ({ ...r, died: true })),
    ...life.resurrected.map(r => ({ ...r, died: false })),
    ...samples.filter(r => Number.isFinite(r.hp) && r.hp > 0)
      .map(r => ({ timestamp: r.timestamp, lineIndex: r.lineIndex, died: false })),
  ].sort(order) : [];

  return (ms: number) => {
    const last = transitions[split(transitions, ms) - 1];
    const death = last?.died ? { line: last.lineIndex, ms: last.timestamp } : null;
    const i = split(samples, ms);
    const sample: HealthRow | undefined = i ? samples[i - 1] : undefined;
    const next: HealthRow | undefined = samples[i];
    const ageMs = sample ? ms - sample.timestamp : null;
    const max = (legacyCaps ? sample?.correctedMax : undefined) ?? sample?.maxHp ?? NaN;
    let cause: string | undefined;
    let value = death && !legacyCaps ? `death|${death.line}|${death.ms}` : null;
    if (!sample) cause = next ? "before-first-sample" : "no-sample-entire-round";
    else if (ms - sample.timestamp > 1500) cause = "stale";
    else if (!(max > 0)) cause = "nonpositive-cap";
    else if (!(sample.hp >= 0)) cause = "negative-or-invalid-health";
    else if (sample.hp > max) cause = "above-cap";
    else {
      const ratio = sample.hp / max;
      const tenths = Math.round(ratio * 1000);
      const percent = tenths === 0 && sample.hp > 0
        ? Number((100 * ratio).toPrecision(3)) : tenths / 10;
      value = [sample.lineIndex, sample.timestamp, percent, max].join("|");
    }
    return { sample, next, ageMs, death, cause, value };
  };
}
