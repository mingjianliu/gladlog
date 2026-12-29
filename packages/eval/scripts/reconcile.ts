/** Read-only. Run with tsx on one acceptanceCapture directory (sN/context),
 * optionally a single shard. One JSON line per owner, including clean owners.
 * The full archive is needed for the verification walk, not just the prompt. */
import { ensureAnalysisData } from "@gladlog/analysis";
import {
  castsOfEffectAura,
  triggeredEffectAurasOfCast,
} from "@gladlog/analysis/src/data/castEffectAuras";
import { riderCastsOfShield } from "@gladlog/analysis/src/data/ownShieldLinks";
import { kitNameWithoutNoWallTag } from "@gladlog/analysis/src/utils/auraMasteryBranch";
import { AURA_BEFORE_CAST_ROW_MAX_MS } from "@gladlog/analysis/src/utils/castRowLag";
import {
  ALLY_SHIELD_CARRIER_LAND_MAX_MS,
  OWN_SHIELD_PRESS_LOOKBACK_MS,
  ownPressedShieldSpansMs,
} from "@gladlog/analysis/src/utils/enemyDefensives";
import { isResyncBatchAt } from "@gladlog/analysis/src/utils/resyncBatch";
import {
  rootedCastsOnOthers,
  rootIntervalsInRound,
  rootSweptSeconds,
} from "@gladlog/analysis/src/utils/rootReachability";
import type { ICombatUnit } from "@gladlog/parser-compat";

import { shieldDefenseless, SPAN } from "./scan5/allyShield";
import {
  ABSORBED,
  APPLIED,
  ev,
  type IRoundCtx,
  nameOf,
  REFRESH,
  REMOVED,
  secOf,
  successesOf,
  tsOf,
} from "./scan5/ctx";
import { resCd } from "./scan5/fact8";
import { backBeforeNextPresses } from "./scan5/offListPress";
import { contradictsKitCooldown, run as kitRange, shortestRecastOf } from "./scan5/t16";
import { run as silence } from "./scan5/t146";
import {
  forEachContext,
  type IContext,
  listContextFiles,
} from "./verify/rounds";
import { isMainScan } from "./verify/scan";

// A carrier APPLIED again in a visibility batch need not be a new
// activation. Keep this independent of the normal gate: its ruling about
// unpressed renewals is exactly what we want to audit. Review only.
export function relistedCarrier(
  holder: ICombatUnit,
  source: string,
  cast: string,
  shield: string,
  press: number,
  at: number,
) {
  return triggeredEffectAurasOfCast(cast).some((id) => {
    if (id === shield) return false;
    let started = false,
      repeated = false;
    for (const row of holder.auraEvents ?? []) {
      const ms = tsOf(row);
      if (
        row.srcUnitId !== source ||
        row.destUnitId !== holder.id ||
        row.spellId !== id ||
        ms < press - AURA_BEFORE_CAST_ROW_MAX_MS ||
        ms > at
      )
        continue;
      if (ev(row) === REMOVED) {
        started = false;
        repeated = false;
        continue;
      }
      if (ev(row) !== APPLIED && ev(row) !== REFRESH) continue;
      if (ms <= press + ALLY_SHIELD_CARRIER_LAND_MAX_MS) started = true;
      else if (started && ev(row) === APPLIED && isResyncBatchAt(holder, ms))
        repeated = true;
      else return false;
    }
    return started && repeated;
  });
}

