/**
 * scan5/t375.ts — pipeline T375 (GH #225 section B).
 *
 * B7 (95d4affb 1:06 and 2:14): a Shadow Priest's guardian "Shadow" cast
 * Psychic Scream 8122 (SPELL_CAST_SUCCESS from its Creature GUID); the
 * landing read `5(RPaladin) ← Psychic Scream (by 2(SPriest)'s guardian)`
 * while the `[CC CAST]` row of the same cast read `Psychic Scream (by
 * 2(SPriest))` — the outgoing CC chain keys a summon's control on its owner,
 * and the row labelled that owner.
 *
 *  - `ccCastCasterLabel`: every `[CC CAST]` row whose first target has a
 *    landing line of the same spell inside the row's second or the next
 *    (`[CC ON ENEMY]` / `[SILENCE]`, `<target> ← <spell> (by <caster>)`):
 *    a violation when the two lines name the caster differently. Both are
 *    rendered text — the landing's label is the producer's own caster
 *    reading of the aura's source (`actorLabel`), so the check re-derives
 *    nothing.
 *
 * B3 (3c8cd2a3 r0 2:33.46): a Solar Beam the log writes no aura for went
 * out after the recorder stopped a bar; their Flash Heal was refused as
 * silenced at 2:35, and the `[SILENCE] … no aura logged` line said so,
 * while the kick-eaten menu fact counted the same Beam a baited kick
 * (`baitedThisKickerT=153.4`).
 *
 *  - `baitedKickSilenced`: once per round, for the recorder: every baited
 *    kick of the product's cancel ledger (`ownerCastCancels`, the menu
 *    fact's source). A violation when the product's own aura-less silence
 *    reading (`unloggedSilencesOnOwner`, the `[SILENCE]` line's) places a
 *    silence of that kicker at that kick's instant.
 *
 * B1 (2c47e3d5): a Warlock's kit read `Malevolence [60s], … Malevolence
 * (no press) [?]` — the timeline's no-press occurrence joined the kit by
 * its suffixed name. 605 off3 capture: 525 such groups in 469 prompts.
 *
 *  - `kitDuplicateAbility`: every `<cooldowns>` row; a violation when two
 *    of its entries name one ability (the name before its ` [` tag and the
 *    ` (no press)` suffix). Rendered text only.
 *
 * B8 (96ada059 r0 1:34): a Living Flame cast 0.25 s before the storing
 * aura took its first dose as it landed; the release line named only the
 * two Verdant Embraces pressed inside the window.
 *
 *  - `stasisListedFewerThanDoses`: every owner storing window that took doses
 *    and has a named `[STASIS STORED|RELEASE]` line. Expect its logged doses
 *    plus any relisted dose in the shared walk, minus slots from that walk
 *    with no identifiable storable spell. Compare the prompt names with
 *    evidence from the dose and cast rows, independently of the render data.
 *
 * B12 (95d4affb 6:31–6:41, user ruling 2026-11-29 under A22): a Shadow
 * Word: Pain the charmed Shadow Priest put on its own teammate ticked on
 * after the charm ended; those ticks read as a teammate's.
 *
 *  - `charmAppliedDotTicks` (measured only): once per round, every damage
 *    row on any unit whose source flags the product's attribution
 *    (`attributedSrcFlags`) reads off the aura's application, not the row.
 *    One item per victim + source + spell, kind `side flips` when the
 *    roster same-side verdict (`isSameSideSource`) changes with it, else
 *    `label only`; the detail carries the rows and their damage.
 */
import { dropAuraRebroadcasts } from "@gladlog/analysis/src/utils/auraRebroadcast";
import { ownerCastCancels } from "@gladlog/analysis/src/utils/castCancels";
import {
  isStasisStorableId,
  stasisDoseCandidates,
} from "@gladlog/analysis/src/utils/combatStates";
import {
  attributedSrcFlags,
  buildRosterSides,
  isSameSideSource,
} from "@gladlog/analysis/src/utils/rosterSide";
import { roundEndMs } from "@gladlog/analysis/src/utils/roundEnd";
import { unloggedSilencesOnOwner } from "@gladlog/analysis/src/utils/unloggedSilence";
import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { APPLIED, ev, fmtS, type IRoundCtx, REMOVED, tsOf } from "./ctx";

