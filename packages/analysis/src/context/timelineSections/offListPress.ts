/**
 * GH #176 (user ruling 2026-11-02): `[PRESS]` — a press of a button with an
 * official cooldown of 45 s or more, or one the user picked under it (GH #183,
 * `PRESS_LINE_WHITELIST_IDS`), that no hand list names, printed when no
 * other line of the timeline already states it (`lineStatesPress`, the
 * predicate `listGapPress` counts a missing line by). The numbers come from
 * the shared cooldown model (`extractOffListPresses`).
 *
 * Runs after every other emitter, so the lines it checks against are all in.
 */
import type { AtomicArenaCombat } from "@gladlog/parser-compat";

import { hasteRatingRead } from "../../data/hasteRating";
import {
  HASTE_SCALED_COOLDOWN_NOTE,
  isHasteScaledCooldown,
} from "../../data/hasteScaledCooldowns";
import { getEnglishSpellName } from "../../data/spellEffectData";
import { COOLDOWN_FROM_AURA_END } from "../../utils/auraEndCooldown";
import {
  earlierObservedCooldownPress,
  observedCooldownReturnText,
} from "../../utils/cooldownLifecycle";
import {
  cdWholeSecond,
  specToString,
  unitCooldownEntry,
} from "../../utils/cooldowns";
import { ENEMY_DEF_UNSEEN_PRESS_TAG } from "../../utils/enemyDefensives";
import {
  type IOffListPress,
  lineStatesPress,
  offKitControlPressHasNoPressLine,
  PRESS_LINE_NEAR_S,
} from "../../utils/offListPress";
import { fmtTime } from "../../utils/renderGrid";
import type { TimelineCtx } from "./ctx";

export const OFF_LIST_PRESS_TAG = "[PRESS]";
/** T625 (ruling R177): the tail of a `[PRESS]` line whose enemy roster area
 * control reached no one (`areaControlPressHitNobody`). The gates read the
 * line without it (scan5 `offListPress` / `t35` / `t111`). */
export const OFF_LIST_PRESS_HIT_NOBODY_TAG = "(hit nobody)";

/** The legend of a `[PRESS]` line that carries `[pressed while unseen]`
 * (pipeline T483), printed when one does. */
export const OFF_LIST_PRESS_UNSEEN_LEGEND = [
  `    \`${ENEMY_DEF_UNSEEN_PRESS_TAG}\` on [PRESS] = pressed while that player was out of the log's sight (the press row is lost); the`,
  "    line stands where the log showed its aura again, the latest the press can have been, and states no return.",
];

export const OFF_LIST_PRESS_LEGEND = [
  "  [PRESS] = a player pressed a button that no other line names — one with a cooldown of 45 s or more, or one of",
  "    a few shorter ones picked for what they do (Fade, Grounding Totem, Shimmer, Thunder Focus Tea, Eye Beam …): a",
  "    movement, utility, defensive, throughput or offensive button (Divine Steed, Shadowmeld, Gladiator's Badge,",
  "    Holy Word: Serenity …). `Ns cd` =",
  "    that player's cooldown with their talents; `back m:ss` = when it was ready again, every reduction and reset",
  "    included; `cooldown shortens with haste` = no haste rating in the log for them: their spec's haste cuts it below Ns,",
  "    by an amount the log does not state; `a charge left` = they still held one; `reset, ready again` = a talent reset",
  "    it at that press; `2 equipped … another in hand` = two of the item worn, a cooldown each, the other one ready;",
  "    `free press` = a talent or an ally's Time Spiral let them press it without spending the cooldown",
  // advice repair 02 / 03 (C10, C12; 8 observations): a bare `lasts Ns` is
  // `pressDuration`'s talented length of the aura the press put up, not a
  // reading of how long it stood (a 30 s tea gone in seconds, a 60 s
  // camouflage off after 6) — only `observed` is measured.
  "    (`back` is then the cooldown it stands on); `lasts Ns` = the listed length, with that player's talents, of the",
  "    effect the press put up — not a measurement: the effect may have ended sooner, or been refreshed and run on, and the line does not say;",
  "    `lasts Ns observed` = the log shows the same application start and end. `nominal Ns` gives its stated duration",
  "    when a reliable observed duration is unavailable.",
  "    `lasts Ns — dispelled / broken / stolen at m:ss` = the log shows that taking it off its one holder before",
  "    then. A fact, not a verdict.",
];

