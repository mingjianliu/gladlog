/* eslint-disable @typescript-eslint/no-explicit-any -- scan over raw parse output */
/**
 * scan5/t279.ts — pipeline T279: two readings of the owner's kick audit
 * (`analyzeKickAudit`, the call the `[KICK] your …` lines and the `Kicks:`
 * ledger are rendered from) held against the log's own rows.
 *
 *  - `kickCommandNoPetRow`: an audit entry at an owner's command to a pet —
 *    an owner kick id that, somewhere in the round, has a pet's cast of that
 *    kick within `PET_COMMAND_MS` of an owner row of the same id (Command
 *    Demon's Spell Lock 119910 → the Felhunter's 19647). The pet's rows are
 *    read here off the log: its SPELL_CAST_SUCCESS of the kick, its
 *    SPELL_MISSED of it, its SPELL_INTERRUPT, within `PET_COMMAND_MS` of the
 *    entry.
 *    Population (`bump`): every such entry.
 *    Kind `command entry, no row of the pet in its window` — no Spell Lock
 *    went out and the pet's cooldown was not spent, yet the audit counts a
 *    kick (audit 16-6cc00636 D1: "[KICK] your Spell Lock … hit nothing" at
 *    7:44, the pet locked again 6.9 s later).
 *
 *  - `kickJukedWithMissRow`: an audit entry that reads `juked` while the log
 *    wrote a miss row of that kick (any type but ABSORB) on the kicked unit,
 *    by the kicker or a pet of theirs, within `LANDED_PAIR_MS` after the
 *    entry.
 *    Population (`bump`): every `juked` entry with a target.
 *    Kinds:
 *     · `juked by an unfinished bar, IMMUNE row on the kicked unit` — the
 *       fake is an inference from a bar with no end row, the IMMUNE row is
 *       the log's own reason (audit 20-11333a32-r0 D1: a Disrupt refused
 *       IMMUNE 31 ms into a Sleep Walk bar read "JUKED by fake Sleep Walk");
 *       the audit reads such a kick `missed` since pipeline T279.
 *     · out of the total: `juked by a stopped channel, <TYPE> row …` (the
 *       log shows the channel stopped before the kick: both facts stand)
 *       and `juked by an unfinished bar, <other TYPE> row …` (a REFLECT
 *       keeps its reading, GH #225 A5's default).
 */
import {
  kickCastSpellId,
  LANDED_PAIR_MS,
} from "@gladlog/analysis/src/utils/enemyInterrupts";
import { analyzeKickAudit } from "@gladlog/analysis/src/utils/kickAudit";
import { PET_COMMAND_MS } from "@gladlog/analysis/src/utils/petCommands";
import { fmtTime } from "@gladlog/analysis/src/utils/renderGrid";

import { ev, type IRoundCtx, SUCCESS, tsOf } from "./ctx";

const CN = "kickCommandNoPetRow";
const JM = "kickJukedWithMissRow";
export const CHECKS = [CN, JM] as const;
const JM_DEFECT = "juked by an unfinished bar, IMMUNE row on the kicked unit";
export const outOfTotalKind = (check: string, kind: string): boolean =>
  check === JM && kind !== JM_DEFECT;

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  const enemies = (ctx.players as any[]).filter(
    (p) => p.reaction !== owner.reaction,
  );
  if (enemies.length === 0) return;
  const pets = (ctx.units as any[]).filter((u) => u.ownerId === owner.id);
  const same = (a: unknown, b: unknown) =>
    kickCastSpellId(String(a ?? "")) === kickCastSpellId(String(b ?? ""));
  for (const k of analyzeKickAudit(owner, enemies, ctx.legacy as never)) {
    const kickMs = ctx.start + Math.round(k.atSeconds * 1000);
    const head = `${fmtTime(k.atSeconds)}  [KICK]   your ${k.kickSpellName}`;
    const line = () => ctx.lines.find((l) => l.trimStart().startsWith(head));
    const ownRows = ((owner.spellCastEvents ?? []) as any[]).filter(
      (e) => ev(e) === SUCCESS && String(e.spellId) === k.kickSpellId,
    );
    if (ownRows.length > 0) {
      const petCasts = pets.flatMap((u) =>
        ((u.spellCastEvents ?? []) as any[]).filter(
          (e) => ev(e) === SUCCESS && same(e.spellId, k.kickSpellId),
        ),
      );
      const commanded = ownRows.some((o) =>
        petCasts.some((p) => Math.abs(tsOf(p) - tsOf(o)) <= PET_COMMAND_MS),
      );
      if (commanded) {
        ctx.bump(CN);
        const rows = [
          ...petCasts,
          ...pets.flatMap((u) =>
            ((u.missesOut ?? []) as any[]).filter((m) =>
              same(m.spellId, k.kickSpellId),
            ),
          ),
          ...pets.flatMap((u) =>
            ((u.actionOut ?? []) as any[]).filter(
              (a) =>
                ev(a) === "SPELL_INTERRUPT" && same(a.spellId, k.kickSpellId),
            ),
          ),
        ];
        if (!rows.some((r) => Math.abs(tsOf(r) - kickMs) <= PET_COMMAND_MS)) {
          const next = petCasts
            .map(tsOf)
            .filter((ms) => ms > kickMs)
            .sort((a, b) => a - b)[0];
          ctx.violate(
            CN,
            "command entry, no row of the pet in its window",
            kickMs,
            `${owner.id}#${kickMs}`,
            `${k.kickSpellName} ${k.kickSpellId} at ${k.atSeconds.toFixed(3)} reads ${k.result}; the pet's next cast of it: ${next === undefined ? "none" : `+${((next - kickMs) / 1000).toFixed(2)}s`}`,
            line(),
          );
        }
      }
    }
    if (k.result !== "juked" || !k.targetId) continue;
    ctx.bump(JM);
    const miss = [owner, ...pets]
      .flatMap((u) => (u.missesOut ?? []) as any[])
      .find(
        (m) =>
          m.destUnitId === k.targetId &&
          m.missType !== "ABSORB" &&
          same(m.spellId, k.kickSpellId) &&
          tsOf(m) >= kickMs &&
          tsOf(m) <= kickMs + LANDED_PAIR_MS,
      );
    if (!miss) continue;
    ctx.violate(
      JM,
      `juked by ${k.jukedChannelStoppedAgoS !== undefined ? "a stopped channel" : "an unfinished bar"}, ${miss.missType} row on the kicked unit`,
      kickMs,
      `${owner.id}#${kickMs}`,
      `${k.kickSpellName} at ${k.atSeconds.toFixed(3)} on ${k.targetName ?? "?"} reads juked by ${k.jukedBySpellName ?? "?"}; ${miss.missType} row +${tsOf(miss) - kickMs} ms`,
      line(),
    );
  }
}
