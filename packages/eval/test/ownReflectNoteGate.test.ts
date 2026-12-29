/**
 * `checkOwnReflectNote` (user ruling 2026-12-27, advice repair 01b "C"): an
 * own-reflect note sits on the owner's own cd-hoarded row and keeps its
 * instants in order.
 */
import { describe, expect, it } from "vitest";

import { checkOwnReflectNote } from "../src/quality/promptQualityCheck";

const ID = "cd-hoarded:War:War:65";
const MENU = (unit = "War", own = "yes", id = ID) =>
  `  - id=${id} type=cd-hoarded t=65.0s units=War facts={t=65, crisisUnit=${unit}, own=${own}}`;
const ROSTER = (name = "War") => `  <unit id="5" name="${name}" spec="Arms Warrior" role="log owner">`;
const TICK = (mss: string, pct: number | string) => `${mss}  [STATE]  5(Arms):${pct}, 6(Resto):40`;
const BODY =
  "`War` pressed `Spell Reflection` at 66.725s (1.725s after facts.t); its aura on `War` is logged from 66.725s to 69s; REFLECT rows on `War` while that aura was up: `Stellar Flare` from `Druid` at 66.831s; other REFLECT rows on `War` from the press to 70s, not attributed to this press: `Wrath` from `Druid` at 69.5s; HP of `War`: lowest from 63.5s to the press 2% at 64.739s; 38% at the press; lowest from the press to 70s 30% at 67.5s (read to this response window's end)";
const NOTE = (body = BODY, id = ID) =>
  "Decision evidence " + JSON.stringify([id, "Own reflect — " + body]);

