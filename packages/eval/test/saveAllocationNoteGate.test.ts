/**
 * `checkSaveAllocationNote` (user ruling 2026-12-27, advice repair question 9
 * "C"): a save-allocation note sits on a teammate's cd-hoarded row whose
 * `spentElsewhere` names the same save going to the presser, and keeps its
 * instants in order.
 */
import { describe, expect, it } from "vitest";

import { checkSaveAllocationNote } from "../src/quality/promptQualityCheck";

const ID = "cd-hoarded:Pal:Mate:65";
const MENU = (o: { unit?: string; own?: string; spent?: string } = {}) =>
  `  - id=${ID} type=cd-hoarded t=65.0s units=Mate facts={t=65, crisisUnit=${o.unit ?? "Mate"}, own=${o.own ?? "no"}, spentElsewhere=${o.spent ?? "Lay on Hands → Pal +2.0s"}}`;
const ROSTER = [
  `  <unit id="5" name="Pal" spec="Retribution Paladin" role="log owner">`,
  `  <unit id="6" name="Mate" spec="Holy Paladin" role="teammate">`,
];
const TICK = (mss: string, pal: number | string, mate: number | string) =>
  `${mss}  [STATE]  5(Ret):${pal}, 6(Holy):${mate}`;
const BODY =
  "`Pal` pressed `Lay on Hands` on `Pal` at 67s (2s after facts.t), not on `Mate`" +
  "; HP up to the press — `Pal`: lowest from 63.5s to the press 33% at 66.5s, 33% at the press; `Mate`: lowest from 63.5s to the press 24% at 66s" +
  "; self-saves just before the press, by the cooldown ledger — other than this one, `Pal`: `Divine Shield` ready (no earlier press logged); `Mate`: `Divine Shield` ready (no earlier press logged), `Divine Protection` cooldown not ready (last pressed 40.5s)" +
  "; Forbearance on `Mate` just before the press: none read" +
  "; presses of `Lay on Hands` the game refused after it: at 67.123s (123 ms after) — the log names no target for a refused press" +
  "; after the press, not known at the press — `Pal`: lowest from the press to 70s 80% at 68s; `Mate`: lowest from the press to 70s 6% at 67.5s, died at 69.2s (read to this response window's end)";
const NOTE = (body = BODY, id = ID) =>
  "Decision evidence " + JSON.stringify([id, "Save allocation — " + body]);
const ok = [...ROSTER, MENU(), NOTE()];

