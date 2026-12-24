import { expect, it } from "vitest";

import { extraEffectWitnesses, havocBoltReceipts, lifebloomPurgeBlooms } from "../scripts/roundState/effectCoverageAudit";

const start = Date.UTC(2026, 11, 14, 12);
const targets = new Set(["target"]);
function aura(
  ms: number,
  event: string,
  spell: string,
  rest: string,
  actor = "caster",
) {
  return `12/14/2026 ${new Date(start + ms).toISOString().slice(11, 23)}+0  SPELL_${event},${actor},"",0x0,0x0,target,"",0x0,0x0,${spell},"",0x1,${rest}`;
}
const check = (raw: string[]) =>
  extraEffectWitnesses(raw, start, start + 30_000, targets);

it("reads raw aura kind and extra dispel id separately from the dispeller", () => {
  expect(
    check([
      aura(1000, "AURA_APPLIED", "102342", "BUFF"),
      aura(2000, "DISPEL", "370665", '102342,"Ironbark",0x8,BUFF', "dispeller"),
    ]),
  ).toEqual([
    {
      lane: "defense",
      kind: "dispel",
      line: 1,
      ms: start + 2000,
      id: "102342",
      target: "target",
      sources: ["caster"],
      expected: false,
    },
  ]);
});

it("abstains on more than one control source or another same-ms transition", () => {
  const a = aura(1000, "AURA_APPLIED", "118", "DEBUFF");
  const b = aura(1200, "AURA_APPLIED", "118", "DEBUFF", "caster2");
  const c = aura(
    2000,
    "AURA_BROKEN_SPELL",
    "118",
    '3044,"damage",0x1,DEBUFF',
    "breaker",
  );
  expect(check([a, b, c])[0]).toMatchObject({
    expected: null,
    why: "caster-not-unique",
  });
  expect(
    check([a, c, aura(2000, "AURA_APPLIED", "118", "DEBUFF")])[0],
  ).toMatchObject({
    expected: null,
    why: "another-same-ms-transition",
  });
});

it("checks a retained dose at its timestamp and never assumes a zero dose closed the aura", () => {
  expect(
    check([
      aura(1000, "AURA_APPLIED_DOSE", "102342", "BUFF,2"),
      aura(2000, "AURA_REMOVED_DOSE", "102342", "BUFF,1"),
      aura(2001, "AURA_REMOVED_DOSE", "102342", "BUFF,0"),
    ]).map(({ kind, expected }) => [kind, expected]),
  ).toEqual([
    ["retained-dose", true],
    ["retained-dose", true],
    ["dose-without-count", null],
  ]);
});

it("credits a same-ms close to the named removal in either line order", () => {
  const broken = aura(
    2000,
    "AURA_BROKEN_SPELL",
    "118",
    '3044,"Damage",0x1,DEBUFF',
    "breaker",
  );
  const removed = aura(2000, "AURA_REMOVED", "118", "DEBUFF", "caster2");
  const apply = aura(1000, "AURA_APPLIED", "118", "DEBUFF", "caster2");
  for (const [ends, closeLine] of [
    [[broken, removed], 2],
    [[removed, broken], 1],
  ] as const) {
    expect(
      check([apply, ...ends]).find((row) => row.kind === "broken"),
    ).toMatchObject({
      expected: false,
      sources: ["caster2"],
      closeLine,
    });
  }
  expect(
    check([
      apply,
      removed,
      broken,
      aura(2000, "AURA_APPLIED", "118", "DEBUFF", "caster2"),
    ]).find((row) => row.kind === "broken"),
  ).toMatchObject({ expected: null, why: "another-same-ms-transition" });
});

it("checks delayed damage breaks at the named removal boundary once", () => {
  const result = check([
    aura(1000, "AURA_APPLIED", "122", "DEBUFF"),
    aura(
      1800,
      "AURA_BROKEN_SPELL",
      "122",
      '3044,"Damage",0x1,DEBUFF',
      "breaker",
    ),
    aura(
      1900,
      "AURA_BROKEN_SPELL",
      "122",
      '3044,"Damage",0x1,DEBUFF',
      "breaker",
    ),
    aura(2150, "AURA_REMOVED", "122", "DEBUFF"),
  ]);
  expect(result).toEqual([
    {
      lane: "control",
      kind: "broken-tail",
      line: 1,
      closeLine: 3,
      ms: start + 2149,
      target: "target",
      id: "122",
      sources: ["caster"],
      expected: true,
    },
  ]);
});

