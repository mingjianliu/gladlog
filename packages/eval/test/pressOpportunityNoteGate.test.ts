/**
 * `checkPressOpportunityNote` (user rulings 2026-12-26, advice repair
 * questions 10 C and 18 B): a press-opportunity note beside an
 * `external-unused` row is one unbroken reading of the seconds it names.
 */
import { describe, expect, it } from "vitest";

import { checkPressOpportunityNote } from "../src/quality/promptQualityCheck";

const ID = "external-unused:5:6:94";
const MENU = (victim = "Mate") =>
  `  - id=${ID} type=external-unused t=94.3s units=Pal/Mate facts={t=94.3, victim=${victim}, owner=Pal, external=Blessing of Spellwarding, freeGapS=3.6}`;
const ROSTER = [
  `  <unit id="5" name="Pal" spec="Retribution Paladin" role="log owner">`,
  `  <unit id="6" name="Mate" spec="Devastation Evoker" role="teammate">`,
];
const TICK = (mss: string, pal: number | string, mate: number | string) =>
  `${mss}  [STATE]  5(Ret):${pal}, 6(Dev):${mate}`;
const HEAD =
  "`Blessing of Spellwarding` for `Mate` from 84.375s to the lethal hit at 94.343s (death row 94.375s), by what the log shows of whether `Pal` could have pressed it at each moment: a computed gap is time outside every restriction and hand state read here and not a showing that a press would have come in time, an exchange gives up the press it names";
const CLAUSES = [
  "84.375s–88.133s (3.758s) computed gap — [STATE] snapshots from before it, not the HP at its start: `Mate` 48% on the 1:24 tick, `Pal` 73% on the 1:24 tick, and inside the gap `Mate` read lowest 26% at 87.968s",
  "88.133s `Pal` pressed Hammer of Justice on `Foe` — an exchange: `Blessing of Spellwarding` here would have been in its place (`Mate` 43% and `Pal` 77% at the press)",
  "88.133s–88.883s (0.75s) no added press — global cooldown of Hammer of Justice",
  "88.883s–89.11s (0.227s) unknown — the global cooldown of Hammer of Justice runs 0.75 to 1.5 s and the log does not say when it ended",
  "89.11s–90.726s (1.616s) not feasible — `Pal` could not press it (control or a lockout)",
  "90.726s–93.236s (2.51s) computed gap — [STATE] snapshots from before it, not the HP at its start: `Mate` 63% on the 1:30 tick, `Pal` 71% on the 1:30 tick, and inside the gap `Mate` read lowest 53% at 93.215s",
  "93.236s `Pal` pressed Eternal Flame on `Pal` — an exchange: `Blessing of Spellwarding` here would have been in its place (`Mate` 53% and `Pal` 50% at the press, its own heal of +114759 HP on `Pal` given up)",
  "93.236s–93.986s (0.75s) no added press — global cooldown of Eternal Flame",
  "93.986s–94.343s (0.357s) unknown — the global cooldown of Eternal Flame runs 0.75 to 1.5 s and the log does not say when it ended",
  "94.343s the lethal hit",
];
const note = (clauses: string[] = CLAUSES, head = HEAD) =>
  "Press opportunities — " + [head, ...clauses].join("; ");
const STRETCH = (casts: string) =>
  `Behind facts.freeGapS — the stretch is 90.726s to 94.375s, time outside the restrictions the log shows on Blessing of Spellwarding, not time shown free for a press; in it successful casts by Pal: ${casts}, each on the global cooldown Blessing of Spellwarding shares; no use of Blessing of Spellwarding by Pal is logged before the death: off cooldown is the cooldown ledger's reading, no cast shows it`;
const EVID = (...notes: string[]) => "Decision evidence " + JSON.stringify([ID, ...notes]);
const TICKS = [TICK("1:24", 73, 48), TICK("1:28", 77, 26), TICK("1:30", 71, 63), TICK("1:33", 50, 55)];
const run = (clauses?: string[], o: { head?: string; menu?: string; ticks?: string[]; stretch?: string } = {}) =>
  checkPressOpportunityNote([
    ...ROSTER,
    o.menu ?? MENU(),
    ...(o.ticks ?? TICKS),
    EVID(...(o.stretch ? [o.stretch] : []), note(clauses, o.head)),
  ]);
