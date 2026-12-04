import {
  absorbVictimsComplete,
  backfillAbsorbVictims,
} from "../src/shared/absorbVictimBackfill";
import { healStoredDoc } from "../src/shared/healStoredDoc";

// GH #256 Pa5 (pipeline T469): a document stored before 00ee71108 has absorb
// rows without `victimId`; raw.txt beside it still has each row's line.

const ATT = "Player-1-0000AAAA";
const VIC = "Player-1-0000BBBB";
const OWN = "Player-1-0000CCCC";
const T = "10/20/2026 02:37:58.805-4  ";
/** A spell-form SPELL_ABSORBED line (the real layout, names anonymized). */
const absorbed = (att: string, vic: string, shield: number, amt: number) =>
  `${T}SPELL_ABSORBED,${att},"${att === "0000000000000000" ? "nil" : "Att-Realm-US"}",0x548,0x80000000,${vic},"Vic-Realm-US",0x512,0x80000000,20271,"Judgment",0x2,${OWN},"Own-Realm-US",0x511,0x80000000,${shield},"Power Word: Shield",0x2,${amt},31797,1`;
const filler = `${T}SPELL_CAST_SUCCESS,${ATT},"Att-Realm-US",0x548,0x80000000,0000000000000000,nil,0x80000000,0x80000000,20271,"Judgment",0x2`;

/** A stored absorb row as the old parser wrote it: no victimId, params slimmed. */
const row = (lineIndex: number, shield: number, amt: number, att = ATT) => ({
  timestamp: 1,
  eventName: "SPELL_ABSORBED",
  spellId: shield,
  srcId: OWN,
  destId: att,
  absorbedAmount: amt,
  attackerId: att,
  params: [],
  lineIndex,
});

describe("吸收行补受害者(GH #256 Pa5)", () => {
  it("单场：按 lineIndex 读 raw.txt 那一行，填回受害者;攻击者与护盾所有者两份都填", () => {
    const r1 = row(1, 17, 500);
    const r1copy = row(1, 17, 500);
    const doc = {
      kind: "match",
      data: {
        units: { [ATT]: { absorbsIn: [r1] }, [OWN]: { absorbsOut: [r1copy] } },
      },
    };
    expect(absorbVictimsComplete(doc)).toBe(false);
    const raw = [filler, absorbed(ATT, VIC, 17, 500), filler].join("\n");
    const res = backfillAbsorbVictims(doc, raw);
    expect(res).toEqual({
      changed: true,
      complete: true,
      filled: 2,
      unresolved: 0,
    });
    expect(r1).toMatchObject({ victimId: VIC });
    expect(r1copy).toMatchObject({ victimId: VIC });
    expect(absorbVictimsComplete(doc)).toBe(true);
  });

  it("单排：第 k 轮的行号 = 前面各轮 linesTotal 之和 + lineIndex(按 sequenceNumber,不按数组顺序)", () => {
    const r0 = row(0, 17, 100);
    const r1 = row(1, 17, 200);
    const doc = {
      kind: "shuffle",
      data: {
        rounds: [
          // stored out of order on purpose
          {
            sequenceNumber: 1,
            linesTotal: 2,
            units: { [ATT]: { absorbsIn: [r1] } },
          },
          {
            sequenceNumber: 0,
            linesTotal: 3,
            units: { [ATT]: { absorbsIn: [r0] } },
          },
        ],
      },
    };
    const raw = [
      absorbed(ATT, "Player-1-0000DDDD", 17, 100), // round 0, line 0
      filler,
      filler,
      filler, // round 1, line 0
      absorbed(ATT, VIC, 17, 200), // round 1, line 1
    ].join("\n");
    const res = backfillAbsorbVictims(doc, raw);
    expect(res.complete).toBe(true);
    expect(r0).toMatchObject({ victimId: "Player-1-0000DDDD" });
    expect(r1).toMatchObject({ victimId: VIC });
  });

  it("行上攻击者是空 GUID、存档里是解析出的生物：护盾与吸收量对得上就填", () => {
    const creature = "Creature-0-1-2-3-163366-000000AAAA";
    const r = row(0, 357170, 1271, creature);
    const doc = { data: { units: { [creature]: { absorbsIn: [r] } } } };
    const res = backfillAbsorbVictims(
      doc,
      absorbed("0000000000000000", VIC, 357170, 1271),
    );
    expect(res.filled).toBe(1);
    expect(r).toMatchObject({ victimId: VIC });
  });

  it("全有或全无：有一行对不上，其余能对上的也不写(codex T469-1 #2)", () => {
    const good = row(0, 17, 500);
    const bad = row(1, 17, 500);
    const doc = { data: { units: { [ATT]: { absorbsIn: [good, bad] } } } };
    const raw = [absorbed(ATT, VIC, 17, 500), filler].join("\n");
    expect(backfillAbsorbVictims(doc, raw)).toEqual({
      changed: false,
      complete: false,
      filled: 0,
      unresolved: 1,
    });
    expect(good).not.toHaveProperty("victimId");
  });

  it("那一行对不上(事件、攻击者、护盾、吸收量任一不同)就不填，记 unresolved", () => {
    const rows = [
      row(0, 17, 500),
      row(1, 17, 500),
      row(2, 99, 500),
      row(3, 17, 501),
    ];
    const doc = { data: { units: { [ATT]: { absorbsIn: rows } } } };
    const raw = [
      filler, // not an absorb
      absorbed("Player-1-0000EEEE", VIC, 17, 500), // another attacker
      absorbed(ATT, VIC, 17, 500), // another shield
      absorbed(ATT, VIC, 17, 500), // another amount
    ].join("\n");
    const res = backfillAbsorbVictims(doc, raw);
    expect(res).toEqual({
      changed: false,
      complete: false,
      filled: 0,
      unresolved: 4,
    });
    for (const r of rows) expect(r).not.toHaveProperty("victimId");
  });

  it("没有 raw.txt 不动;已全部带受害者的文档不读 raw.txt、不改动", () => {
    const r = row(0, 17, 500);
    const doc = { data: { units: { [ATT]: { absorbsIn: [r] } } } };
    expect(backfillAbsorbVictims(doc, null)).toEqual({
      changed: false,
      complete: false,
      filled: 0,
      unresolved: 1,
    });
    const done = {
      data: {
        units: {
          [ATT]: { absorbsIn: [{ ...row(0, 17, 500), victimId: VIC }] },
        },
      },
    };
    const before = JSON.stringify(done);
    expect(backfillAbsorbVictims(done, "garbage")).toEqual({
      changed: false,
      complete: true,
      filled: 0,
      unresolved: 0,
    });
    expect(JSON.stringify(done)).toBe(before);
  });

  it("单排轮号不连续或缺 linesTotal:不填(行号无从算)", () => {
    const r = row(0, 17, 500);
    const doc = {
      data: {
        rounds: [{ sequenceNumber: 2, units: { [ATT]: { absorbsIn: [r] } } }],
      },
    };
    expect(backfillAbsorbVictims(doc, absorbed(ATT, VIC, 17, 500)).filled).toBe(
      0,
    );
    expect(r).not.toHaveProperty("victimId");
  });
});

