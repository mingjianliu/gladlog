import { FACTS_BLOCK_SEP } from "@gladlog/analysis/src/analysis/factFormat";
import { menuRowHead } from "@gladlog/analysis/src/analysis/findingsCount";
import {
  CARRIER_TAGS,
  FACT_NAME,
  FIELD_SEPARATOR,
  isKnownPrimaryTag,
  MENU_ITEM,
  MENU_TYPES,
  PRINTED_DECIMAL,
  TIMELINE_STAMP,
} from "@gladlog/analysis/src/context/promptCarrierGrammar";
import { RES_CC_REMAINING_RE_SRC } from "@gladlog/analysis/src/context/resLedgerPrune";
import { allTimelineLegendLines } from "@gladlog/analysis/src/context/timelineSections/formatTimeline";
import { KILL_ATTEMPTS_POPPED_LEGEND } from "@gladlog/analysis/src/utils/killAttempts";
import { fmtTime } from "@gladlog/analysis/src/utils/renderGrid";

type Row = { line: string; index: number };
type Result<T> =
  | { ignored: string }
  | { value: T }
  | { reason: string; details?: string[] };
type Reader<T> = {
  recognizes: (line: string) => boolean;
  parse: (line: string) => Result<T>;
};
export const irrelevant = (ignored: string) => ({ ignored });
export const read = <T>(value: T) => ({ value });
export const malformed = (reason: string, ...details: string[]) => ({
  reason,
  details,
});

/** A carrier cannot silently disappear on a failed parse. Keep both the
 * original index and the unmodified row for cross-line checks. */
export function scanCarriers<T>(
  lines: readonly string[],
  gate: string,
  reader: Reader<T>,
) {
  const candidates: Row[] = [];
  lines.forEach((line, index) => {
    if (reader.recognizes(line)) candidates.push({ line, index });
  });
  const parsed: (Row & { value: T })[] = [];
  const ignored: (Row & { ignored: string })[] = [];
  const rejected: (Row & { reason: string; details?: string[] })[] = [];
  for (const row of candidates) {
    const result = isLegend(row.line)
      ? irrelevant("registered legend")
      : reader.parse(row.line.replace(/\r$/, ""));
    if ("ignored" in result) {
      ignored.push({ ...row, ...result });
      continue;
    }
    if ("reason" in result) rejected.push({ ...row, ...result });
    else parsed.push({ ...row, ...result });
  }
  const failures = rejected.flatMap(({ index, reason, details = [] }) =>
    [reason, ...details].map(
      (message) => `line ${index + 1}: ${gate} 格式错误 — ${message}`,
    ),
  );
  return { recognized: candidates.length, ignored, parsed, rejected, failures };
}

export function readNumber(token: string, unit = ""): number | undefined {
  if (!token.endsWith(unit)) return undefined;
  const raw = token.slice(0, token.length - unit.length);
  if (!PRINTED_DECIMAL.test(raw)) return undefined;
  const n = Number(raw.replaceAll(",", ""));
  return Number.isFinite(n) && n <= Number.MAX_SAFE_INTEGER ? n : undefined;
}

let legends: ReadonlySet<string> | undefined;
function isLegend(line: string) {
  legends ??= allTimelineLegendLines();
  const text = line.replace(/\r$/, "");
  return legends.has(text) || text === KILL_ATTEMPTS_POPPED_LEGEND;
}

export type CarrierObserver = (counts: {
  gate: string;
  recognized: number;
  ignored: number;
  ignoredByReason: Record<string, number>;
  parsed: number;
  rejected: number;
}) => void;

// The callback sees only decoded rows. It cannot discard a format failure.
export function withCarriers<T>(
  lines: readonly string[],
  gate: string,
  reader: Reader<T>,
  observe: CarrierObserver | undefined,
  check: (
    rows: ReturnType<typeof scanCarriers<T>>["parsed"],
    relevant: number,
  ) => string[],
) {
  const { recognized, parsed, ignored, rejected, failures } = scanCarriers(
    lines,
    gate,
    reader,
  );
  if (observe) {
    const ignoredByReason: Record<string, number> = {};
    for (const { ignored: reason } of ignored)
      ignoredByReason[reason] = (ignoredByReason[reason] ?? 0) + 1;
    observe({
      ignoredByReason,
      gate,
      recognized,
      parsed: parsed.length,
      ignored: ignored.length,
      rejected: rejected.length,
    });
  }
  return [...failures, ...check(parsed, recognized - ignored.length)];
}

