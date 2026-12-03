/* eslint-disable @typescript-eslint/no-explicit-any -- legacy parse objects (units) */
/**
 * scan5/t356.ts — pipeline T356 (user ruling 2026-11-29, relayed): Capacitor
 * Totem's threat reach goes by its press — with the 192058 press in hand the
 * shaman can put the totem anywhere in its 40 yd range, so the stun 118905
 * threatens within `[HEALER EXPOSURE]`'s 40 yd bound; otherwise the stun's
 * own 8 yd around the totem (21 with the close-in). Totemic Projection
 * (moving a totem already down) is out for now, and a totem down with no
 * Projection stays dropped (the producer's cooldown gate).
 *
 *  - `capacitorReachReady` — the gate: every `IN LoS:` threat of a
 *    `[HEALER EXPOSURE]` line naming a placed control (`placingPressesOf`:
 *    Capacitor Totem), the listed shaman's distance to the owner side's
 *    healer at the window's instant (as scan5/t311). A printed reference
 *    names the shamans of it whose totem stunned a player of this side this
 *    round (the producer's observed control history); one that reaches is
 *    enough.
 *    · kind `past the 40 yd bound` — farther than CC_MAX_CAST_RANGE_YARDS.
 *    · kind `press not in hand` — farther than the stun's own radius
 *      (`ccThreatRadiusYards` with no press in hand) while the producer's
 *      readiness predicate (`placingPressReadyAt`, the cooldown ledger)
 *      says no press of it was in hand at the instant.
 *    · kind `ambiguous` — no window or more than one for that second, or a
 *      position is missing.
 *
 * Inventory (counts, none a defect; the count before any code was job
 * T356-1):
 *
 *  - `capacitorWindow`: every burst window the producer builds for the owner
 *    side's healer (`reconstructEnemyCDTimeline`, as scan5/t305) × every
 *    enemy shaman whose Capacitor Totem stunned a player of that side this
 *    round, with both positions known and the shaman within the producer's
 *    40 yd outer bound. Kind: `<band> | <case> | <listed>`.
 *    · band: `within own radius` (the stun's own, `ccThreatRadiusYards` with
 *      no press in hand: 21 yd, 22.2 with Totemic Focus) / `own radius-40 yd`.
 *    · case: `press ready` (`placingPressReadyAt`); else, with a press in
 *      the 3 s before the window (the totem stands 3 s by DB2 — the stun
 *      lands 2.0 s after the press in the logs read): `totem down,
 *      Projection ready` / `… on cooldown` / `totem down, no Projection`;
 *      `totem destroyed before the window` when that totem is logged dead
 *      between the press and the window (GH #256 S5b6);
 *      else `press on cooldown`.
 *    · listed: whether the captured line of that second names Capacitor
 *      Totem among that shaman's `IN LoS:` threats (by the printed
 *      reference: a player id names that shaman only), or `no line` (no
 *      exposure line at all; a line with only pillar-blocked threats is a
 *      line).
 *  - `capacitorLanding` (each round once): every 118905 application on a
 *    player by a shaman's totem, by the shaman's distance to the victim at
 *    the landing — `shaman within the stun's own radius` / `shaman beyond
 *    its own radius, within 40 yd` / `shaman past 40 yd` / `no position` —
 *    and `, projected` when the shaman pressed
 *    Totemic Projection between the totem's press and the landing.
 */
import {
  isHealerSpec,
  specToString,
  unitCooldownAvailableAt,
} from "@gladlog/analysis/src/utils/cooldowns";
import { reconstructEnemyCDTimeline } from "@gladlog/analysis/src/utils/enemyCDs";
import { placingPressReadyAt } from "@gladlog/analysis/src/utils/healerExposureAnalysis";
import {
  distanceBetween,
  getUnitPositionAtTime,
} from "@gladlog/analysis/src/utils/losAnalysis";
import {
  CC_MAX_CAST_RANGE_YARDS,
  INTERP_MAX_GAP_MS,
} from "@gladlog/analysis/src/utils/positionSampling";
import {
  ccThreatRadiusYards,
  placingPressesOf,
} from "@gladlog/analysis/src/utils/spellRange";
import { talentOwnershipOf } from "@gladlog/analysis/src/utils/talentOwnership";

import { type IRoundCtx, secOf } from "./ctx";

export const CHECKS = [
  "capacitorReachReady",
  "capacitorWindow",
  "capacitorLanding",
] as const;

