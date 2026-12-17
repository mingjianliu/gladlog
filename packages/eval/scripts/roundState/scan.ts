/** Offline experiment. Use one capture per arm. Keep prior text on disk so
 * the experiment never uses a changed renderer as its own baseline. */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { gzipSync } from "node:zlib";

import { ensureAnalysisData } from "@gladlog/analysis";
import {
  distanceBetween,
  roundState,
  withoutAbsorption,
} from "@gladlog/analysis/src/utils/roundState";

import { roundRawStreams } from "../../src/corpus/appCandidates";
import { splitTeams } from "../../src/explore/storeAccess";
import { reconcile } from "../reconcile";
import {
  forEachContext,
  type IContext,
  listContextFiles,
} from "../verify/rounds";
import { isMainScan } from "../verify/scan";
import { reviewControl } from "./controlReview";
import { reviewCooldown } from "./cooldownReview";
import { loadReference } from "./reference";

export function check(c: IContext, text: string) {
  const names = new Map(
    [...text.matchAll(/<unit id="(\d+)" name="([^"]+)"/g)].map((m) => [
      m[1]!,
      m[2]!,
    ]),
  );
  if (!names.size || [...names.values()].some((n) => !c.byName.has(n)))
    throw Error("roster mismatch " + c.where);
  const ids = new Map([...names].map(([k, n]) => [n, k]));
  return reconcile({
    ...c,
    text,
    lines: text.split("\n"),
    unitOfPid: (id) => (id ? c.byName.get(names.get(id)!) : undefined),
    pidOf: (n) => ids.get(n),
  });
}
function minus(a: string, b: string) {
  const counts = new Map<string, number>();
  for (const l of b.split("\n")) counts.set(l, (counts.get(l) ?? 0) + 1);
  return a.split("\n").filter((l) => {
    const n = counts.get(l) ?? 0;
    if (!n) return true;
    counts.set(l, n - 1);
    return false;
  });
}
export function scanRound(
  c: IContext,
  base: string,
  reference: Awaited<ReturnType<typeof loadReference>>,
) {
  const { buildMatchContext, DefensiveState } = reference;
  const { friends, enemies } = splitTeams(c.logged);
  const def = new DefensiveState();
  const defense = buildMatchContext(c.logged, friends, enemies, {
    owner: c.owner,
    rawStreams: roundRawStreams(c.logged, c.rawAbsolute()),
    defensiveState: def,
    controlEvidence: false,
    observeCooldownReturns: false,
  });
  const input = {
    combat: { ...c.legacy, rawLines: c.rawLines },
    ...splitTeams(c.legacy),
    owner: c.byName.get(c.ownerName),
  };
  const cd = reviewCooldown({ ...input, text: defense });
  const control = reviewControl({ ...input, text: cd.text });
  const state = roundState(input.combat, input.friends, input.enemies, def);
  const players = state.players;
  const end = Math.min(c.end, c.roundEndAt);
  const deaths = players
    .flatMap((p, i) =>
      c.legacy.units[p.id].deathRecords.map((r: { timestamp: number }) => ({
        i,
        t: (r.timestamp - c.start) / 1000,
      })),
    )
    .filter((x) => x.t >= 0 && x.t * 1000 <= end - c.start)
    .sort((a, b) => a.t - b.t);
  const until = Math.min((end - c.start) / 1000, deaths[0]?.t ?? Infinity);
  if (!(until >= 0 && until < 7200)) throw Error("bad duration " + c.where);
  const frames = [];
  for (let tick = 0; tick <= until * 2; tick++) {
    const { t, units } = state.at(tick / 2);
    frames.push({ t, units });
  }
  const notes: string[] = [];
  const candidates = [];
  for (const death of deaths.filter((d) => d.t === until)) {
    const who = players[death.i]!;
    const when = Math.max(0, death.t - 1);
    const snapshot = state.at(when, "review"),
      victim = snapshot.facts(who.id),
      u = victim.vitals;
    notes.push(
      `${who.spec} 在 ${death.t.toFixed(2)} 秒死亡。提前 1 秒的血量读数 ${u.hp === null ? "未知" : u.hp + "%"}，此前 3 秒承伤 ${u.damage}，治疗 ${u.heal}，吸收 ${u.absorb}。`,
    );
    const extra = withoutAbsorption(u).extraPressurePct;
    if (extra !== null && extra > 0)
      notes.push(
        `固定其余事件，去掉这 3 秒的吸收会增加相当于最大生命 ${extra.toFixed(1)}% 的伤害压力。无法据此推断死亡时刻。`,
      );
    const healer = players.find(
      (p) => p.side === who.side && p.healer && p.id !== who.id,
    );
    if (healer) {
      const h = snapshot.facts(healer.id),
        d = distanceBetween({ pos: h.position.past.point }, { pos: victim.position.past.point });
      notes.push(
        `治疗与死者的最近位置读数相距 ${d === null ? "未知" : d.toFixed(1) + " 码"}。治疗控制记录 ${h.control.active.map((x) => x.name).join("、") || "未见"}。视线未知。`,
      );
    }
    const cd = victim.cooldowns.find(
      (x) => x.kind === "defensive" && x.state === "ready-modeled",
    );
    if (cd) {
      const q = snapshot.canPress(who.id, cd.id, who.id);
      if (q.state === "unknown") {
        candidates.push({ at: when, player: who.id, spell: cd.id, ...q });
        notes.push(
          `复核线索 · ${cd.name} 在死亡前 1 秒按模型推算已就绪，能否实际使用仍未知，不能直接判为失误。`,
        );
      }
    }
  }
  const diff = {
    before: minus(base, control.text),
    after: minus(control.text, base),
  };
  return {
    start: c.start,
    players,
    frames,
    deaths,
    notes,
    candidates,
    diff,
    audit: {
      old: check(c, base),
      next: check(c, control.text),
      defense: base !== defense,
      cd: cd.evidence,
      cc: control.evidence,
      checked: control.checked,
      shield: def.lives.filter((l) => l.evidence),
      cdChanged: cd.text !== defense,
      ccChanged: control.text !== cd.text,
    },
    text: control.text,
  };
}
if (isMainScan(import.meta.url)) {
  await ensureAnalysisData();
  const reference = await loadReference();
  const [dir, shard, ids] = process.argv.slice(2);
  const out = dir + "/out";
  mkdirSync(out, { recursive: true });
  const missing: string[] = [];
  const files = listContextFiles(dir + "/sample").filter(
    (f) =>
      (!shard || shard === f.shard) &&
      (!ids || ids.split(",").includes(String(f.fileNo))) &&
      !existsSync(out + "/" + f.fileNo + ".gz"),
  );
  forEachContext(
    dir + "/sample",
    files,
    (c) => {
      const id = c.f.fileNo;
      const data = scanRound(
        c,
        readFileSync(dir + "/base/" + id + ".txt", "utf8"),
        reference,
      );
      const path = out + "/" + id + ".gz";
      writeFileSync(
        path + ".tmp",
        gzipSync(JSON.stringify(data), { level: 2 }),
      );
      renameSync(path + ".tmp", path);
      console.log(
        id,
        data.frames.length,
        data.players.length,
        data.diff.after.length,
        data.audit.old.hits.length,
        data.audit.next.hits.length,
      );
    },
    missing,
  );
  if (missing.length) throw Error(missing.join("\n"));
}
