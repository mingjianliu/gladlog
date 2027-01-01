import { rendersOnCaster } from "@gladlog/analysis";

import { deriveCasts } from "../src/renderer/src/report/derive/casts";
import { loadMatchFixture } from "./fixtures/loadFixture";

describe("deriveCasts", () => {
  const m = loadMatchFixture();
  const anyPlayer = Object.values(m.units).find(
    (u) => u.kind === "Player" && u.casts.length > 0,
  )!;
  it("施法序列升序合并,数量=casts+petCasts", () => {
    const rows = deriveCasts(m, anyPlayer.id);
    expect(rows).toHaveLength(
      anyPlayer.casts.length + anyPlayer.petCasts.length,
    );
    for (let i = 1; i < rows.length; i++)
      expect(rows[i]!.t).toBeGreaterThanOrEqual(rows[i - 1]!.t);
    expect(rows.every((r) => r.spellName.length > 0)).toBe(true);
  });
  it("未知 unitId → 空数组", () => {
    expect(deriveCasts(m, "nope")).toEqual([]);
  });
  // GH #187: Evangelism writes its own Radiance row at its target just ahead
  // of the press; the lane shows the Evangelism press only (the prompt's
  // cast lines drop the same row through the same predicate)
  it("Evangelism 自带的真言术：耀不画成第二次按键,单独的耀照画", () => {
    const cast = (timestamp: number, spellId: number, destId = "P-2") => ({
      timestamp,
      spellId,
      spellName: `S${spellId}`,
      destId,
      destName: destId,
    });
    const src = {
      units: {
        "P-1": {
          casts: [
            cast(1_000, 194509),
            cast(1_001, 472433),
            cast(20_000, 194509),
            cast(40_000, 194509, "P-3"),
            cast(40_001, 472433, "P-2"),
          ],
          petCasts: [],
        },
      },
    };
    const rows = deriveCasts(src as never, "P-1");
    expect(rows.map((r) => [r.t, r.spellId])).toEqual([
      [1_001, 472433],
      [20_000, 194509],
      [40_000, 194509],
      [40_001, 472433],
    ]);
  });
  // T674 (codex 85-tk-L22-T674-1 #1, 4da68e83 r2 0:28.172): the Germination
  // row an Overgrowth bundle writes ahead of the Tree of Life press that
  // spent the buff is no press of its own in the lane
  it("keeps a later Germination press and omits the bundle copy", () => {
    const cast = (timestamp: number, spellId: number) => ({
      timestamp,
      spellId,
      spellName: `S${spellId}`,
      destId: "P-2",
      destName: "P-2",
    });
    const src = {
      units: {
        "P-1": {
          casts: [cast(28_172, 155777), cast(28_176, 33891), cast(37_000, 155777)],
          petCasts: [],
          auraEvents: [
            {
              timestamp: 28_173,
              eventName: "SPELL_AURA_REMOVED",
              spellId: 1301989,
              srcId: "P-1",
              destId: "P-1",
            },
          ],
        },
      },
    };
    expect(
      deriveCasts(src as never, "P-1").map((r) => [r.t, r.spellId]),
    ).toEqual([
      [28_176, 33891],
      [37_000, 155777],
    ]);
  });
});

