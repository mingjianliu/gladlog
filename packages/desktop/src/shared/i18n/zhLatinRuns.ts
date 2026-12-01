/**
 * The zh report's language gate (GH #229 step 3, T383): inside a string that
 * holds Chinese, a run of Latin script is allowed only when it is
 *  - a name: a unit's or a spell's (the caller's set — English spell names
 *    and the log's own, in whatever client language it was written);
 *  - one of the Latin terms the zh report dictionary deliberately writes
 *    (`ZH_REPORT_LATIN_TERMS` — a hand list, so a new English word in a zh
 *    string is a decision, not a pass: test/zhLatinGate.test.ts fails on
 *    a `report.*` zh value with a Latin word the list lacks);
 *  - a number with its unit (`25.4s`, `12k`, `31 yd` is not — `码` is);
 *  - names and those joined by `/`, `+`, `×N`, `→`, parentheses — a name
 *    that itself carries one of those, or Chinese, read whole first.
 * And an English list separator (`; ` between two Latin runs) is no zh
 * separator either. Everything else is an English phrase spliced into a zh
 * sentence. Read by test/zhLatinGate.test.ts and scripts/zhLatinScan.ts.
 */
import { zhMessages } from "./zh/index";

const CJK = /[一-鿿]/;
/** A Latin run: words, digits and the punctuation a name or number carries
 * — starting at a word's first letter, not at the unit of a number (`1.6s`)
 * nor inside a name with accented letters (`Ñ`, `é` are Latin script too). */
const LATIN_RUN =
  /(?<![\p{Script=Latin}\d])\p{Script=Latin}[\p{Script=Latin}\d'’:,.!\-+%×/()&]*(?:\s+[\p{Script=Latin}\d'’:,.!\-+%×/()&]+)*/gu;
const LATIN_WORD = /[A-Za-z][A-Za-z'’-]*/g;
const NUMBER_WITH_UNIT = /^[\d.]+(?:s|k|m|%)?$|^×\d+$/;
/** Numbers with their units closing a run (`… 6.0s`, `… 12k ×2`). */
const TRAILING_NUMBERS = /(?:\s+(?:[\d.]+(?:s|k|m|%)?|×\d+))+$/;
/** `; ` between two Latin runs: an English list separator. */
const EN_LIST_SEP = /[\p{Script=Latin}\d)%] ?; \p{Script=Latin}/u;

/**
 * The Latin words the zh `report.*` dictionary values write today (2026-11-29):
 * glossary terms (`CD`, `GCD`, `DoT`, `DR`, `CC`, `LoS`, `HP`, `purge`,
 * `ready`, `debuff`, `root`, `uptime`, `dampening`), units and number
 * suffixes (`s`, `k`, `yd`, `p`, `M`), product and file words (`AI`, `CLI`,
 * `API`, `OBS`, `Markdown`, `log`, `raw`, `txt`, `gladlog`, `prompt`, …) and
 * key names (`Ctrl`, `Shift`). Adding a word here is adding English to the
 * zh report.
 */
export const ZH_REPORT_LATIN_TERMS: ReadonlySet<string> = new Set([
  "AI",
  "API",
  "CC",
  "CD",
  "CLI",
  "Ctrl",
  "DPS",
  "DR",
  "Dampening",
  "DoT",
  "GCD",
  "HP",
  "Hybrid",
  "Key",
  "LoS",
  "M",
  "MP",
  "Markdown",
  "OBS",
  "Shift",
  "Shuffle",
  "Solo",
  "advancedSamples",
  "dampening",
  "debuff",
  "feed",
  "finding",
  "findings",
  "gladlog",
  "gladlog-sync",
  "k",
  "key",
  "log",
  "maxHp",
  "on",
  "p",
  "prompt",
  "purge",
  "raw",
  "ready",
  "root",
  "s",
  "seek",
  "shuffle",
  "txt",
  "uptime",
  "vs",
  "yd",
]);

/** Every Latin word a zh `report.*` dictionary string writes (functions left
 * out: their output is read where it is shown) — what the test holds
 * `ZH_REPORT_LATIN_TERMS` to. */