describe("checkSaveAllocationNote", () => {
  it("写对的说明通过；别的说明不看", () => {
    expect(checkSaveAllocationNote([...ok, TICK("1:06", 33, 24), TICK("1:08", 80, 6)])).toEqual([]);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), "Decision evidence " + JSON.stringify([ID, "Own reflect — x"])])).toEqual([]);
  });
  it("没有对应的行、行是本人自己的危机、点名的不是该行的危机单位、按键人不是录制者：红", () => {
    expect(checkSaveAllocationNote([...ROSTER, NOTE()])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU({ own: "yes" }), NOTE()])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU({ unit: "Third" }), NOTE()])).toHaveLength(1);
    expect(checkSaveAllocationNote([ROSTER[0]!.replace('"Pal"', '"Else"'), ROSTER[1]!, MENU(), NOTE()])).toHaveLength(1);
  });
  it("该行的 spentElsewhere 没有写这次技能给了按键人：红", () => {
    expect(checkSaveAllocationNote([...ROSTER, MENU({ spent: "Lay on Hands → Third +2.0s" }), NOTE()])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU({ spent: "Blessing of Protection → Pal +2.0s" }), NOTE()])).toHaveLength(1);
  });
  it("按键相对 facts.t 写错、时刻次序颠倒、被拒按键的毫秒数对不上：红", () => {
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("2s after facts.t", "1.96s after facts.t"))])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("33% at 66.5s", "33% at 67.4s"))])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("6% at 67.5s", "6% at 66.9s"))])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("died at 69.2s", "died at 70.5s"))])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("(123 ms after)", "(400 ms after)"))])).toHaveLength(1);
  });
  it("句子里换了单位或技能：自己的回读读不出，红", () => {
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("on `Pal` at 67s", "on `Mate` at 67s"))])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("presses of `Lay on Hands`", "presses of `Divine Shield`"))])).toHaveLength(1);
  });
  it("状态行低于印出的低点（低点之后 3 秒内、同一段内）：红；段外、0、dead 不比", () => {
    // Mate's before-low 24% at 66s: the 1:06 tick read a sample from 66s to the press
    expect(checkSaveAllocationNote([...ok, TICK("1:06", 33, 10)])).toHaveLength(1);
    // Pal's after-low 80% at 68s: the 1:08–1:10 ticks
    expect(checkSaveAllocationNote([...ok, TICK("1:09", 50, 6)])).toHaveLength(1);
    // the press's own second after the before-span, a dead / zero tick, a tick past the reading
    expect(checkSaveAllocationNote([...ok, TICK("1:07", 5, 5)])).toEqual([]);
    expect(checkSaveAllocationNote([...ok, TICK("1:09", 80, "dead"), TICK("1:10", 80, 0), TICK("1:12", 1, 1)])).toEqual([]);
  });
  it("名字里带逗号加空格（菜单里写成不换行空格）照常对得上", () => {
    const body = BODY.split("`Mate`").join("`Mate, Area 52`");
    expect(
      checkSaveAllocationNote([
        ROSTER[0]!, ROSTER[1]!.replace('"Mate"', '"Mate, Area 52"'),
        MENU({ unit: "Mate,\u00a0Area 52" }), NOTE(body),
      ]),
    ).toEqual([]);
  });
  it("codex round 1 #6：spentElsewhere 要整条对上——对象、技能、时刻", () => {
    // a name the presser's is only the start of
    expect(checkSaveAllocationNote([...ROSTER, MENU({ spent: "Lay on Hands → Paladin +2.0s" }), NOTE()])).toHaveLength(1);
    // another spell that also went to the presser
    const bop = BODY.split("`Lay on Hands`").join("`Blessing of Protection`");
    expect(
      checkSaveAllocationNote([...ROSTER, MENU({ spent: "Lay on Hands → Pal +2.0s; Blessing of Protection → Pal +2.0s" }), NOTE(bop)]),
    ).toHaveLength(1);
    // the entry is another press: 1 s before the crisis, the note's is 2 s after
    expect(checkSaveAllocationNote([...ROSTER, MENU({ spent: "Lay on Hands → Pal -1.0s" }), NOTE()])).toHaveLength(1);
    // codex round 2 #3: one second off is another press, for the dead-teammate part too
    expect(checkSaveAllocationNote([...ROSTER, MENU({ spent: "Lay on Hands → Pal +3.0s" }), NOTE()])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU({ spent: "Lay on Hands → Pal +2.1s" }), NOTE()])).toHaveLength(1);
    expect(
      checkSaveAllocationNote([
        ...ROSTER,
        MENU({ spent: "Lay on Hands → Pal +3.0s" }),
        NOTE("`Pal` pressed `Lay on Hands` on `Pal` at 67s (2s after facts.t); `Mate` had died at 66s, before the press: there was no choice between the two at this press"),
      ]),
    ).toHaveLength(1);
    // several entries, the right one among them
    expect(
      checkSaveAllocationNote([...ROSTER, MENU({ spent: "Blessing of Sacrifice → Third +0.5s; Lay on Hands → Pal +2.0s" }), NOTE()]),
    ).toEqual([]);
  });
  it("codex round 1 #6：写了自律挡住，可它在按键前就结束了：红", () => {
    const locked = BODY.replace("just before the press: none read", "just before the press: until 66.8s — `Lay on Hands` could not be cast on `Mate`");
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(locked)])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(locked.replace("until 66.8s", "until 80s"))])).toEqual([]);
  });
  it("codex round 1 #7：自保清单读回来核——上一次按键晚于这次按键、把这次的技能列进其他自保：红", () => {
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("last pressed 40.5s", "last pressed 68s"))])).toHaveLength(1);
    expect(
      checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("`Pal`: `Divine Shield` ready", "`Pal`: `Lay on Hands` ready"))]),
    ).toHaveLength(1);
  });
  it("codex round 1 #4：队友按键前已死的句子——死亡不晚于按键；晚于就红", () => {
    const dead = "`Pal` pressed `Lay on Hands` on `Pal` at 67s (2s after facts.t); `Mate` had died at 66s, before the press: there was no choice between the two at this press";
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(dead)])).toEqual([]);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(dead.replace("died at 66s", "died at 68s"))])).toHaveLength(1);
    // a death in the press's own millisecond, after the press row, is "died at" the press
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(BODY.replace("died at 69.2s", "died at 67s"))])).toEqual([]);
  });
  it("复核 86b3f2781：队友死在按键那一毫秒、先后不明的句子——时刻要等于按键时刻", () => {
    const body = (at: string) =>
      "`Pal` pressed `Lay on Hands` on `Pal` at 67s (2s after facts.t); `Mate` died at " + at +
      ", the press's own millisecond, and the log does not show which came first: whether there was a choice between the two at this press is not shown";
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(body("67s"))])).toEqual([]);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(body("66.9s"))])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(body("67.001s"))])).toHaveLength(1);
    // an instant that is not a number is not "the same instant" (review of 207e3a310)
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(body("67.0.0s"))]).length).toBeGreaterThan(0);
  });
  it("复核 86b3f2781：本人死亡注明先后不明时时刻要等于按键时刻；自律在而结束未读出的句子读得回", () => {
    const own = (at: string) =>
      BODY.replace("80% at 68s;", `80% at 68s, died at ${at} (the press's own millisecond; the log does not show which came first);`);
    expect(own("67s")).not.toBe(BODY);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(own("67s"))])).toEqual([]);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(own("68.5s"))])).toHaveLength(1);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(own("67.0.0s"))]).length).toBeGreaterThan(0);
    // the same words on the crisis unit's death are not this part's: unreadable
    const mate = BODY.replace("died at 69.2s", "died at 67s (the press's own millisecond; the log does not show which came first)");
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(mate)])).toHaveLength(1);
    const lock = BODY.replace("just before the press: none read", "just before the press: on, its end not read — `Lay on Hands` could not be cast on `Mate`");
    expect(lock).not.toBe(BODY);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(lock)])).toEqual([]);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(lock.replace("be cast on `Mate`;", "be cast on `Pal`;"))])).toHaveLength(1);
  });
  it("codex round 4：自律未读出的句子读得回、过门规", () => {
    const notRead = BODY.replace(
      "just before the press: none read",
      "just before the press: not read — the log does not show the order of its rows up to the press",
    );
    expect(notRead).not.toBe(BODY);
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(notRead)])).toEqual([]);
    // another wording in its place is not the note's grammar
    expect(checkSaveAllocationNote([...ROSTER, MENU(), NOTE(notRead.replace("not read —", "probably none —"))])).toHaveLength(1);
  });
});