// GH #244 / pipeline T534: the rows the game writes for a press already made
// (a swing, a charge's impact) are no action of their own in the lanes, and
// they no longer make the button's name read as tick spam. A deliberate
// later stage of a button stays.
describe("deriveCasts:自动效果行不画成动作(T534)", () => {
  const cast = (
    timestamp: number,
    spellId: number,
    spellName: string,
    destId = "E-1",
    lineIndex?: number,
  ) => ({ timestamp, spellId, spellName, destId, destName: destId, lineIndex });
  const lanes = (casts: ReturnType<typeof cast>[]) =>
    deriveCasts({ units: { "P-1": { casts, petCasts: [] } } } as never, "P-1");

  it("奥丁之怒:一次按键写四行,只画按键;五次按键在 GCD 泳道里全部保留", async () => {
    const { filterGcdNoise } =
      await import("../src/renderer/src/report/derive/casts");
    const press = (t: number) => [
      cast(t, 385059, "Odyn's Fury"),
      cast(t + 100, 385060, "Odyn's Fury"),
      cast(t + 200, 385061, "Odyn's Fury Off-Hand"),
      cast(t + 300, 385062, "Odyn's Fury"),
    ];
    const casts = [0, 45_000, 90_000, 135_000, 180_000].flatMap(press);
    const rows = lanes(casts);
    expect(rows.map((r) => r.spellId)).toEqual([
      385059, 385059, 385059, 385059, 385059,
    ]);
    expect(filterGcdNoise(rows)).toHaveLength(5);
    // what the lanes drew before: every row, and the lane then dropped the
    // whole name as tick spam
    const before = casts.map((c) => ({
      t: c.timestamp,
      spellId: c.spellId,
      spellName: c.spellName,
      targetName: "",
      byPet: false,
    }));
    expect(
      filterGcdNoise(before).filter((r) => r.spellId === 385059),
    ).toHaveLength(0);
  });
  it("狩猎:落地行 370966 不另画,不论记在按键前 1 ms 还是落在别的单位上", () => {
    expect(
      lanes([
        cast(10_000, 370965, "The Hunt", "E-1", 5),
        cast(10_400, 370966, "The Hunt", "E-1", 9),
      ]).map((r) => r.spellId),
    ).toEqual([370965]);
    expect(
      lanes([
        cast(9_999, 370966, "The Hunt", "E-1", 4),
        cast(10_000, 370965, "The Hunt", "E-1", 5),
      ]).map((r) => r.spellId),
    ).toEqual([370965]);
    expect(
      lanes([
        cast(10_000, 370965, "The Hunt", "E-1", 5),
        cast(10_875, 370966, "The Hunt", "E-2", 9),
      ]).map((r) => r.spellId),
    ).toEqual([370965]);
  });
  it("冠军之矛的再按 1271980 是玩家自己按的,照画", () => {
    expect(
      lanes([
        cast(1_000, 376079, "Champion's Spear"),
        cast(2_500, 1271980, "Champion's Spear"),
      ]).map((r) => r.spellId),
    ).toEqual([376079, 1271980]);
  });
});

describe("filterGcdNoise(GCD 泳道滤噪,2026-07-25 用户实测 44.5% 折叠)", () => {
  const row = (t: number, spellId: number, byPet = false) => ({
    t,
    spellId,
    spellName: `S${spellId}`,
    targetName: "",
    byPet,
  });
  it("分层否决:拒绝表丢、tick 刷屏丢、表外正常节奏保留", async () => {
    const { filterGcdNoise } =
      await import("../src/renderer/src/report/derive/casts");
    const rows = [
      // Rejection table (Devour 1217610, empirically auto-triggered in the
      // corpus) → dropped
      ...[0, 1500, 3000].map((t) => row(t, 1217610)),
      // Tick spam (300ms apart, below the GCD floor) → dropped at the physical
      // layer (whether or not it is in the table)
      ...[0, 300, 600, 900, 1200].map((t) => row(t, 2061)),
      // An off-table id at a normal GCD cadence → kept by default
      // (SkillLineAbility is incomplete)
      ...[0, 1500, 3000, 4500, 6000].map((t) => row(t, 999002)),
    ];
    const kept = filterGcdNoise(rows);
    expect(kept.every((r) => r.spellId === 999002)).toBe(true);
    expect(kept).toHaveLength(5);
  });
  it("双 id 交替刷屏(DH 吞噬型)按名聚合抓住", async () => {
    const { filterGcdNoise } =
      await import("../src/renderer/src/report/derive/casts");
    const mk = (t: number, spellId: number) => ({
      t,
      spellId,
      spellName: "Devour",
      targetName: "",
      byPet: false,
    });
    // Two in-table ids alternating, each 1200ms apart but 600ms once merged →
    // caught at the physical layer by NAME
    const rows = [0, 600, 1200, 1800, 2400, 3000].map((t, i) =>
      mk(t, i % 2 === 0 ? 2061 : 19750),
    );
    expect(filterGcdNoise(rows)).toHaveLength(0);
  });

  // pipeline T436 (codex 85-tk-L3-T436-1 #2, 96ada059 r0): a button's copy
  // rows are logged with it under its name; they are no keypress, and they
  // must not make the button look like tick spam
  it("永不算按键的行不参与同名频率:飞刃 337819 / 393035 不把按键 185123 折叠掉", async () => {
    const { filterGcdNoise } =
      await import("../src/renderer/src/report/derive/casts");
    const mk = (t: number, spellId: number) => ({
      t,
      spellId,
      spellName: "Throw Glaive",
      targetName: "",
      byPet: false,
    });
    const rows = [0, 9000, 18000, 27000, 36000]
      .flatMap((t) => [mk(t, 185123), mk(t, 337819), mk(t + 180, 393035)])
      .sort((a, b) => a.t - b.t);
    const kept = filterGcdNoise(rows);
    expect(kept.map((r) => r.spellId)).toEqual([
      185123, 185123, 185123, 185123, 185123,
    ]);
  });

  it("宠物填充剔除;curated 分类的宠物施法保留(断法 19647)", async () => {
    const { filterGcdNoise } =
      await import("../src/renderer/src/report/derive/casts");
    const rows = [
      row(0, 999003, true), // uncategorized pet filler
      row(1000, 19647, true), // Spell Lock, present in SPELL_CATEGORIES
    ];
    const kept = filterGcdNoise(rows);
    expect(kept.map((r) => r.spellId)).toEqual([19647]);
  });
  // pipeline T239: a personal defensive's cast row logs the caster's current
  // target (Survival of the Fittest → an enemy, 69915cc5 r1); the lane names
  // a target only where analysis says the destination is one
  it("只能给自己的防御技能不带施法行里的目标,其余照旧", () => {
    const cast = (timestamp: number, spellId: number, destId = "P-9") => ({
      timestamp,
      spellId,
      spellName: `S${spellId}`,
      destId,
      destName: destId === "P-9" ? "Enemy-Realm" : "Mate-Realm",
    });
    const player = (teamId: number, casts: unknown[] = []) => ({
      info: { teamId },
      casts,
      petCasts: [],
    });
    const src = {
      playerTeamId: 0,
      units: {
        "P-1": player(0, [
          cast(1_000, 264735), // Survival of the Fittest: personal
          cast(2_000, 122470), // Touch of Karma: pressed on an enemy
          cast(3_000, 33206), // Pain Suppression: an external
          cast(4_000, 116), // Frostbolt: no defensive
          cast(5_000, 33786), // Cyclone: a control
          cast(6_000, 421453), // Ultimate Penitence: its bolts go there
          cast(7_000, 264735, "P-2"), // …a teammate is no target of it either
          // Obsidian Scales: a talent puts it on an ally, never on an enemy
          cast(8_000, 363916),
          cast(9_000, 363916, "P-2"),
        ]),
        "P-2": player(0),
        "P-9": player(1),
      },
    } as never;
    expect(
      deriveCasts(src, "P-1").map((r) => [r.spellId, r.targetName]),
    ).toEqual([
      [264735, ""],
      [122470, "Enemy-Realm"],
      [33206, "Enemy-Realm"],
      [116, "Enemy-Realm"],
      [33786, "Enemy-Realm"],
      [421453, "Enemy-Realm"],
      [264735, ""],
      [363916, ""],
      [363916, "Mate-Realm"],
    ]);
    // the first leg is analysis's, the one the prompt's press lines read
    expect(rendersOnCaster("264735")).toBe(true);
    expect(rendersOnCaster("421453")).toBe(false);
  });
});

