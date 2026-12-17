/** Independent raw-log checks for the targeted healer-cast evidence shown in
 * round review. A missing or ambiguous raw witness cannot establish a miss. */
import { IMMEDIATE_EFFECT_MS } from "@gladlog/analysis";
import { parseLine } from "@gladlog/parser";

interface RosterPlayer {
  id: string;
  side: number;
  healer: boolean;
}
interface CastEvidence {
  actor: string;
  target: string;
  id: string;
  line: number | null;
  observed: boolean;
  effectTargetId?: string | null;
  kind?: string;
}
interface Finding {
  rule: string;
  line: number;
  spell: string;
  second: number;
  expected?: string;
}

interface Row {
  event: string;
  at: number;
  line: number;
  id: string;
  actor: string;
  target: string;
  aura?: string;
  heal?: number;
  cost?: "free" | "paid";
}
const RELEVANT_EVENTS =
  / {2}SPELL_(?:CAST_SUCCESS|CAST_START|AURA_APPLIED|AURA_REFRESH|AURA_REMOVED|AURA_REMOVED_DOSE|HEAL|DISPEL),/;
const SUCCESS = "SPELL_CAST_SUCCESS";
const START = "SPELL_CAST_START";
const APP = "SPELL_AURA_APPLIED";
const OFF = "SPELL_AURA_REMOVED";
const DOSE = "SPELL_AURA_REMOVED_DOSE";
const REFRESH = "SPELL_AURA_REFRESH";
const HEAL = "SPELL_HEAL";
const DISPEL = "SPELL_DISPEL";
const SCALES = "363916";
const RESCUE = "370665";
const DILATION = "357170";
const RADIANCE = "194509";
const EVANGELISM = "472433";
const REJUVENATION = "774";
const GERMINATION = "155777";
const BLESSING = "1256581";
const BLESSING_READY = "1256579";
const REVERSION = "366155";
const RESCUE_TRAVEL = "370666";
const STORING = "370537";
const READY = "370562";
const REPLAY_WINDOW_MS = 1500;
const EFFECT_WINDOW_MS = 500;

const NON_ACTIVE = new Set([
  "automatic",
  "companion",
  "triggered",
  "replay",
  "stasis-replay",
  "passive",
  "ambiguous",
  "uncertain",
  "unknown",
]);

// These storage witnesses have appeared by name beside a charged dose.
// Exact spell/target repeats only. Aliases and incomplete loads stay unknown.
const STORABLE = new Set([
  "355936",
  "355941",
  REVERSION,
  "355913",
  "360995",
  "361195",
  "361469",
  "361509",
  "431443",
  "364343",
  BLESSING,
  "360823",
  "374251",
]);

const byOrder = (a: Row, b: Row) => a.at - b.at || a.line - b.line;
const startsAura = (r: Row) => r.event === APP || r.event === REFRESH;
const isBuff = (r: Row) => startsAura(r) && r.aura === "BUFF";

