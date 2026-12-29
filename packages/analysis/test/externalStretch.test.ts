import { type AtomicArenaCombat, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";
import { beforeAll, describe, expect, it } from "vitest";

import {
  EXTERNAL_FREE_MIN_GAP_S,
  externalUnusedEvents,
  givableExternalsAtDeath,
} from "../src/analysis/candidates/death";
import { refusalReasonWords } from "../src/analysis/candidates/shared";
import { decisionReview } from "../src/analysis/decisionNotes";
import { type ExternalStretch, externalStretchDecisions, readExternalStretchNote } from "../src/analysis/externalStretch";
import type { CandidateEvent } from "../src/analysis/types";
import { ensureAnalysisData } from "../src/data/ensure";
import type { RawStreams } from "../src/utils/rawStreams";
import { makeSpellCastEvent, makeUnit } from "./ported/testHelpers";
import { NEUTRAL_SHAPES } from "./support/logShapes";

// The owner is feared until 90.726 s and the teammate dies at 94.375 s: the
// gate's free stretch is those 3.649 s of the last 5 s.
const T0 = 1_000_000;
const at = (s: number) => T0 + Math.round(s * 1000);
const SPELLWARDING = "204018"; // on the global cooldown
const SACRIFICE = "6940"; // off it
const WAKE = "255937";
const ETERNAL_FLAME = "156322";
const DEATH = 94.375;
const ID = "external-unused:Pal:Hunter:94";

const stretch = (over: Partial<ExternalStretch> = {}): ExternalStretch => ({
  eventId: ID, spellId: SPELLWARDING, spellName: "Blessing of Spellwarding",
  deathT: DEATH, fromS: 90.726, toS: DEATH, ...over,
});
const event = (over: Partial<CandidateEvent> = {}): CandidateEvent => ({
  id: ID, type: "external-unused", t: DEATH, unitNames: ["Pal", "Hunter"],
  facts: { owner: "Pal", victim: "Hunter" }, ...over,
});
const cast = (id: string, s: number, dest = "0000000000000000") =>
  makeSpellCastEvent(id, at(s), dest, dest === "Pal" ? "Pal" : "", "Pal", "Pal");
const pal = (casts: ReturnType<typeof cast>[] = []) => makeUnit("Pal", { info: {}, spellCastEvents: casts });
const raw = (rows: Array<[number, string, number?]>): RawStreams => ({
  available: true, manaSamples: [],
  castFailed: rows.map(([s, reason, spellId]) => ({
    tSeconds: s, unitGuid: "Pal", spellId: spellId ?? Number(SPELLWARDING), spellName: "x", reason,
  })),
});
const run = (owner: ICombatUnit, s = stretch(), streams?: RawStreams, e = event()) => {
  const combat = {
    startTime: T0, endTime: at(96), units: { [owner.id]: owner },
  } as unknown as AtomicArenaCombat;
  return externalStretchDecisions(combat, owner, [e], [s], streams);
};

beforeAll(() => ensureAnalysisData());

describe("外援未用候选的空档里实际发生了什么", () => {
  it("空档的起止、其间完成的施法、就绪的依据和死后被拒的按键分开写", () => {
    const owner = pal([
      cast(WAKE, 89.9), cast(WAKE, 91.762), cast(SACRIFICE, 92), cast(ETERNAL_FLAME, 93.236, "Pal"), cast(WAKE, 94.376),
    ]);
    const [out] = run(owner, stretch(), raw([
      [94.3, "Not yet recovered", Number(WAKE)],
      [94.375, "Not yet recovered"],
      [94.459, "Not yet recovered"],
      [94.49, "Your target is dead"],
      [DEATH + EXTERNAL_FREE_MIN_GAP_S + 0.001, "Your target is dead"],
    ]));
    expect(out?.eventId).toBe(ID);
    expect(out?.note).toBe(
      "Behind facts.freeGapS — the stretch is 90.726s to 94.375s, time outside the restrictions the log shows on Blessing of Spellwarding, not time shown free for a press; " +
      "in it successful casts by Pal: Wake of Ashes at 91.762s, Eternal Flame on Pal at 93.236s, each on the global cooldown Blessing of Spellwarding shares; " +
      "no use of Blessing of Spellwarding by Pal is logged before the death: off cooldown is the cooldown ledger's reading, no cast shows it; " +
      "after the death at 94.375s Pal pressed Blessing of Spellwarding at 94.459s (84 ms after, refused: not ready yet), " +
      `at 94.49s (115 ms after, refused: ${refusalReasonWords("Your target is dead")})`,
    );
    expect(out?.evidence).toEqual([
      { kind: "freeStretch", spellId: SPELLWARDING, unit: "Pal", fromS: 90.726, toS: 94.375, gcd: "on",
        casts: [{ spellId: WAKE, atS: 91.762 }, { spellId: ETERNAL_FLAME, atS: 93.236, target: "Pal" }], castsTotal: 2 },
      { kind: "ledgerReading", spellId: SPELLWARDING, unit: "Pal" },
      { kind: "lateRejections", spellId: SPELLWARDING, unit: "Pal", deathS: 94.375,
        rows: [{ atS: 94.459, afterMs: 84, notReady: true }, { atS: 94.49, afterMs: 115 }] },
    ]);
    const review = decisionReview([{ ...event(), decisionEvidence: out!.evidence }]).join("\n");
    expect(review).toContain("not a continuous window to press");
    expect(decisionReview([event()]).join("\n")).not.toContain("not a continuous window to press");
  });

  it("空档里一个占公共冷却的施法都没有时照实写，不编造占用", () => {
    const [out] = run(pal([cast(WAKE, 90.725), cast(SACRIFICE, 92), cast(WAKE, 94.376)]));
    expect(out?.note).toContain("; in it no successful cast by Pal on the global cooldown; ");
    expect(out?.note).not.toContain("after the death");
    expect(out?.evidence[0]).toMatchObject({ casts: [], castsTotal: 0 });
  });

  it("不占公共冷却的外援不拿别的施法去对它", () => {
    const [out] = run(
      pal([cast(WAKE, 91.762), cast(ETERNAL_FLAME, 93.236, "Pal")]),
      stretch({ spellId: SACRIFICE, spellName: "Blessing of Sacrifice", lastUseS: 30.17 }),
    );
    expect(out?.note).toBe(
      "Behind facts.freeGapS — the stretch is 90.726s to 94.375s, time outside the restrictions the log shows on Blessing of Sacrifice, not time shown free for a press; " +
      "Blessing of Sacrifice is off the global cooldown; " +
      "Pal last used Blessing of Sacrifice at 30.17s: off cooldown at the death is the cooldown ledger's reading after that use (for a spell with charges, a charge it reads as left)",
    );
    expect(out?.evidence[1]).toEqual({ kind: "ledgerReading", spellId: SACRIFICE, unit: "Pal", lastUseS: 30.17 });
  });

  it("上一次使用没有施法行时写「不晚于」", () => {
    const [out] = run(pal(), stretch({ lastUseS: 30.17, lastUseAtLatest: true }));
    expect(out?.note).toContain("Pal last used Blessing of Spellwarding by 30.17s");
    expect(out?.evidence[1]).toMatchObject({ lastUseS: 30.17, atLatest: true });
  });

  it("完成的施法超过上限时写明还有几次", () => {
    const many = [91, 91.4, 91.8, 92.2, 92.6, 93, 93.4, 93.8].map((s) => cast(WAKE, s));
    const [out] = run(pal(many));
    expect(out?.note).toContain("Wake of Ashes at 93s and 2 more, each on the global cooldown");
    expect(out?.evidence[0]).toMatchObject({ castsTotal: 8 });
  });

  it("客户端的本地化拒绝原因不进说明，只用提示词自己的措辞", () => {
    const [out] = run(pal(), stretch(), raw([[94.459, "目标不在视野中"], [94.46, "尚未恢复"]]));
    expect(out?.note).not.toMatch(/[\u4e00-\u9fff]/);
    expect(out?.note).toContain(`at 94.459s (84 ms after, refused: ${refusalReasonWords("目标不在视野中")}), at 94.46s (85 ms after, refused: not ready yet)`);
  });

  it("死后恰好 1500 ms 的按键算在内，1501 ms 的不算（按整毫秒比）", () => {
    const s = stretch({ deathT: 30.502, fromS: 26, toS: 30.502 });
    const [out] = run(pal(), s, raw([[32.002, "Not yet recovered"], [32.003, "Not yet recovered"]]));
    expect(out?.evidence[2]).toMatchObject({ rows: [{ atS: 32.002, afterMs: 1500, notReady: true }] });
  });

  it("只作用于自己的技能不写成放在当时选中的队友身上", () => {
    const hunter = makeUnit("Hunter", { info: {} });
    const owner = pal([makeSpellCastEvent("642", at(92), "Hunter", "Hunter", "Pal", "Pal")]);
    const combat = { startTime: T0, endTime: at(96), units: { Pal: owner, Hunter: hunter } } as unknown as AtomicArenaCombat;
    const [out] = externalStretchDecisions(combat, owner, [event()], [stretch()]);
    expect(out?.note).toContain("successful casts by Pal: Divine Shield at 92s, each on");
    expect(out?.note).not.toContain("on Hunter");
  });

  it("静滞放出的回放不算按键，紧挨着的真实按键照样列出", () => {
    // stored 101.3 s; ready aura off at 111.9 s; the replay (no mana) at
    // 112.294 s, then a real press (3850 mana) at 112.755 s
    const aura = (ev: LogEvent, id: string, s: number) => ({ logLine: { event: ev, timestamp: at(s) }, timestamp: at(s), spellId: id, spellName: "Stasis" });
    const row = (s: number, cost: number) => ({ ...cast("1256581", s, "Hunter"), powerCosts: [{ type: 0, cost }] });
    const owner = {
      ...pal([cast("370537", 99.901), row(101.3, 3850), row(112.294, 0), row(112.755, 3850)] as never),
      auraEvents: [
        aura(LogEvent.SPELL_AURA_APPLIED, "370537", 99.9),
        aura(LogEvent.SPELL_AURA_REMOVED_DOSE, "370537", 101.3),
        aura(LogEvent.SPELL_AURA_REMOVED, "370537", 104),
        aura(LogEvent.SPELL_AURA_APPLIED, "370562", 104),
        aura(LogEvent.SPELL_AURA_REMOVED, "370562", 111.9),
      ],
    } as unknown as ICombatUnit;
    const combat = { startTime: T0, endTime: at(120), units: { Pal: owner } } as unknown as AtomicArenaCombat;
    const [out] = externalStretchDecisions(combat, owner, [event()], [stretch({ deathT: 114, fromS: 109, toS: 114 })]);
    expect(out?.evidence[0]).toMatchObject({ castsTotal: 1, casts: [{ spellId: "1256581", atS: 112.755 }] });
  });

  it("名字里带逗号的技能，写出的说明自己的门规读得回", () => {
    const owner = pal([cast("325197", 92), cast(WAKE, 93)]);
    const [out] = run(owner);
    expect(out?.note).toContain("Invoke Chi-Ji, the Red Crane at 92s, Wake of Ashes at 93s, each on");
    expect(readExternalStretchNote(out!.note)).toMatchObject({ castsS: [92, 93], malformed: false });
  });

  it("别的候选类型、别人的事件、对不上的空档都不挂", () => {
    expect(run(pal(), stretch(), undefined, event({ type: "death" }))).toEqual([]);
    expect(run(pal(), stretch(), undefined, event({ facts: { owner: "Someone else" } }))).toEqual([]);
    expect(run(pal(), stretch({ eventId: "external-unused:Pal:Hunter:12" }))).toEqual([]);
  });

  it("施法清单不随中性日志形态变化", () => {
    const units = () => [pal([cast(WAKE, 91.762), cast(ETERNAL_FLAME, 93.236, "Pal"), cast(WAKE, 93.236)])];
    // which casts and how many: a lagging cast row moves a cast's printed
    // instant with it and a reversed millisecond the order inside it, never
    // whether a cast is listed
    const read = (list: ICombatUnit[]) => {
      const first = run(list[0]!)[0]?.evidence[0];
      return first?.kind === "freeStretch"
        ? JSON.stringify([first.casts.map((c) => `${c.spellId} ${c.target}`).sort(), first.castsTotal])
        : "";
    };
    const plain = read(units());
    expect(plain).toContain(",3]");
    for (const shape of NEUTRAL_SHAPES) expect(read(shape.apply(units())), shape.name).toBe(plain);
  });
});

describe("外援未用候选的门：空档的起止与长度出自同一次计算", () => {
  const base = {
    deathT: DEATH,
    victim: { id: "Hunter", name: "Hunter" },
    owner: { id: "Pal", name: "Pal" },
    ownerExternals: [{ spellId: SPELLWARDING, spellName: "Blessing of Spellwarding", cooldownSeconds: 300, casts: [], neverUsed: true }],
    ownerCC: [{ atSeconds: 89.11, durationSeconds: 1.616 }],
    ownerAliveAt: () => true,
  };
  it("3.649 秒那段就是恐惧结束到死亡", () => {
    const [g] = givableExternalsAtDeath(base as never);
    expect(g?.freeGap.fromS).toBeCloseTo(90.726, 6);
    expect(g?.freeGap.toS).toBe(DEATH);
    expect(g?.freeGapS).toBeCloseTo(3.649, 6);
    const seen: ExternalStretch[] = [];
    const [e] = externalUnusedEvents(base as never, (s) => seen.push(s));
    expect(e?.facts.freeGapS).toBe("3.6");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ eventId: e!.id, spellId: SPELLWARDING, deathT: DEATH, toS: DEATH });
    expect(seen[0]!.lastUseS).toBeUndefined();
  });
  it("最长的一段在中间时取中间那段，长度不变", () => {
    const [g] = givableExternalsAtDeath({
      ...base,
      ownerCC: [{ atSeconds: 89.375, durationSeconds: 0.5 }, { atSeconds: 92.875, durationSeconds: 1.5 }],
    } as never);
    expect(g?.freeGap).toEqual({ fromS: 89.875, toS: 92.875 });
    expect(g?.freeGapS).toBe(3);
  });
  it("死前窗口里按过并被拒的外援不成候选，也不报空档", () => {
    const seen: ExternalStretch[] = [];
    expect(externalUnusedEvents({ ...base, attempted: () => true } as never, (s) => seen.push(s))).toEqual([]);
    expect(seen).toEqual([]);
  });
  it("上一次使用取死亡之前最近的一次", () => {
    const seen: ExternalStretch[] = [];
    externalUnusedEvents({
      ...base,
      ownerExternals: [{ spellId: SACRIFICE, spellName: "Blessing of Sacrifice", cooldownSeconds: 20, neverUsed: false,
        casts: [{ timeSeconds: 10 }, { timeSeconds: 30.17 }, { timeSeconds: 200 }] }],
    } as never, (s) => seen.push(s));
    expect(seen[0]?.lastUseS).toBe(30.17);
  });
});
