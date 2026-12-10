/**
 * The median of `n` values held as log bins (bin `b` = values in
 * [ratio^b, ratio^(b+1)), centre ratio^(b + 0.5)): the centre of the bin of
 * the middle value, or for an even `n` the mean of the centres of the bins
 * of the two middle values (ranks n/2 and n/2 + 1, 1-based) — pipeline T623
 * (codex 85-tk-L2-T623-1 #3: Blood Plague's 42 hits read 890, the lower
 * middle, for 1,038.5). Undefined for an empty map.
 */
export function binnedMedian(
  bins: ReadonlyMap<number, number>,
  n: number,
  ratio: number,
): number | undefined {
  const lo = Math.ceil(n / 2);
  const hi = Math.floor(n / 2) + 1;
  const centre = (b: number) => ratio ** (b + 0.5);
  let acc = 0;
  let loBin: number | undefined;
  for (const [b, c] of [...bins].sort((x, y) => x[0] - y[0])) {
    acc += c;
    if (loBin === undefined && acc >= lo) loBin = b;
    if (acc >= hi) return (centre(loBin!) + centre(b)) / 2;
  }
  return undefined;
}