function groupBy<K, T>(items: readonly T[], keyOf: (item: T) => K) {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function after(cast: Row, effect: Row, within = IMMEDIATE_EFFECT_MS): boolean {
  return byOrder(effect, cast) > 0 && effect.at - cast.at <= within;
}

function rawEvents(
  lines: readonly string[],
  start: number,
  end: number,
  roster: ReadonlyMap<string, RosterPlayer>,
): Row[] {
  const rows: Row[] = [];
  for (const [line, text] of lines.entries()) {
    if (!RELEVANT_EVENTS.test(text)) continue;
    const p = parseLine(text);
    if (!p?.base || !p.spell || p.timestamp < start || p.timestamp > end)
      continue;
    const { srcGuid: actor, destGuid: target } = p.base;
    if (!roster.get(actor)?.healer || !Number.isFinite(p.spell.spellId))
      continue;
    const cost = p.castCosts?.length
      ? p.castCosts.some((c) => c.cost > 0)
        ? "paid"
        : "free"
      : undefined;
    rows.push({
      event: p.eventName,
      at: p.timestamp,
      line,
      id: String(p.spell.spellId),
      actor,
      target,
      // A dispel's last field states the type of the aura that was removed.
      aura:
        p.aura?.auraType ?? (p.eventName === DISPEL ? p.params[14] : undefined),
      heal: p.heal?.amount,
      cost,
    });
  }
  return rows.sort(byOrder);
}

/** A bar had started before this success and has no earlier success of its
 * own. Adjacent synthetic START/SUCCESS pairs do not provide this witness. */
function completedBars(rows: readonly Row[]): Set<number> {
  const started = new Map<string, Row>();
  const completed = new Set<number>();
  for (const row of rows) {
    if (row.event === START) started.set(row.id, row);
    if (row.event !== SUCCESS) continue;
    const start = started.get(row.id);
    started.delete(row.id);
    if (start && row.at - start.at >= 200 && row.at - start.at <= 4000)
      completed.add(row.line);
  }
  return completed;
}

function companionCasts(
  bySpell: ReadonlyMap<string, Row[]>,
  completed: ReadonlySet<number>,
): Map<number, Row> {
  const result = new Map<number, Row>();
  const radiance = bySpell.get(RADIANCE) ?? [];
  for (const evangelism of bySpell.get(EVANGELISM) ?? []) {
    if (evangelism.event !== SUCCESS) continue;
    const radiances = radiance.filter(
      (r) =>
        r.event === SUCCESS &&
        r.id === RADIANCE &&
        r.target === evangelism.target &&
        r.cost === "free" &&
        byOrder(r, evangelism) < 0 &&
        evangelism.at - r.at <= 100,
    );
    // There is one companion at most. A paid/manual Radiance on the same
    // millisecond is a different raw row even when its target is identical.
    if (radiances.length === 1 && !completed.has(radiances[0]!.line))
      result.set(radiances[0]!.line, evangelism);
  }

  const rejuv = bySpell.get(REJUVENATION) ?? [];
  const germination = bySpell.get(GERMINATION) ?? [];
  for (const press of germination) {
    if (press.event !== SUCCESS || press.cost !== "free") continue;
    // Germination is the aura applied by this input. The nearby paid 774
    // records the cost of the same input, even if 774 was already on target.
    const sides = rejuv.filter(
      (row) =>
        row.event === SUCCESS &&
        row.target === press.target &&
        row.cost === "paid" &&
        after(press, row, 1),
    );
    if (sides.length !== 1) continue;
    const side = sides[0]!;
    if (
      !germination.some(
        (r) => r.target === press.target && isBuff(r) && after(press, r, 10),
      ) ||
      rejuv.some((r) => r.target === side.target && isBuff(r) && after(side, r))
    )
      continue;
    result.set(side.line, press);
  }
  return result;
}

function stasisCasts(
  rows: readonly Row[],
  completed: ReadonlySet<number>,
): {
  replay: Set<number>;
  unresolved: Set<number>;
} {
  const replay = new Set<number>();
  const unresolved = new Set<number>();
  const auras = rows.filter(
    (row) =>
      row.actor === row.target && (row.id === STORING || row.id === READY),
  );
  const casts = rows.filter((row) => row.event === SUCCESS);
  for (const release of auras) {
    if (release.id !== READY || release.event !== OFF) continue;
    // A remove+apply at the same timestamp can be a visibility snapshot.
    if (
      auras.some(
        (r) => r.id === READY && r.event === APP && r.at === release.at,
      )
    )
      continue;
    const nearby = casts.filter(
      (r) =>
        STORABLE.has(r.id) &&
        byOrder(r, release) >= 0 &&
        r.at - release.at <= REPLAY_WINDOW_MS &&
        r.cost !== "paid" &&
        !completed.has(r.line),
    );
    for (const row of nearby) unresolved.add(row.line);

    const priorRemoval = auras
      .filter(
        (r) => r.id === READY && r.event === OFF && byOrder(r, release) < 0,
      )
      .at(-1);
    const ready = auras.find(
      (r) =>
        r.id === READY &&
        r.event === APP &&
        byOrder(r, release) < 0 &&
        (!priorRemoval || byOrder(r, priorRemoval) > 0),
    );
    if (!ready) continue;
    const storageEnds = auras.filter(
      (r) =>
        r.id === STORING && r.event === OFF && Math.abs(r.at - ready.at) <= 50,
    );
    if (storageEnds.length !== 1) continue;
    const storageEnd = storageEnds[0]!;
    const storageStart = auras
      .filter(
        (r) =>
          r.id === STORING &&
          r.event === APP &&
          byOrder(r, storageEnd) < 0 &&
          (!priorRemoval || byOrder(r, priorRemoval) > 0),
      )
      .at(-1);
    if (!storageStart) continue;
    const boundaries = auras.filter(
      (r) =>
        r.id === STORING &&
        (r.event === DOSE || r.event === OFF) &&
        byOrder(r, storageStart) > 0 &&
        byOrder(r, storageEnd) <= 0,
    );
    if (boundaries.length !== 3) continue;
    for (const [slot, dose] of boundaries.entries()) {
      const stored = casts.filter(
        (r) =>
          STORABLE.has(r.id) &&
          byOrder(r, storageStart) >= 0 &&
          dose.at - r.at >= -20 &&
          dose.at - r.at <= 100 &&
          // A cast that could be attached to two doses proves neither slot.
          boundaries.filter((d) => d.at - r.at >= -20 && d.at - r.at <= 100)
            .length === 1,
      );
      if (stored.length !== 1) continue;
      const loaded = stored[0]!;
      const candidates = nearby.filter(
        (r) =>
          r.cost === "free" &&
          !replay.has(r.line) &&
          (r.id === loaded.id ||
            (loaded.id === "355936" && r.id === "355941")) &&
          r.target === loaded.target &&
          Math.abs(r.at - release.at - slot * 370) <= 150,
      );
      if (candidates.length !== 1) continue;
      replay.add(candidates[0]!.line);
      unresolved.delete(candidates[0]!.line);
    }
  }
  return { replay, unresolved };
}

function activeRow(e: CastEvidence): boolean {
  return e.observed && !NON_ACTIVE.has(e.kind ?? "");
}

function directOutcome(row: Row): boolean {
  return (
    isBuff(row) ||
    (row.event === DISPEL && row.aura === "DEBUFF") ||
    (row.event === HEAL && (row.heal ?? 0) > 0)
  );
}

function blessingOutcome(
  cast: Row,
  bySpell: ReadonlyMap<string, Row[]>,
): boolean {
  // The proc enables a player press. Its actual target gains Reversion
  // as the caster spends the proc; lingering Blessing heals have other IDs.
  return (
    (bySpell.get(BLESSING_READY) ?? []).some(
      (row) =>
        row.event === OFF &&
        row.target === cast.actor &&
        row.aura === "BUFF" &&
        after(row, cast, 20),
    ) &&
    (bySpell.get(REVERSION) ?? []).some(
      (row) =>
        row.target === cast.target && isBuff(row) && after(cast, row, 20),
    ) &&
    !(bySpell.get(REVERSION) ?? []).some(
      (row) =>
        row.event === SUCCESS &&
        row.target === cast.target &&
        Math.abs(row.at - cast.at) <= 20,
    )
  );
}

export function auditCasts(
  rawLines: readonly string[],
  start: number,
  durationSeconds: number,
  roster: readonly RosterPlayer[],
  evidence: readonly CastEvidence[],
): Finding[] {
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0
  )
    return [];
  const players = new Map(roster.map((p) => [p.id, p]));
  const rows = rawEvents(
    rawLines,
    start,
    start + Math.round(durationSeconds * 1000),
    players,
  );
  const byActor = groupBy(rows, (row) => row.actor);
  const byLine = groupBy(evidence, (item) => item.line);
  const findings: Finding[] = [];
  const emit = (row: Row, rule: string, expected?: string) => {
    findings.push({
      rule,
      line: row.line,
      spell: row.id,
      second: (row.at - start) / 1000,
      ...(expected === undefined ? {} : { expected }),
    });
  };
  const ally = (cast: Row, target: string) =>
    target !== cast.actor &&
    players.get(cast.actor)?.side === players.get(target)?.side &&
    players.has(target);

  for (const actorRows of byActor.values()) {
    const casts = actorRows.filter((r) => r.event === SUCCESS);
    const castBySpell = groupBy(casts, (r) => r.id);
    const bySpell = groupBy(actorRows, (r) => r.id);
    const completed = completedBars(actorRows);
    const companions = companionCasts(bySpell, completed);
    const { replay, unresolved } = stasisCasts(actorRows, completed);
    for (const cast of casts) {
      if (!ally(cast, cast.target)) continue;
      const shown = (byLine.get(cast.line) ?? []).filter(
        (e) =>
          e.actor === cast.actor &&
          e.target === cast.target &&
          e.id === cast.id,
      );
      const active = shown.filter(activeRow);
      const parent = companions.get(cast.line);
      if (parent) {
        if (active.length) emit(cast, "companion-as-active", parent.id);
        continue;
      }
      if (replay.has(cast.line)) continue;
      const effectsRows = bySpell.get(cast.id) ?? [];
      const peers = castBySpell.get(cast.id) ?? [];

      if (cast.id === SCALES) {
        const recipients = new Set(
          effectsRows
            .filter(
              (r) =>
                isBuff(r) &&
                ally(cast, r.target) &&
                Math.abs(r.at - cast.at) <= EFFECT_WINDOW_MS &&
                !peers.some(
                  (other) =>
                    other !== cast &&
                    Math.abs(r.at - other.at) <= EFFECT_WINDOW_MS,
                ),
            )
            .map((r) => r.target),
        );
        if (recipients.size !== 1) continue;
        const [recipient] = recipients;
        if (!active.length) emit(cast, "missing-proven-friendly-cast");
        else if (
          active.some(
            (e) =>
              e.effectTargetId !== null &&
              e.effectTargetId !== undefined &&
              e.effectTargetId !== recipient,
          )
        )
          emit(cast, "effect-target-mismatch", recipient);
        else if (active.every((e) => e.effectTargetId == null))
          emit(cast, "missing-effect-target", recipient);
        continue;
      }

      if (active.length) continue;
      const hasPressCost = cast.cost === "paid" || completed.has(cast.line);
      const hasSpecialWitness = cast.id === DILATION || cast.id === RESCUE;
      const isReplayUncertain = unresolved.has(cast.line);
      if (!hasPressCost && !hasSpecialWitness && !isReplayUncertain) continue;
      const onTarget = effectsRows.filter(
        (r) =>
          r.target === cast.target &&
          after(cast, r) &&
          !peers.some(
            (other) =>
              other !== cast && other.target === cast.target && after(other, r),
          ),
      );
      const carried =
        cast.id === RESCUE &&
        onTarget.some(
          (r) =>
            r.event === APP &&
            r.aura === "DEBUFF" &&
            (bySpell.get(RESCUE_TRAVEL) ?? []).some(
              (flight) =>
                isBuff(flight) &&
                flight.target === cast.actor &&
                after(cast, flight) &&
                Math.abs(flight.at - r.at) <= 100,
            ),
        );
      const blessing = cast.id === BLESSING && blessingOutcome(cast, bySpell);
      if (!onTarget.some(directOutcome) && !carried && !blessing) continue;
      // A free replay and a manual cast can have the same effect. An
      // unresolved storage slot is reported outside the confirmed misses.
      emit(
        cast,
        isReplayUncertain
          ? "unresolved-stasis-cast"
          : "missing-proven-friendly-cast",
      );
    }
  }
  return findings.sort(
    (a, b) => a.line - b.line || a.rule.localeCompare(b.rule),
  );
}