it("reads consecutive same-ms break/remove packets by their named sources", () => {
  const hit = aura(
    2000,
    "AURA_BROKEN_SPELL",
    "122",
    '3044,"Damage",0x1,DEBUFF',
    "breaker",
  );
  const rows = check([
    aura(1000, "AURA_APPLIED", "122", "DEBUFF", "first"),
    aura(1050, "AURA_APPLIED", "122", "DEBUFF", "second"),
    hit,
    aura(2000, "AURA_REMOVED", "122", "DEBUFF", "first"),
    hit,
    aura(2000, "AURA_REMOVED", "122", "DEBUFF", "second"),
  ]);
  expect(rows.filter((row) => row.kind === "broken")).toMatchObject([
    { line: 2, closeLine: 3, sources: ["first"], expected: false },
    { line: 4, closeLine: 5, sources: ["second"], expected: false },
  ]);
});

it("recovers a defensive dispel and tail from the matching named close", () => {
  const rows = check([
    aura(1000, "AURA_APPLIED", "45438", "BUFF", "original"),
    aura(2000, "AURA_REMOVED", "45438", "BUFF", "original"),
    aura(2000, "DISPEL", "32375", '45438,"Ice Block",0x10,BUFF', "priest"),
  ]);
  expect(rows).toMatchObject([
    { kind: "paired-tail", line: 1, sources: ["original"], expected: true },
    {
      kind: "dispel",
      line: 2,
      closeLine: 1,
      sources: ["original"],
      expected: false,
    },
  ]);
});

it("uses an earlier unique control removal without relying on the dispeller as source", () => {
  const off = aura(2000, "AURA_REMOVED", "118", "DEBUFF", "original");
  const dispel = aura(
    2002,
    "DISPEL",
    "527",
    '118,"Polymorph",0x40,DEBUFF',
    "dispeller",
  );
  expect(check([off, dispel])).toMatchObject([
    {
      kind: "dispel",
      line: 1,
      closeLine: 0,
      sources: ["original"],
      expected: false,
    },
  ]);
  const competing = aura(1999, "AURA_REMOVED", "118", "DEBUFF", "second");
  expect(check([competing, off, dispel])).toMatchObject([
    { kind: "dispel", expected: null, why: "caster-not-unique" },
  ]);
});

it("uses the final same-source event only for the snapshot and keeps re-opened tails unresolved", () => {
  const cast = aura(1000, "AURA_APPLIED", "45438", "BUFF");
  const refresh = aura(2000, "AURA_REFRESH", "45438", "BUFF");
  const off = aura(2000, "AURA_REMOVED", "45438", "BUFF");
  expect(check([cast, refresh, off])).toMatchObject([
    { kind: "refresh", line: 1, closeLine: 2, expected: false },
  ]);
  expect(
    check([cast, off, aura(2000, "AURA_APPLIED", "45438", "BUFF")]),
  ).toMatchObject([
    {
      kind: "paired-tail",
      line: 1,
      expected: null,
      why: "another-same-ms-transition",
    },
  ]);
});

it("uses positive absorption by the exact holder-side shield to prove the millisecond before a reopen", () => {
  const read = (source: string, amount: number) =>
    check([
      aura(1000, "AURA_APPLIED", "108366", "BUFF", "owner"),
      aura(
        1999,
        "ABSORBED",
        "3044",
        `${source},"",0x0,0x0,108366,"Soul Leech",0x20,${amount},9,nil`,
        "attacker",
      ),
      aura(2000, "AURA_REMOVED", "108366", "BUFF", "owner"),
      aura(2000, "AURA_APPLIED", "108366", "BUFF", "owner"),
    ]);
  expect(read("owner", 3)).toMatchObject([
    {
      kind: "paired-tail",
      line: 2,
      ms: start + 1999,
      expected: true,
      supportLine: 1,
    },
  ]);
  expect(read("other", 3)[0]?.expected).toBeNull();
  expect(read("owner", 0)[0]?.expected).toBeNull();
});