// A targeted cast in the lookback is only a lead. Keep broad observations
// in the output for precision studies, and mark those corroborated by the
// existing ally gate (direct application or a continuing carrier under R173).
export function reconcile(c: IContext) {
  const hits = new Map<
    string,
    {
      rule: string;
      key: string;
      detail: string;
      line?: string;
      corroborated?: boolean;
      relisted?: boolean;
    }
  >();
  const counts: Record<string, number> = {};
  function bump(k: string, n = 1) {
    counts[k] = (counts[k] ?? 0) + n;
  }
  function hit(
    rule: string,
    key: string,
    detail: string,
    line?: string,
    corroborated?: boolean,
    relisted?: boolean,
  ) {
    const id = rule + "|" + key;
    if (
      !hits.has(id) ||
      (corroborated && !hits.get(id)?.corroborated) ||
      (relisted && !hits.get(id)?.corroborated && !hits.get(id)?.relisted)
    )
      hits.set(id, { rule, key, detail, line, corroborated, relisted });
  }
  const ctx: IRoundCtx = {
    ...c,
    ref: c,
    firstOwnerOfRound: true,
    bump,
    violate(check, kind, _at, id, detail, line) {
      hit(check, id, kind + " | " + detail, line);
    },
  };
  const shieldProof = new Set<string>();
  shieldDefenseless(
    {
      ...ctx,
      bump: () => {},
      violate(_check, kind, ms, id, _detail, line) {
        if (kind === "pressed") shieldProof.add(JSON.stringify([ms, id, line]));
      },
    },
    "allyShieldDefenseless",
    "same",
  );
  resCd(ctx);
  kitRange(ctx);
  silence(ctx);
  for (const x of backBeforeNextPresses(ctx))
    hit(
      "press",
      x.unit.id + "|" + x.name + "|" + x.nextMs,
      x.name + " back " + x.back + " observed " + (x.nextMs - c.start) / 1000,
      x.line,
    );

  let pid: string | undefined;
  for (const l of c.lines) {
    const open = /<unit id="(\d+)"/.exec(l);
    if (open) pid = open[1];
    if (l.includes("</unit>")) pid = undefined;
    const kit = /<cooldowns>(.*)<\/cooldowns>/.exec(l);
    const u = pid && kit && c.unitOfPid(pid);
    // scan5/t16 reads ranges only. A fixed kit value also makes a claim.
    if (kit && u)
      for (const e of kit[1].matchAll(
        /(?:^|, )([^,[\]]+?) \[(\d+(?:\.\d+)?)s([^\]]*)\]/g,
      )) {
        if (/charges|proc/i.test(e[3])) continue;
        const name = kitNameWithoutNoWallTag(e[1].trim());
        const r = shortestRecastOf(ctx, u, name);
        if (!r) continue;
        bump("fixed");
        if (contradictsKitCooldown(r.gapMs, Number(e[2])))
          hit(
            "fixed",
            u.id + "|" + name,
            name + " " + (r.at - c.start) / 1000 + " gap " + r.gapMs / 1000,
            e[0],
          );
      }
    if (l.includes("[PRESS]") && /back \d+:/.test(l)) bump("press");
    const root =
      /^(\d+:\d+) +\[ROOT\].* rooted (?:friendly|enemy) (?:\[YOU\] )?(\d+)\(.*? for ([\d.]+)s — (?:\[YOU\] )?(?:([0-9]+)\([^)]*\) )?.*?(?:in|for) (\d+)(?: sampled seconds?|s) — could not (attack|be healed)/.exec(
        l,
      );
    if (root) {
      const x = c.unitOfPid(root[2]);
      const target = c.unitOfPid(root[4]);
      if (!x || (root[6] === "be healed" && !target)) continue;
      const ivs = rootIntervalsInRound(x, c.legacy).filter(
        (iv) =>
          Math.floor(iv.fromS) === secOf(root[1]) &&
          Math.abs(iv.toS - iv.fromS - Number(root[3])) < 0.051,
      );
      if (ivs.length !== 1) continue;
      bump("root");
      const iv = ivs[0];
      const grid = rootSweptSeconds(iv);
      const casts = rootedCastsOnOthers(
        x,
        c.players,
        c.start + iv.fromS * 1000,
        c.start + iv.toS * 1000,
      ).filter((a) =>
        target
          ? target.id === a.destId
          : c.players.some(
              (p) => p.id === a.destId && p.reaction !== x.reaction,
            ),
      );
      const reached = new Set(
        casts.map((a) => Math.floor((a.atMs - c.start) / 1000)),
      );
      // A partial claim can coexist with a press elsewhere in the root.
      if (
        reached.size &&
        grid.filter((s) => !reached.has(s)).length < Number(root[5])
      )
        hit(
          "root",
          x.id + "|" + iv.fromS + "|" + (target?.id ?? "enemy"),
          JSON.stringify(casts),
          l,
        );
    }
    const m = SPAN.exec(l);
    if (m) {
      const t = c.byName.get(m[4]);
      const span = /\(defenseless (\d+:\d+)–(\d+:\d+)\)/.exec(m[5]);
      if (
        !t ||
        (!span &&
          !(m[1] === "VULNERABLE" && m[5].includes("no major defensives")))
      )
        continue;
      const a = secOf(span?.[1] ?? m[2]),
        b = secOf(span?.[2] ?? m[3]);
      bump("shield");
      for (const r of t.absorbsIn ?? []) {
        const ms = tsOf(r),
          at = (ms - c.start) / 1000;
        if (
          at < a + 1 ||
          at > b ||
          ms > c.roundEndAt ||
          (ev(r) && ev(r) !== ABSORBED) ||
          !Number(r.absorbedAmount)
        )
          continue;
        const src = c.players.find(
          (p) => p.id === r.srcUnitId && p.reaction === t.reaction,
        );
        if (!src) continue;
        const id = String(r.spellId),
          name = nameOf(id, r.spellName);
        const ids = new Set([
          id,
          ...castsOfEffectAura(id),
          ...riderCastsOfShield(id),
        ]);
        // Allow travel/reapplication. Require a targeted press, not passive absorption.
        const press = successesOf(src)
          .filter(
            (p) =>
              tsOf(p) <= ms &&
              tsOf(p) >= ms - OWN_SHIELD_PRESS_LOOKBACK_MS &&
              (p.destUnitId === t.id ||
                (src.id === t.id &&
                  (!p.destUnitId || /^0+$/.test(p.destUnitId)))) &&
              (ids.has(String(p.spellId)) ||
                (name && nameOf(p.spellId, p.spellName) === name)),
          )
          .at(-1);
        const partnerProof =
          src.id !== t.id &&
          shieldProof.has(JSON.stringify([ms, [t.id, a, id].join("#"), l]));
        // A cast aimed elsewhere can still put a shield on its caster.
        // Keep a separate path for these and for ally copies with no targeted press.
        if (!press) {
          const start = (t.auraEvents ?? [])
            .filter(
              (e: { spellId: string; srcUnitId: string }) =>
                ev(e) === APPLIED &&
                e.srcUnitId === src.id &&
                String(e.spellId) === id &&
                tsOf(e) <= ms,
            )
            .at(-1);
          const own =
            src.id === t.id &&
            start &&
            ownPressedShieldSpansMs(t, id, tsOf(start), ms).some(
              (x) => x.fromMs <= ms && ms <= x.toMs,
            );
          if (partnerProof || own)
            hit(
              "shield",
              t.id + "|" + a + "|" + b + "|" + src.id + "|" + id,
              name + " " + id + " linked absorb " + at + " " + r.absorbedAmount,
              l,
              true,
              false,
            );
        }
        if (press)
          hit(
            "shield",
            t.id + "|" + a + "|" + b + "|" + src.id + "|" + id,
            name +
              " " +
              id +
              " press " +
              (tsOf(press) - c.start) / 1000 +
              " absorb " +
              at +
              " " +
              r.absorbedAmount,
            l,
            partnerProof,
            relistedCarrier(
              t,
              src.id,
              String(press.spellId),
              id,
              tsOf(press),
              ms,
            ),
          );
      }
    }
    const h =
      /^(\d+:\d+) +(?:\[YOU\] )?\[(?:PRESS|ENEMY DEF|ENEMY CD|CD)\] +(?:(\d+)\([^)]*\) \([^)]*\): )?(.+?) (?:\(|\[).*?pressed while unseen\]/.exec(
        l,
      );
    if (!h) continue;
    const src = h[2] ? c.unitOfPid(h[2]) : c.owner;
    if (!src) continue;
    bump("unseen");
    const s = secOf(h[1]);
    for (const self of src.auraEvents ?? []) {
      if (
        ev(self) !== APPLIED ||
        self.srcUnitId !== src.id ||
        Math.floor((tsOf(self) - c.start) / 1000) !== s ||
        nameOf(self.spellId, self.spellName) !== h[3]
      )
        continue;
      for (const t of c.players) {
        if (t.id === src.id || t.reaction !== src.reaction) continue;
        let on: number | undefined;
        for (const r of t.auraEvents ?? []) {
          if (
            tsOf(r) > tsOf(self) ||
            r.srcUnitId !== src.id ||
            r.spellId !== self.spellId
          )
            continue;
          if (ev(r) === APPLIED) on = tsOf(r);
          if (ev(r) === REMOVED) on = undefined;
        }
        if (on !== undefined && on >= c.start && on < c.start + s * 1000)
          hit(
            "unseen",
            src.id + "|" + s + "|" + self.spellId,
            h[3] + " on " + t.id + " at " + (on - c.start) / 1000,
            l,
          );
      }
    }
  }
  return {
    where: c.where,
    round: c.roundKey,
    start: c.start,
    counts,
    hits: [...hits.values()],
  };
}

if (isMainScan(import.meta.url)) {
  const [dir, shard] = process.argv.slice(2);
  await ensureAnalysisData();
  const files = listContextFiles(dir).filter(
    (f) => !shard || f.shard === shard,
  );
  if (!files.length) throw Error("No captured owners");
  const missing: string[] = [];
  forEachContext(
    dir,
    files,
    (c) => {
      if (!c.owner) throw Error("Unmapped owner " + c.where);
      console.log(JSON.stringify(reconcile(c)));
    },
    missing,
  );
  if (missing.length) throw Error(missing.join("\n"));
}
