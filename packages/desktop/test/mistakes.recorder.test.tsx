// @vitest-environment jsdom
/**
 * Who "you" is, before any wording: the player the log itself marks as its
 * recorder, told apart by GUID (codex review of 69d53f318, 2026-12-31). A
 * `playerId` the parser only fell back to, or one another mark contradicts,
 * is not that player; and two players of one team may share a stored name.
 */
import { type CandidateEvent, ensureAnalysisData } from "@gladlog/analysis";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import { DeathRecapCard } from "../src/renderer/src/report/components/DeathRecapCard";
import { KpiChips } from "../src/renderer/src/report/components/KpiChips";
import { MistakesCard } from "../src/renderer/src/report/components/MistakesCard";
import { VerdictLine } from "../src/renderer/src/report/components/VerdictLine";
import { resolveRecorder } from "../src/renderer/src/report/derive/analysisInput";
import { laneNotesFromRecaps } from "../src/renderer/src/report/derive/deathReasons";
import { deathRecapsOfLegacy } from "../src/renderer/src/report/derive/deathRecap";
import { toLegacySafe } from "../src/renderer/src/report/derive/legacySource";
import {
  deriveMistakesUncached,
  type Mistake,
} from "../src/renderer/src/report/derive/mistakes";
import * as reportCandidates from "../src/renderer/src/report/derive/reportCandidates";
import type { StoredMatch } from "../src/renderer/src/report/derive/types";
import type { Language } from "../src/shared/i18n";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const base = loadRealMatchFixture();
const friends = Object.values(base.units).filter(
  (u) => u.info && u.reaction === "Friendly",
);
const ME = friends.find((u) => u.name === "Player3-Test")!;
const MATE = friends[0]!; // listed before the recorder
const YOU = /你|\b(you|your|yours|yourself)\b/i;

const round = (
  over: Partial<StoredMatch>,
  names: Record<string, string> = {},
): StoredMatch => {
  const s = { ...structuredClone(base), ...over } as StoredMatch;
  for (const [id, name] of Object.entries(names)) s.units[id]!.name = name;
  return s;
};
/** Each friendly's own hoarded cooldown, missed kick, lock and waste. */
const candidates = (s: StoredMatch) =>
  vi
    .spyOn(reportCandidates, "reportCandidates")
    .mockImplementation((_s, id) => {
      const me = s.units[id]!.name;
      const c = (type: string, unit: string, facts: object, tail = "1") => ({
        id: `${type}:${type === "missed-sync-window" ? "Foe" : id}:${tail}`,
        type,
        t: 60,
        unitNames: [unit],
        spellId: "1",
        facts: { t: "60", ...facts },
      });
      return [
        c("cd-hoarded", me, {
          crisisUnit: me,
          own: "yes",
          readyCds: `cd-${id}`,
        }),
        c("kick-priority-missed", "Foe", { kick: `kick-${id}` }),
        c("missed-sync-window", "Foe", { readyCds: `burst-${id} (yours)` }, id),
        c("cd-waste", me, { spell: `waste-${id}` }),
      ] as unknown as CandidateEvent[];
    });
const TYPES = new Set([
  "cd-hoarded",
  "kick-priority-missed",
  "missed-sync-window",
  "cd-waste",
]);
const derive = (s: StoredMatch, lang: Language = "en") => {
  candidates(s);
  const out = deriveMistakesUncached(s, null, lang, null).filter((m) =>
    TYPES.has(m.type),
  );
  vi.restoreAllMocks();
  return out;
};
/** the rows whose player is `id`, told by the GUID their facts carry */
const of = (list: Mistake[], id: string) =>
  list.filter((m) => JSON.stringify(m.text).includes(`-${id}`));
const page = (list: Mistake[], known: boolean) => {
  const t = render(<MistakesCard mistakes={list} recorderKnown={known} />)
    .container.textContent!;
  cleanup();
  return t;
};

beforeAll(() => ensureAnalysisData());
afterEach(() => vi.restoreAllMocks());