export function zhReportDictionaryLatinWords(): Set<string> {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(zhMessages))
    if (k.startsWith("report.") && typeof v === "string")
      for (const w of v.replace(/\{\w+\}/g, " ").match(LATIN_WORD) ?? [])
        out.add(w);
  return out;
}

/** A name the run splitting below would cut: one carrying a separator
 * (`First In, Last Out`, `Invoke Xuen, the White Tiger`) or Chinese
 * (`PvP饰品`, a zh client's name). Such a name is read whole first (T419). */
const COMPOUND_NAME = /[,+/()→]|\p{Script=Han}/u;
/** A Latin word, as a compound name's index key and the text's lookup. */
const NAME_WORD = /\p{Script=Latin}[\p{Script=Latin}\d'’-]*/gu;
/** What a compound name is masked with: no Latin, no Chinese, so a run
 * stops at it and nothing reads it as a word. */
const NAME_MASK = "\uFFFC";
const compoundIndexes = new WeakMap<
  ReadonlySet<string>,
  Map<string, string[]>
>();
/** The compound names of `names` keyed by their first Latin word, longest
 * first — one pass over the set, kept for as long as the set lives. */
function compoundIndex(names: ReadonlySet<string>): Map<string, string[]> {
  let idx = compoundIndexes.get(names);
  if (idx) return idx;
  idx = new Map();
  for (const n of names) {
    if (!COMPOUND_NAME.test(n)) continue;
    const first = n.match(NAME_WORD)?.[0];
    if (!first || !n.startsWith(first)) continue;
    const list = idx.get(first) ?? [];
    list.push(n);
    idx.set(first, list);
  }
  for (const list of idx.values()) list.sort((a, b) => b.length - a.length);
  compoundIndexes.set(names, idx);
  return idx;
}
/** `text` with every compound name it holds masked (`NAME_MASK`). */
function maskCompoundNames(text: string, names: ReadonlySet<string>): string {
  const idx = compoundIndex(names);
  if (!idx.size) return text;
  let out = text;
  for (const w of text.match(NAME_WORD) ?? [])
    for (const n of idx.get(w) ?? [])
      if (out.includes(n)) out = out.split(n).join(NAME_MASK);
  return out;
}

/** The offending Latin runs of `text` (empty when it holds no Chinese). */
export function zhLatinRuns(
  rawText: string,
  names: ReadonlySet<string>,
): string[] {
  if (!CJK.test(rawText)) return [];
  const text = maskCompoundNames(rawText, names);
  const terms = ZH_REPORT_LATIN_TERMS;
  const okAs = (p: string) =>
    names.has(p) || terms.has(p) || NUMBER_WITH_UNIT.test(p);
  // a name followed by its numbers (`Psychic Scream 6.0s`)
  const ok = (p: string) => okAs(p) || okAs(p.replace(TRAILING_NUMBERS, ""));
  const out: string[] = [];
  for (const m of text.match(LATIN_RUN) ?? []) {
    // a name that carries its own parentheses (`Fatebound Coin (Tails)`)
    // (exact first: `B.F.F.` keeps its last period)
    if (ok(m) || ok(m.replace(/[\s,.:]+$/, ""))) continue;
    const run = m
      .replace(/[\s,.:()-]+$/, "")
      .replace(/^[(]+/, "")
      .trim();
    if (run.replace(/[^\p{Script=Latin}]/gu, "").length < 3) continue;
    if (ok(run)) continue;
    const parts = run
      .split(/\s*(?:,|\+|\/|→|×\d+|\(|\))\s*/)
      .map((p) => p.trim())
      .filter(Boolean);
    // each part a name, or dictionary words and numbers (`Name(98% HP`)
    if (parts.length && parts.every((p) => ok(p) || p.split(/\s+/).every(ok)))
      continue;
    // a run of dictionary words and numbers only (`CD 6s`)
    if (run.split(/\s+/).every(ok)) continue;
    out.push(run);
  }
  if (EN_LIST_SEP.test(text)) out.push("; ");
  return out;
}
