import { CHAIN_LEGENDS } from "@gladlog/analysis/src/analysis/buildFindingsPrompt";
import { POST_KICK_CLAUSES } from "@gladlog/analysis/src/analysis/candidateFindings";
import { FACTS_BLOCK_SEP } from "@gladlog/analysis/src/analysis/factFormat";
import { menuRowHead } from "@gladlog/analysis/src/analysis/findingsCount";
import { ENEMY_CC_IN_WINDOW_LEGEND } from "@gladlog/analysis/src/context/matchTimelineSections";
import {
  CARRIER_TAGS,
  FACT_NAME,
  FIELD_SEPARATOR,
  isKnownPrimaryTag,
  KICK_CLAUSE_HEADS,
  MENU_FACT_KEYS,
  MENU_FIELDS,
  MENU_ITEM,
  MENU_TYPES,
  PRINTED_DECIMAL,
  TIMELINE_STAMP,
  TIMELINE_TAGS,
} from "@gladlog/analysis/src/context/promptCarrierGrammar";
import { RES_CC_REMAINING_RE_SRC } from "@gladlog/analysis/src/context/resLedgerPrune";
import { allTimelineLegendLines } from "@gladlog/analysis/src/context/timelineSections/formatTimeline";
import {
  KILL_ATTEMPTS_OWN_CONTROL_LEGEND,
  KILL_ATTEMPTS_POPPED_LEGEND,
} from "@gladlog/analysis/src/utils/killAttempts";
import {
  POSITIONING_BURST_ANSWERED_XREF,
  STAYED_IN_SECTION_HEADER,
} from "@gladlog/analysis/src/utils/positionAnalysis";
import { fmtTime } from "@gladlog/analysis/src/utils/renderGrid";

type Row = { line: string; index: number };
type Result<T> =
  | { ignored: string }
  | { value: T }
  | { reason: string; details?: string[] };