const swap = (i: number, text: string) => CLAUSES.map((c, k) => (k === i ? text : c));

describe("checkPressOpportunityNote", () => {
  it("写对的说明通过；别的说明不看", () => {
    expect(run()).toEqual([]);
    expect(checkPressOpportunityNote([...ROSTER, MENU(), EVID("Behind facts.freeGapS — x")])).toEqual([]);
  });
  it("没有对应的行、点名的不是该行的死者：红", () => {
    expect(checkPressOpportunityNote([...ROSTER, EVID(note())])).toHaveLength(1);
    expect(run(undefined, { menu: MENU("Third") })).toHaveLength(1);
  });
  it("起点不是死亡行前 10 秒、致命伤晚于死亡行、结尾不是致命伤：红", () => {
    expect(run(swap(0, CLAUSES[0]!.replace("84.375s–", "85.375s–").replace("(3.758s)", "(2.758s)")), { head: HEAD.replace("from 84.375s", "from 85.375s") }).some((f) => f.includes("10 s before"))).toBe(true);
    expect(run(undefined, { head: HEAD.replace("death row 94.375s", "death row 94.3s") }).some((f) => f.includes("out of order"))).toBe(true);
    expect(run(CLAUSES.slice(0, -1)).some((f) => f.includes("does not close"))).toBe(true);
    expect(run(swap(9, "94.3s the lethal hit")).some((f) => f.includes("does not close"))).toBe(true);
  });
  it("各段不相接、漏了一段、印出的长度不对：红", () => {
    expect(run(CLAUSES.filter((_, i) => i !== 4)).some((f) => f.includes("was due"))).toBe(true);
    expect(run(swap(2, CLAUSES[2]!.replace("(0.75s)", "(0.8s)"))).some((f) => f.includes("prints 0.8s"))).toBe(true);
    expect(run(swap(8, CLAUSES[8]!.replace("–94.343s (0.357s)", "–94.2s (0.214s)"))).some((f) => f.includes("not at the lethal hit"))).toBe(true);
  });
  it("读不出的分句：红", () => {
    expect(run(swap(4, "89.11s–90.726s (1.616s) probably fine")).some((f) => f.includes("cannot be read"))).toBe(true);
  });
  it("按键在致命伤之后、换键落在推算空档里或空档开头：红", () => {
    expect(run(swap(6, CLAUSES[6]!.replace("93.236s `Pal`", "94.35s `Pal`"))).some((f) => f.includes("outside"))).toBe(true);
    expect(run(swap(6, CLAUSES[6]!.replace("93.236s `Pal`", "92s `Pal`"))).some((f) => f.includes("inside a computed gap"))).toBe(true);
    expect(run(swap(1, CLAUSES[1]!.replace("88.133s `Pal`", "84.375s `Pal`"))).some((f) => f.includes("inside a computed gap"))).toBe(true);
    // not an exchange (the external is off the global cooldown): a press inside a gap is no contradiction
    expect(run(swap(6, "92s `Pal` pressed Eternal Flame on `Pal` — no exchange needed for the global cooldown (`Mate` 53% and `Pal` 50% at the press)"))).toEqual([]);
  });
  it("同一行的旧空档说明列了一次占公共冷却的施法，而它落在这里的推算空档中间：红；落在边界上不算", () => {
    expect(run(undefined, { stretch: STRETCH("Wake of Ashes at 91.762s, Eternal Flame on Pal at 93.236s") }).some((f) => f.includes("free-stretch note lists a cast"))).toBe(true);
    expect(run(undefined, { stretch: STRETCH("Eternal Flame on Pal at 93.236s") })).toEqual([]);
  });
  it("空档写的整秒读数和 [STATE] 不一致、取了空档开始之后的整秒：红", () => {
    expect(run(undefined, { ticks: [TICK("1:24", 73, 50), ...TICKS.slice(1)] }).some((f) => f.includes("[STATE] line says 50"))).toBe(true);
    expect(run(undefined, { ticks: [TICK("1:24", 70, 48), ...TICKS.slice(1)] }).some((f) => f.includes("[STATE] line says 70"))).toBe(true);
    expect(run(swap(0, CLAUSES[0]!.replace("48% on the 1:24 tick", "48% on the 1:25 tick"))).some((f) => f.includes("reads the 1:25 tick"))).toBe(true);
    // a tick that prints the unit dead has no number to cite; one that leaves it out contradicts nothing
    expect(run(undefined, { ticks: [TICK("1:24", 73, "dead"), ...TICKS.slice(1)] }).some((f) => f.includes("[STATE] line says dead"))).toBe(true);
    expect(run(undefined, { ticks: [`1:24  [STATE]  5(Ret):73`, ...TICKS.slice(1)] })).toEqual([]);
  });
  it("空档里的最低读数在空档之外，或有读到同一段的 [STATE] 整秒比它低：红", () => {
    expect(run(swap(0, CLAUSES[0]!.replace("read lowest 26% at 87.968s", "read lowest 26% at 88.5s"))).some((f) => f.includes("outside its gap"))).toBe(true);
    expect(run(swap(5, CLAUSES[5]!.replace("read lowest 53% at 93.215s", "read lowest 60% at 92.9s")), { ticks: [...TICKS.slice(0, 3), TICK("1:33", 50, 55)] }).some((f) => f.includes("is 55"))).toBe(true);
  });
  // codex round 1 #8
  it("差 1 毫秒的缝、换键落在空档最后 1 毫秒里：红", () => {
    expect(run(swap(2, CLAUSES[2]!.replace("88.133s–88.883s (0.75s)", "88.134s–88.883s (0.749s)"))).some((f) => f.includes("was due"))).toBe(true);
    expect(run(swap(1, CLAUSES[1]!.replace("88.133s `Pal`", "88.132s `Pal`"))).some((f) => f.includes("inside a computed gap"))).toBe(true);
    expect(run(swap(0, CLAUSES[0]!.replace("at 87.968s", "at 88.133s"))).some((f) => f.includes("outside its gap"))).toBe(true);
  });
  // codex round 1 #9
  it("数字不是印出来的写法、分句只有开头对、结尾分句不在最后或出现两次：红", () => {
    const bad = (clauses: string[]) => run(clauses).some((f) => f.includes("cannot be read"));
    expect(bad(swap(0, CLAUSES[0]!.replace("(3.758s)", "(3..758s)")))).toBe(true);
    expect(bad(swap(2, CLAUSES[2]!.replace("(0.75s)", "(0.750s)")))).toBe(true);
    expect(bad(swap(0, "84.375s–88.133s (3.758s) computed gap — nonsense"))).toBe(true);
    expect(bad(swap(4, "89.11s–90.726s (1.616s) not feasible — nonsense"))).toBe(true);
    expect(bad(swap(2, "88.133s–88.883s (0.75s) no added press — nonsense"))).toBe(true);
    expect(bad(swap(3, "88.883s–89.11s (0.227s) unknown — nonsense"))).toBe(true);
    expect(bad(swap(1, CLAUSES[1]!.replace("here would have been in its place", "here, maybe")))).toBe(true);
    expect(bad(swap(1, CLAUSES[1]!.replace("at the press)", "at the press, and more)")))).toBe(true);
    expect(bad([...CLAUSES.slice(0, 8), CLAUSES[9]!, CLAUSES[8]!])).toBe(true);
    expect(bad([...CLAUSES, CLAUSES[9]!])).toBe(true);
    expect(run(undefined, { head: HEAD + ", and more" }).some((f) => f.includes("cannot be read"))).toBe(true);
  });
  it("说明写的外援或按键的人不是该行的：红", () => {
    expect(run(CLAUSES.map((c) => c.replaceAll("Blessing of Spellwarding", "Ironbark")), { head: HEAD.replaceAll("Blessing of Spellwarding", "Ironbark") }).some((f) => f.includes("the row's external is Blessing of Spellwarding"))).toBe(true);
    expect(run(CLAUSES.map((c) => c.replaceAll("`Pal`", "`Other`")), { head: HEAD.replace("`Pal`", "`Other`") }).some((f) => f.includes("the row's owner is Pal"))).toBe(true);
  });
});
