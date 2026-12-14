import { describe, expect, it } from "vitest";

import { auditCasts } from "../scripts/roundState/castAudit";

const healer = "Player-1-A";
const ally = "Player-1-B";
const other = "Player-1-C";
const opponent = "Player-1-D";
const otherHealer = "Player-1-E";
const start = Date.UTC(2026, 11, 13, 12);
const roster = [
  { id: healer, side: 0, healer: true },
  { id: ally, side: 0, healer: false },
  { id: other, side: 0, healer: false },
  { id: opponent, side: 1, healer: false },
  { id: otherHealer, side: 1, healer: true },
];

function row(
  ms: number,
  event: string,
  id: string,
  target = ally,
  suffix = "",
  actor = healer,
): string {
  const stamp = new Date(start + ms).toISOString().slice(11, 23);
  return `12/13/2026 ${stamp}+0  SPELL_${event},${actor},"actor",0x511,0x0,${target},"target",0x512,0x0,${id},"spell",0x2${suffix}`;
}

function advanced(id: string, cost: number): string {
  return `,${id},0000000000000000,559220,559220,2895,2784,924,2809,0,0,0,262500,262500,${cost},-581.70,4215.30,0,5.6452,298`;
}

function cast(
  ms: number,
  id: string,
  target = ally,
  cost: number | null = 5500,
  actor = healer,
): string {
  return row(
    ms,
    "CAST_SUCCESS",
    id,
    target,
    cost === null ? "" : advanced(actor, cost),
    actor,
  );
}

function buff(ms: number, id: string, target = ally): string {
  return row(ms, "AURA_APPLIED", id, target, ",BUFF");
}

type Evidence = Parameters<typeof auditCasts>[4][number];
function evidence(id: string, line: number, options: Partial<Evidence> = {}) {
  return { actor: healer, target: ally, id, line, observed: true, ...options };
}

function audit(lines: string[], shown: Evidence[] = [], duration = 30) {
  return auditCasts(lines, start, duration, roster, shown);
}

const missing = (line: number, spell: string, second: number) => ({
  rule: "missing-proven-friendly-cast",
  line,
  spell,
  second,
});

