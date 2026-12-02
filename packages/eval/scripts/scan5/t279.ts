/* eslint-disable @typescript-eslint/no-explicit-any -- scan over raw parse output */
/**
 * scan5/t279.ts — pipeline T279: two readings of the owner's kick audit
 * (`analyzeKickAudit`, the call the `[KICK] your …` lines and the `Kicks:`
 * ledger are rendered from) held against the log's own rows.
 *
 *  - `kickCommandNoPetRow`: an audit entry at an owner's command to a pet
 *    (`isPetCommandKickId`, a data lookup: Command Demon's Spell Lock 119910
 *    → the Felhunter's 19647), in a round where a pet of the owner cast
 *    that kick. The pet's rows are read here off the log: its
 *    SPELL_CAST_SUCCESS of the kick, its SPELL_MISSED of it, its
 *    SPELL_INTERRUPT of it, within `PET_COMMAND_MS` of the entry.
 *    Population (`bump`): every such entry.
 *    Kind `command entry, no row of the pet in its window` — no Spell Lock
 *    went out and the pet's cooldown was not spent, yet the audit counts a
 *    kick (audit 16-6cc00636 D1: "[KICK] your Spell Lock … hit nothing" at
 *    7:44, the pet locked again 6.9 s later).
 *    Kind `command entry, a pet row in its window but not its execution` —
 *    a row of the pet lies in the window, but one execution answers one
 *    press, and the producer's own pairing (`kickPressRows`' `petExecIdOf`:
 *    each pet cast takes the nearest press of its kick, once) paired none
 *    with this command: it answered another press (bundle B review
 *    80-WSL-BWB-1 #5, d86164f1 r2: presses at 155.795 and 156.138 s, one
 *    Spell Lock at 156.138 s — one kick) or was the pet's own autocast.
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
  isPetCommandKickId,
  kickCastSpellId,
  LANDED_PAIR_MS,
} from "@gladlog/analysis/src/utils/enemyInterrupts";
import {
  analyzeKickAudit,
  kickPressRows,
} from "@gladlog/analysis/src/utils/kickAudit";
import { PET_COMMAND_MS } from "@gladlog/analysis/src/utils/petCommands";
import { fmtTime } from "@gladlog/analysis/src/utils/renderGrid";

import { ev, type IRoundCtx, SUCCESS, tsOf } from "./ctx";

const CN = "kickCommandNoPetRow";
const JM = "kickJukedWithMissRow";
export const CHECKS = [CN, JM] as const;
const JM_DEFECT = "juked by an unfinished bar, IMMUNE row on the kicked unit";
export const outOfTotalKind = (check: string, kind: string): boolean =>
  check === JM && kind !== JM_DEFECT;

const sameKick = (a: unknown, b: unknown) =>
  kickCastSpellId(String(a ?? "")) === kickCastSpellId(String(b ?? ""));

/** A command entry of the audit (`isPetCommandKickId`) held against the log:
 * undefined when no pet of the owner cast that kick in the round (outside
 * the population); "no row" when no cast, miss or interrupt row of the
 * pet's kick lies within `PET_COMMAND_MS`; "not its execution" when one
 * does but the producer's one-to-one pairing (`kickPressRows`'
 * `petExecIdOf`, keyed on the press's own row: its ms and raw command id —
 * codex 85-tk-L7-T279-bwb-1 #1, presses 1 ms apart) paired no execution
 * with this press — the row answered another press, or was the pet's own
 * autocast (codex #2); else "ok". */
