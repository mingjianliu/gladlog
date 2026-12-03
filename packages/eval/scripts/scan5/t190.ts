/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units, absorbsIn) */
/**
 * scan5/t190.ts — pipeline T190 (fact14 D22; Curated-List forward check): a
 * cheat-death talent that fired has a line. The observable ground truth is
 * the log's own SPELL_ABSORBED row under the talent's id — DB2 gives the
 * talent aura 316 on every school (a hit that would kill is absorbed
 * instead), and the row names it: `…,404195,"Defy Fate",0x1,71177,…`.
 *
 *  - `cheatDeathProcNoLine`: every absorb row of a player under a DB2
 *    passive aura-316 talent (`talentEffectInventoryGenerated.json`: aura
 *    316, activation `passive` — Cheat Death 31230, Cauterize 86949,
 *    Purgatory 114556, Last Resort 209258, Defy Fate 404195, Kill or Be
 *    Killed 1265361; not Spirit of Redemption 20711, whose absorb is the
 *    death into the on-death form), inside the round, one per unit and
 *    talent per `PROC_ROWS_SPAN_MS` from the proc's first row. Checked against the rendered timeline:
 *    a `<talent's name> (cheat-death proc)` line of that unit — `[YOU] [PROC]` for
 *    the owner, `[TEAM] [PROC] <pid>` for a teammate, `[ENEMY DEF] <pid>` for
 *    an enemy — in the absorb's second or the one beside it. A violation
 *    when there is none (adc4288a 1:08: the owner's Defy Fate ate a
 *    Starsurge and printed nothing). Kind = the talent's name | side. The
 *    hand tables (`CRISIS_PROC_ANSWERS`, `ENEMY_PROC_SAVES`) are not read:
 *    an id they lack is what the check is for.
 *  - `friendlyHealProcLine` (pipeline T482, GH #258 A6): the owner's and
 *    the teammates' low-health heal procs, both ways. Raw rows: the unit's
 *    own heal row (a `heal` marker) or its self → self SPELL_AURA_APPLIED
 *    (an `aura` marker) under a `CRISIS_PROC_ANSWERS` id that carries
 *    `friendlyLine`, inside the round, one per unit and talent per second.
 *    `noLine`: such a proc with no `<name> (heal proc)` line of that unit
 *    in its second or the one beside it. `noProc`: a `[YOU]` / `[TEAM]
 *    [PROC] … (heal proc)` line with no such row of the unit it names in
 *    those seconds. Counted: procs + lines.
 */
import { CRISIS_PROC_ANSWERS } from "@gladlog/analysis/src/data/crisisProcAnswers";
import INVENTORY from "@gladlog/analysis/src/data/talentEffectInventoryGenerated.json";

import { fmtS, type IRoundCtx, nameOf } from "./ctx";

export const CHECKS = ["cheatDeathProcNoLine", "friendlyHealProcLine"] as const;

/** Spirit of Redemption: the absorb is the priest dying into the on-death
 * form, which the product reads as the kill (`combatStates.ts`, `:ghost`) —
 * no survival to print (codex 85-tk-L1-T190-1 #7) */
const ON_DEATH_FORM_TALENT_IDS: ReadonlySet<string> = new Set(["20711"]);

/** DB2: the passive talents whose effect is aura 316 (cheat death) */
export const CHEAT_DEATH_TALENT_IDS: ReadonlySet<string> = new Set(
  (
    INVENTORY as unknown as {
      rows: Array<{ spellId: string; aura: number; activation?: string }>;
    }
  ).rows
    .filter(
      (r) =>
        r.aura === 316 &&
        r.activation === "passive" &&
        !ON_DEATH_FORM_TALENT_IDS.has(r.spellId),
    )
    .map((r) => r.spellId),
);

/** one proc's absorb rows lie within this span of its first: a hit split
 * over rows, and every later hit the talent eats in its survival window
 * (Kill or Be Killed's 8 s, 1265600; Purgatory's 3 s, 116888) — codex
 * 85-tk-L4-T320-1 #3 (13dfa29f r1: one proc at 1:39.876, absorbs to
 * 1:47.083, read as three). Two procs of one talent cannot stand this close:
 * each one's lockout is minutes (Perdition 240 s, 1265598 300 s). */