describe("谁是录制者", () => {
  const who = (over: Partial<StoredMatch>) =>
    resolveRecorder(toLegacySafe(round(over)))?.id;
  it("日志标明的才算;回退、没有、有冲突都不算;老文档照旧", () => {
    expect(who({ recorderSource: "flag" })).toBe(ME.id);
    expect(who({ recorderSource: "carried" })).toBe(ME.id);
    expect(who({})).toBe(ME.id);
    expect(who({ recorderSource: "fallback" })).toBeUndefined();
    expect(who({ recorderSource: "none", playerId: "" })).toBeUndefined();
    for (const recorderSource of ["flag", "carried", "fallback"] as const)
      expect(who({ recorderSource, recorderConflict: true })).toBeUndefined();
    // marked, but not on our side: not the healer `resolveOwner` falls back to
    expect(
      who({ recorderSource: "flag", playerId: "Player-9-FFFFFFFF" }),
    ).toBeUndefined();
  });
});

describe("认不出录制者", () => {
  const unknown = {
    playerId: MATE.id,
    recorderSource: "fallback",
    recorderConflict: true,
  } as const;
  it("解析器报了冲突:谁的卡都不写「你」、都不进本人区,卡一张不少", () => {
    const known = derive(round({ recorderSource: "flag" }));
    for (const lang of ["zh", "en"] as const) {
      const list = derive(round(unknown), lang);
      expect(list).toHaveLength(known.length);
      expect(list.filter((m) => m.isOwner)).toEqual([]);
      for (const m of list) expect(m.detail).not.toMatch(YOU);
    }
  });
  it("页面不说「你本人未检出失误」,改说认不出,并直接列出全队", () => {
    const t = page(derive(round(unknown), "zh"), false);
    expect(t).toContain("这份日志认不出是谁录的");
    expect(t).not.toMatch(YOU);
    expect(t).toContain(MATE.name.split("-")[0]);
    expect(page(derive(round({}), "zh"), true)).not.toContain("认不出");
  });
  const row = (severity: string, tS: number) =>
    ({
      tS,
      type: severity,
      severity,
      unitName: MATE.name,
      label: `L${tS}`,
      detail: "",
      seekNames: [],
      isOwner: false,
      timed: true,
    }) as unknown as Mistake;
  const kpi = (list: Mistake[], lang: Language, known: boolean) => {
    const chip = (
      <KpiChips
        mistakes={list}
        bands={[]}
        kickRows={[]}
        dispelDash={
          { totals: { friendlyDeliberate: 0, friendlyPassive: 0 } } as never
        }
        recorderKnown={known}
      />
    );
    // the provider's language here is the environment's, en; without it, zh
    const t = render(
      lang === "en" ? <LangProvider>{chip}</LangProvider> : chip,
    ).container.querySelector(".rpt-kpi-v")!.textContent!;
    cleanup();
    return t;
  };
  it.each([
    [
      ["major", "minor", "minor", "minor"],
      "1 重大 · 3 轻微",
      "1 Major · 3 Minor",
    ],
    [
      ["major", "average", "minor", "minor", "minor"],
      "1 重大 · 1 一般 · 3 轻微",
      "1 Major · 1 Average · 3 Minor",
    ],
    [["minor", "minor", "minor"], "3 轻微", "3 Minor"],
    [[], "0 一般", "0 Average"],
  ] as [string[], string, string][])(
    "计数、筛选、列出的行、顶部失误数是同一份:%j",
    (severities, zh, en) => {
      // 30 s apart: each its own moment; the second of a pair joins it
      const list = severities.flatMap((s, i) => [row(s, 30 * i + 10)]);
      if (list.length) list.push(row(severities.at(-1)!, list.at(-1)!.tS + 2));
      expect(kpi(list, "zh", false)).toBe(zh);
      expect(kpi(list, "en", false)).toBe(en);
      if (!list.length) return;
      const c = render(
        <MistakesCard mistakes={list} recorderKnown={false} />,
      ).container;
      const tabs = [...c.querySelectorAll(".rpt-mistakes-filter button")];
      const n = tabs.map((b) => Number(b.textContent!.match(/\d+/)![0]));
      const of = (s: string) => severities.filter((x) => x === s).length;
      expect(n).toEqual([
        severities.length,
        of("major"),
        of("average"),
        of("minor"),
      ]);
      for (const [k, b] of tabs.entries()) {
        fireEvent.click(b);
        expect(c.querySelectorAll(".rpt-ledger-row")).toHaveLength(n[k]!);
      }
      cleanup();
    },
  );
  const many = (n: [number, number, number], mates = 0) => [
    ...(["major", "average", "minor"] as const)
      .flatMap((s, k) => Array.from({ length: n[k]! }, () => s))
      .map((s, i) => ({ ...row(s, 30 * i), isOwner: true })),
    ...Array.from({ length: mates }, (_, i) => row("major", 30 * i)),
  ];
  it.each([
    [[1, 2, 0], "1 重大 · 2 一般", "1 Major · 2 Average"],
    [[0, 0, 3], "3 轻微", "3 Minor"],
    [[1, 1, 3], "1 重大 · 1 一般 · 3 轻微", "1 Major · 1 Average · 3 Minor"],
    [[0, 0, 0], "0 一般", "0 Average"],
  ] as [[number, number, number], string, string][])(
    "认得出录制者时顶部同样分三档,队友一段照旧:%j",
    (n, zh, en) => {
      expect(kpi(many(n), "zh", true)).toBe(zh);
      expect(kpi(many(n), "en", true)).toBe(en);
      expect(kpi(many(n, 2), "zh", true)).toBe(`${zh} · 队友 2`);
      expect(kpi(many(n, 2), "en", true)).toBe(`${en} · teammates 2`);
    },
  );
  it("性质:随机组合下,顶部每一档都等于卡片筛选条同一档", () => {
    let seed = 20270101;
    const rnd = (k: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % k;
    };
    const SEV = ["major", "average", "minor"];
    const words = {
      zh: ["重大", "一般", "轻微"],
      en: ["Major", "Average", "Minor"],
    };
    let split = 0;
    for (let round = 0; round < 60; round++) {
      let tS = 0;
      // gaps of 0-29 s: some rows join the moment before them, some do not
      const list = Array.from({ length: rnd(12) }, () => ({
        ...row(SEV[rnd(3)]!, (tS += rnd(30))),
        isOwner: rnd(3) > 0,
      }));
      for (const lang of ["zh", "en"] as const)
        for (const known of [true, false]) {
          const own = kpi(list, lang, known).split(
            / · (?:队友|teammates) /,
          )[0]!;
          const top = words[lang].map((w) =>
            Number(own.match(new RegExp(`(\\d+) ${w}`))?.[1] ?? 0),
          );
          const card = <MistakesCard mistakes={list} recorderKnown={known} />;
          const c = render(
            lang === "en" ? <LangProvider>{card}</LangProvider> : card,
          ).container;
          const tabs = [...c.querySelectorAll(".rpt-mistakes-filter button")]
            .slice(1)
            .map((b) => b.textContent);
          // an empty list has no filter bar
          if (list.length)
            expect(tabs).toEqual(words[lang].map((w, k) => `${w} ${top[k]}`));
          else expect(top).toEqual([0, 0, 0]);
          split += +(top[1]! > 0 && top[2]! > 0);
          cleanup();
        }
    }
    expect(split).toBeGreaterThan(20);
  });
  it("老文档没有这两个字段:和标明了的一样", () => {
    const strip = (s: StoredMatch) =>
      derive(s).map((m) => [m.detail, m.unitName, m.isOwner]);
    expect(strip(round({}))).toEqual(strip(round({ recorderSource: "flag" })));
  });
});