describe("天赋共享的墙:泳道箭头指向日志里真拿到副本的队友(T592,GH #252 C3)", () => {
  it("黑曜鳞片对着 A 放、副本落在 B → 箭头是 B;没落副本 → 不画目标", async () => {
    const real = (await import("./fixtures/real-match-sample.json"))
      .default as unknown as {
      playerTeamId: number;
      units: Record<
        string,
        {
          id: string;
          name: string;
          info?: { teamId: number };
          casts: Array<Record<string, unknown>>;
          auraEvents: Array<Record<string, unknown>>;
        }
      >;
    };
    const doc = structuredClone(real);
    const mates = Object.values(doc.units).filter(
      (u) => u.info?.teamId === doc.playerTeamId,
    );
    const [caster, aimed, got] = mates as [
      (typeof mates)[number],
      (typeof mates)[number],
      (typeof mates)[number],
    ];
    const t0 = Number(caster.casts[0]!.timestamp);
    const press = (t: number) => ({
      ...caster.casts[0],
      timestamp: t,
      eventName: "SPELL_CAST_SUCCESS",
      spellId: 363916,
      spellName: "Obsidian Scales",
      srcId: caster.id,
      srcName: caster.name,
      destId: aimed.id,
      destName: aimed.name,
    });
    caster.casts.push(press(t0 + 1_000), press(t0 + 60_000));
    caster.casts.sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
    // the first press's copy lands on `got`, 3 ms after the cast row; the
    // second press puts no copy anywhere
    got.auraEvents.push({
      timestamp: t0 + 1_003,
      eventName: "SPELL_AURA_APPLIED",
      spellId: 363916,
      spellName: "Obsidian Scales",
      srcId: caster.id,
      srcName: caster.name,
      destId: got.id,
      destName: got.name,
      auraType: "BUFF",
      amount: null,
    });
    const scales = deriveCasts(doc as never, caster.id).filter(
      (r) => r.spellId === 363916,
    );
    expect(scales.map((r) => r.targetName)).toEqual([got.name, ""]);
  });
});