describe("自愈一遍(healStoredDoc,GH #256 Pa5)", () => {
  const ATT2 = "Player-1-0000AAAA";
  it("吸收行都带受害者、也已带开局时刻的文档:不读 raw.txt、不改动", () => {
    const doc = {
      data: {
        statedStartTime: 1,
        units: {
          [ATT2]: {
            absorbsIn: [{ lineIndex: 0, attackerId: ATT2, victimId: "Player-1-0000BBBB" }],
          },
        },
      },
    };
    let reads = 0;
    const res = healStoredDoc(doc, () => {
      reads++;
      return "";
    });
    expect(reads).toBe(0);
    expect(res).toEqual({
      changed: false,
      statedComplete: true,
      lobbyComplete: true, // a match has no lobby (T446)
      absorbVictimsComplete: true,
    });
  });

  it("T446 的大厅补全也在这一遍里(唯一的自愈路径):shuffle 每回合写入序号 0 的开局时刻，不读 raw.txt", () => {
    const A = 1_800_000_000_000;
    const doc = {
      data: {
        rounds: [
          { sequenceNumber: 1, statedStartTime: A + 90_000, units: {} },
          { sequenceNumber: 0, statedStartTime: A, units: {} },
        ],
      },
    };
    let reads = 0;
    const res = healStoredDoc(doc, () => {
      reads++;
      return "";
    });
    expect(reads).toBe(0);
    expect(res.lobbyComplete).toBe(true);
    expect(res.changed).toBe(true);
    expect(
      doc.data.rounds.map(
        (r) => (r as { lobbyStatedStartTime?: number }).lobbyStatedStartTime,
      ),
    ).toEqual([A, A]);
  });

  it("缺受害者的老文档：读一次 raw.txt 填回;没有 raw.txt(null)则不动", () => {
    const mk = () => ({
      data: {
        statedStartTime: 1,
        units: {
          [ATT2]: {
            absorbsIn: [
              { lineIndex: 0, attackerId: ATT2, spellId: 17, absorbedAmount: 500 },
            ],
          },
        },
      },
    });
    const line = `10/20/2026 02:37:58.805-4  SPELL_ABSORBED,${ATT2},"A-R-US",0x548,0x0,Player-1-0000BBBB,"V-R-US",0x512,0x0,20271,"Judgment",0x2,Player-1-0000CCCC,"O-R-US",0x511,0x0,17,"Power Word: Shield",0x2,500,31797,1`;
    let reads = 0;
    const doc = mk();
    const res = healStoredDoc(doc, () => {
      reads++;
      return line;
    });
    expect(reads).toBe(1);
    expect(res).toMatchObject({ changed: true, absorbVictimsComplete: true });
    expect(doc.data.units[ATT2]!.absorbsIn[0]).toMatchObject({
      victimId: "Player-1-0000BBBB",
    });
    const noRaw = mk();
    expect(healStoredDoc(noRaw, null)).toMatchObject({
      changed: false,
      absorbVictimsComplete: false,
    });
    expect(noRaw.data.units[ATT2]!.absorbsIn[0]).not.toHaveProperty("victimId");
  });
});