describe("死亡回顾里的「你」", () => {
  // the mate dies with the recorder's Pain Suppression never given
  const deathRound = (over: Partial<StoredMatch>) => {
    const s = round(over);
    const at = s.startTime + 40_000;
    const last10 = (x: { timestamp: number }) =>
      x.timestamp > at - 10_000 && x.timestamp < at;
    const dead = s.units[MATE.id]!;
    (dead.deaths as unknown[]).push({
      timestamp: at,
      eventName: "UNIT_DIED",
      spellId: 0,
      spellName: "",
      srcId: "",
      srcName: "",
      destId: dead.id,
      destName: dead.name,
      unconscious: false,
    });
    dead.advancedSamples.filter(last10).forEach((a, i, all) => {
      a.hp = Math.round(a.maxHp * (0.9 - (0.8 * i) / all.length));
    });
    const me = s.units[ME.id]!;
    me.casts = me.casts.filter((c) => !last10(c) && `${c.spellId}` !== "33206");
    return s;
  };
  it("录制者和那名施法者同名:按 GUID 认,卡和头条都不说「你」,泳道标在施法者那条", () => {
    const hunter = friends.find((u) => u !== ME && u !== MATE)!;
    const s = deathRound({ playerId: hunter.id, recorderSource: "flag" });
    s.units[hunter.id]!.name = "Alex";
    s.units[ME.id]!.name = "Alex";
    // the other Alex is found first by name
    s.units = { [hunter.id]: s.units[hunter.id]!, ...s.units };
    const recaps = deathRecapsOfLegacy(toLegacySafe(s), "zh").filter(
      (r) => r.unitId === MATE.id,
    );
    const ext = recaps[0]!.missedExternals.filter((m) => m.spellId === "33206");
    expect(ext.map((m) => [m.casterId, m.casterIsOwner])).toEqual([
      [ME.id, undefined],
    ]);
    // feasibility is read of the priest too, as when the names differ
    const apart = deathRecapsOfLegacy(
      toLegacySafe(deathRound({ playerId: hunter.id, recorderSource: "flag" })),
      "zh",
    ).find((r) => r.unitId === MATE.id)!;
    expect(ext.map((m) => m.couldGive)).toEqual([true]);
    expect(
      apart.missedExternals
        .filter((m) => m.spellId === "33206")
        .map((m) => m.couldGive),
    ).toEqual([true]);
    for (const el of [
      <DeathRecapCard key="c" recap={recaps[0]!} onClose={() => {}} />,
      <VerdictLine key="v" recap={recaps[0]!} onOpen={() => {}} />,
    ]) {
      const t = render(el).container.textContent!;
      cleanup();
      expect(t).toContain("Pain Suppression");
      expect(t).not.toMatch(YOU);
    }
    const lanes = laneNotesFromRecaps(
      recaps,
      0,
      new Map([["Alex", hunter.id]]),
    );
    const given = (id: string) =>
      (lanes[id] ?? []).filter((n) => n.spellName === "Pain Suppression")
        .length;
    expect([given(ME.id), given(hunter.id)]).toEqual([1, 0]);
  });
  it("认得出录制者才标,回退来的、有冲突的不标", () => {
    const marks = (over: Partial<StoredMatch>) =>
      deathRecapsOfLegacy(toLegacySafe(deathRound(over)), "zh").flatMap((r) =>
        r.missedExternals
          .filter((m) => m.casterName === ME.name)
          .map((m) => m.casterIsOwner),
      );
    const yes = marks({ recorderSource: "flag" });
    expect(yes.length).toBeGreaterThan(0);
    expect(new Set(yes)).toEqual(new Set([true]));
    for (const over of [
      { recorderSource: "fallback" },
      { recorderSource: "flag", recorderConflict: true },
    ] as const)
      expect(marks(over)).toEqual(yes.map(() => undefined));
  });
});

