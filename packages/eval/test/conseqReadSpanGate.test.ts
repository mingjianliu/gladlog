import {
  CONSEQ_READ_SPAN_LEGEND,
  conseqReadSpanNote,
} from "@gladlog/analysis/src/context/observedConsequences";

import {
  checkConseqHpStateConsistency,
  checkConseqReadSpan,
} from "../src/quality/promptQualityCheck";

// Advice repair 02 (C3): the gate reads the note back through the producer's
// own parser.
describe("门规:[CONSEQ] 被断行的 read for 说明", () => {
  const kicked = (note: string, lock = "5") =>
    `1:51  [CONSEQ]   friendly healer 2(RDruid) kicked (Cyclone; ${lock}s school lockout) → inside the lockout: no teammate dropped 10% or more (3(UDKnight) 70% → low 68% at 1:52)${note}`;

  it("生成侧写出的说明:通过", () => {
    for (const cut of [true, false])
      expect(
        checkConseqReadSpan([
          CONSEQ_READ_SPAN_LEGEND,
          kicked(conseqReadSpanNote(0.9, 5, cut)),
        ]),
      ).toEqual([]);
  });

  it("没有说明的 prompt 不要求图例", () => {
    expect(checkConseqReadSpan([kicked("")])).toEqual([]);
  });

  it("带说明却没有图例:判红", () => {
    expect(
      checkConseqReadSpan([kicked(conseqReadSpanNote(0.9, 5, true))]),
    ).toEqual(["[CONSEQ] 行带 read for,但没有印它的图例"]);
  });

  it("读的秒数不短于锁定:判红", () => {
    const f = checkConseqReadSpan([
      CONSEQ_READ_SPAN_LEGEND,
      kicked("; read for 5.0s of the 5s lockout — the round ended there"),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("不短于");
  });

  it("说明里的锁定秒数和行上印的不一致:判红", () => {
    const f = checkConseqReadSpan([
      CONSEQ_READ_SPAN_LEGEND,
      kicked("; read for 0.9s of the 4s lockout — the round ended there"),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("读不出");
  });

  it("原因不是生成侧的两种:判红", () => {
    const f = checkConseqReadSpan([
      CONSEQ_READ_SPAN_LEGEND,
      kicked("; read for 0.9s of the 5s lockout — nobody knows"),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("截止原因");
  });

  it("血量门规只查到写明的读数为止(下一次同系施法 1.0 秒后,第三秒的低读数不在行的说法里)", () => {
    const state = (t: string, f: string) =>
      `${t}  [STATE]   friends ${f} / enemies 4(AWarlock):90`;
    const ticks = [
      state("0:10", "1(HPriest):99 2(AWarrior):90"),
      state("0:11", "2(AWarrior):70"),
      state("0:12", "2(AWarrior):50"),
      state("0:13", "2(AWarrior):50"),
    ];
    const base =
      "0:10  [CONSEQ]   friendly healer 1(HPriest) kicked (Flash Heal; 6s school lockout) → inside the lockout: 2(AWarrior) 90% → low 70% at 0:10";
    // without the note the line claims the whole lockout: the 50 % is red
    expect(
      checkConseqHpStateConsistency([...ticks, base]).length,
    ).toBeGreaterThan(0);
    expect(
      checkConseqHpStateConsistency([
        ...ticks,
        base + conseqReadSpanNote(1, 6, false),
      ]),
    ).toEqual([]);
    // a note covering those seconds keeps them checked
    expect(
      checkConseqHpStateConsistency([
        ...ticks,
        base + conseqReadSpanNote(4, 6, false),
      ]).length,
    ).toBeGreaterThan(0);
  });

  it("说明出现在受控行上:判红", () => {
    const f = checkConseqReadSpan([
      CONSEQ_READ_SPAN_LEGEND,
      "1:43  [CONSEQ]   friendly healer 2(RDruid) in Fear for 3s → during it: 1(DWarlock) 93% → low 83% at 1:46; read for 0.9s of the 3s lockout — the round ended there",
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("读不出");
  });
});
