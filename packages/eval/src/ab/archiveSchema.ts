import type { DecisionEvidence } from "@gladlog/analysis/src/analysis/decisionEvidence";

type Check = (value: unknown) => boolean;
type Fields = Record<string, Check>;
const str: Check = v => typeof v === "string";
const num: Check = Number.isFinite;
const optional = (check: Check): Check => v => v === undefined || check(v);
const either = (...values: unknown[]): Check => v => values.includes(v);
const list = (check: Check): Check => v => Array.isArray(v) && Array.from(v).every(check);
function record(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function shape(fields: Fields): Check {
  return v => record(v) && Object.keys(v).every(k => Object.hasOwn(fields, k)) &&
    Object.entries(fields).every(([k, check]) => check(v[k]));
}

const observation = { spellId: str, sourceUnitId: optional(str), targetUnitId: optional(str), lineIndex: optional(num) };
const component = shape({ ...observation, spellName: str, casterName: optional(str), creditedUnitId: optional(str), atMs: num });
type ByKind = { [K in DecisionEvidence["kind"]]: Record<Exclude<keyof Extract<DecisionEvidence, { kind: K }>, "kind">, Check> };
const fields = {
  opener: { opener: str, overlap: str, opening: optional(component), contribution: optional(component) },
  friendlyBurst: { sources: list(shape({ spell: str, spellId: str, source: either("self", "teammate", "opponent", "unknown") })) },
  cover: {},
  backlash: { spellId: str, targetId: str, timesS: list(num) },
  channel: { caster: str, recipient: str, spellId: str, atS: num, interrupt: optional(str),
    beforeDeathS: optional(num), endedAtS: optional(num), interruptKnown: optional(either("none", "unknown")),
    casterImmune: optional(shape({ reason: str, leftS: num, whole: v => typeof v === "boolean", assumedEndOf: optional(str) })),
    casterImmuneLater: optional(list(shape({ fromS: num, toS: num, reason: str, assumedEndOf: optional(str) }))),
    ownerBlocked: optional(list(shape({ fromS: num, toS: num, spell: str, assumedEnd: optional(either(true)) }))),
    ownerBlockedWhole: optional(v => typeof v === "boolean"), openS: optional(num) },
  rejections: { spellId: str, timesS: list(num), total: num },
  crisis: { teamSaves: optional(list(shape({caster: str, self: either(true, false), spell: str, spellId: str, atS: num}))), recipient: str, atS: num, hp: num, readyIds: list(str), nearby: list(shape({spellId: str, atS: num})) },
  heal: { source: str, recipient: str, spellId: str, atS: num, tick: v => typeof v === "boolean", hp: num,
    landed: optional(num), first: optional(either(true)), largest: optional(either(true)) },
  healsUnlisted: { recipient: str, count: num,
    totals: optional(shape({ fromS: num, throughS: num, hp: num, bySource: list(shape({ source: optional(str), hp: num })) })) },
  freeStretch: { spellId: str, unit: str, fromS: num, toS: num, gcd: either("on", "off", "unknown"),
    casts: list(shape({ spellId: str, atS: num, target: optional(str) })), castsTotal: num },
  ledgerReading: { spellId: str, unit: str, lastUseS: optional(num), atLatest: optional(either(true)) },
  lateRejections: { spellId: str, unit: str, deathS: num,
    rows: list(shape({ atS: num, afterMs: num, notReady: optional(either(true)) })) },
  refusal: { spell: str, spellId: str, atS: num, reason: either(null, "lineOfSight", "range", "moving", "obscured"),
    sourceUnitId: optional(str), rawReason: str, obscuredBy: optional(str), later: v => typeof v === "boolean", target: either(null) },
  laterCast: { spellId: str, atS: num, recipient: v => v === null || str(v) },
  allyCopy: { spellId: str, recipient: str, atS: num },
  redistribution: { atS: num, transfers: list(shape({unit: str, hp: num})), reduction: optional(shape({recipient: str, fromS: num, toS: num})) },
  control: { ...observation, spell: str, fromMs: num, end: v => num(v) || v === "unknown" || v === "activeAtDeath" },
  release: { ...observation, spell: str, atMs: num, cause: either("trinket", "racial", "dispelled", "broken", "death", "unknown"),
    by: optional(str), byUnitId: optional(str), closeLineIndex: optional(num), fromMs: num },
  trinketState: { atMs: num, state: either("ready", "out", "uncertain") },
  trinket: { ...observation, atMs: num, deathMs: num },
  save: { ...observation, spell: str, recipient: str, atMs: num, deathMs: num },
  earlierPress: { spellId: str, atMs: num, during: str },
  restriction: { spellId: str, fromMs: num, toMs: num, state: either("blocked", "unknown", "notBlockedByControl"), controls: list(str) },
} satisfies ByKind;

function evidence(v: unknown) {
  if (!record(v) || typeof v.kind !== "string" || !Object.hasOwn(fields, v.kind)) return false;
  return shape({kind: str, ...fields[v.kind as keyof ByKind]})(v);
}

export const validEntry = shape({ id: str, decisionEvidence: optional(list(evidence)), repeatedControls: optional(list(str)) });
