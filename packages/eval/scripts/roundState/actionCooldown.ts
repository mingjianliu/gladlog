import { NO_COOLDOWN_ROW_BUTTON_IDS } from "@gladlog/analysis/src/data/noCooldownRowButtons";
import { SHARED_CD_RACIAL_SPELL_IDS } from "@gladlog/analysis/src/data/racialAbilities";
import { effectiveCooldownSeconds } from "@gladlog/analysis/src/data/spellEffectData";
import { isButtonPress } from "@gladlog/analysis/src/utils/castCommitSpans";
import {
  canonicalSpellId,
  isHealerSpec,
  unitCooldownOf,
} from "@gladlog/analysis/src/utils/cooldowns";
import { logInstantOf } from "@gladlog/analysis/src/utils/logEra";
import { MEDALLION_SPELL_ID } from "@gladlog/analysis/src/utils/pvpTrinketUses";
import { parseRawTimestamp } from "@gladlog/analysis/src/utils/rawStreams";
import { makeReplayCooldown } from "@gladlog/analysis/src/utils/replayCooldown";
import { replayCooldownGap } from "@gladlog/analysis/src/utils/replayCooldownGap";
import { HEALER_REACH_SPELLS } from "@gladlog/analysis/src/utils/spellRange";
import { talentOwnershipFromTables } from "@gladlog/analysis/src/utils/talentOwnership";
import {
  isLoadoutFullyResolved,
  talentsOf,
} from "@gladlog/analysis/src/utils/talents";
import {
  DPS_TRINKET_CD_S,
  HEALER_TRINKET_CD_S,
} from "@gladlog/analysis/src/utils/trinketCooldown";
import { detectTrinketType } from "@gladlog/analysis/src/utils/trinketType";
import type {
  AtomicArenaCombat,
  ICombatUnit,
  ISpellEvent,
} from "@gladlog/parser-compat";

import type { AlternativeConstraint } from "./alternatives";

type Read = ReturnType<ReturnType<typeof makeReplayCooldown>>[number];

/** Do not use future gap endpoints at query time. A gap as long as the
 * six-second feature window also invalidates a clean opening clock. */
export function historyClock(start: number, lines: readonly string[]) {
  const times: number[] = [];
  const resets: number[] = [];
  let prior = start,
    since = start;
  for (const line of lines) {
    const cut = line.indexOf("  ");
    if (cut < 0) continue;
    const t = parseRawTimestamp(line.slice(0, cut));
    if (t == null || t < start) continue;
    if (t < prior) {
      since = prior;
      continue;
    }
    if (t - prior >= 6000) since = t;
    times.push(t);
    resets.push(since);
    prior = t;
  }
  return (ms: number) => {
    let a = 0,
      b = times.length;
    while (a < b) {
      const m = (a + b) >>> 1;
      if (times[m] <= ms) a = m + 1;
      else b = m;
    }
    return !a || ms - times[a - 1] >= 6000 ? null : resets[a - 1];
  };
}

type Reading = {
  state: AlternativeConstraint["state"];
  code: string;
  reason: string;
};
export function openingEvidence(
  owned: "yes" | "no" | "unknown",
  timerMs: number | undefined,
  cleanMs: number | null,
): Reading {
  if (owned === "no")
    return {
      state: "restricted",
      code: "not-selected",
      reason: "Round loadout excludes this button",
    };
  if (owned !== "yes")
    return {
      state: "unknown",
      code: "ownership",
      reason: "Round loadout is inconclusive",
    };
  if (timerMs === undefined || !Number.isFinite(timerMs) || timerMs <= 0)
    return {
      state: "unknown",
      code: "no-timer",
      reason:
        "No verified timer; missing metadata does not prove zero cooldown",
    };
  if (cleanMs === null || cleanMs < timerMs)
    return {
      state: "unknown",
      code: "opening",
      reason: "No observed spend and less than one complete timer of history",
    };
  return {
    state: "supported",
    code: "elapsed",
    reason:
      "One recharge elapsed with no recorded spend. Conditional on complete logging and no other lockout",
  };
}

/** Extra timers are a conditional upper bound on return. An earlier
 * unmodeled reset or charge can invalidate a predicted denial. */
export function additionalTimerEvidence(
  ready: boolean,
  basis: string,
): Reading {
  return ready
    ? { state: "supported", code: "expanded-replay", reason: basis }
    : {
        state: "unknown",
        code: "early-return-unverified",
        reason:
          "Additional timer has not elapsed; an earlier charge or reset remains possible",
      };
}