describe("checkOwnReflectNote", () => {
  it("写对的说明通过", () => {
    expect(checkOwnReflectNote([ROSTER(), MENU(), NOTE(), TICK("1:05", 40), TICK("1:08", 31)])).toEqual([]);
  });
  it("状态行只在它必然读到同一范围内的样本时才比：低点之后 3 秒内、且在那一段之内", () => {
    // after-low 30% at 67.5s, read to 70s: the 1:08–1:10 ticks read a sample from 67.5s on
    expect(checkOwnReflectNote([ROSTER(), MENU(), NOTE(), TICK("1:09", 10)])).toHaveLength(1);
    // before-low 2% at 64.739s: the 1:05 and 1:06 ticks read a sample from 64.739s to the press
    expect(checkOwnReflectNote([ROSTER(), MENU(), NOTE(BODY.replace("2% at 64.739s", "20% at 64.739s")), TICK("1:06", 5)])).toHaveLength(1);
    // 1:07 is before the after-low's instant and after the press: it may have read a pre-press sample
    expect(checkOwnReflectNote([ROSTER(), MENU(), NOTE(), TICK("1:07", 3)])).toEqual([]);
    // past the reading's end, a dead tick, a 0, another unit's token, no roster: not adjudicated
    expect(checkOwnReflectNote([ROSTER(), MENU(), NOTE(), TICK("1:11", 1), TICK("1:09", "dead")])).toEqual([]);
    expect(checkOwnReflectNote([ROSTER(), MENU(), NOTE(), TICK("1:09", 0)])).toEqual([]);
    expect(checkOwnReflectNote([MENU(), NOTE(), TICK("1:09", 10)])).toEqual([]);
    expect(checkOwnReflectNote([ROSTER("Other"), MENU(), NOTE(), TICK("1:09", 10)])).toEqual([]);
  });
  it("归给按键的反射行晚于读数终点（死亡截断），或早于光环开始：红（codex round 2）", () => {
    const dead = BODY.replace("to 69s;", "to 71s;").replace("lowest from the press to 70s 30% at 67.5s (read to this response window's end)", "lowest from the press to 68s 30% at 67.5s (read to `War`'s death)").replace("the press to 70s, not", "the press to 68s, not").replace("at 69.5s", "at 67.9s");
    expect(checkOwnReflectNote([MENU(), NOTE(dead)])).toEqual([]);
    expect(checkOwnReflectNote([MENU(), NOTE(dead.replace("at 66.831s", "at 68.5s"))])).toHaveLength(1);
    const lateAura = BODY.replace("logged from 66.725s", "logged from 66.9s");
    expect(checkOwnReflectNote([MENU(), NOTE(lateAura)])).toHaveLength(1);
  });
  it("按键相对 facts.t 差 80 毫秒、点了别的单位的血量、行数写错：红（codex round 2）", () => {
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("1.725s after", "1.645s after"))])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("HP of `War`", "HP of `Mate`"))])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("at 66.831s;", "at 66.831s (4 rows);"))])).toHaveLength(1);
  });
  it("名字里带反引号、逗号加空格（菜单里写成不换行空格）：照常对得上（codex round 2）", () => {
    const tick = BODY.split("`War`").join("`Wa``r Area`");
    expect(checkOwnReflectNote([MENU("Wa`r Area"), NOTE(tick)])).toEqual([]);
    const comma = BODY.split("`War`").join("`War, Area 52`");
    expect(checkOwnReflectNote([MENU("War,\u00a0Area 52"), NOTE(comma)])).toEqual([]);
  });
  it("没有对应的 cd-hoarded 行、点名的不是该行的危机单位、或该行不是本人的危机：红", () => {
    expect(checkOwnReflectNote([NOTE()])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU("Mate"), NOTE()])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU("War", "no"), NOTE()])).toHaveLength(1);
  });
  it("按键前的低点被写到按键之后，或归给按键的反射行早于按键、晚于光环结束：红", () => {
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("30% at 67.5s", "2% at 64.739s"))])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("at 66.831s", "at 66.1s"))])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("at 66.831s", "at 69.2s"))])).toHaveLength(1);
  });
  it("未归属的反射行落在它写明的范围之外，或范围超出读数终点：红", () => {
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("at 69.5s", "at 66.1s"))])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("at 69.5s", "at 70.4s"))])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("the press to 70s, not", "the press to 72s, not"))])).toHaveLength(1);
  });
  it("光环起点离按键太远：红", () => {
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("logged from 66.725s", "logged from 65s"))])).toHaveLength(1);
  });
  it("按键相对 facts.t 的位置对不上：红", () => {
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("1.725s after", "0.2s after"))])).toHaveLength(1);
  });
  it("读不回来的片段：红", () => {
    expect(checkOwnReflectNote([MENU(), NOTE("War pressed something odd")])).toHaveLength(1);
  });
  it("候选 id 或名字里带空格、竖线：照常对得上（codex round 1 #6）", () => {
    const id = "cd-hoarded:War Area:War Area:65";
    const body = BODY.split("`War`").join("`War-Area 52`").replace("`Stellar Flare`", "`Chaos | Bolt at 3s`");
    expect(checkOwnReflectNote([MENU("War-Area 52", "yes", id), NOTE(body, id)])).toEqual([]);
  });
  it("写了下一次按键：归属行不晚于它、未归属行读到它为止、它在光环和读数之内（codex round 3）", () => {
    const next = BODY.replace("while that aura was up:", "while that aura was up, before the next press of `Spell Reflection` at 68s:")
      .replace("the press to 70s, not", "the press to 68s, not")
      .replace("at 69.5s", "at 67.9s");
    expect(checkOwnReflectNote([MENU(), NOTE(next)])).toEqual([]);
    expect(checkOwnReflectNote([MENU(), NOTE(next.replace("at 66.831s", "at 68.4s"))])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU(), NOTE(next.replace("the press to 68s, not", "the press to 70s, not"))])).toHaveLength(1);
    expect(checkOwnReflectNote([MENU(), NOTE(next.replace("at 68s:", "at 69.4s:"))])).toHaveLength(1);
    // the next press is named by its own spell (codex round 4, recorded item)
    expect(checkOwnReflectNote([MENU(), NOTE(next.replace("press of `Spell Reflection` at 68s", "press of `Nether Ward` at 68s"))])).toEqual([]);
  });
  it("复核 d167649bd P3：下一次按键的名字得是反射技能，且和它自己那一段写的一致", () => {
    const next = BODY.replace("while that aura was up:", "while that aura was up, before the next press of `Spell Reflection` at 68s:")
      .replace("the press to 70s, not", "the press to 68s, not")
      .replace("at 69.5s", "at 67.9s");
    expect(checkOwnReflectNote([MENU(), NOTE(next.replace("press of `Spell Reflection` at 68s", "press of `Fireball` at 68s"))])).toHaveLength(1);
    // the note's own part for that press says which reflect it was
    const second = BODY.split("; ").slice(0, 1).join("").replace(/ at [\d.]+s \(.*?\)/, " at 68s (3s after facts.t)");
    const tail = "; its aura is not read in the log; other REFLECT rows on `War` from the press to 70s, not attributed to this press: none logged; HP of `War`: no reading from 63.5s to the press; no reading at the press; no reading from the press to 70s (read to this response window's end)";
    const two = (nextName: string, secondName: string) =>
      next.replace("press of `Spell Reflection` at 68s", `press of \`${nextName}\` at 68s`) +
      " | " + second.replace(/pressed `[^`]+`/, `pressed \`${secondName}\``) + tail;
    expect(checkOwnReflectNote([MENU(), NOTE(two("Spell Reflection", "Spell Reflection"))])).toEqual([]);
    expect(checkOwnReflectNote([MENU(), NOTE(two("Nether Ward", "Nether Ward"))])).toEqual([]);
    expect(checkOwnReflectNote([MENU(), NOTE(two("Nether Ward", "Spell Reflection"))])).toHaveLength(1);
  });
  it("复核 2c1cdd313 P3：「没有唯一归属的」只能写在归属那一句，而且光环期间得真有一条未归属的行", () => {
    const ALONE = "none attributed to this press alone";
    const quiet = BODY.replace(/while that aura was up: .*?; other/, "while that aura was up: none logged; other");
    // the words with a not-attributed row inside the aura: fine
    const inside = quiet.replace("while that aura was up: none logged", `while that aura was up: ${ALONE}`).replace("at 69.5s", "at 68.5s");
    expect(checkOwnReflectNote([MENU(), NOTE(inside)])).toEqual([]);
    // …the only not-attributed row after the aura's end: red
    expect(checkOwnReflectNote([MENU(), NOTE(inside.replace("at 68.5s", "at 69.5s"))]).length).toBeGreaterThan(0);
    // …with no not-attributed row at all, or only in the other list's own place: red
    const empty = inside.replace(/not attributed to this press: .*?; HP of/, "not attributed to this press: none logged; HP of");
    expect(checkOwnReflectNote([MENU(), NOTE(empty)]).length).toBeGreaterThan(0);
    const misplaced = quiet.replace(/not attributed to this press: .*?; HP of/, `not attributed to this press: ${ALONE}; HP of`);
    expect(checkOwnReflectNote([MENU(), NOTE(misplaced)]).length).toBeGreaterThan(0);
  });
  it("按键相对 facts.t 差 1 毫秒：红（codex round 3 记录项）", () => {
    expect(checkOwnReflectNote([MENU(), NOTE(BODY.replace("1.725s after", "1.726s after"))])).toHaveLength(1);
  });
  it("同一个低点被两个状态行打穿：各报一条（和抽出共用函数之前一样）", () => {
    expect(checkOwnReflectNote([ROSTER(), MENU(), NOTE(), TICK("1:08", 10), TICK("1:09", 12)])).toHaveLength(2);
  });
});