type Reader<T> = {
  measured?: boolean;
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

const stayedHeaderWithoutCrossRef = STAYED_IN_SECTION_HEADER.replace(
  POSITIONING_BURST_ANSWERED_XREF,
  "",
);
let legends: ReadonlySet<string> | undefined;
function isLegend(line: string) {
  legends ??= allTimelineLegendLines();
  const text = line.replace(/\r$/, "");
  return (
    legends.has(text) ||
    text === STAYED_IN_SECTION_HEADER ||
    text === stayedHeaderWithoutCrossRef ||
    text === CHAIN_LEGENDS["kick-eaten"] ||
    text === ENEMY_CC_IN_WINDOW_LEGEND ||
    text === KILL_ATTEMPTS_POPPED_LEGEND ||
    text === KILL_ATTEMPTS_OWN_CONTROL_LEGEND
  );
}

export type CarrierObserver = (counts: {
  gate: string;
  recognized: number;
  ignored: number;
  ignoredByReason: Record<string, number>;
  parsed: number;
  /** Objects actually compared by an instrumented semantic check. */
  checked?: number;
  checkedRows?: number;
  unjudged?: Record<string, number>;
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
    checked: (index: number) => void,
    unjudged: (index: number, reason: string) => void,
  ) => string[],
) {
  const { recognized, parsed, ignored, rejected, failures } = scanCarriers(
    lines,
    gate,
    reader,
  );
  let checked = 0;
  const compared = new Set<number>();
  const skipped = new Map<number, string>();
  const alarms = check(
    parsed,
    recognized - ignored.length,
    (index) => {
      checked++;
      compared.add(index);
    },
    (index, reason) => {
      skipped.set(index, reason);
    },
  );
  if (observe) {
    const ignoredByReason: Record<string, number> = {};
    for (const { ignored: reason } of ignored)
      ignoredByReason[reason] = (ignoredByReason[reason] ?? 0) + 1;
    const unjudged: Record<string, number> = {};
    if (reader.measured)
      for (const { index } of parsed) {
        if (compared.has(index)) continue;
        const reason = skipped.get(index) ?? "no target evidence";
        unjudged[reason] = (unjudged[reason] ?? 0) + 1;
      }
    observe({
      ignoredByReason,
      gate,
      recognized,
      parsed: parsed.length,
      ...(reader.measured
        ? { checked, checkedRows: compared.size, unjudged }
        : {}),
      ignored: ignored.length,
      rejected: rejected.length,
    });
  }
  return [...failures, ...alarms];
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
  name: keyof typeof CARRIER_TAGS | `[${string}]`,
  placement: "timeline" | "section",
  parse: (line: string, body: string) => Result<T>,
): Reader<T> {
  const tag =
    name in CARRIER_TAGS
      ? CARRIER_TAGS[name as keyof typeof CARRIER_TAGS]
      : name;
  if (!TIMELINE_TAGS.has(tag) && !(name in CARRIER_TAGS))
    throw new Error("Unregistered timeline carrier " + tag);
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

function knownPostKick(value: string) {
  let start = 0,
    depth = 0;
  for (let i = 0; i <= value.length; i++) {
    if (value[i] === "(") depth++;
    if (value[i] === ")") {
      depth--;
      if (depth < 0) return false;
    }
    if (i === value.length || (!depth && value.startsWith("; ", i))) {
      const clause = value.slice(start, i);
      if (start && clause.startsWith(KICK_CLAUSE_HEADS.waited)) return false;
      if (!POST_KICK_CLAUSES.some((pattern) => pattern.test(clause)))
        return false;
      start = i + 2;
    }
  }
  return depth === 0;
}

export function menuItem(
  kind: keyof typeof MENU_TYPES,
  {
    requireTiming = false,
    requirePostKick = false,
  }: { requireTiming?: boolean; requirePostKick?: boolean } = {},
): Reader<Record<string, string>> {
  const type = MENU_TYPES[kind];
  const words = type.replaceAll("-", "[-_ ‐‑]*");
  const marker = new RegExp(
    `\\btype\\s*[:=]\\s*["']?${words}(?=[,"'\\s]|$)`,
    "i",
  );
  const id = new RegExp(`\\bid\\s*=\\s*${type}:`, "i");
  return {
    recognizes: (line) =>
      marker.test(discover(line).replaceAll("\u00ad", "")) ||
      id.test(discover(line)),
    measured: requireTiming,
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
      if (
        kind === "waste"
          ? m[3] !== "whole-round"
          : readNumber(m[3], "s") === undefined
      )
        return malformed(`${type} invalid t`);
      const facts: Record<string, string> = Object.create(null);
      for (const field of m[5].split(FACTS_BLOCK_SEP)) {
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
      if (requirePostKick && !facts.postKick)
        return malformed(`${type} missing postKick`);
      if (requireTiming) {
        if (kind === "death") return malformed("unsupported timed menu type");
        if (
          kind !== "waste" &&
          readNumber(m[3], "s") !== readNumber(facts.t ?? "")
        )
          return malformed("menu t differs from facts.t");
        if (kind === "sync" && m[4] !== facts.healer)
          return malformed("units and healer disagree");
        if (
          line.indexOf(MENU_FIELDS.facts) !==
          line.lastIndexOf(MENU_FIELDS.facts)
        )
          return malformed("duplicate facts block");
        for (const [key, value] of Object.entries(facts)) {
          if (!MENU_FACT_KEYS[kind].has(key))
            return malformed(`${type} unknown fact ${key}`);
          if (/(?:[,;]\s*|\s+)[A-Za-z]\w*=/.test(value))
            return malformed(`${type} invalid fact separator`);
        }
        if (kind === "kick") {
          if ("postKick" in facts && !knownPostKick(facts.postKick!))
            return malformed("postKick clause not in producer grammar");
          for (const key of [
            "kickRangeYd",
            "yourReachYd",
            "maxKickRangeYd",
            "kickLandedFromYd",
          ]) {
            if (key in facts && !/^\d+(?:\.\d+)?$/.test(facts[key]!))
              return malformed(`invalid ${key}`);
          }
          if (
            "outRangeable" in facts &&
            !/^(?:yes|no|withhold) \(.+\)$/.test(facts.outRangeable!)
          )
            return malformed("invalid outRangeable");
        } else if (
          "setupBy" in facts &&
          !/^you(?: \(.+\))?$/.test(facts.setupBy!)
        )
          return malformed("invalid setupBy");
        if (kind === "sync" && "alsoHeldSetupBy" in facts) {
          const at = new Set((facts.alsoHeldAt ?? "").split("、"));
          for (const setup of facts.alsoHeldSetupBy!.split("; ")) {
            const match = /^(\d+): you(?: \(.+\))?$/.exec(setup);
            if (!match || !at.has(match[1]!))
              return malformed("invalid alsoHeldSetupBy");
          }
        }
        if (kind !== "kick" && kind !== "sync") {
          const units = m[4]?.split("/");
          if (kind === "waste" && m[4] === "" && facts.unit === "")
            return read(facts);
          if (!units?.length || units.some((u) => !u || u.trim() !== u))
            return malformed("invalid menu units");
          if (kind === "hoarded") {
            if (
              units.length !== 2 ||
              units[1] !== facts.crisisUnit ||
              facts.own !== (units[0] === units[1] ? "yes" : "no")
            )
              return malformed(
                "cd-hoarded crisisUnit or own differs from units",
              );
            if (
              facts.windowS !== undefined &&
              readNumber(facts.windowS) === undefined
            )
              return malformed("invalid windowS");
          } else {
            const identity =
              kind === "waste"
                ? facts.unit
                : kind === "priorityTeam" || kind === "priorityMissed"
                  ? facts.healer
                  : facts.target;
            if (!identity || identity !== m[4])
              return malformed("menu unit identity mismatch");
          }
          return read(facts);
        }
        const numeric =
          kind === "kick" ? ["t", "lockout"] : ["t", "windowEndT"];
        for (const key of numeric) {
          const value = readNumber(facts[key] ?? "");
          if (value === undefined) return malformed(`${type} invalid ${key}`);
          facts[key] = String(value);
        }
        if (
          kind === "sync" &&
          (!facts.healer ||
            !facts.cc ||
            !/^(?:<1|\d+)$/.test(facts.durationS ?? ""))
        )
          return malformed(`${type} missing healer, control or duration`);
        if (kind === "kick") {
          for (const side of ["our", "their"]) {
            const key = side + "LowT";
            if (
              key in facts ||
              side + "LowPct" in facts ||
              side + "LowUnit" in facts
            ) {
              const pct = facts[side + "LowPct"];
              if (
                !facts[side + "LowUnit"] ||
                !pct ||
                !/^(?:100|\d{1,2})$/.test(pct)
              )
                return malformed("invalid LowPct");
              const at = readNumber(facts[key] ?? "");
              if (at === undefined) return malformed(`${type} invalid ${key}`);
              facts[key] = String(at);
            }
          }
        }
      }
      return read(facts);
    },
  };
}

// Use one observer for the union. A row whose id and type nominate
// different readers must not silently select the more permissive one.
export function menuUnion(
  ...readers: ReturnType<typeof menuItem>[]
): ReturnType<typeof menuItem> {
  return {
    measured: true,
    recognizes: (line) => readers.some((r) => r.recognizes(line)),
    parse(line) {
      const matches = readers.filter((r) => r.recognizes(line));
      return matches.length === 1
        ? matches[0]!.parse(line)
        : malformed("ambiguous menu item");
    },
  };
}