/** the two inventories (header: "counts, none a defect") stay out of the
 * total; `capacitorReachReady` is the gate and counts (GH #245) */
export const MEASURED_ONLY: ReadonlySet<string> = new Set([
  "capacitorWindow",
  "capacitorLanding",
]);

const STUN = "118905";
const PRESS = "192058";
const PROJECTION = "108287";
/** the totem stands this long before it stuns (DB2 duration of 192058) */
const TOTEM_STANDS_S = 3;
const NAME = "Capacitor Totem";
const LINE =
  /^\s*(\d+:\d\d)\s+\[HEALER EXPOSURE\]\s.*?\| IN LoS: (.*?)(?: \| Pillar-blocked: .*?)?(?: \| → .*)?$/;
/** any exposure line, also one whose threats are all pillar-blocked */
const ANY_LINE = /^\s*(\d+:\d\d)\s+\[HEALER EXPOSURE\]/;

/** does a printed enemy reference (`Elemental Shaman`, or with its player
 * id `Elemental Shaman (4(EShaman))`) name that unit */
function refNames(ctx: IRoundCtx, ref: string, unit: any): boolean {
  const pid = /\((\d+)\(/.exec(ref);
  if (pid) return ctx.unitOfPid(pid[1])?.id === unit.id;
  return ref.replace(/\s*\(.*$/, "").trim() === specToString(unit.spec);
}

const successes = (u: any, id: string): number[] =>
  (u.spellCastEvents ?? [])
    .filter(
      (e: any) => e.logLine?.event === "SPELL_CAST_SUCCESS" && e.spellId === id,
    )
    .map((e: any) => e.logLine.timestamp as number);

/** the shaman whose totem (or who) is the source of a stun row */
function shamanOf(ctx: IRoundCtx, srcId: string | undefined): any {
  if (!srcId) return undefined;
  const src = (ctx.units as any[]).find((u) => u.id === srcId);
  // a player's own row carries ownerId "" (codex 85-tk-L8-T356-1 #6)
  const ownerId = src?.ownerId || srcId;
  return (ctx.players as any[]).find((p) => p.id === ownerId);
}

function landings(ctx: IRoundCtx): void {
  for (const victim of ctx.players as any[]) {
    for (const a of victim.auraEvents ?? []) {
      if (a.spellId !== STUN || a.logLine?.event !== "SPELL_AURA_APPLIED")
        continue;
      const ms = a.logLine.timestamp as number;
      const shaman = shamanOf(ctx, a.srcUnitId);
      ctx.bump("capacitorLanding");
      let kind = "no position";
      let detail = "no shaman resolved";
      if (shaman) {
        const sp = getUnitPositionAtTime(shaman, ms, INTERP_MAX_GAP_MS);
        const vp = getUnitPositionAtTime(victim, ms, INTERP_MAX_GAP_MS);
        const press = successes(shaman, PRESS)
          .filter((t) => t <= ms)
          .pop();
        const projected =
          press !== undefined &&
          successes(shaman, PROJECTION).some((t) => t >= press && t <= ms);
        if (sp && vp) {
          const d = distanceBetween(sp, vp);
          kind =
            d <= ccThreatRadiusYards(shaman, STUN)
              ? "shaman within the stun's own radius"
              : d <= CC_MAX_CAST_RANGE_YARDS
                ? "shaman beyond its own radius, within 40 yd"
                : "shaman past 40 yd";
          detail = `${d.toFixed(2)} yd`;
        }
        if (projected) kind += ", projected";
        detail += `; press ${press === undefined ? "none" : `${((ms - press) / 1000).toFixed(2)} s before`}`;
      }
      ctx.violate(
        "capacitorLanding",
        kind,
        ms,
        `${ctx.roundKey}:${victim.id}:${ms}`,
        `Capacitor Totem stunned ${victim.name} (${specToString(victim.spec)}) at ${((ms - ctx.start) / 1000).toFixed(2)} s, shaman ${shaman?.name ?? "?"} ${detail}`,
      );
    }
  }
}

/** the gate: every listed placed control within its reach by readiness */
function reachReady(
  ctx: IRoundCtx,
  healer: any,
  enemies: any[],
  /** the shamans whose totem stunned a player of this side this round: the
   * producer's observed control history — a same-spec shaman who never
   * landed it cannot carry the listing (codex 85-tk-L8-T356-1 #2) */
  shamans: ReadonlySet<any>,
): void {
  let instants: Map<number, number[]> | undefined;
  const instantsOf = (sec: number): number[] => {
    if (!instants) {
      instants = new Map();
      try {
        const friends = (ctx.players as any[]).filter(
          (u) => u.reaction === ctx.owner!.reaction,
        );
        for (const w of reconstructEnemyCDTimeline(
          enemies,
          ctx.legacy as any,
          ctx.owner!,
          friends,
        ).alignedBurstWindows) {
          const k = Math.floor(w.fromSeconds);
          instants.set(k, [...(instants.get(k) ?? []), w.fromSeconds]);
        }
      } catch {
        /* no windows resolved: every listing is `ambiguous` */
      }
    }
    return [...new Set(instants.get(sec) ?? [])];
  };
  const enemiesOf = (ref: string): any[] =>
    enemies.filter((u: any) => shamans.has(u) && refNames(ctx, ref, u));
  const presses = placingPressesOf(STUN);
  ctx.lines.forEach((line) => {
    const m = LINE.exec(line);
    if (!m) return;
    const sec = secOf(m[1]!);
    for (const group of m[2]!.split("; ")) {
      if (!group.includes(`${NAME} `)) continue;
      const listed = enemiesOf(group.slice(0, group.indexOf(": ")));
      ctx.bump("capacitorReachReady");
      const fact = `${ctx.roundKey}:${healer.id}:${sec}:${group.slice(0, group.indexOf(": "))}`;
      const inst = instantsOf(sec);
      if (inst.length !== 1) {
        ctx.violate(
          "capacitorReachReady",
          "ambiguous",
          ctx.start + sec * 1000,
          fact,
          `${inst.length} producer windows at ${m[1]}`,
          line.trim().slice(0, 240),
        );
        continue;
      }
      const at = inst[0]!;
      const atMs = ctx.start + Math.round(at * 1000);
      const hp = getUnitPositionAtTime(healer, atMs, INTERP_MAX_GAP_MS);
      const read = listed.flatMap((shaman: any) => {
        const sp = getUnitPositionAtTime(shaman, atMs, INTERP_MAX_GAP_MS);
        if (!hp || !sp) return [];
        const ready = presses.some((p) =>
          placingPressReadyAt(shaman, ctx.legacy as any, p, at),
        );
        return [
          {
            shaman,
            ready,
            own: ccThreatRadiusYards(shaman, STUN),
            distance: distanceBetween(hp, sp),
          },
        ];
      });
      if (read.length === 0) {
        ctx.violate(
          "capacitorReachReady",
          "ambiguous",
          atMs,
          fact,
          listed.length === 0
            ? "no shaman of that reference landed Capacitor Totem on this side"
            : `no position for ${!hp ? "the healer" : "the shaman"}`,
          line.trim().slice(0, 240),
        );
        continue;
      }
      // one listed shaman that reaches is enough (a bare spec names all)
      const ok = read.some(
        (r) =>
          r.distance <= CC_MAX_CAST_RANGE_YARDS &&
          (r.distance <= r.own || r.ready),
      );
      if (ok) continue;
      const r = read.reduce((a, b) => (b.distance < a.distance ? b : a));
      ctx.violate(
        "capacitorReachReady",
        r.distance > CC_MAX_CAST_RANGE_YARDS
          ? "past the 40 yd bound"
          : "press not in hand",
        atMs,
        fact,
        `${NAME} listed against ${healer.name} with ${r.shaman.name} ${r.distance.toFixed(2)} yd away (own radius ${r.own.toFixed(1)} yd, press ${r.ready ? "in hand" : "not in hand"}), window ${at.toFixed(2)} s`,
        line.trim().slice(0, 240),
      );
    }
  });
}

/** A Capacitor Totem of `shamanId` logged dead after the last of `pressed`
 * and at or before `ms` — no totem is standing to move (GH #256 S5b6). */
export function totemDestroyedBetween(
  units: readonly any[],
  shamanId: string,
  pressed: readonly number[],
  ms: number,
): boolean {
  if (pressed.length === 0) return false;
  const last = Math.max(...pressed);
  return units.some(
    (u) =>
      u.ownerId === shamanId &&
      u.name === NAME &&
      ((u.deathRecords ?? []) as any[]).some(
        (d) => d.timestamp > last && d.timestamp <= ms,
      ),
  );
}

export function run(ctx: IRoundCtx): void {
  if (ctx.firstOwnerOfRound) landings(ctx);
  if (!ctx.owner) return;
  const friends = (ctx.players as any[]).filter(
    (u) => u.reaction === ctx.owner!.reaction,
  );
  const healers = friends.filter((u) => isHealerSpec(u.spec));
  if (healers.length !== 1) return;
  const healer = healers[0];
  const enemies = (ctx.players as any[]).filter(
    (u) => u.reaction !== ctx.owner!.reaction,
  );
  const friendIds = new Set(friends.map((u) => u.id));
  // enemy shamans whose totem stunned a player of this side this round
  const shamans = new Set<any>();
  for (const f of friends)
    for (const a of f.auraEvents ?? [])
      if (a.spellId === STUN && a.logLine?.event === "SPELL_AURA_APPLIED") {
        const s = shamanOf(ctx, a.srcUnitId);
        if (s && !friendIds.has(s.id)) shamans.add(s);
      }
  reachReady(ctx, healer, enemies, shamans);
  if (shamans.size === 0) return;
  // the captured lines of this owner, by second: the enemy groups that name
  // the totem (none for a line whose threats are all pillar-blocked — codex
  // 85-tk-L8-T356-1 #3)
  const listedAt = new Map<number, string[]>();
  ctx.lines.forEach((line) => {
    const any = ANY_LINE.exec(line);
    if (!any) return;
    const m = LINE.exec(line);
    listedAt.set(
      secOf(any[1]!),
      m ? m[2]!.split("; ").filter((g) => g.includes(`${NAME} `)) : [],
    );
  });
  let windows: number[] = [];
  try {
    windows = reconstructEnemyCDTimeline(
      enemies,
      ctx.legacy as any,
      ctx.owner,
      friends,
    ).alignedBurstWindows.map((w: any) => w.fromSeconds as number);
  } catch {
    return;
  }
  for (const from of [...new Set(windows)]) {
    const ms = ctx.start + Math.round(from * 1000);
    const hp = getUnitPositionAtTime(healer, ms, INTERP_MAX_GAP_MS);
    if (!hp) continue;
    for (const shaman of shamans) {
      const sp = getUnitPositionAtTime(shaman, ms, INTERP_MAX_GAP_MS);
      if (!sp) continue;
      const d = distanceBetween(hp, sp);
      if (d > CC_MAX_CAST_RANGE_YARDS) continue;
      ctx.bump("capacitorWindow");
      const band =
        d <= ccThreatRadiusYards(shaman, STUN)
          ? "within own radius"
          : "own radius-40 yd";
      const pressReady = placingPressReadyAt(
        shaman,
        ctx.legacy as any,
        PRESS,
        from,
      );
      const pressed = successes(shaman, PRESS).filter(
        (t) => t < ms && ms - t <= TOTEM_STANDS_S * 1000,
      );
      // a totem of this shaman logged dead between that press and the
      // window is not there to move (GH #256 S5b6: 11890839 1:35, a
      // Capacitor killed 1.644 s after its summon)
      const destroyed = totemDestroyedBetween(
        ctx.units as any[],
        shaman.id,
        pressed,
        ms,
      );
      const down = pressed.length > 0 && !destroyed;
      let state: string;
      if (pressReady) state = "press ready";
      else if (destroyed) state = "totem destroyed before the window";
      else if (down) {
        const owned = talentOwnershipOf(shaman, PROJECTION);
        const ready = unitCooldownAvailableAt(
          shaman,
          ctx.legacy as any,
          PROJECTION,
          from,
          { before: true },
        );
        state =
          owned !== "yes"
            ? `totem down, no Projection (${owned})`
            : ready
              ? "totem down, Projection ready"
              : "totem down, Projection on cooldown";
      } else state = "press on cooldown";
      const sec = Math.floor(from);
      const groups = listedAt.get(sec);
      // by the printed reference: a player id names one shaman only (codex
      // 85-tk-L8-T356-1 #4)
      const listed =
        groups === undefined
          ? "no line"
          : groups.some((g) =>
                refNames(ctx, g.slice(0, g.indexOf(": ")), shaman),
              )
            ? "listed"
            : "not listed";
      ctx.violate(
        "capacitorWindow",
        `${band} | ${state} | ${listed}`,
        ms,
        `${ctx.roundKey}:${healer.id}:${shaman.id}:${sec}`,
        `${shaman.name} ${d.toFixed(2)} yd from ${healer.name} at the ${from.toFixed(2)} s window`,
      );
    }
  }
}