const PROC_ROWS_SPAN_MS = 10_000;

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function run(ctx: IRoundCtx): void {
  const C = "cheatDeathProcNoLine";
  if (!ctx.owner) return;
  runFriendlyHealProc(ctx);
  for (const u of ctx.players as any[]) {
    const rows = ((u.absorbsIn ?? []) as any[])
      .filter((a) => CHEAT_DEATH_TALENT_IDS.has(String(a.spellId ?? "")))
      .map((a) => ({
        id: String(a.spellId),
        ms: (a.logLine?.timestamp ?? a.timestamp) as number,
      }))
      .filter((a) => a.ms >= ctx.start && a.ms <= ctx.roundEndAt)
      .sort((a, b) => a.ms - b.ms);
    const first = new Map<string, number>();
    for (const r of rows) {
      const prev = first.get(r.id);
      if (prev !== undefined && r.ms - prev <= PROC_ROWS_SPAN_MS) continue;
      first.set(r.id, r.ms);
      const pid = ctx.pidOf(u.name);
      if (pid === undefined) continue;
      const side =
        u.id === ctx.owner.id
          ? "owner"
          : u.reaction === ctx.owner.reaction
            ? "teammate"
            : "enemy";
      const head =
        side === "owner"
          ? String.raw`\[YOU\] \[PROC\]`
          : side === "teammate"
            ? String.raw`\[TEAM\] \[PROC\]\s+${esc(pid)}\(`
            : String.raw`\[ENEMY DEF\]\s+${esc(pid)}\(`;
      const sec = (r.ms - ctx.start) / 1000;
      const re = new RegExp(
        String.raw`^\s*(?:${[sec - 1, sec, sec + 1]
          .filter((s) => s >= 0)
          .map((s) => esc(fmtS(s)))
          .join(
            "|",
          )})\s+${head}.*${esc(nameOf(r.id, r.id))} \(cheat-death proc\)`,
      );
      ctx.bump(C);
      if (!ctx.lines.some((l) => re.test(l)))
        ctx.violate(
          C,
          `${nameOf(r.id, r.id)} | ${side}`,
          r.ms,
          `${ctx.roundKey}|${u.id}|${r.id}|${r.ms}`,
          `${u.name} ${nameOf(r.id, r.id)} absorbed a killing blow at +${sec.toFixed(3)} s: no (cheat-death proc) line`,
        );
    }
  }
}

const HEAL_PROC_LINE =
  /^\s*(\d+):(\d\d)\s+\[(YOU|TEAM)\] \[PROC\]\s+(?:(\d+)\([^)]*\) \([^)]*\): )?(.+?) \(heal proc\)/;

/** T482 `friendlyHealProcLine` — see the header. */
export function runFriendlyHealProc(ctx: IRoundCtx): void {
  const C = "friendlyHealProcLine";
  const owner = ctx.owner;
  if (!owner) return;
  const friends = (ctx.players as any[]).filter(
    (u) => u.reaction === owner.reaction,
  );
  const procs: Array<{ unitId: string; name: string; ms: number }> = [];
  for (const u of friends) {
    const rows: Array<{ name: string; ms: number }> = [];
    for (const a of (u.auraEvents ?? []) as any[]) {
      const def = CRISIS_PROC_ANSWERS.get(String(a.spellId ?? ""));
      if (
        def?.friendlyLine &&
        def.via === "aura" &&
        a.logLine?.event === "SPELL_AURA_APPLIED" &&
        a.srcUnitId === u.id &&
        a.destUnitId === u.id
      )
        rows.push({ name: def.name, ms: a.logLine.timestamp });
    }
    for (const h of (u.healIn ?? []) as any[]) {
      const def = CRISIS_PROC_ANSWERS.get(String(h.spellId ?? ""));
      if (def?.friendlyLine && def.via === "heal" && h.srcUnitId === u.id)
        rows.push({ name: def.name, ms: h.logLine.timestamp });
    }
    rows.sort((a, b) => a.ms - b.ms);
    const last = new Map<string, number>();
    for (const r of rows) {
      const prev = last.get(r.name);
      last.set(r.name, r.ms);
      if (prev !== undefined && r.ms - prev <= 1000) continue;
      if (r.ms < ctx.start || r.ms > ctx.roundEndAt) continue;
      procs.push({ unitId: u.id, ...r });
    }
  }
  const lines = ctx.lines.flatMap((l) => {
    const m = HEAL_PROC_LINE.exec(l);
    if (!m) return [];
    const unit = m[3] === "YOU" ? owner : ctx.unitOfPid(m[4] ?? "");
    return [
      {
        l,
        sec: Number(m[1]) * 60 + Number(m[2]),
        unitId: unit?.id,
        name: m[5]!,
      },
    ];
  });
  const near = (ms: number, sec: number) =>
    Math.abs(Math.floor((ms - ctx.start) / 1000) - sec) <= 1;
  for (const p of procs) {
    ctx.bump(C);
    if (
      !lines.some(
        (x) => x.unitId === p.unitId && x.name === p.name && near(p.ms, x.sec),
      )
    )
      ctx.violate(
        C,
        `noLine | ${p.name}`,
        p.ms,
        `${ctx.roundKey}|${p.unitId}|${p.name}|${p.ms}`,
        `${p.name} fired on a friendly player at +${((p.ms - ctx.start) / 1000).toFixed(3)} s: no (heal proc) line`,
      );
  }
  for (const x of lines) {
    ctx.bump(C);
    if (
      !procs.some(
        (p) => p.unitId === x.unitId && p.name === x.name && near(p.ms, x.sec),
      )
    )
      ctx.violate(
        C,
        `noProc | ${x.name}`,
        ctx.start + x.sec * 1000,
        `${ctx.roundKey}|${x.unitId}|${x.name}|${x.sec}`,
        `a (heal proc) line with no proc row of that unit beside it`,
        x.l,
      );
  }
}