describe("auditCasts", () => {
  it("finds independent Dilation and Rescue successes during a Stasis release", () => {
    const lines = [
      row(1000, "AURA_REMOVED", "370562", healer, ",BUFF"),
      cast(1800, "357170"),
      buff(1850, "357170"),
      cast(2400, "370665", ally, 0),
      row(2400, "DISPEL", "370665", ally, ',853,"stun",0x2,DEBUFF'),
    ];
    expect(audit(lines)).toEqual([
      missing(1, "357170", 1.8),
      missing(3, "370665", 2.4),
    ]);
    expect(
      audit(lines, [
        evidence("357170", 1, { kind: "cast" }),
        evidence("370665", 3, { kind: "cast" }),
      ]),
    ).toEqual([]);
    expect(
      audit(lines, [
        evidence("357170", 2),
        evidence("370665", 3, { target: other }),
        evidence("370665", 3, { observed: false }),
      ]),
    ).toEqual(audit(lines));
  });

  it("requires the actual Rescue outcome on the right ally within the round", () => {
    expect(
      audit(
        [
          cast(1500, "370665", ally, 0),
          row(1500, "DISPEL", "370665", other, ',853,"stun",0x2,DEBUFF'),
          row(1500, "DISPEL", "370665", ally, ',853,"stun",0x2,BUFF'),
          cast(2100, "357170"),
          buff(2100, "357170"),
        ],
        [],
        2,
      ),
    ).toEqual([]);
    expect(
      audit([
        cast(1500, "370665", ally, 0),
        row(1500, "AURA_APPLIED", "370665", ally, ",DEBUFF"),
        buff(1513, "370666", healer),
      ]),
    ).toEqual([missing(0, "370665", 1.5)]);
  });

  it("audits friendly targets for either healer without using the enemy's raw aura", () => {
    expect(
      audit([
        cast(1000, "357170", opponent, 5500, otherHealer),
        row(1050, "AURA_APPLIED", "357170", opponent, ",BUFF", healer),
        cast(2000, "357170", opponent, 5500, otherHealer),
        row(2050, "AURA_APPLIED", "357170", opponent, ",BUFF", otherHealer),
        cast(3000, "357170", opponent),
        buff(3000, "357170", opponent),
      ]),
    ).toEqual([missing(2, "357170", 2)]);
  });

  it("tracks the actual Scales copy when the intended and actual ally differ", () => {
    const lines = [
      buff(999, "363916", healer),
      cast(1000, "363916", ally, 0),
      row(1000, "AURA_REFRESH", "363916", other, ",BUFF"),
    ];
    const entry = evidence("363916", 1, { kind: "cast" });
    expect(audit(lines)).toEqual([missing(1, "363916", 1)]);
    expect(audit(lines, [entry])).toEqual([
      {
        ...missing(1, "363916", 1),
        rule: "missing-effect-target",
        expected: other,
      },
    ]);
    expect(audit(lines, [{ ...entry, effectTargetId: ally }])).toEqual([
      {
        ...missing(1, "363916", 1),
        rule: "effect-target-mismatch",
        expected: other,
      },
    ]);
    expect(audit(lines, [{ ...entry, effectTargetId: other }])).toEqual([]);
  });

  it("abstains when Scales has no unique raw beneficiary or an outcome could belong to two casts", () => {
    const first = cast(1000, "363916", ally, 0);
    expect(audit([first, buff(1000, "363916", healer)])).toEqual([]);
    expect(
      audit([first, buff(1000, "363916", other), buff(1000, "363916", ally)]),
    ).toEqual([]);
    expect(
      audit([
        first,
        cast(1010, "363916", other, 0),
        buff(1015, "363916", ally),
      ]),
    ).toEqual([]);
  });

  it("flags just free Radiance as Evangelism's companion when paid Radiance shares the millisecond", () => {
    const lines = [
      row(1000, "CAST_START", "194509"),
      cast(2398, "194509", ally, 13500),
      row(2398, "CAST_START", "194509"),
      cast(2398, "194509", ally, 0),
      cast(2398, "472433", ally, 0),
    ];
    expect(
      audit(lines, [evidence("194509", 1), evidence("194509", 3)]),
    ).toEqual([
      {
        ...missing(3, "194509", 2.398),
        rule: "companion-as-active",
        expected: "472433",
      },
    ]);
    expect(
      audit(lines, [evidence("194509", 3, { kind: "companion" })]),
    ).toEqual([]);
  });

  it("does not infer a Radiance companion from another target, unknown costs or a completed bar", () => {
    expect(
      audit(
        [
          cast(1000, "194509", other, 0),
          cast(1001, "472433", ally, 0),
          cast(2000, "194509", ally, null),
          cast(2001, "472433", ally, 0),
          row(3000, "CAST_START", "194509"),
          cast(4000, "194509", ally, 0),
          cast(4001, "472433", ally, 0),
        ],
        [
          evidence("194509", 0, { target: other }),
          evidence("194509", 2),
          evidence("194509", 5),
        ],
      ),
    ).toEqual([]);
  });

  it("does not reuse a preceding Rejuvenation aura for Germination's 774 companion", () => {
    const lines = [
      buff(613, "774"),
      cast(999, "155777", ally, 0),
      cast(1000, "774", ally, 4725),
      buff(1001, "155777"),
    ];
    expect(audit(lines)).toEqual([]);
    expect(audit(lines, [evidence("774", 2)])).toEqual([
      {
        ...missing(2, "774", 1),
        rule: "companion-as-active",
        expected: "155777",
      },
    ]);
    expect(audit([...lines, buff(1002, "774")])).toEqual([
      missing(2, "774", 1),
    ]);
  });

  it("separates a proven Stasis replay, an unresolved free row and an independently paid press", () => {
    const lines = [
      buff(1000, "370537", healer),
      cast(2000, "366155"),
      row(2050, "AURA_REMOVED_DOSE", "370537", healer, ",BUFF,2"),
      cast(3000, "364343"),
      row(3050, "AURA_REMOVED_DOSE", "370537", healer, ",BUFF,1"),
      cast(4000, "374251"),
      row(4050, "AURA_REMOVED", "370537", healer, ",BUFF"),
      buff(4050, "370562", healer),
      row(7000, "AURA_REMOVED", "370562", healer, ",BUFF"),
      cast(7020, "366155", ally, 0),
      buff(7020, "366155"),
      cast(7380, "364343", other, 0),
      buff(7380, "364343", other),
      cast(7510, "360823", ally, 3500),
      row(7510, "DISPEL", "360823", ally, ',853,"stun",0x2,DEBUFF'),
    ];
    expect(audit(lines)).toEqual([
      { ...missing(11, "364343", 7.38), rule: "unresolved-stasis-cast" },
      missing(13, "360823", 7.51),
    ]);
  });

  it("corroborates a paid Blessing by its consumed enabling buff and the same recipient's Reversion", () => {
    const lines = [
      row(1000, "AURA_REMOVED", "1256579", healer, ",BUFF"),
      cast(1001, "1256581", ally, 3850),
      buff(1001, "366155"),
    ];
    expect(audit(lines)).toEqual([missing(1, "1256581", 1.001)]);
    expect(audit(lines.slice(1))).toEqual([]);
    expect(
      audit([...lines.slice(0, 2), cast(1001, "366155"), lines[2]!]),
    ).toEqual([missing(2, "366155", 1.001)]);
  });

  it("accepts positive direct healing after a completed cast bar", () => {
    expect(
      audit([
        row(1000, "CAST_START", "2061"),
        cast(2000, "2061", ally, 0),
        row(2001, "HEAL", "2061", ally, `${advanced(ally, 0)},70,100,0,30,nil`),
      ]),
    ).toEqual([missing(1, "2061", 2)]);
  });
});