const TIME_PREFIX = /^\s*\d+:\d\d\s+/;
const leadingNumber = (label: string): string | undefined =>
  /^(\d+)\(/.exec(label)?.[1];

function pressDurationText(value: number, observed: boolean): string {
  const rounded = Math.round(value * 10) / 10;
  return observed && value > 0 && rounded === 0 ? "<0.1s" : seconds(rounded);
}

function seconds(s: number): string {
  return Number.isInteger(s) ? `${s}s` : `${s.toFixed(1)}s`;
}

/**
 * A press's cooldown and its return as the `[PRESS]` line prints them —
 * `60s cd` / `2 charges, 30s cd` / `… equipped, 2m cd each`, and `back m:ss`
 * (or the charge / reset / haste wording) — nothing for a cooldown the model
 * cannot price (T244). `sec` is the line's own second. One formatter for the
 * `[PRESS]` line and the `[SILENCE] … no aura logged` line that stands for
 * the same press (pipeline T676, codex research candres-1 C5).
 */
export function pressCooldownParts(
  p: IOffListPress,
  sec: number,
): { cd?: string; back?: string } {
  if (p.cooldownUnpriced) return {};
  const cd = Math.round(p.cooldownSeconds * 10) / 10;
  const cdText = p.equipped
    ? `${p.equipped} equipped, ${seconds(cd)} cd each`
    : p.charges > 1
      ? `${p.charges} charges, ${seconds(cd)} cd`
      : `${seconds(cd)} cd`;
  if (p.readyAgainAtSeconds === null) return { cd: cdText };
  return {
    cd: cdText,
    back:
      cdWholeSecond(p.readyAgainAtSeconds) > sec
        ? // T111 / R47: a haste-scaled cooldown is back sooner than its
          // unhasted base — by an amount the log does not state when it
          // gives the unit no haste rating. With one the line prints the
          // ledger's return again (T638, ruling R195): priced with the
          // rating where the ledger scales the entry (`unitCooldownOf`),
          // the pool's own where it does not (Pierce the Veil stands on
          // Voidblade's 30 s, whose line always printed its back)
          isHasteScaledCooldown(p.spellId, p.unit.spec) &&
          !hasteRatingRead(p.unit)
          ? HASTE_SCALED_COOLDOWN_NOTE
          : // the return's whole second, the ledger's one floor (T139)
            `back ${fmtTime(cdWholeSecond(p.readyAgainAtSeconds))}`
        : p.equipped
          ? "another in hand"
          : p.charges > 1
            ? "a charge left"
            : p.free
              ? "ready again"
              : "reset, ready again",
  };
}

/** Render and add the `[PRESS]` lines; returns whether any was added. */
export function emitOffListPressEntries(
  ctx: Pick<
    TimelineCtx,
    "owner" | "friends" | "pid" | "enemyPid" | "addEntry" | "entries"
  > & {
    presses: readonly IOffListPress[];
    combat?: AtomicArenaCombat;
    /** T634 (R188): ` [channel cut by X at m:ss]` for a press an immunity
     * cut mid-way (`TimelineCtx.channelCutTagFor`) */
    channelCutTagFor?: TimelineCtx["channelCutTagFor"];
    /** filled here: each line added that states a `back` time of a button
     * whose cooldown starts at its buff's end, and the name it prints — by
     * the press's id, which the text no longer shows (the legend's reader) */
    auraEndPressLines?: Map<string, string>;
  },
): boolean {
  const { owner, friends, pid, enemyPid, addEntry, entries, presses } = ctx;
  const friendly = new Set(friends.map((f) => f.id));
  const ownerNumber = leadingNumber(pid(owner.name));
  // the lines already in, by whole second
  const bySecond = new Map<number, string[]>();
  for (const e of entries)
    for (const l of e.lines) {
      if (typeof l !== "string") continue;
      const s = Math.floor(e.timeSeconds);
      const list = bySecond.get(s) ?? [];
      list.push(l.replace(TIME_PREFIX, ""));
      bySecond.set(s, list);
    }
  let added = false;
  for (const p of presses) {
    const label = friendly.has(p.unit.id)
      ? pid(p.unit.name)
      : enemyPid(p.unit.name);
    const number = p.unit.id === owner.id ? ownerNumber : leadingNumber(label);
    const name = getEnglishSpellName(p.spellId, "");
    if (!name) continue;
    // T492 (ruling R127): a racial control is no `[PRESS]` — ours is a
    // `[CC]` cast line, an enemy's has no line of its own, as an enemy class
    // control's press has none
    if (offKitControlPressHasNoPressLine(p)) continue;
    const sec = Math.floor(p.timeSeconds);
    let stated = false;
    for (let s = sec - PRESS_LINE_NEAR_S; s <= sec + PRESS_LINE_NEAR_S; s++)
      if (
        (bySecond.get(s) ?? []).some((text) =>
          // a deliberate [MINOR DISPELS] part does not stand in for a
          // 30 s+ press's line (T143, ruling A2)
          lineStatesPress(text, name, number, ownerNumber, p.cooldownSeconds),
        )
      )
        stated = true;
    if (stated) continue;
    const parts: string[] = [];
    if (p.durationSeconds !== undefined && !p.unseen)
      parts.push(
        `${p.durationBasis === "nominal" ? "nominal" : "lasts"} ${pressDurationText(p.durationSeconds, p.durationBasis === "observed")}${p.durationIsFloor ? "+" : ""}${p.durationBasis === "observed" ? " observed" : ""}${
          // T141 (ruling R57): what the log names as ending a one-holder
          // effect before that length
          p.cutShort
            ? ` — ${p.cutShort.cause} at ${fmtTime(p.cutShort.atSeconds)}`
            : ""
        }`,
      );
    const cdParts = pressCooldownParts(p, sec);
    if (cdParts.cd) parts.push(cdParts.cd);
    if (p.free) parts.push("free press");
    const earlyPress =
      ctx.combat &&
      !p.unseen &&
      !p.free &&
      !p.cooldownUnpriced &&
      p.readyAgainAtSeconds !== null &&
      !(
        isHasteScaledCooldown(p.spellId, p.unit.spec) &&
        !hasteRatingRead(p.unit)
      )
        ? earlierObservedCooldownPress(
            ctx.combat,
            p.unit,
            unitCooldownEntry(p.unit, ctx.combat, p.spellId),
            sec,
            cdWholeSecond(p.readyAgainAtSeconds),
            true,
          )
        : undefined;
    if (earlyPress !== undefined)
      parts.push(observedCooldownReturnText(earlyPress));
    else if (cdParts.back) parts.push(cdParts.back);
    const what = `${parts.length ? `${name} (${parts.join(", ")})` : name}${
      // T483: a press the log did not see, stood where its aura showed again
      p.unseen
        ? ` ${ENEMY_DEF_UNSEEN_PRESS_TAG}`
        : (ctx.channelCutTagFor?.(p.unit, p.spellId, p.timeSeconds) ?? "")
    }${
      // T625 (ruling R177): an enemy area control that reached no one
      p.hitNobody ? ` ${OFF_LIST_PRESS_HIT_NOBODY_TAG}` : ""
    }`;
    const line =
      p.unit.id === owner.id
        ? `${fmtTime(p.timeSeconds)}  [YOU] ${OFF_LIST_PRESS_TAG}   ${what}`
        : `${fmtTime(p.timeSeconds)}  ${OFF_LIST_PRESS_TAG}   ${label} (${specToString(p.unit.spec)}): ${what}`;
    if (!addEntry(p.timeSeconds, line)) continue;
    added = true;
    if (
      COOLDOWN_FROM_AURA_END.has(p.spellId) &&
      earlyPress === undefined &&
      cdParts.back?.startsWith("back ")
    )
      ctx.auraEndPressLines?.set(line, name);
  }
  return added;
}
