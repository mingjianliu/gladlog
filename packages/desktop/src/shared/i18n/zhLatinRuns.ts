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
  "Codex",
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
/** What a compound name is masked with: one Latin word per occurrence, so
 * the run around it keeps its length and its Latin ends (`by <name>` is a
 * 3+-letter run, `<name>; Oris` an English list), and the run is reported
 * with the name put back (codex T419-1 #2). */
/** The mask's stem: `Qxname`, lengthened until the text does not hold it,
 * so a mask is never text the label itself wrote (codex T419-2 #2). */
function maskStem(text: string): string {
  let stem = "Qxname";
  while (text.includes(stem)) stem += "q";
  return stem;
}
/** A compound name in the index: the name, and where its first Latin word
 * sits in it (`强化Vela`: 2 — a Han-first name, codex T419-1 #4). */
interface ICompoundName {
  name: string;
  lead: number;
}
const compoundIndexes = new WeakMap<
  ReadonlySet<string>,
  Map<string, ICompoundName[]>
>();
/** The compound names of `names` keyed by their first Latin word, longest
 * first — one pass over the set, kept for as long as the set lives. */
function compoundIndex(
  names: ReadonlySet<string>,
): Map<string, ICompoundName[]> {
  let idx = compoundIndexes.get(names);
  if (idx) return idx;
  idx = new Map();
  for (const name of names) {
    if (!COMPOUND_NAME.test(name)) continue;
    const first = new RegExp(NAME_WORD.source, "u").exec(name);
    if (!first) continue;
    const list = idx.get(first[0]) ?? [];
    list.push({ name, lead: first.index });
    idx.set(first[0], list);
  }
  for (const list of idx.values())
    list.sort((a, b) => b.name.length - a.name.length);
  compoundIndexes.set(names, idx);
  return idx;
}
/** A Latin letter or digit: what may not follow a name ending in one, so
 * `Vela, Echo` does not match inside `Vela, Echoes` (codex T419-1 #3); a
 * name ending in Chinese ends its word itself (`Vela饰品CD`, T419-2 #1). */
const WORD_CHAR = /[\p{Script=Latin}\d]/u;
interface IMaskedText {
  text: string;
  masked: string[];
  masks: string[];
  padded: Array<[boolean, boolean]>;
  /** The masks' stem ("" when nothing was masked). */
  stem: string;
}
/** `text` with every compound name it holds masked, left to right, the
 * longest complete name at each word (never part of a longer one, never a
 * name cut off mid-word); `masks[i]` is the word that stands for
 * `masked[i]`, and `padded[i]` the spaces put before / after it.
 * Each word is tried only against its own names, at its own position. */
function maskCompoundNames(
  text: string,
  names: ReadonlySet<string>,
): IMaskedText {
  const masked: string[] = [];
  const masks: string[] = [];
  const idx = compoundIndex(names);
  if (!idx.size) return { text, masked, masks, padded: [], stem: "" };
  const padded: Array<[boolean, boolean]> = [];
  let stem = "";
  let out = "";
  let last = 0;
  for (const w of text.matchAll(NAME_WORD)) {
    if (w.index < last) continue;
    for (const c of idx.get(w[0]) ?? []) {
      const start = w.index - c.lead;
      const end = start + c.name.length;
      if (
        start < last ||
        !text.startsWith(c.name, start) ||
        (WORD_CHAR.test(c.name.at(-1) ?? "") && WORD_CHAR.test(text[end] ?? ""))
      )
        continue;
      stem ||= maskStem(text);
      const mask = `${stem}${masked.length}q`;
      // a name's Chinese end keeps the Latin beside it a word of its own
      // (`Vela饰品CD`: `<mask> CD`, codex T419-2 #1)
      const pre =
        !WORD_CHAR.test(c.name[0] ?? "") &&
        WORD_CHAR.test(text[start - 1] ?? "")
          ? " "
          : "";
      const post =
        !WORD_CHAR.test(c.name.at(-1) ?? "") && WORD_CHAR.test(text[end] ?? "")
          ? " "
          : "";
      out += text.slice(last, start) + pre + mask + post;
      masks.push(mask);
      padded.push([pre !== "", post !== ""]);
      masked.push(c.name);
      last = end;
      break;
    }
  }
  return { text: out + text.slice(last), masked, masks, padded, stem };
}

/** The offending Latin runs of `text` (empty when it holds no Chinese). */
export function zhLatinRuns(
  rawText: string,
  names: ReadonlySet<string>,
): string[] {
  if (!CJK.test(rawText)) return [];
  const { text, masked, masks, padded, stem } = maskCompoundNames(
    rawText,
    names,
  );
  const maskSet = new Set(masks);
  // one pass per reported run, each mask put back with only the spaces the
  // text itself had beside it (codex T419-3 #1 / #2)
  const maskAt = stem ? new RegExp(`( ?)${stem}(\\d+)q( ?)`, "g") : null;
  const unmask = (r: string) =>
    maskAt
      ? r.replace(maskAt, (whole, lead: string, i: string, trail: string) => {
          const n = Number(i);
          const name = masked[n];
          if (name === undefined) return whole;
          const [pre, post] = padded[n]!;
          return (pre ? "" : lead) + name + (post ? "" : trail);
        })
      : r;
  const terms = ZH_REPORT_LATIN_TERMS;
  const okAs = (p: string) =>
    names.has(p) || terms.has(p) || NUMBER_WITH_UNIT.test(p) || maskSet.has(p);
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
    out.push(unmask(run));
  }
  if (EN_LIST_SEP.test(text)) out.push("; ");
  return out;
}
