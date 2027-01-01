import { describe, expect, it } from "vitest";

import { classifyAiError } from "./aiErrors";
import { parseQuotaReset } from "./quotaReset";

// 后端原文里的额度恢复时间(协调裁 2026-12-31):只认见过的几种写法,解析成时刻;
// 其余一律不给时间。样本取自真实失败记录。

const TZ = "America/Toronto"; // UTC-5 in winter
/** Thu 2026-12-31 14:00:20 in Toronto */
const NOW = Date.UTC(2026, 11, 31, 19, 0, 20);
const at = (text: string, now = NOW, tz = TZ) => {
  const ms = parseQuotaReset(text, now, tz);
  return ms === null ? null : new Date(ms).toISOString().slice(0, 16);
};

describe("parseQuotaReset", () => {
  it.each([
    // Claude CLI
    ["You've hit your limit · resets 3pm", "2026-12-31T20:00"],
    [
      "You've hit your session limit · resets 6:30am (America/Toronto)",
      "2027-01-01T11:30",
    ],
    ["You've hit your weekly limit · resets Mon 12:00am", "2027-01-04T05:00"],
    [
      "You've hit your weekly limit · resets Tue 9am (America/Toronto)",
      "2027-01-05T14:00",
    ],
    [
      "You've hit your weekly limit · resets Jan 2, 9am (America/Toronto)",
      "2027-01-02T14:00",
    ],
    [
      "You've hit your weekly limit · resets Jan 5 at 10pm (America/Toronto)",
      "2027-01-06T03:00",
    ],
    // the zone in the text wins over the machine's
    [
      "You've hit your limit · resets 3pm (America/Los_Angeles)",
      "2026-12-31T23:00",
    ],
    // Codex CLI
    [
      "You've hit your usage limit. Upgrade to Pro, or try again at 6:13 PM.",
      "2026-12-31T23:13",
    ],
    [
      "You've hit your usage limit. To get more access now, or try again at Jan 1st, 2027 6:46 PM.",
      "2027-01-01T23:46",
    ],
    // agy: a length, read from now and rounded up to the minute
    [
      "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 4h2m18s.: RESOURCE_EXHAUSTED (code 429)",
      "2026-12-31T23:03",
    ],
    ["Individual quota reached. Resets in 12m5s.", "2026-12-31T19:13"],
  ])("%s → %s", (text, want) => {
    expect(at(text)).toBe(want);
  });

  it.each([
    ["没有时间", "You've hit your limit"],
    ["只有日期", "You've hit your weekly limit · resets Jan 1"],
    ["后面还有别的话", "You've hit your limit · resets 3pm tomorrow maybe"],
    ["后面的括号不是时区", "You've hit your limit · resets 3pm (soon/later)"],
    ["没有 am/pm", "You've hit your limit · resets 15:00"],
    ["不存在的钟点", "You've hit your limit · resets 13pm"],
    ["不存在的分钟", "You've hit your limit · resets 3:75pm"],
    ["不存在的日期", "You've hit your weekly limit · resets Feb 30, 9am"],
    ["不存在的月份", "You've hit your weekly limit · resets Foo 3, 9am"],
    ["早已过去的日期", "try again at Sep 30th, 2026 1:46 AM."],
    ["一个多月以后", "try again at Mar 1st, 2027 1:46 AM."],
    ["没有额度语境的钟点", "please meet at 3pm"],
    ["空的时长", "Resets in ."],
    ["过长的时长", "Resets in 9999h."],
    ["不合进位的时长", "Resets in 4h99m."],
    ["不是后端的写法", "Your quota will reset after 21h57m44s."],
  ])("不认:%s", (_n, text) => {
    expect(at(text)).toBeNull();
  });

  it("刚过的钟点不推到明天;还没到的照给", () => {
    const text = "You've hit your limit · resets 2pm";
    expect(at(text)).toBeNull(); // 20 s ago
    expect(at(text, NOW - 60_000)).toBe("2026-12-31T19:00");
    expect(at(text, NOW + 3600_000)).toBe("2027-01-01T19:00");
  });

  it("不存在的日期不滚到下个月", () => {
    const now = Date.UTC(2027, 1, 10); // Mar 2 is within reach
    const text = (day: string) => `limit · resets ${day}, 9am`;
    expect(at(text("Feb 28"), now)).toBe("2027-02-28T14:00");
    expect(at(text("Feb 30"), now)).toBeNull();
  });

  it("夏令时跳过的钟点不给", () => {
    const eve = Date.UTC(2027, 2, 14, 5); // 02:30 does not exist that day
    expect(at("You've hit your limit · resets 2:30am", eve)).toBeNull();
    expect(at("You've hit your limit · resets 3:30am", eve)).toBe(
      "2027-03-14T07:30",
    );
  });
});

// 第 5 单第 3 轮复审 #6。2026-11-01 多伦多 2:00 拨回 1:00,1 点多出现两次。
describe("冬令时重复的那一小时", () => {
  const local = (h: number, m: number) => Date.UTC(2026, 10, 1, h, m); // UTC
  const say = "You've hit your limit · resets 1:30am";
  it.each([
    ["第一遍 1:30 之前", local(5, 10)],
    ["两遍之间:第二遍还没到,不能算成明天", local(5, 45)],
    ["第二遍 1:30 之前", local(6, 10)],
  ])("%s:不给时间", (_n, now) => {
    expect(at(say, now)).toBeNull();
  });
  it("两遍都过了:是明天;当天别的钟点照给", () => {
    expect(at(say, local(7, 0))).toBe("2026-11-02T06:30");
    expect(at("You've hit your limit · resets 3am", local(5, 45))).toBe(
      "2026-11-01T08:00",
    );
    expect(at("You've hit your limit · resets 12:30am", local(5, 45))).toBe(
      "2026-11-02T05:30",
    );
  });
});

describe("classifyAiError 带出的时刻", () => {
  it("只有额度用完才带,而且只是一个数", () => {
    const tail = "Resets in 4h2m18s.";
    const quota = classifyAiError(
      new Error(`Individual quota reached: RESOURCE_EXHAUSTED. ${tail}`),
    );
    expect(quota).toEqual({
      code: "quota",
      params: { resetAt: expect.any(Number) },
    });
    expect(classifyAiError(new Error(`overloaded. ${tail}`)).params).toEqual(
      {},
    );
    expect(classifyAiError(new Error("usage limit reached")).params).toEqual(
      {},
    );
    // an API backend's 429
    expect(
      classifyAiError(
        Object.assign(new Error(`429 ${tail}`), { status: 429 }),
      ),
    ).toEqual({ code: "quota", params: { resetAt: expect.any(Number) } });
  });
});