export function commandEntryVerdict(
  owner: any,
  units: readonly any[],
  kickMs: number,
  spellId: string,
  pressed: ReturnType<typeof kickPressRows> = kickPressRows(
    owner,
    units as never,
  ),
  /** the entry's target (`targetId`), when it names one */
  targetId?: string,
): "ok" | "no row" | "not its execution" | undefined {
  const pets = units.filter((u) => u.ownerId === owner.id);
  const petCasts = pets.flatMap((u) =>
    ((u.spellCastEvents ?? []) as any[]).filter(
      (e) => ev(e) === SUCCESS && sameKick(e.spellId, spellId),
    ),
  );
  if (petCasts.length === 0) return undefined;
  const rows = [
    ...petCasts,
    ...pets.flatMap((u) =>
      ((u.missesOut ?? []) as any[]).filter((m) =>
        sameKick(m.spellId, spellId),
      ),
    ),
    ...pets.flatMap((u) =>
      ((u.actionOut ?? []) as any[]).filter(
        (a) => ev(a) === "SPELL_INTERRUPT" && sameKick(a.spellId, spellId),
      ),
    ),
  ];
  if (!rows.some((r) => Math.abs(tsOf(r) - kickMs) <= PET_COMMAND_MS))
    return "no row";
  // the entry's own row: owner, ms and id, and the unit it was aimed at —
  // two commands of one ms at two targets are two rows, and the pet's one
  // execution answers one of them (bundle B review 80-WSL-BWB-2 #6, T418).
  // Which one is the unit the pet's own row names, when that is one of the
  // commands' targets: the producer pairs two equally near commands by row
  // order (codex 85-tk-L6-T418-1 #1). A pet row naming another unit — the
  // Grounding Totem that took the kick (`[IMMUNE: …'s totem]`) — or none
  // leaves the owner row the producer paired to decide.
  const named = (id: unknown): string | undefined =>
    id && !/^0+$/.test(String(id)) ? String(id) : undefined;
  const commandTargets = new Set(
    ((owner.spellCastEvents ?? []) as any[])
      .filter(
        (e) =>
          ev(e) === SUCCESS &&
          e.srcUnitId === owner.id &&
          tsOf(e) === kickMs &&
          e.spellId === spellId,
      )
      .map((e) => named(e.destUnitId))
      .filter((t): t is string => t !== undefined),
  );
  const executed = [...pressed.petExecIdOf.entries()].some(([row, petId]) => {
    if (
      row.srcUnitId !== owner.id ||
      row.logLine.timestamp !== kickMs ||
      row.spellId !== spellId
    )
      return false;
    if (targetId === undefined) return true;
    const execMs = pressed.petExecMsOf.get(row);
    const petRow = petCasts.find(
      (e) => e.srcUnitId === petId && tsOf(e) === execMs,
    );
    const petTarget = named(petRow?.destUnitId);
    return (
      (petTarget !== undefined && commandTargets.has(petTarget)
        ? petTarget
        : named(row.destUnitId)) === targetId
    );
  });
  return executed ? "ok" : "not its execution";
}

export function run(ctx: IRoundCtx): void {
  const owner = ctx.owner;
  if (!owner) return;
  const enemies = (ctx.players as any[]).filter(
    (p) => p.reaction !== owner.reaction,
  );
  if (enemies.length === 0) return;
  const pets = (ctx.units as any[]).filter((u) => u.ownerId === owner.id);
  const same = sameKick;
  // the producer's one-to-one pairing of a command with the pet's execution
  const pressed = kickPressRows(owner, ctx.units as never);
  for (const k of analyzeKickAudit(owner, enemies, ctx.legacy as never)) {
    const kickMs = ctx.start + Math.round(k.atSeconds * 1000);
    const head = `${fmtTime(k.atSeconds)}  [KICK]   your ${k.kickSpellName}`;
    const line = () => ctx.lines.find((l) => l.trimStart().startsWith(head));
    if (isPetCommandKickId(k.kickSpellId)) {
      const verdict = commandEntryVerdict(
        owner,
        ctx.units as any[],
        kickMs,
        k.kickSpellId,
        pressed,
        k.targetId,
      );
      if (verdict !== undefined) {
        ctx.bump(CN);
        if (verdict !== "ok") {
          const next = pets
            .flatMap((u) =>
              ((u.spellCastEvents ?? []) as any[]).filter(
                (e) => ev(e) === SUCCESS && same(e.spellId, k.kickSpellId),
              ),
            )
            .map(tsOf)
            .filter((ms) => ms > kickMs)
            .sort((a, b) => a - b)[0];
          ctx.violate(
            CN,
            verdict === "not its execution"
              ? "command entry, a pet row in its window but not its execution"
              : "command entry, no row of the pet in its window",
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
