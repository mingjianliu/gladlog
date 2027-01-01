import {
  type AtomicArenaCombat,
  type ICombatUnit,
  LogEvent,
} from "@gladlog/parser-compat";

import { getEnglishSpellName } from "../data/spellEffectData";
import { channelSpans } from "../utils/castCommitSpans";
import { isAutoEffectRow, noPressForUnit } from "../utils/castPress";
import { recordProductionFailure } from "../utils/productionDiagnostics";
import type { RawStreams } from "../utils/rawStreams";
import { burstProtectionDecisions } from "./burstProtection";
import type { BurstWindowDecisionPoint } from "./burstWindowDecisionPoints";
import type { IBacklashDispelPoint } from "./candidates/backlashDispel";
import { CD_HOARD_RESPONSE_S } from "./candidates/cooldownTiming";
import { DEATH_CC_LOOKBACK_S } from "./candidates/death";
import {
  channelInterruptFacts,
  channelNote,
  type ChannelNoteFacts,
  channelNoteNamesInterrupt,
} from "./channelNote";
import { friendlyBurstLabels } from "./coachingBatches";
import { controlDecisions } from "./controlDecisions";
import { RESPONSE_PRE_MS } from "./crisisDecisionPoints";
import type { DecisionEvidence } from "./decisionEvidence";
import { type ExternalStretch, externalStretchDecisions } from "./externalStretch";
import { ownReflectDecisions } from "./ownReflectDecisions";
import { pressOpportunityDecisions } from "./pressOpportunities";
import { responseDecisions } from "./responseDecisions";
import { saveAllocationDecisions } from "./saveAllocationDecisions";
import type { AccusedButton, CandidateEvent, ObservedNote } from "./types";

export interface RespondedCrisis {
  teamSaves?: import("./decisionEvidence").TeamSavePress[];
  unit: { id: string; name: string };
  time: number;
  hp: number;
  /** `button` with the action stack on */
  ready: { id: string; name: string; button?: AccusedButton }[];
}

/** Display strings can collide across independent observations. Only the
 * display list is single-line and unique. Preserve every producer receipt. */
export function attachObservation(e: CandidateEvent, note: string, evidence: DecisionEvidence[]) {
  (e.decisionEvidence ??= []).push(...evidence);
  if (!note.trim() || /[\r\n]/.test(note) || e.decisionNotes?.includes(note)) return;
  (e.decisionNotes ??= []).push(note);
}