export const CHECKS = [
  "ccCastCasterLabel",
  "baitedKickSilenced",
  "kitDuplicateAbility",
  "stasisListedFewerThanDoses",
  "charmAppliedDotTicks",
] as const;

export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "charmAppliedDotTicks",
]);

/** two instants are the same event when this close (seconds) */
const SAME_S = 0.002;

const CC_CAST =
  /^\s*(\d+):(\d\d)\s+\[CC CAST\]\s+(.+?) \(by (.+?)\) → (.+?)(?: \[\d+ enemies\])?\s*$/;
const LANDING =
  /^\s*(\d+):(\d\d)\s+\[(?:CC ON ENEMY|SILENCE)\]\s+(.+?) ← (.+?) \(by (.+?)\)(?: |$)/;

export function run(ctx: IRoundCtx): void {
  ccCastCaster(ctx);
  baitedKickSilenced(ctx);
  kitDuplicateAbility(ctx);
  stasisListedFewerThanDoses(ctx);
  charmAppliedDotTicks(ctx);
}

function charmAppliedDotTicks(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const units = ctx.units as ICombatUnit[];
  const sides = buildRosterSides(units);
  for (const u of units) {
    const groups = new Map<
      string,
      { rows: number; dmg: number; flips: boolean; atMs: number }
    >();
    for (const d of u.damageIn ?? []) {
      const flags = attributedSrcFlags(u, {
        spellId: d.spellId,
        srcUnitId: d.srcUnitId,
        srcUnitFlags: d.srcUnitFlags,
        atMs: d.logLine.timestamp,
        // the row's own log line, as the producer passes it (codex
        // 85-tk-L7-T375-2 #6: a tick and a charmed refresh in one ms)
        line: d.logLine.lineIndex,
        periodic: d.logLine.event === LogEvent.SPELL_PERIODIC_DAMAGE,
      });
      if (flags === d.srcUnitFlags) continue;
      ctx.bump("charmAppliedDotTicks");
      const flips =
        isSameSideSource(
          u,
          d.srcUnitId,
          d.srcUnitFlags,
          sides,
          d.destUnitFlags,
        ) !== isSameSideSource(u, d.srcUnitId, flags, sides, d.destUnitFlags);
      const k = `${d.srcUnitId}|${d.spellId}`;
      const g = groups.get(k) ?? {
        rows: 0,
        dmg: 0,
        flips: false,
        atMs: d.logLine.timestamp,
      };
      g.rows++;
      g.dmg += Math.abs(d.effectiveAmount);
      g.flips ||= flips;
      groups.set(k, g);
    }
    for (const [k, g] of groups) {
      const [src, spell] = k.split("|");
      ctx.violate(
        "charmAppliedDotTicks",
        g.flips ? "side flips" : "label only",
        g.atMs,
        `${u.name}#${src}#${spell}`,
        `${u.name} ← ${spell} from ${src}: ${g.rows} rows, ${g.dmg} damage read off a charmed application`,
      );
    }
  }
}

const STASIS_LINE =
  /^\s*(\d+):(\d\d)\s+\[YOU\] \[STASIS (?:STORED|RELEASE)\] → (.*)$/;
const DOSE = "SPELL_AURA_REMOVED_DOSE";