it("checks a shield absorption before the logged death without spanning the death", () => {
  const died = (ms: number) =>
    `12/14/2026 ${new Date(start + ms).toISOString().slice(11, 23)}+0  UNIT_DIED,0000000000000000,nil,0x0,0x0,target,"",0x0,0x0,0`;
  const events = [
    aura(1000, "AURA_APPLIED", "108366", "BUFF", "owner"),
    aura(
      1999,
      "ABSORBED",
      "3044",
      'owner,"",0x0,0x0,108366,"Soul Leech",0x20,3,9,nil',
      "attacker",
    ),
    aura(2000, "AURA_REMOVED", "108366", "BUFF", "owner"),
  ];
  expect(check([...events, died(2000)])).toMatchObject([
    {
      kind: "paired-tail",
      line: 2,
      ms: start + 1999,
      expected: true,
      supportLine: 1,
    },
  ]);
  expect(check([...events.slice(0, 2), died(1999), events[2]!])).toMatchObject([
    { kind: "paired-tail", expected: null, why: "crosses-death" },
  ]);
  expect(check([events[0]!, events[2]!, died(2000)])).toMatchObject([
    { kind: "paired-tail", expected: null, why: "crosses-death" },
  ]);
});

const druid = "Player-1-1";
const recipient = "Player-1-2";
const purger = "Player-1-3";
const otherDruid = "Player-1-4";
function bloomRow(
  ms: number,
  event: string,
  actor: string,
  spell: number,
  tail: string,
  target = recipient,
) {
  const stamp = new Date(start + ms).toISOString().slice(11, 23);
  return `12/14/2026 ${stamp}+0  SPELL_${event},${actor},"",0x548,0,${target},"",0x511,0,${spell},"",0x1,${tail}`;
}
const removed = bloomRow(2000, "AURA_REMOVED", druid, 33763, "BUFF");
const purged = bloomRow(2000, "DISPEL", purger, 528, '33763,"Lifebloom",0x8,BUFF');
const healTail = `${recipient},${druid},500,500,100,100,100,0,0,0,2,50,100,0,0,0,0,0,1,100,100,0,0,nil`;
const bloom = (ms = 2000, actor = druid) =>
  bloomRow(ms, "HEAL", actor, 33778, healTail);
const periodic = bloomRow(2000, "PERIODIC_HEAL", druid, 774, healTail);
const receipt = (raw: string[], end = 30_000) =>
  lifebloomPurgeBlooms(raw, start, start + end, new Set([druid, otherDruid, recipient]));

it("links Lifebloom to a unique named removal and explicit dispel in either raw order", () => {
  expect(receipt([bloom(), removed, purged])).toEqual([
    { caster: druid, target: recipient, dispel: 2, removal: 1, bloom: 0 },
  ]);
  expect(receipt([purged, removed, bloom(2010)])).toEqual([
    { caster: druid, target: recipient, dispel: 0, removal: 1, bloom: 2 },
  ]);
  expect(receipt([removed, purged, bloom(), periodic])).toHaveLength(1);
});

it("requires a real Lifebloom purge, named removal, exact druid and recipient", () => {
  const otherPurge = bloomRow(2000, "DISPEL", purger, 528, '774,"Rejuvenation",0x8,BUFF');
  const otherTarget = bloomRow(2000, "HEAL", druid, 33778, healTail, otherDruid);
  for (const rows of [
    [removed, bloom()],
    [purged, bloom()],
    [removed, otherPurge, bloom()],
    [removed, purged, bloom(2011)],
    [removed, purged, bloom(2000, otherDruid)],
    [removed, purged, otherTarget],
  ])
    expect(receipt(rows)).toEqual([]);
  expect(receipt([removed, purged, bloom(2010)], 2010)).toEqual([]);
});

it("withholds the Lifebloom link when a competing action or ambiguous receipt is visible", () => {
  const refresh = bloomRow(2000, "AURA_REFRESH", druid, 33763, "BUFF");
  const otherRemoval = bloomRow(2000, "AURA_REMOVED", otherDruid, 33763, "BUFF");
  const stamp = new Date(start + 2000).toISOString().slice(11, 23);
  const death = `12/14/2026 ${stamp}+0  UNIT_DIED,0000000000000000,nil,0x0,0x0,${recipient},"",0x0,0x0,0`;
  for (const rows of [
    [removed, purged, periodic, bloom()],
    [removed, purged, refresh, bloom()],
    [removed, purged, death, bloom()],
    [removed, purged, bloom(), bloom(2001)],
    [removed, purged, bloom(), otherRemoval],
    [removed, purged, bloom(), purged],
  ])
    expect(receipt(rows)).toEqual([]);
  const secondPurge = bloomRow(
    2018, "DISPEL", purger, 528, '33763,"Lifebloom",0x8,BUFF',
  );
  const sharedRemoval = bloomRow(2009, "AURA_REMOVED", druid, 33763, "BUFF");
  expect(receipt([purged, sharedRemoval, bloom(2009), secondPurge])).toEqual([]);
});

