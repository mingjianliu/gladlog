import {
  defensiveAvailableRefusedNote,
  rejectRunTouchesLethalWindow,
} from "@gladlog/analysis/src/utils/deathOutcomeAnalysis";
import { describe, expect, it } from "vitest";

import {
  checkDefensiveAvailableRefusedNote,
} from "../src/quality/promptQualityCheck";

const OWNER = `  <unit id="1" name="P3" spec="Windwalker Monk" role="log owner">`;
const avail = (mss: string, who: string, spell: string, free?: string, note = "") =>
  `${mss}  [DEFENSIVE AVAILABLE]  ${who}: ${spell} available but unused${free ? ` (free to press it for the last ${free}s before the death)` : ""}${note}`;
/**
 * `checkDefensiveAvailableRefusedNote` (advice repair, solo-shuffle order
 * N3): the log owner's `[DEFENSIVE AVAILABLE]` line and the `[REJECTED]`
 * lines of that button in the death's lethal window agree, both ways.
 */
describe("checkDefensiveAvailableRefusedNote", () => {
  const LOH = "Lay on Hands";
  const LOS = "target not in line of sight";
  const rej = (mss: string, spell: string, n: number, span = "", why = LOS) => `${mss}  [REJECTED]   your ${spell} ×${n} — ${why}${span}`;
  const R = (atMss: string, count: number, spellName = LOH, why = LOS) => defensiveAvailableRefusedNote([{ atMss, spellName, count, why }]);
  const run = checkDefensiveAvailableRefusedNote;

  it("同秒有被拒行而这一行没提:红(7d64bd8a 第 4 轮的形状)", () => {
    const f = run([OWNER, rej("0:55", LOH, 2, " (0:55–0:56)"), avail("0:55", "1(HPaladin)", LOH, "1.0")]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("no word of the [REJECTED] line at 0:55 (×2 — target not in line of sight)");
  });
  it("提了、而且那条被拒行在:绿;放在 pressed at 注记前也绿", () => {
    expect(run([OWNER, rej("0:55", LOH, 2, " (0:55–0:56)"), avail("0:55", "1(HPaladin)", LOH, "1.0", R("0:55", 2))])).toEqual([]);
    expect(
      run([OWNER, rej("0:55", LOH, 2), avail("0:55", "1(HPaladin)", LOH, "1.0", R("0:55", 2) + " — pressed at 0:40: unused here is a further use the cooldown ledger reads as left after that press")]),
    ).toEqual([]);
  });
  it("注记点的被拒行不在、次数不对、技能名不对:红", () => {
    expect(run([OWNER, avail("0:55", "1(HPaladin)", LOH, "1.0", R("0:55", 2))])[0]).toContain("that is not in the timeline");
    expect(run([OWNER, rej("0:55", LOH, 3), avail("0:55", "1(HPaladin)", LOH, undefined, R("0:55", 2))]).join("\n")).toContain("that is not in the timeline");
    expect(run([OWNER, rej("0:55", "Divine Shield", 2), avail("0:55", "1(HPaladin)", LOH, undefined, R("0:55", 2))])[0]).toContain("that is not in the timeline");
    // the reason is part of what the note quotes
    expect(run([OWNER, rej("0:55", LOH, 2, "", "out of range"), avail("0:55", "1(HPaladin)", LOH, undefined, R("0:55", 2))]).join("\n")).toContain("that is not in the timeline");
  });
  it("致命窗:死亡秒 = 这一行 + 1;窗外的被拒不要求提,提了就红", () => {
    // death at 0:56 → the window is 0:51–0:56 on the printed seconds
    expect(run([OWNER, rej("0:50", LOH, 2), avail("0:55", "1(HPaladin)", LOH)])).toEqual([]);
    expect(run([OWNER, rej("0:57", LOH, 2), avail("0:55", "1(HPaladin)", LOH)])).toEqual([]);
    expect(run([OWNER, rej("0:51", LOH, 1), avail("0:55", "1(HPaladin)", LOH)])).toHaveLength(1);
    expect(run([OWNER, rej("0:56", LOH, 1), avail("0:55", "1(HPaladin)", LOH)])).toHaveLength(1);
    // a run that began earlier and ran into the window counts by its span
    expect(run([OWNER, rej("0:40", LOH, 5, " (0:40–0:52)"), avail("0:55", "1(HPaladin)", LOH)])).toHaveLength(1);
    expect(run([OWNER, rej("0:40", LOH, 5, " (0:40–0:52)"), avail("0:55", "1(HPaladin)", LOH, undefined, R("0:40", 5))])).toEqual([]);
    expect(run([OWNER, rej("0:50", LOH, 2), avail("0:55", "1(HPaladin)", LOH, undefined, R("0:50", 2))])[0]).toContain("outside the lethal window");
  });
  it("两段都在窗内:少提一段红,都提绿", () => {
    const both = defensiveAvailableRefusedNote([
      { atMss: "0:52", spellName: LOH, count: 1, why: LOS },
      { atMss: "0:55", spellName: LOH, count: 2, why: LOS },
    ]);
    expect(run([OWNER, rej("0:52", LOH, 1), rej("0:55", LOH, 2), avail("0:55", "1(HPaladin)", LOH, undefined, R("0:55", 2))])).toHaveLength(1);
    expect(run([OWNER, rej("0:52", LOH, 1), rej("0:55", LOH, 2), avail("0:55", "1(HPaladin)", LOH, undefined, both)])).toEqual([]);
  });
  it("别人的行:日志里只有记录者的被拒,不要求提;提了红", () => {
    expect(run([OWNER, rej("0:55", LOH, 2), avail("0:55", "2(HPaladin)", LOH)])).toEqual([]);
    expect(run([OWNER, rej("0:55", LOH, 2), avail("0:55", "2(HPaladin)", LOH, undefined, R("0:55", 2))])[0]).toContain("only the log owner's");
  });
  it("别的技能的被拒不算", () => {
    expect(run([OWNER, rej("0:55", "Divine Shield", 2), avail("0:55", "1(HPaladin)", LOH)])).toEqual([]);
  });
  it("0:00 的行:死亡在第 0 秒或第 1 秒,两种都成立的才判(复核第 1 轮 #3)", () => {
    // refused at 0:00 is inside the window either way
    expect(run([OWNER, rej("0:00", LOH, 2), avail("0:00", "1(HPaladin)", LOH)])).toHaveLength(1);
    expect(run([OWNER, rej("0:00", LOH, 2), avail("0:00", "1(HPaladin)", LOH, undefined, R("0:00", 2))])).toEqual([]);
    // refused at 0:01: in the window only if the death is in second 1 — not asked for, not refused
    expect(run([OWNER, rej("0:01", LOH, 2), avail("0:00", "1(HPaladin)", LOH)])).toEqual([]);
    expect(run([OWNER, rej("0:01", LOH, 2), avail("0:00", "1(HPaladin)", LOH, undefined, R("0:01", 2))])).toEqual([]);
    // refused at 0:40 is outside either way
    expect(run([OWNER, rej("0:40", LOH, 2), avail("0:00", "1(HPaladin)", LOH, undefined, R("0:40", 2))])[0]).toContain("outside the lethal window");
    // the lines share one death second: two refusals at 0:01 are both owed (death in second 1) or both outside (second 0) — one named is wrong either way (复核第 2 轮 #3)
    const two = [rej("0:01", LOH, 1, "", "out of range"), rej("0:01", LOH, 1)];
    expect(run([OWNER, ...two, avail("0:00", "1(HPaladin)", LOH, undefined, R("0:01", 1, LOH, "out of range"))])).toHaveLength(1);
    expect(run([OWNER, ...two, avail("0:00", "1(HPaladin)", LOH)])).toEqual([]);
    expect(
      run([
        OWNER,
        ...two,
        avail("0:00", "1(HPaladin)", LOH, undefined, defensiveAvailableRefusedNote([
          { atMss: "0:01", spellName: LOH, count: 1, why: "out of range" },
          { atMss: "0:01", spellName: LOH, count: 1, why: LOS },
        ])),
      ]),
    ).toEqual([]);
  });
  it("被拒行带时段时读的是时段的终点(复核第 2 轮 #1)", () => {
    // death at 0:56 → window 0:51–0:56: a run 0:48–0:49 is outside it
    expect(run([OWNER, rej("0:48", LOH, 2, " (0:48–0:49)", "out of range"), avail("0:55", "1(HPaladin)", LOH)])).toEqual([]);
    expect(
      run([OWNER, rej("0:48", LOH, 2, " (0:48–0:49)", "out of range"), avail("0:55", "1(HPaladin)", LOH, undefined, R("0:48", 2, LOH, "out of range"))])[0],
    ).toContain("outside the lethal window");
    // death at 1:05 → window 1:00–1:05: a run 1:00–1:01 is inside it
    expect(run([OWNER, rej("1:00", LOH, 2, " (1:00–1:01)"), avail("1:04", "1(HPaladin)", LOH, undefined, R("1:00", 2))])).toEqual([]);
    expect(run([OWNER, rej("1:00", LOH, 2, " (1:00–1:01)"), avail("1:04", "1(HPaladin)", LOH)])).toHaveLength(1);
    // a span that crosses the minute, and a reason that itself ends with a parenthesis
    expect(run([OWNER, rej("0:58", LOH, 3, " (0:58–1:02)", "vision obscured (Smoke Bomb)"), avail("1:04", "1(HPaladin)", LOH)])).toHaveLength(1);
    expect(
      run([
        OWNER,
        rej("0:58", LOH, 3, " (0:58–1:02)", "vision obscured (Smoke Bomb)"),
        avail("1:04", "1(HPaladin)", LOH, undefined, R("0:58", 3, LOH, "vision obscured (Smoke Bomb)")),
      ]),
    ).toEqual([]);
    expect(run([OWNER, rej("0:58", LOH, 3, " (0:58–0:59)", "vision obscured (Smoke Bomb)"), avail("1:04", "1(HPaladin)", LOH)])).toEqual([]);
  });
  it("扫一遍时段和死亡秒:门规的结论和分析侧的判据逐格一致", () => {
    const mss = (t: number) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
    let checked = 0;
    for (const lineSec of [12, 55, 59, 64, 119]) {
      for (let from = lineSec - 9; from <= lineSec + 3; from++) {
        for (const len of [0, 1, 2, 4, 61]) {
          const to = from + len;
          const span = len > 0 ? ` (${mss(from)}–${mss(to)})` : "";
          const owed = rejectRunTouchesLethalWindow(from, to, lineSec + 1);
          const r = rej(mss(from), LOH, 2, span);
          const bare = run([OWNER, r, avail(mss(lineSec), "1(HPaladin)", LOH)]);
          const noted = run([OWNER, r, avail(mss(lineSec), "1(HPaladin)", LOH, undefined, R(mss(from), 2))]);
          expect([from, to, lineSec, bare.length]).toEqual([from, to, lineSec, owed ? 1 : 0]);
          expect([from, to, lineSec, noted.length]).toEqual([from, to, lineSec, owed ? 0 : 1]);
          checked++;
        }
      }
    }
    expect(checked).toBe(325);
  });
  it("注记要整段读得回:多出一段读不出的引用就红(复核第 2 轮 #2)", () => {
    const f = run([
      OWNER,
      rej("0:55", LOH, 1, "", "out of range"),
      avail("0:55", "1(HPaladin)", LOH, undefined, `${R("0:55", 1, LOH, "out of range")} and the 0:40 [REJECTED] line (Fake ×2)`),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("does not read back");
    expect(run([OWNER, rej("0:55", LOH, 1), avail("0:55", "1(HPaladin)", LOH, undefined, " — pressed and refused: see below")])[0]).toContain("does not read back");
    expect(run([OWNER, rej("0:55", LOH, 1), avail("0:55", "1(HPaladin)", LOH, undefined, `${R("0:55", 1)}, twice`)])[0]).toContain("does not read back");
  });
  it("同秒、同次数的两段:按原因一一对上,窗内那段被点到就绿(复核第 1 轮 #1)", () => {
    // death at 0:56 → window 0:51–0:56; the range run ends at 0:50, the sight run runs to 0:51
    const two = [rej("0:50", LOH, 2, "", "out of range"), rej("0:50", LOH, 2, " (0:50–0:51)")];
    expect(run([OWNER, ...two, avail("0:55", "1(HPaladin)", LOH, undefined, R("0:50", 2))])).toEqual([]);
    expect(run([OWNER, ...two, avail("0:55", "1(HPaladin)", LOH)])).toHaveLength(1);
    expect(run([OWNER, ...two, avail("0:55", "1(HPaladin)", LOH, undefined, R("0:50", 2, LOH, "out of range"))]).join("\n")).toContain("outside the lethal window");
    // two runs in the window, same second and count, different reasons: naming one leaves the other owed
    const both = [rej("0:55", LOH, 1, "", "out of range"), rej("0:55", LOH, 1)];
    expect(run([OWNER, ...both, avail("0:55", "1(HPaladin)", LOH, undefined, R("0:55", 1))])).toHaveLength(1);
    expect(
      run([
        OWNER,
        ...both,
        avail("0:55", "1(HPaladin)", LOH, undefined, defensiveAvailableRefusedNote([
          { atMss: "0:55", spellName: LOH, count: 1, why: "out of range" },
          { atMss: "0:55", spellName: LOH, count: 1, why: LOS },
        ])),
      ]),
    ).toEqual([]);
    // the same line named twice is one line short
    expect(
      run([
        OWNER,
        rej("0:55", LOH, 1),
        avail("0:55", "1(HPaladin)", LOH, undefined, defensiveAvailableRefusedNote([
          { atMss: "0:55", spellName: LOH, count: 1, why: LOS },
          { atMss: "0:55", spellName: LOH, count: 1, why: LOS },
        ])),
      ]).join("\n"),
    ).toContain("or is named twice");
  });
  it("点的是别的技能的被拒行:自己这个技能的那条仍然欠着(复核第 1 轮 #2)", () => {
    const f = run([
      OWNER,
      rej("0:55", LOH, 1, "", "out of range"),
      rej("0:55", "Holy Shock", 1, "", "out of range"),
      avail("0:55", "1(HPaladin)", LOH, undefined, R("0:55", 1, "Holy Shock", "out of range")),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("no word of the [REJECTED] line at 0:55");
  });
  it("带「(on an ally — …)」说明的行照样读出技能名", () => {
    const line = `0:55  [DEFENSIVE AVAILABLE]  1(HPaladin): ${LOH} (on an ally — talent) available but unused`;
    expect(run([OWNER, rej("0:55", LOH, 2), line])).toHaveLength(1);
    expect(run([OWNER, rej("0:55", LOH, 2), line + R("0:55", 2)])).toEqual([]);
  });
});
