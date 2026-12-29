/**
 * `checkMatchEndAfterFirstDeath` (advice repair 02, C10): a Solo Shuffle
 * round's `[MATCH END]` line that prints a later second than the round's
 * first `[DEATH]` line says so, with those two instants; no other line does.
 */
import { MATCH_END_AFTER_FIRST_DEATH_NOTE } from "@gladlog/analysis/src/context/timelineHelpers";
import { SOLO_SHUFFLE_BRACKET } from "@gladlog/analysis/src/utils/roundEnd";
import { describe, expect, it } from "vitest";

import { checkMatchEndAfterFirstDeath } from "../src/quality/promptQualityCheck";

const header = (bracket: string) =>
  `  Spec: Holy Priest  |  Bracket: ${bracket}  |  Result: Loss  |  Duration: 2:41  |  Map: Nagrand Arena`;
const death = (mss: string) => `${mss}  [DEATH]   2(BMHunter) (Hunter — friendly)`;
const end = (mss: string, note = "") => `${mss}  [MATCH END]   damp: 52%${note ? `   ${note}` : ""}`;
const NOTE = MATCH_END_AFTER_FIRST_DEATH_NOTE;

describe("checkMatchEndAfterFirstDeath", () => {
  it("单排、终局行晚于首死秒且写明两者：通过", () => {
    expect(checkMatchEndAfterFirstDeath([header(SOLO_SHUFFLE_BRACKET), death("2:39"), end("2:41", NOTE("2:39", "2:41"))])).toEqual([]);
  });
  it("单排、终局行晚于首死秒却没写：红", () => {
    const f = checkMatchEndAfterFirstDeath([header(SOLO_SHUFFLE_BRACKET), death("2:39"), end("2:41")]);
    expect(f).toHaveLength(1);
    expect(f[0]).toContain("prints 2:41, after the round's first [DEATH] line at 2:39");
  });
  it("注记里的时刻对不上首死行或本行：红", () => {
    for (const note of [NOTE("2:38", "2:41"), NOTE("2:39", "2:40")])
      expect(checkMatchEndAfterFirstDeath([header(SOLO_SHUFFLE_BRACKET), death("2:39"), death("2:40"), end("2:41", note)]), note).toHaveLength(1);
  });
  it("同一秒、没有死亡、其他赛制：不该有注记，有则红", () => {
    expect(checkMatchEndAfterFirstDeath([header(SOLO_SHUFFLE_BRACKET), death("1:34"), end("1:34")])).toEqual([]);
    expect(checkMatchEndAfterFirstDeath([header(SOLO_SHUFFLE_BRACKET), end("2:00")])).toEqual([]);
    expect(checkMatchEndAfterFirstDeath([header("3v3"), death("2:39"), end("2:41")])).toEqual([]);
    expect(checkMatchEndAfterFirstDeath([header(SOLO_SHUFFLE_BRACKET), death("1:34"), end("1:34", NOTE("1:34", "1:34"))])).toHaveLength(1);
    expect(checkMatchEndAfterFirstDeath([header("3v3"), death("2:39"), end("2:41", NOTE("2:39", "2:41"))])).toHaveLength(1);
  });
  it("行上写了别的切点（离场、日志继续）时不归这条门规", () => {
    expect(checkMatchEndAfterFirstDeath([header(SOLO_SHUFFLE_BRACKET), death("2:39"), end("2:41", "(2(BMHunter) left the arena here; the log runs on, nothing after this is read)")])).toEqual([]);
    expect(checkMatchEndAfterFirstDeath([header("3v3"), death("2:39"), end("2:39", "(the log runs on to 2:45; nothing after this death is read)")])).toEqual([]);
  });
  it("没有终局行的文本不查", () => {
    expect(checkMatchEndAfterFirstDeath([header(SOLO_SHUFFLE_BRACKET), death("2:39")])).toEqual([]);
  });
});