describe("两名友方同名,录制者排在后面", () => {
  const same = () => round({}, { [ME.id]: "Alex", [MATE.id]: "Alex" });
  it("本人区只有录制者的卡,「你」只在录制者的卡里", () => {
    const list = derive(same());
    for (const u of friends) {
      const rows = of(list, u.id);
      expect(rows.map((m) => m.type).sort()).toEqual([...TYPES].sort());
      expect(rows.map((m) => m.isOwner)).toEqual(rows.map(() => u === ME));
      for (const m of rows.filter((m) => m.type !== "cd-waste"))
        expect([m.type, YOU.test(m.detail)]).toEqual([m.type, u === ME]);
    }
  });
  it("别人的卡里点到的同名者,排除那张卡自己的主人后再认", () => {
    const s = same();
    const sync = (forId: string, holder: string) => {
      vi.spyOn(reportCandidates, "reportCandidates").mockImplementation(
        (_s, id) =>
          (id === forId
            ? [
                {
                  id: "missed-sync-window:Foe:1:60",
                  type: "missed-sync-window",
                  t: 60,
                  unitNames: ["Foe"],
                  facts: { t: "60", readyCds: `X (${holder}'s)` },
                },
              ]
            : []) as unknown as CandidateEvent[],
      );
      const [m] = deriveMistakesUncached(s, null, "en", null).filter(
        (q) => q.type === "missed-sync-window",
      );
      vi.restoreAllMocks();
      return m!.isOwner;
    };
    expect(sync(MATE.id, "Alex")).toBe(true); // the other Alex: the recorder
    expect(sync(ME.id, "Alex")).toBe(false); // the other Alex: the teammate
    const third = friends.find((u) => u !== ME && u !== MATE)!;
    expect(sync(third.id, "Alex")).toBe(false); // either: nobody is accused
  });
});
