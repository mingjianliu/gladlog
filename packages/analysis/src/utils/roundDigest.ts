/**
 * roundDigest.ts — one short text for everything a round object holds.
 *
 * Two copies of one round (the page of another open, the report's and the
 * prompt's) are read by the action stack once, if they are the same round to
 * the last field. So nothing is chosen here: every own field of every object
 * is in, by name and value, down to the rows; a field the round is given
 * tomorrow is in as well. What is not reached is not the round's (`WeakMap`
 * companions); `stackReadiness.ts` says what it does about those.
 */
const numbers = new Float64Array(1);
const words = new Int32Array(numbers.buffer);

/** Performance: a round has some hundred thousand texts and a few thousand
 * different ones. */
let texts = new Map<string, number>();
const MAX_TEXTS = 200_000;
function textHash(s: string): number {
  let h = texts.get(s);
  if (h === undefined) {
    h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++)
      h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    if (texts.size >= MAX_TEXTS) texts = new Map();
    texts.set(s, h);
  }
  return h;
}

/** Undefined for a value that holds something a walk over its fields does not
 * show (a function, a Map with its own idea of a key): there is no saying two
 * of those are the same. */
export function roundDigest(value: unknown): string | undefined {
  let a = 17;
  let b = 0x9e3779b9 | 0;
  let c = 0x811c9dc5 | 0;
  let fields = 0;
  let opaque = false;
  const seen = new Map<object, number>();
  const add = (x: number): void => {
    a = (Math.imul(a, 31) + x) | 0;
    b = Math.imul(b ^ x, 0x5bd1e995);
    b ^= b >>> 15;
    c = Math.imul(c ^ (x >>> 7) ^ (x << 9), 0x01000193);
    fields++;
  };
  const walk = (v: unknown): void => {
    switch (typeof v) {
      case "number":
        numbers[0] = v;
        add(1);
        add(words[0]!);
        add(words[1]!);
        return;
      case "string":
        add(2);
        add(v.length);
        add(textHash(v));
        return;
      case "boolean":
        add(v ? 3 : 4);
        return;
      case "undefined":
        add(5);
        return;
      case "object":
        break;
      default:
        opaque = true;
        return;
    }
    if (v === null) return add(6);
    // (one row is in several lists: the second time it is that same row)
    const before = seen.get(v);
    if (before !== undefined) {
      add(7);
      return add(before);
    }
    seen.set(v, seen.size);
    if (Array.isArray(v)) {
      add(8);
      add(v.length);
      for (const x of v) walk(x);
      return;
    }
    const proto = Object.getPrototypeOf(v) as unknown;
    if (proto !== Object.prototype && proto !== null) {
      opaque = true;
      return;
    }
    const keys = Object.keys(v);
    add(9);
    add(keys.length);
    for (const key of keys) {
      add(textHash(key));
      walk((v as Record<string, unknown>)[key]);
    }
  };
  walk(value);
  return opaque
    ? undefined
    : [a, b, c].map((h) => (h >>> 0).toString(36)).join(".") + `.${fields}`;
}