/** @internal exported for its test */
export function stasisListedFewerThanDoses(ctx: IRoundCtx): void {
  const o = ctx.owner as ICombatUnit | undefined;
  if (!o) return;
  // a REMOVED/APPLIED rebroadcast is one continuous aura (the product's
  // `dropAuraRebroadcasts`; codex 85-tk-L7-T375-1 #12)
  const auras = dropAuraRebroadcasts(o.auraEvents ?? []);
  const rows = auras
    .filter(
      (a) =>
        (a.spellId === "370537" || a.spellId === "370562") &&
        a.destUnitId === o.id,
    )
    .sort((a, b) => tsOf(a) - tsOf(b));
  if (!rows.some((a) => a.spellId === "370537")) return;
  const lines: Array<{ t: number; names: string[]; line: string }> = [];
  for (const l of ctx.lines) {
    const m = STASIS_LINE.exec(l);
    if (!m) continue;
    const contents = m[3]!.replace(/ \((?:never|not) released.*$/, "");
    if (/stored before this round|spell\(s\) stored/.test(contents)) continue;
    lines.push({
      t: +m[1]! * 60 + +m[2]!,
      names: contents.split(", "),
      line: l.trim(),
    });
  }
  const sec = (ms: number) => Math.floor((ms - ctx.start) / 1000);
  let appliedMs: number | undefined;
  let doses: number[] = [];
  for (const a of rows) {
    if (a.spellId !== "370537") continue;
    if (ev(a) === APPLIED) {
      appliedMs = tsOf(a);
      doses = [];
    } else if (ev(a) === DOSE && appliedMs !== undefined) doses.push(tsOf(a));
    else if (ev(a) === REMOVED && appliedMs !== undefined) {
      const endMs = tsOf(a);
      const from = appliedMs;
      appliedMs = undefined;
      if (doses.length === 0) continue;
      const candidates = stasisDoseCandidates(o, auras, from, endMs);
      const named = candidates.map((slot) =>
        slot.filter((c) => isStasisStorableId(c.spellId)),
      );
      const unnamed = named.filter((slot) => !slot.length).length;
      const count = Math.max(doses.length + 1, candidates.length) - unnamed;
      const ready = rows.find(
        (r) => r.spellId === "370562" && ev(r) === APPLIED && tsOf(r) >= endMs,
      );
      const readyOff = ready
        ? rows.find(
            (r) =>
              r.spellId === "370562" &&
              ev(r) === REMOVED &&
              tsOf(r) >= tsOf(ready),
          )
        : undefined;
      const at = new Set([
        sec(endMs),
        ...(readyOff ? [sec(tsOf(readyOff))] : []),
      ]);
      const line = lines.find((x) => at.has(x.t));
      if (!line) continue;
      ctx.bump("stasisListedFewerThanDoses");
      if (line.names.length >= count) continue;
      const inFlight = named.some(
        (slot) => slot.length > 0 && slot.every((c) => c.pressMs < from),
      );
      ctx.violate(
        "stasisListedFewerThanDoses",
        inFlight ? "inFlight" : "fewer",
        from,
        `${ctx.ownerName}#${sec(from)}`,
        `Stasis stored ${fmtS(sec(from))}: ${count} identifiable spells, the line names ${line.names.length}`,
        line.line.slice(0, 240),
      );
    }
  }
}

const KIT_ROW = /<cooldowns>(.*?)<\/cooldowns>/;

/** a kit row's entries: split at the commas outside brackets */
export function kitEntries(row: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of row) {
    if (ch === "[" || ch === "(") depth++;
    if (ch === "]" || ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** the ability an entry names: before its tag and the no-press suffix */
export function kitAbility(entry: string): string {
  return entry.replace(/\s*(?:\[.*|\(no press\).*)$/, "").trim();
}

function kitDuplicateAbility(ctx: IRoundCtx): void {
  ctx.lines.forEach((l, i) => {
    const m = KIT_ROW.exec(l);
    if (!m || m[1] === "none tracked") return;
    ctx.bump("kitDuplicateAbility");
    const entries = kitEntries(m[1]!);
    const seen = new Map<string, string>();
    for (const e of entries) {
      const a = kitAbility(e);
      const first = seen.get(a);
      if (first === undefined) {
        seen.set(a, e);
        continue;
      }
      ctx.violate(
        "kitDuplicateAbility",
        /\(no press\)/.test(first + e) ? "noPress" : "other",
        ctx.start,
        `${i}:${a}`,
        `kit lists ${a} twice: "${first}" and "${e}"`,
        l.trim().slice(0, 240),
      );
      break;
    }
  });
}

function baitedKickSilenced(ctx: IRoundCtx): void {
  if (!ctx.firstOwnerOfRound) return;
  const streams = ctx.rawStreams();
  if (!streams.available || streams.castFailed.length === 0) return;
  const recorderId = streams.castFailed[0]!.unitGuid;
  const rec = ctx.players.find((p) => p.id === recorderId) as
    ICombatUnit | undefined;
  if (!rec) return;
  const combat = ctx.legacy as AtomicArenaCombat;
  const friends = ctx.players.filter(
    (p) => p.reaction === rec.reaction,
  ) as ICombatUnit[];
  const enemies = ctx.players.filter(
    (p) => p.reaction !== rec.reaction,
  ) as ICombatUnit[];
  const ledger = ownerCastCancels({
    owner: rec,
    friends,
    enemies,
    combat,
    rawStreams: streams,
  });
  if (!ledger || ledger.baitedKicks.length === 0) return;
  const silences = unloggedSilencesOnOwner({
    owner: rec,
    allUnits: Object.values(combat.units) as ICombatUnit[],
    enemies,
    matchStartMs: combat.startTime,
    roundEndAtMs: roundEndMs(combat),
    rawStreams: streams,
  });
  for (const b of ledger.baitedKicks) {
    ctx.bump("baitedKickSilenced");
    // that kick's own silence: same kicker, same spell (codex
    // 85-tk-L7-T375-1 #12: a Wailing Arrow 1 ms after a baited Counter Shot)
    const s = silences.find(
      (x) =>
        x.srcName === b.kickerName &&
        x.spellName === b.kickSpellName &&
        Math.abs((x.castMs - combat.startTime) / 1000 - b.atSeconds) <= SAME_S,
    );
    if (s)
      ctx.violate(
        "baitedKickSilenced",
        s.spellName,
        s.castMs,
        `${rec.name}#${Math.floor(b.atSeconds * 10)}`,
        `${b.kickSpellName} by ${b.kickerName} at ${fmtS(b.atSeconds)} (${b.atSeconds.toFixed(2)}) is a baited kick; its silence is proven (${s.refusalSpellName} refused at ${((s.refusalMs - combat.startTime) / 1000).toFixed(2)})`,
      );
  }
}

export function ccCastCaster(ctx: IRoundCtx): void {
  const landings: Array<{
    t: number;
    target: string;
    spell: string;
    by: string;
  }> = [];
  for (const l of ctx.lines) {
    const m = LANDING.exec(l);
    if (m)
      landings.push({
        t: +m[1]! * 60 + +m[2]!,
        target: m[3]!,
        spell: m[4]!,
        by: m[5]!,
      });
  }
  // each landing answers one [CC CAST] row: of the landings in reach, the
  // earliest second's, and of those the one naming the row's caster when
  // there is one (codex 85-tk-L7-T375-1 #12: two Psychic Screams on one
  // target in one second both took the first landing; 85-tk-L7-T375-2 #5:
  // a mislabelled 1:06 scream must not take the next second's landing that
  // names its label's caster)
  const used = new Set<(typeof landings)[number]>();
  for (const l of ctx.lines) {
    const m = CC_CAST.exec(l);
    if (!m) continue;
    const t = +m[1]! * 60 + +m[2]!;
    const spell = m[3]!;
    const by = m[4]!;
    const first = m[5]!.split(", ")[0]!;
    const inReach = landings.filter(
      (x) =>
        !used.has(x) &&
        x.target === first &&
        x.spell === spell &&
        x.t >= t &&
        x.t <= t + 1,
    );
    const firstS = Math.min(...inReach.map((x) => x.t));
    const ofFirst = inReach.filter((x) => x.t === firstS);
    const landing = ofFirst.find((x) => x.by === by) ?? ofFirst[0];
    if (!landing) continue;
    used.add(landing);
    ctx.bump("ccCastCasterLabel");
    if (landing.by !== by)
      ctx.violate(
        "ccCastCasterLabel",
        landing.by.includes("'s ") ? "summonAsOwner" : "other",
        ctx.start + t * 1000,
        `${t}:${spell}:${first}`,
        `[CC CAST] names ${by}, the landing names ${landing.by}`,
        l.trim().slice(0, 240),
      );
  }
}