// Read the same points that were considered for blame. Never create events
// or re-run the eligibility rules from rendered facts.
export class ReviewDecisions {
  responded: RespondedCrisis[] = [];
  backlash: IBacklashDispelPoint[] = [];
  /** The burst windows `slow-defensive-response` was chosen from. */
  burst: readonly BurstWindowDecisionPoint[] = [];
  /** The stretch behind each `external-unused` event's `freeGapS`. */
  externalStretches: ExternalStretch[] = [];
  attach(
    combat: AtomicArenaCombat,
    owner: ICombatUnit,
    events: CandidateEvent[],
    end: number,
    raw?: RawStreams,
  ) {
    const start = combat.startTime;
    if (!Number.isFinite(end) || end < start) return;
    const last = (end - start) / 1000;
    const ids = new Map<string, CandidateEvent | null>();
    for (const e of events) ids.set(e.id, ids.has(e.id) ? null : e);
    const add = (id: string, note: string, ...evidence: DecisionEvidence[]) => {
      const e = ids.get(id);
      if (e) attachObservation(e, note, evidence);
    };
    // A late receipt may explain order, never pre-death availability.
    for (const [kind, collect] of [
      ["controlDecisions", () => controlDecisions(combat, owner, events)],
      ["responseDecisions", () => responseDecisions(combat, owner, events, raw)],
      ["burstProtectionDecisions", () => burstProtectionDecisions(combat, owner, events, this.burst, end)],
      ["ownReflectDecisions", () => ownReflectDecisions(combat, owner, events)],
      ["saveAllocationDecisions", () => saveAllocationDecisions(combat, owner, events, raw)],
      ["externalStretchDecisions", () => externalStretchDecisions(combat, owner, events, this.externalStretches, raw)],
      ["pressOpportunityDecisions", () => pressOpportunityDecisions(combat, owner, events, this.externalStretches, raw)],
    ] as const) {
      try {
        for (const r of collect()) add(r.eventId, r.note, ...r.evidence);
      } catch {
        recordProductionFailure("reviewDecisions." + kind);
        /* Optional evidence cannot remove the underlying candidates. */
      }
    }
    for (const e of events) {
      try {
        if (e.type === "kick-eaten" && e.t >= 0 && e.t <= last) {
          const labels = friendlyBurstLabels(e);
          if (labels && e.ourBurstSources)
            add(e.id, "Active friendly effects at this interrupt: " + labels, {
              kind: "friendlyBurst", sources: e.ourBurstSources,
            });
        }
        if (e.type === "death-setup")
          add(
            e.id,
            "Check cover separately for each threatening caster at the relevant time. Cover against another enemy does not establish a safe path.",
            { kind: "cover" },
          );
        if (e.type === "backlash-dispel") {
          const hits = this.backlash.filter(
            (p) =>
              p.dispelled &&
              p.dispellerId === owner.id &&
              p.backlashLanded &&
              p.t0S >= 0 &&
              p.t0S <= last &&
              p.spellName === e.facts.debuff &&
              p.targetName === e.facts.target,
          );
          const anchor = hits.filter((p) => p.t0S === e.t);
          if (anchor.length !== 1) continue;
          const times = [
            ...new Set(
              hits
                .filter(
                  (p) =>
                    p.spellId === anchor[0]!.spellId &&
                    p.targetId === anchor[0]!.targetId,
                )
                .map((p) => p.t0S),
            ),
          ].sort((a, b) => a - b);
          if (times.length > 1)
            add(
              e.id,
              `Your ${e.facts.debuff} dispels on ${e.facts.target} with backlash at ${times.join(", ")}s. Only evaluate this candidate at ${e.t}s; other costs alone do not imply mistakes.`,
              { kind: "backlash", spellId: anchor[0]!.spellId, targetId: anchor[0]!.targetId, timesS: times },
            );
        }
        const death = e.type === "death";
        if (!death && e.type !== "cd-waste") continue;
        const matches = Object.values(combat.units).filter(
          (u) =>
            u.info && u.name === e.facts.unit && u.reaction === owner.reaction,
        );
        if (matches.length !== 1) continue;
        const victim = matches[0]!;
        if (death && e.t <= last) {
          for (const enemy of Object.values(combat.units)) {
            if (!enemy.info || enemy.reaction === owner.reaction) continue;
            for (const s of channelSpans(enemy)) {
              const t = (s.castMs - start) / 1000;
              if (t < Math.max(0, e.t - DEATH_CC_LOOKBACK_S) || t >= e.t)
                continue;
              if (
                !enemy.spellCastEvents.some(
                  (c) =>
                    c.srcUnitId === enemy.id &&
                    c.destUnitId === victim.id &&
                    c.spellId === s.spellId &&
                    c.logLine.timestamp === s.castMs,
                )
              )
                continue;
              // what the log shows about interrupting it (advice repair N2)
              const facts: ChannelNoteFacts = {
                caster: enemy.name,
                spell: getEnglishSpellName(s.spellId, s.spellName),
                recipient: victim.name,
                atS: t,
                beforeDeathS: e.t - t,
                ...channelInterruptFacts(combat, owner, enemy, s.castMs, s.endMs, start + e.t * 1000),
              };
              add(
                e.id,
                channelNote(facts),
                { kind: "channel", caster: enemy.name, recipient: victim.name,
                  spellId: s.spellId, atS: t,
                  ...(channelNoteNamesInterrupt(facts) && typeof facts.interrupt === "object" ? {interrupt: facts.interrupt.name} : {}),
                  beforeDeathS: facts.beforeDeathS,
                  ...(facts.endedAtS !== undefined ? {endedAtS: facts.endedAtS} : {}),
                  ...(typeof facts.interrupt === "string" ? {interruptKnown: facts.interrupt} : {}),
                  ...(facts.casterImmune ? {casterImmune: facts.casterImmune} : {}),
                  ...(facts.casterImmuneLater ? {casterImmuneLater: facts.casterImmuneLater} : {}),
                  ...(facts.ownerBlocked.length
                    ? {ownerBlocked: facts.ownerBlocked, ownerBlockedWhole: facts.ownerBlockedWhole}
                    : {}),
                  openS: facts.openS },
              );
            }
          }
        }
        const p = this.responded
          .filter(
            (p) =>
              p.time >= 0 &&
              p.time <= last &&
              (death
                ? p.unit.id === victim.id &&
                  p.time <= e.t &&
                  p.time >= e.t - DEATH_CC_LOOKBACK_S
                : victim.id === owner.id &&
                  p.unit.id === owner.id &&
                  p.ready.some((c) => c.name === e.facts.spell) &&
                  !events.some(
                    (d) =>
                      d.type === "death" &&
                      d.facts.unit === owner.name &&
                      d.t >= p.time &&
                      d.t - p.time <= DEATH_CC_LOOKBACK_S,
                  )),
          )
          .sort((a, b) => a.hp - b.hp)[0];
        if (!death && raw?.available && e.spellId) {
          const rejected = raw.castFailed.filter(
            (r) =>
              r.unitGuid === owner.id &&
              String(r.spellId) === e.spellId &&
              r.tSeconds >= 0 &&
              r.tSeconds <= last,
          );
          if (rejected.length)
            add(
              e.id,
              `Rejected ${e.facts.spell} attempts (seconds): ${rejected
                .slice(0, 8)
                .map((r) => r.tSeconds)
                .join(
                  ", ",
                )}${rejected.length > 8 ? " (first eight)" : ""}. These do not establish later restrictions.`,
              { kind: "rejections", spellId: e.spellId, timesS: rejected.slice(0, 8).map(r => r.tSeconds), total: rejected.length },
            );
        }
        if (!p) continue;
        const rows = owner.spellCastEvents ?? [];
        // Keep deliberate second stages, as in momentSnapshot.
        const noPress = noPressForUnit(owner, rows, Infinity, isAutoEffectRow);
        const casts = rows
          .filter(
            (c) =>
              c.srcUnitId === owner.id &&
              !noPress(c) &&
              c.logLine.event === LogEvent.SPELL_CAST_SUCCESS &&
              c.logLine.timestamp >=
                Math.max(start, start + p.time * 1000 - RESPONSE_PRE_MS) &&
              c.logLine.timestamp <=
                Math.min(
                  end,
                  start + (p.time + CD_HOARD_RESPONSE_S) * 1000,
                  death ? start + e.t * 1000 : end,
                ),
          )
          .slice(0, 6);
        const castNotes = casts.map(
            (c) =>
              getEnglishSpellName(c.spellId, c.spellName) +
              " at " +
              (c.logLine.timestamp - start) / 1000 +
              "s",
          );
        // Preserve the team-save attribution already used by the gate. A
        // successful press establishes neither coverage nor healing received.
        const through = Math.min(last, death ? e.t : Infinity);
        const teamSaves = p.teamSaves?.filter(s => s.atS >= 0 && s.atS <= through);
        const attribution = teamSaves?.length
          ? " Team save casts in the response window: " + teamSaves.map(s =>
              s.spell + " by " + (s.self ? "you" : "teammate " + s.caster) +
              " at " + s.atS + "s"
            ).join(", ") + ". This does not establish who received the effect."
          : "";
        const observed = (ready: RespondedCrisis["ready"]): ObservedNote => ({
          note: `Crisis on ${p.unit.name} at ${p.time}s (${p.hp}% HP): response recorded.${attribution} Cooldown list: ${ready.map((c) => c.name).join(", ")}. This does not prove usability, use or late play.${casts.length ? " Nearby successful casts by you (not necessarily on this target): " + castNotes.join(", ") : ""}`,
          evidence: { kind: "crisis", ...(teamSaves?.length ? {teamSaves} : {}), recipient: p.unit.name, atS: p.time, hp: p.hp,
            readyIds: ready.map(r => r.id), nearby: casts.map(c => ({spellId: c.spellId, atS: (c.logLine.timestamp - start) / 1000})) },
        });
        const said = observed(p.ready);
        add(e.id, said.note, said.evidence);
        const buttons = p.ready.flatMap((r) => r.button ?? []);
        if (buttons.length && ids.get(e.id) === e) {
          const shown = p.ready.filter((r) => r.button?.proven);
          (e.handClaims ??= []).push({
            facts: ["decisionNotes"],
            buttons,
            note: { said, ...(shown.length && { left: observed(shown) }) },
          });
        }
      } catch {
        recordProductionFailure("reviewDecisions.event");
        /* Incomplete legacy rows affect only their own evidence. */
      }
    }
  }
}