export const discover = (line: string) =>
  line.normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF]/gu, "");

// Only the timeline tag column has a closed vocabulary. Inline outcome
// tags and bracketed spell annotations have separate grammars.
export function unknownTimelineTags(lines: readonly string[]): string[] {
  const failures: string[] = [];
  lines.forEach((line, i) => {
    const tag = /^\s*\d+:\d+\s*(\[[^\]]+\])/.exec(discover(line))?.[1];
    if (tag && !isKnownPrimaryTag(tag))
      failures.push(`line ${i + 1}: unknown timeline tag`);
  });
  return failures;
}

// [RES] cc:3/Wind Shear-1s[kick] contains a modifier, not an event.
// Strip only verified suffixes and still inspect any other tag on that row.
const resourceModifier = new RegExp(
  String.raw`-${RES_CC_REMAINING_RE_SRC}\[(?:root|kick)\](?=,|\s|$)`,
  "g",
);
export function tagged<T>(
  name: keyof typeof CARRIER_TAGS,
  placement: "timeline" | "section",
  parse: (line: string, body: string) => Result<T>,
): Reader<T> {
  const tag = CARRIER_TAGS[name];
  const word = tag.slice(1, -1).replace("?", "\\?").replaceAll(" ", "[\\s_-]*");
  const marker = new RegExp(
    `\\[\\s*${word}(?:s|\\s*[×x]\\s*\\d+|:)?\\s*\\]`,
    "i",
  );
  return {
    recognizes: (line) => marker.test(discover(line)),
    parse(line) {
      if (
        /^\s*\[RES\]/.test(line) &&
        !marker.test(discover(line.replace(resourceModifier, "")))
      )
        return irrelevant("resource CC modifier");
      const at = line.indexOf(tag);
      if (at < 0) return malformed(`expected ${tag}`);
      const prefix = line.slice(0, at);
      if (placement === "timeline") {
        const stamp = TIMELINE_STAMP.exec(prefix);
        if (
          !stamp ||
          fmtTime(Number(stamp[1]) * 60 + Number(stamp[2])) !== prefix.trim()
        )
          return malformed(`${tag} expected m:ss`);
      } else if (prefix.trim()) return malformed(`${tag} unexpected prefix`);
      const body = line.slice(at + tag.length);
      if (!/^\s+\S/.test(body)) return malformed(`${tag} missing body`);
      return parse(line, body);
    },
  };
}

export function menuItem(
  kind: keyof typeof MENU_TYPES,
): Reader<Record<string, string>> {
  const type = MENU_TYPES[kind];
  const words = type.replaceAll("-", "[-_ ]");
  const marker = new RegExp(
    `\\btype\\s*[:=]\\s*["']?${words}(?=["'\\s]|$)`,
    "i",
  );
  const id = new RegExp(`\\bid\\s*=\\s*${type}:`, "i");
  return {
    recognizes: (line) =>
      marker.test(discover(line)) || id.test(discover(line)),
    parse(line) {
      const m = MENU_ITEM.exec(line);
      if (
        !m ||
        m[2] !== type ||
        !m[1].trim() ||
        !line
          .trimStart()
          .startsWith(menuRowHead({ id: m[1], type }).trimStart() + " ")
      )
        return malformed(`${type} 行无 facts 或菜单字段格式错误`);
      if (readNumber(m[3], "s") === undefined)
        return malformed(`${type} invalid t`);
      const facts: Record<string, string> = Object.create(null);
      for (const field of m[4].split(FACTS_BLOCK_SEP)) {
        const at = field.indexOf(FIELD_SEPARATOR);
        const key = field.slice(0, at);
        const value = field.slice(at + 1);
        if (
          at < 1 ||
          !FACT_NAME.test(key) ||
          key in facts ||
          value.trim() !== value
        )
          return malformed(`${type} invalid or duplicate fact`);
        if (
          kind === "death" &&
          /^(lastruns|lockeds|gaps)$/i.test(key) &&
          !["lastRunS", "lockedS", "gaps"].includes(key)
        )
          return malformed("death-setup field case");
        if (kind === "death" && (key === "lastRunS" || key === "lockedS")) {
          const n = readNumber(value);
          if (n === undefined) return malformed(`${type} invalid ${key}`);
          facts[key] = String(n);
        } else facts[key] = value;
      }
      if (kind === "kick" && readNumber(facts.t ?? "") === undefined)
        return malformed("kick-eaten invalid facts.t");
      return read(facts);
    },
  };
}
