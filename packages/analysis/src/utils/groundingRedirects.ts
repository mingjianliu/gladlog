/**
 * The one predicate for "a spell of this unit went into a Grounding Totem"
 * (triage 2026-09-29 enemy-def F-E27). Two log shapes say it:
 *
 *  - a SPELL_CAST_SUCCESS whose destination is the totem (7d1f: a Cyclone, a
 *    Polymorph) — the server redirected a targeted cast;
 *  - a SPELL_MISSED … IMMUNE on the totem with no such cast before it. A
 *    trap or other ground effect has no cast destination at all: c2058ed4's
 *    Freezing Trap (cast 187650, no dest) shows up only as `SPELL_MISSED …
 *    Grounding Totem … 3355 IMMUNE` at 0:54 and 1:55.
 *    Only a row that can be a redirect (`isGroundableMiss`, T481): an area
 *    or path effect writes the same row for a totem standing in it.
 *
 * Consumers: `[GROUNDED]` (`context/spellOutcomeLines.ts groundedControls`)
 * and the shaman's `[CC AVOIDED?]` redirect credit
 * (`utils/ccTrinketAnalysis.ts`). Callers apply their own spell filter.
 */
import { ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { castAndEffectIds } from "../data/castEffectAuras";
import { getEnglishSpellName } from "../data/spellEffectData";
import { spellSchoolMask } from "../data/spellSchools";
import { CAST_MISS_LEAD_MS, SAME_PRESS_ROWS_MS } from "./castMissRows";
import { COPY_CAST_IDS } from "./castPress";
import { playerTalentIdSets } from "./cooldowns";
import { aoeCcLandingWindowFor } from "./drAnalysis";
import { logSchoolMask } from "./incomingPressure";
import { isGroundingTotemTarget } from "./npcGuid";

/** A miss on the totem this soon after the caster's own cast of the same
 *  spell into that totem is the same redirect (cast → travel → immune). */
export const GROUNDING_MISS_AFTER_CAST_MS = 3000;

/** The cast and its miss may log different ids for one spell — Fear's cast
 *  is 5782, its IMMUNE miss the aura 118699 (06bb9860 / bd790c92; codex
 *  review of F-E27). Same id, or the same English name. */
function sameSpell(a: string, b: string): boolean {
  if (a === b) return true;
  const na = getEnglishSpellName(a, "");
  return na !== "" && na === getEnglishSpellName(b, "");
}

/** One cast's rows on its several targets are logged within this of each
 *  other (bfa9e37e 5:58: Bull Rush's IMMUNE on the totem and its stuns on
 *  three players, 75 ms apart). */
export const GROUNDING_SAME_CAST_MS = 100;
const PHYSICAL_SCHOOL_MASK = 1;

type MissRow = NonNullable<ICombatUnit["missesOut"]>[number];

/**
 * Pipeline T481 (GH #258 A5): could this IMMUNE row on a Grounding Totem be
 * a spell the totem took in a unit's place? The totem redirects one harmful
 * SPELL aimed at one unit; an IMMUNE row is also what an area or path effect
 * writes for a totem standing in it (totems cannot be stunned). Not
 * groundable, and no redirect:
 *
 *  - a spell of the Physical school alone (the spell's official school,
 *    else the row's own);
 *  - a cast that landed on another unit as well — an aura of the same spell
 *    applied by the caster, its damage, or another miss row of it, on a unit
 *    other than this totem within `GROUNDING_SAME_CAST_MS`: what the totem
 *    takes, nobody else gets.
 *  - an effect the caster PLACED (its latest cast of the spell before the
 *    row has no destination) that reached another unit between the placing
 *    and the row: the totem walked into a standing area. 62a69308 0:16:
 *    Binding Shot placed at 51.27 s with its tether on the shaman 8 ms
 *    later, the shaman's totem summoned at 59.096 s and IMMUNE to the
 *    tether 1 ms after, to the stun at 59.945 s, the shaman stunned at
 *    60.691 s (branch review 85-tk-L3-T481-1 #1: 746 ms, outside the
 *    same-cast window). A window in time cannot say it: the same spell
 *    reaches another unit 1.06 s from the totem's row and later when a
 *    grounded Cyclone or Polymorph is cast again (605 12 | 1215 23 rows
 *    inside 3 s, each a true redirect).
 *
 * bfa9e37e 5:58: Bull Rush, Physical, IMMUNE on the totem, three players
 * stunned within 75 ms, the totem not consumed — printed as `redirected
 * into` it. The one test of the miss shape for every reader of
 * `groundingRedirects` / `groundingEatenRedirects`.
 */
export function isGroundableMiss(
  caster: Pick<ICombatUnit, "id" | "damageOut" | "missesOut"> &
    Partial<Pick<ICombatUnit, "spellCastEvents">>,
  miss: MissRow,
  units: ReadonlyArray<Pick<ICombatUnit, "id" | "auraEvents">>,
): boolean {
  const spellId = miss.spellId ?? "";
  const mask =
    spellSchoolMask(spellId) ??
    logSchoolMask(miss.logLine.parameters?.[10] as string | undefined);
  if (mask === PHYSICAL_SCHOOL_MASK) return false;
  const ts = miss.logLine.timestamp;
  const totemId = miss.destUnitId ?? "";
  // the caster's latest cast of the spell before the row: placed on the
  // ground (no destination), everything it reached since counts
  let placedAtMs: number | undefined;
  let latestCastMs = -Infinity;
  for (const c of caster.spellCastEvents ?? []) {
    const at = c.logLine.timestamp;
    if (
      c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS ||
      !c.spellId ||
      at > ts ||
      at < latestCastMs ||
      !sameSpell(c.spellId, spellId)
    )
      continue;
    latestCastMs = at;
    placedAtMs = !c.destUnitId || /^0+$/.test(c.destUnitId) ? at : undefined;
  }
  // from the placing itself: what the spell reached before it is the
  // previous placing's (branch review 85-tk-L5-T481-2 #1: a trap landing
  // 50 ms before the next trap was thrown)
  const fromMs = placedAtMs ?? ts - GROUNDING_SAME_CAST_MS;
  const near = (r: {
    spellId?: string | null;
    destUnitId?: string;
    logLine: { timestamp: number };
  }): boolean =>
    !!r.spellId &&
    sameSpell(r.spellId, spellId) &&
    r.destUnitId !== totemId &&
    r.logLine.timestamp >= fromMs &&
    r.logLine.timestamp <= ts + GROUNDING_SAME_CAST_MS;
  // the cast's own hit: not a periodic tick of an earlier cast of the
  // spell, and not a pet's damage folded into the owner's rows (branch
  // review 85-tk-L3-T481-1 #3)
  if (
    (caster.damageOut ?? []).some(
      (d) =>
        near(d) &&
        d.logLine.event !== LogEvent.SPELL_PERIODIC_DAMAGE &&
        (!d.srcUnitId || d.srcUnitId === caster.id),
    )
  )
    return false;
  if ((caster.missesOut ?? []).some(near)) return false;
  return !units.some(
    (u) =>
      u.id !== totemId &&
      (u.auraEvents ?? []).some(
        (a) =>
          a.srcUnitId === caster.id &&
          (a.logLine.event === LogEvent.SPELL_AURA_APPLIED ||
            a.logLine.event === LogEvent.SPELL_AURA_REFRESH) &&
          near({ ...a, destUnitId: u.id }),
      ),
  );
}

export interface IGroundingRedirect {
  timestampMs: number;
  spellId: string;
  /** as logged (callers map to English) */
  spellName: string;
  totemId: string;
  via: "cast" | "miss";
}

export { isGroundingTotemTarget };

export function groundingRedirects(
  unit: ICombatUnit,
  /** the round's units: where else the same cast landed (`isGroundableMiss`) */
  units: ReadonlyArray<Pick<ICombatUnit, "id" | "auraEvents">>,
  casts: ICombatUnit["spellCastEvents"] = unit.spellCastEvents,
): IGroundingRedirect[] {
  const out: IGroundingRedirect[] = [];
  for (const c of casts ?? []) {
    if (c.logLine.event !== LogEvent.SPELL_CAST_SUCCESS || !c.spellId) continue;
    if (!isGroundingTotemTarget(c.destUnitId, c.destUnitName)) continue;
    out.push({
      timestampMs: c.logLine.timestamp,
      spellId: c.spellId,
      spellName: c.spellName ?? "",
      totemId: c.destUnitId ?? "",
      via: "cast",
    });
  }
  const castRedirects = out.slice();
  for (const m of unit.missesOut ?? []) {
    if (m.missType !== "IMMUNE" || !m.spellId) continue;
    if (!isGroundingTotemTarget(m.destUnitId, m.destUnitName)) continue;
    const ts = m.logLine.timestamp;
    if (
      castRedirects.some(
        (c) =>
          sameSpell(c.spellId, m.spellId!) &&
          c.totemId === (m.destUnitId ?? "") &&
          // fact9 D28 (dcff7ebb r0 1:56): the miss row can be logged just
          // BEFORE its cast row (Fear's IMMUNE at .413, its cast at .414):
          // the same instant, one redirect, not two `[GROUNDED]` lines
          ts >= c.timestampMs - CAST_MISS_LEAD_MS &&
          ts - c.timestampMs <= GROUNDING_MISS_AFTER_CAST_MS,
      )
    )
      continue;
    if (!isGroundableMiss(unit, m, units)) continue;
    // one miss per effect at the same ms is one redirect
    if (
      out.some(
        (o) =>
          o.via === "miss" &&
          o.spellId === m.spellId &&
          o.totemId === (m.destUnitId ?? "") &&
          o.timestampMs === ts,
      )
    )
      continue;
    out.push({
      timestampMs: ts,
      spellId: m.spellId,
      spellName: m.spellName ?? "",
      totemId: m.destUnitId ?? "",
      via: "miss",
    });
  }
  return out.sort((a, b) => a.timestampMs - b.timestampMs);
}

type LoggedAt = { ms: number; lineIndex: number | undefined };

/** A SPELL_CAST_SUCCESS of the caster, repeated rows folded. */
interface IPress {
  spellId: string;
  ms: number;
  lineIndex: number | undefined;
  /** its row aimed at a Grounding Totem, when it has one */
  intoTotem?: {
    spellId: string;
    spellName: string;
    totemId: string;
  } & LoggedAt;
}

/** One control of one caster that went into one Grounding Totem. */
export interface IGroundedControl extends IGroundingRedirect {
  /** From when on a cast of the spell is a LATER one: past this control's own
   * press, or past the row itself when no press of it is logged. */
  laterCastFromMs: number;
  /** when each row of it on the totem was logged, its press included */
  rowsMs: number[];
}

/** log order; a row with no line index stands after the rows of its
 * millisecond that come first in kind */
const loggedBefore = (a: LoggedAt, b: LoggedAt): boolean =>
  a.ms !== b.ms
    ? a.ms < b.ms
    : a.lineIndex === undefined ||
      b.lineIndex === undefined ||
      a.lineIndex < b.lineIndex;

/** Is `effectId` a row of the press of `castId`: the cast's own id or name,
 * or one of its effect auras (`castAndEffectIds`)? */
const pressWrites = (castId: string, effectId: string): boolean =>
  sameSpell(castId, effectId) || castAndEffectIds(castId).has(effectId);

/** Can the control of a press still land at `atMs`: inside the landing window
 * of an area control (`aoeCcLandingWindowFor`: a trap's 60.5 s), else as long
 * as a cast's own row on the totem follows it. (126 archives: of 143 IMMUNE
 * rows on a totem logged later than that after the caster's last cast of the
 * spell, none had been cast into that totem.) */
export function pressCanLandAt(
  caster: ICombatUnit,
  press: { spellId: string; ms: number },
  atMs: number,
): boolean {
  const window = aoeCcLandingWindowFor(
    press.spellId,
    playerTalentIdSets(caster).pvpTalentIds,
  );
  // `null`: a sigil that waits; its end cannot be told
  if (window === null) return true;
  return (
    atMs - press.ms <=
    (window ? window.toS * 1000 : GROUNDING_MISS_AFTER_CAST_MS)
  );
}

/**
 * One control into one totem is one redirect, however many rows the log
 * writes for it (user ruling 2026-12-26, FIX-GROUNDING-CC: a Grounding
 * Totem is credited once per control it took). Every row on a totem — a cast
 * aimed at it, an IMMUNE of it — is first given to the press it belongs to;
 * one press and one totem are then one control (codex on b8cc6feb4, #3).
 *
 *  - SUCCESS rows of one spell within `SAME_PRESS_ROWS_MS` are one press;
 *  - an IMMUNE is the latest press's before it in the log. A press logged
 *    just after it (`CAST_MISS_LEAD_MS`: Fear's IMMUNE at .413, its cast at
 *    .414) has it instead, unless the earlier press is still waiting for its
 *    result — a trap thrown a second ago, the next one pressed in the
 *    millisecond the first went off. It waits as long as its control can
 *    land (`pressCanLandAt`): a trap laid 161 s ago is gone;
 *  - with no press logged at all, the rows of the spell on that totem are
 *    one control.
 *
 * Read by the shaman's credit (`ccTrinketAnalysis.ts`) and by its gate
 * (scan5 `t509`).
 */
export function groundingRedirectsPerControl(
  unit: ICombatUnit,
  units: ReadonlyArray<Pick<ICombatUnit, "id" | "auraEvents">>,
): IGroundedControl[] {
  const casts = (unit.spellCastEvents ?? []).filter(
    (c) => c.logLine.event === LogEvent.SPELL_CAST_SUCCESS && !!c.spellId,
  );
  const onTotem = (unit.missesOut ?? []).filter(
    (m) =>
      m.missType === "IMMUNE" &&
      !!m.spellId &&
      isGroundingTotemTarget(m.destUnitId, m.destUnitName),
  );
  const out: IGroundedControl[] = [];
  const at = (r: {
    logLine: { timestamp: number; lineIndex?: number };
  }): LoggedAt => ({
    ms: r.logLine.timestamp,
    lineIndex: r.logLine.lineIndex,
  });

  // the presses, in log order
  const presses: IPress[] = [];
  for (const c of [...casts].sort((a, b) =>
    a.logLine.timestamp !== b.logLine.timestamp
      ? a.logLine.timestamp - b.logLine.timestamp
      : (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
  )) {
    const intoTotem = isGroundingTotemTarget(c.destUnitId, c.destUnitName)
      ? {
          spellId: c.spellId!,
          spellName: c.spellName ?? "",
          totemId: c.destUnitId ?? "",
          ...at(c),
        }
      : undefined;
    const same = presses
      .filter(
        (p) =>
          c.logLine.timestamp - p.ms <= SAME_PRESS_ROWS_MS &&
          sameSpell(p.spellId, c.spellId!),
      )
      .at(-1);
    if (same) same.intoTotem ??= intoTotem;
    else presses.push({ spellId: c.spellId!, ...at(c), intoTotem });
  }
  const controlOf = new Map<string, IGroundedControl>();
  presses.forEach((p, i) => {
    const c = p.intoTotem;
    if (!c) return;
    const control: IGroundedControl = {
      timestampMs: c.ms,
      spellId: c.spellId,
      spellName: c.spellName,
      totemId: c.totemId,
      via: "cast",
      laterCastFromMs: p.ms + SAME_PRESS_ROWS_MS,
      rowsMs: [c.ms],
    };
    out.push(control);
    controlOf.set(`${i}|${c.totemId}`, control);
  });

  /** has the press had its result — a miss row or an aura of it on anyone —
   * before this row? */
  const answered = (p: IPress, row: LoggedAt): boolean =>
    (unit.missesOut ?? []).some(
      (m) =>
        !!m.spellId &&
        pressWrites(p.spellId, m.spellId) &&
        loggedBefore(p, at(m)) &&
        at(m).ms < row.ms,
    ) ||
    units.some((u) =>
      (u.auraEvents ?? []).some(
        (a) =>
          a.srcUnitId === unit.id &&
          !!a.spellId &&
          a.logLine.event === LogEvent.SPELL_AURA_APPLIED &&
          pressWrites(p.spellId, a.spellId) &&
          loggedBefore(p, at(a)) &&
          at(a).ms < row.ms,
      ),
    );

  for (const m of [...onTotem].sort((a, b) =>
    a.logLine.timestamp !== b.logLine.timestamp
      ? a.logLine.timestamp - b.logLine.timestamp
      : (a.logLine.lineIndex ?? 0) - (b.logLine.lineIndex ?? 0),
  )) {
    const totemId = m.destUnitId ?? "";
    const row = at(m);
    const mine = presses
      .map((p, i) => ({ p, i }))
      .filter(
        ({ p }) =>
          // a cast into another totem wrote nothing on this one
          (!p.intoTotem || p.intoTotem.totemId === totemId) &&
          pressWrites(p.spellId, m.spellId!),
      );
    const before = mine.filter(({ p }) => loggedBefore(p, row)).at(-1);
    const after = mine.find(
      ({ p }) => !loggedBefore(p, row) && p.ms - row.ms <= CAST_MISS_LEAD_MS,
    );
    const own =
      after &&
      (!before ||
        !pressCanLandAt(unit, before.p, row.ms) ||
        answered(before.p, row))
        ? after
        : before;
    const key = own
      ? `${own.i}|${totemId}`
      : `${getEnglishSpellName(m.spellId!, "") || m.spellId}|${totemId}`;
    const known = controlOf.get(key);
    if (known) {
      known.rowsMs.push(row.ms);
      continue;
    }
    if (!isGroundableMiss(unit, m, units)) continue;
    const control: IGroundedControl = {
      timestampMs: row.ms,
      spellId: m.spellId!,
      spellName: m.spellName ?? "",
      totemId,
      via: "miss",
      laterCastFromMs: own ? own.p.ms + SAME_PRESS_ROWS_MS : row.ms,
      rowsMs: [row.ms],
    };
    out.push(control);
    controlOf.set(key, control);
  }
  return out.sort((a, b) => a.timestampMs - b.timestampMs);
}

/** Did this caster cast the control again after the one that went into the
 * totem, at or before `untilMs` — so that what landed then is the later
 * cast's? */
export function castAgainAfterGrounded(
  casts: ICombatUnit["spellCastEvents"] | undefined,
  control: Pick<IGroundedControl, "spellId" | "laterCastFromMs">,
  untilMs: number,
): boolean {
  return (casts ?? []).some(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!c.spellId &&
      c.logLine.timestamp > control.laterCastFromMs &&
      c.logLine.timestamp <= untilMs &&
      !COPY_CAST_IDS.has(c.spellId) &&
      pressWrites(c.spellId, control.spellId),
  );
}

/**
 * F20 D26 (fact6, 2026-10-28): the redirects the totem ATE — what the
 * `[ABSORBED: …]` note on a Grounding Totem line lists beside the damage it
 * absorbed (457e197f 0:19: Chains of Ice and Death Grip went into it, no
 * SPELL_ABSORBED row — the line said nothing). A cast aimed at the totem is
 * one; an IMMUNE miss only when the caster put that spell on the ground (a
 * cast with no destination, same spell) `GROUNDING_MISS_AFTER_CAST_MS`
 * before it — the trap shape. Any other IMMUNE row is a proc or an area
 * effect the totem stood in (457e197f 1:05: Searing Light 1280134,
 * Obliterate's Chains of Ice 444826; Brittle 374557 behind a redirected
 * Chains of Ice), not something it took in a player's place.
 */
export function groundingEatenRedirects(
  unit: ICombatUnit,
  units: ReadonlyArray<Pick<ICombatUnit, "id" | "auraEvents">>,
): IGroundingRedirect[] {
  const groundCasts = (unit.spellCastEvents ?? []).filter(
    (c) =>
      c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
      !!c.spellId &&
      (!c.destUnitId || /^0+$/.test(c.destUnitId)),
  );
  return groundingRedirects(unit, units).filter(
    (g) =>
      g.via === "cast" ||
      groundCasts.some(
        (c) =>
          sameSpell(c.spellId!, g.spellId) &&
          g.timestampMs >= c.logLine.timestamp - CAST_MISS_LEAD_MS &&
          g.timestampMs - c.logLine.timestamp <= GROUNDING_MISS_AFTER_CAST_MS,
      ),
  );
}
