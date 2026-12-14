/** Compare printed claims with a reparse of their own round, not with another
 * version's answer. A hit is evidence to inspect, never a coaching verdict. */
import { ensureAnalysisData } from "@gladlog/analysis";
import { cdWasteSpellNames } from "@gladlog/analysis/src/analysis/candidateFindings";
import {
  isPressOfCooldown,
  kitSpellNameOf,
  talentReplacementsOf,
  unitCooldownDownThrough,
  unitCooldownLedger,
} from "@gladlog/analysis/src/utils/cooldowns";
import { castRowActivationMs } from "@gladlog/analysis/src/utils/offensiveAuraOccurrences";
import { isPastRoundEnd } from "@gladlog/analysis/src/utils/roundEnd";

import { reconcile } from "../reconcile";
import { deathMs, successesOf, tsOf } from "../scan5/ctx";
import {
  forEachContext,
  type IContext,
  listContextFiles,
} from "../verify/rounds";
import { isMainScan } from "../verify/scan";

export function printedClaims(text: string) {
  const claims = [];
  for (const line of text.split("\n")) {
    const row =
      /^\s*- id=(\S+) type=(cd-waste|cd-hoarded|external-unused) t=(\S+) units=.*? facts=\{(.*)\}\s*$/.exec(
        line,
      );
    if (!row) {
      if (
        /^\s*- id=\S+ type=(cd-waste|cd-hoarded|external-unused)\b/.test(line)
      )
        throw Error("Invalid candidate line");
      continue;
    }
    const [, id, kind, time, facts] = row;
    const parts = id!.split(":");
    const t = time === "whole-round" ? 0 : Number(time!.replace(/s$/, ""));
    const value = /(?:^|, )(spell|readyCds|external)=([^,}]+)/.exec(facts!);
    if (
      !Number.isFinite(t) ||
      !parts[1] ||
      !parts[2] ||
      !value ||
      parts[0] !== kind
    )
      throw Error("Unexpected claim " + id);
    claims.push({
      id: id!,
      kind: kind!,
      actor: parts[1],
      subject: parts[2],
      t,
      value: value[2]!,
      line,
    });
  }
  return claims;
}

export function afterDeath(atS: number, deathOffsetMs: number) {
  // A rounded second containing the death is not a post-death action.
  return (
    Number.isFinite(deathOffsetMs) &&
    Math.floor(atS) > Math.floor(deathOffsetMs / 1000)
  );
}

export function auditClaims(c: IContext) {
  if (!c.owner) throw Error("Unmapped owner " + c.where);
  const result = reconcile(c);
  const counts = result.counts;
  const bump = (k: string) => {
    counts[k] = (counts[k] ?? 0) + 1;
  };
  const seen = new Set<string>();
  const owner = c.owner;
  const ledger = unitCooldownLedger(owner, c.legacy);
  const replacements = talentReplacementsOf(owner);
  const end = (c.roundEndAt - c.start) / 1000;
  for (const claim of printedClaims(c.menu + "\n" + c.text)) {
    const { id, kind, actor, subject, t, value, line } = claim;
    if (seen.has(line.trim())) continue;
    seen.add(line.trim());
    if (actor !== owner.id) throw Error("Wrong claimant " + c.where + " " + id);
    bump(kind);
    const hit = (rule: string, detail: string) =>
      result.hits.push({ rule, key: id, detail, line });
    if (kind === "cd-waste") {
      const names = cdWasteSpellNames(value).names;
      const entries = ledger.filter(
        (cd) => cd.spellId === subject || names.includes(cd.spellName),
      );
      const presses = successesOf(owner).filter(
        (row) =>
          entries.some((cd) =>
            isPressOfCooldown(
              row,
              cd.spellId,
              cd.spellName,
              replacements,
              owner,
            ),
          ) || isPressOfCooldown(row, subject, names[0]!, replacements, owner),
      );
      for (const row of presses) {
        const s =
          (castRowActivationMs(owner, String(row.spellId), tsOf(row)) -
            c.start) /
          1000;
        if (s < 0 || isPastRoundEnd(s, end)) {
          bump("outsidePlay");
          continue;
        }
        hit("usedDespiteUnused", row.spellId + " success at " + s);
        break;
      }
      continue;
    }
    const target = c.players.find((u) => u.id === subject);
    if (!target) throw Error("Missing subject " + id);
    // external-unused is anchored on the victim's death, not on a cast.
    if (kind === "cd-hoarded") {
      for (const unit of new Set([owner, target])) {
        const death = deathMs(unit) - c.start;
        if (afterDeath(t, death))
          hit("crisisAfterDeath", unit.id + " died at " + death / 1000);
      }
      for (const name of value.split("; ")) {
        const matches = ledger.filter(
          (cd) => kitSpellNameOf(cd, owner) === name,
        );
        if (matches.length !== 1) {
          bump("unmappedButton");
          continue;
        }
        const down = unitCooldownDownThrough(
          owner,
          c.legacy,
          matches[0]!.spellId,
          t,
          Math.min(t + 1, end),
        );
        if (down === undefined) {
          bump("unknownReadiness");
          continue;
        }
        bump("mappedButton");
        if (down)
          hit(
            "readyWhileDown",
            name + " unavailable across printed second " + t,
          );
      }
    } else {
      const death = deathMs(target) - c.start;
      if (Number.isFinite(death) && Math.abs(t - death / 1000) > 1)
        hit("wrongDeathAnchor", subject + " death at " + death / 1000);
      if (!Number.isFinite(death)) bump("unknownDeath");
    }
  }
  // The kit intentionally shows the unhasted baseline. Retain this
  // observation for inventory, separate from an unexplained early return.
  const inventory = result.hits.filter((h) => {
    if (h.rule !== "fixed") return false;
    const [actor, name] = h.key.split("|");
    const u = c.players.find((p) => p.id === actor);
    if (!u) return false;
    const matches = unitCooldownLedger(u, c.legacy).filter(
      (cd) => kitSpellNameOf(cd, u) === name,
    );
    return (
      matches.length === 1 && matches[0]!.unhastedCooldownSeconds !== undefined
    );
  });
  const excluded = new Set(inventory);
  return {
    ...result,
    hits: result.hits.filter((h) => !excluded.has(h)),
    inventory,
  };
}

if (isMainScan(import.meta.url)) {
  const [dir, shard] = process.argv.slice(2);
  if (!dir) throw Error("claimAudit.ts CAPTURE [sN]");
  await ensureAnalysisData();
  const files = listContextFiles(dir).filter(
    (f) => !shard || f.shard === shard,
  );
  if (!files.length) throw Error("Empty capture");
  const missing: string[] = [];
  forEachContext(
    dir,
    files,
    (c) => console.log(JSON.stringify(auditClaims(c))),
    missing,
  );
  if (missing.length) throw Error(missing.join("\n"));
}