const lock = "Player-1-10";
const boltPrimary = "Player-1-11";
const boltSecondary = "Player-1-12";
const otherLock = "Player-1-13";
const boltPlayers = new Set([lock, boltPrimary, boltSecondary, otherLock]);
const havocPress = bloomRow(100, "CAST_SUCCESS", lock, 80240, "", boltSecondary);
const mark = (ms: number, event = "AURA_APPLIED") =>
  bloomRow(ms, event, lock, 80240, "DEBUFF", boltSecondary);
const bolt = (ms: number, target = boltPrimary) =>
  bloomRow(ms, "CAST_SUCCESS", lock, 116858, "", target);
const impact = (ms: number, target: string, spell = 116858) =>
  bloomRow(ms, "DAMAGE", lock, spell, healTail, target);
const miss = (ms: number, actor: string, target: string, why: string) =>
  bloomRow(ms, "MISSED", actor, 116858, why + ",nil,0", target);
const havocCheck = (raw: string[], end = 10_000) =>
  havocBoltReceipts(raw, start, start + end, boltPlayers);

it("links a marked secondary outcome to one Chaos Bolt without changing its primary target", () => {
  const raw = [
    havocPress, mark(101), bolt(1000),
    miss(1900, lock, boltSecondary, "REFLECT"),
    impact(2100, boltPrimary), mark(5000, "AURA_REMOVED"),
  ];
  expect(havocCheck(raw)).toEqual([{
    caster: lock,
    havoc: 0,
    mark: 1,
    cast: 2,
    primary: { target: boltPrimary, line: 4, outcome: "damage" },
    secondary: { target: boltSecondary, line: 3, outcome: "REFLECT" },
  }]);
  expect(havocCheck([
    havocPress, mark(101), bolt(1000), miss(1700, lock, boltPrimary, "IMMUNE"),
    impact(1750, boltSecondary), mark(5000, "AURA_REMOVED"),
  ])).toMatchObject([{ primary: { outcome: "IMMUNE" }, secondary: { outcome: "damage" } }]);
});

it("requires a real closed same-target mark and excludes steal or stronger competing histories", () => {
  const finish = [bolt(1000), impact(1100, boltPrimary), impact(1300, boltSecondary), mark(5000, "AURA_REMOVED")];
  expect(havocCheck([havocPress, mark(101), ...finish])).toHaveLength(1);
  expect(havocCheck([
    havocPress, mark(101), mark(600, "AURA_REMOVED"), mark(601), ...finish,
  ])).toMatchObject([{ mark: 1 }]);
  const stolen = bloomRow(1050, "STOLEN", otherLock, 30449, '80240,"Havoc",0x20,DEBUFF', boltSecondary);
  for (const raw of [
    [mark(101), ...finish],
    [havocPress, mark(100, "AURA_REMOVED"), mark(101), ...finish],
    [havocPress, mark(101), mark(700, "AURA_REFRESH"), ...finish],
    [havocPress, mark(101), finish[0]!, stolen, ...finish.slice(1)],
    [havocPress, mark(101), ...finish.slice(0, 3)],
    [havocPress, mark(101), bolt(1000, boltSecondary), ...finish.slice(1)],
    [havocPress, mark(101), ...finish.slice(0, 2), impact(1300, boltSecondary, 434589), finish[3]!],
  ])
    expect(havocCheck(raw)).toEqual([]);
  expect(havocCheck([havocPress, mark(101), ...finish], 3400)).toEqual([]);
});

it("withholds competing in-flight parents and reflected returns", () => {
  const launch = [havocPress, mark(101), bolt(1000)];
  const results = [impact(1600, boltPrimary), impact(1900, boltSecondary), mark(5000, "AURA_REMOVED")];
  expect(havocCheck([...launch, bolt(1400, otherLock), ...results])).toEqual([]);
  expect(havocCheck([...launch, impact(1500, boltSecondary), ...results])).toEqual([]);
  const reflectedAtCaster = miss(1300, otherLock, lock, "REFLECT");
  expect(havocCheck([...launch, reflectedAtCaster, ...results])).toEqual([]);
  const reflectedOtherId = bloomRow(1300, "MISSED", otherLock, 11366, "REFLECT,nil,0", lock);
  expect(havocCheck([...launch, reflectedOtherId, ...results])).toHaveLength(1);
});