export function buildActionCooldown(
  combat: AtomicArenaCombat,
  u: ICombatUnit,
  cleanSince: ReturnType<typeof historyClock>,
) {
  const core = new Set(HEALER_REACH_SPELLS[String(u.spec)] ?? []);
  const epoch = logInstantOf(combat, combat.startTime);
  const expanded = makeReplayCooldown(
    combat,
    u,
    (id) =>
      (core.has(id) ||
        isButtonPress(id) ||
        NO_COOLDOWN_ROW_BUTTON_IDS.has(id)) &&
      (effectiveCooldownSeconds(id) ?? 0) > 0 &&
      !SHARED_CD_RACIAL_SPELL_IDS.has(id),
  );
  const cache = new Map<number, Map<string, Read>>();
  const metadata = new Map<string, ReturnType<typeof describe>>();
  const loadout = talentsOf(u);
  const resolved =
    !!loadout?.some((t) => t?.count) &&
    isLoadoutFullyResolved(Number(u.spec), loadout);
  const equip = detectTrinketType({ ...u, spellCastEvents: [] });
  function describe(id: string) {
    return {
      price: unitCooldownOf(u, id),
      owned: talentOwnershipFromTables(u, id),
      base: effectiveCooldownSeconds(id),
    };
  }
  return (
    id: string,
    ms: number,
    read: Read | undefined,
    past: ISpellEvent | undefined,
  ): AlternativeConstraint => {
    const refs = [u.id + "@" + ms + "/" + id];
    function result(
      state: Reading["state"],
      code: string,
      reason: string,
    ): AlternativeConstraint {
      return { key: "cooldown", state, reason, refs, required: true, code };
    }
    const trinket = id === MEDALLION_SPELL_ID;
    let r = read;
    if (!r && !trinket && past && !SHARED_CD_RACIAL_SPELL_IDS.has(id)) {
      let byId = cache.get(ms);
      if (!byId) {
        byId = new Map(expanded(ms, "live").map((x) => [x.id, x]));
        cache.set(ms, byId);
      }
      const canon = canonicalSpellId(id, epoch);
      r = byId.get(canon);
      if (canon !== id) refs.push("shared:" + canon);
    }
    if (r?.pressMs != null) refs.push(u.id + "@" + r.pressMs + "/" + id);
    if (r?.readyMs != null) refs.push(u.id + "@" + r.readyMs + "/" + id);
    if (r?.state === "ready-modeled" || r?.state === "on-cooldown-modeled") {
      const state = r.state === "ready-modeled" ? "supported" : "restricted";
      if (!read) {
        if (!resolved)
          return result(
            "unknown",
            "loadout",
            "Additional timer has unresolved modifiers",
          );
        if (
          r.pressMs === null ||
          r.pressMs >= ms ||
          r.pressMs !== past?.timestamp
        )
          return result(
            "unknown",
            "press-identity",
            "Spend does not match the prior button",
          );
        const since = cleanSince(ms);
        if (since === null || since > r.pressMs)
          return result(
            "unknown",
            "missing-events",
            "Incomplete recharge history",
          );
        if (past.logLine.lineIndex != null)
          refs.push("L" + past.logLine.lineIndex);
        const extra = additionalTimerEvidence(state === "supported", r.basis);
        return result(extra.state, extra.code, extra.reason);
      }
      return result(state, "replay", r.basis);
    }
    if (r?.state === "unavailable" && !past)
      return result("restricted", "equipment", r.basis);
    if (r?.pressMs != null)
      return result(
        "unknown",
        replayCooldownGap(r, undefined) ?? "unresolved",
        r.basis,
      );
    const since = cleanSince(ms);
    const cleanMs = since === null ? null : ms - since;
    if (trinket) {
      if (
        equip !== "Gladiator" ||
        past ||
        !r ||
        r.basis !== "equipped; use state unobserved"
      )
        return result(
          "unknown",
          "trinket",
          r?.basis ?? "No reliable equipment reading",
        );
      const timer =
        (isHealerSpec(u.spec) ? HEALER_TRINKET_CD_S : DPS_TRINKET_CD_S) * 1000;
      if (
        u.auraEvents.some(
          (a) =>
            a.spellId === id && a.timestamp <= ms && a.timestamp > ms - timer,
        )
      )
        return result(
          "unknown",
          "possible-hidden-use",
          "A trinket aura could indicate an unlogged press",
        );
      const e = openingEvidence("yes", timer, cleanMs);
      refs.push(
        "equipment:" + u.id,
        "role-timer-ms:" + timer,
        "since:" + since,
      );
      return result(e.state, "trinket-" + e.code, e.reason);
    }
    let meta = metadata.get(id);
    if (!meta) {
      meta = describe(id);
      metadata.set(id, meta);
    }
    const { base, price, owned } = meta;
    if (past) {
      if (past.logLine.lineIndex != null)
        refs.push("L" + past.logLine.lineIndex);
      if (!read && base === 0)
        return result(
          "supported",
          "explicit-zero",
          "Observed earlier; explicit zero base cooldown",
        );
      return result(
        "unknown",
        replayCooldownGap(read, base) ?? "unresolved",
        read?.basis ?? "Observed but no verified live timer",
      );
    }
    // A rescue option may come from a later press in this very window. Only
    // opening-menu or spec-whitelisted buttons can use the talent predicate.
    if (!read && !core.has(id))
      return result("unknown", "unseen", "No earlier evidence of this button");
    if (SHARED_CD_RACIAL_SPELL_IDS.has(id))
      return result("unknown", "shared", "Shared lockout unresolved");
    if (!resolved)
      return result("unknown", "loadout", "Incomplete talent data");
    if (
      u.spellCastEvents.some(
        (e) =>
          e.timestamp <= ms &&
          e.srcUnitId === u.id &&
          canonicalSpellId(e.spellId, epoch) === canonicalSpellId(id, epoch),
      )
    )
      return result(
        "unknown",
        "unmatched",
        "Cast or attempt not matched by replay",
      );
    const timer =
      base !== undefined && base > 0 && price
        ? Math.ceil(price.cooldownSeconds * 1000)
        : undefined;
    const e = openingEvidence(owned, timer, cleanMs);
    refs.push("loadout:" + u.id, "timer-ms:" + timer, "since:" + since);
    return result(e.state, e.code, e.reason);
  };
}
