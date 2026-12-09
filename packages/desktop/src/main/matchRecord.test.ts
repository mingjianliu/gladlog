import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it } from "vitest";

import {
  appendMatchTurn,
  matchRecordPath,
  readMatchRecord,
  updateMatchRecord,
  writeMatchAudit,
} from "./matchRecord";

const dir = () => mkdtempSync(join(tmpdir(), "record-"));
const finding = (title: string) => ({
  eventIds: ["death:a:30"],
  severity: "high" as const,
  category: "survival",
  title,
  explanation: "e",
});
const turn = (id: string) => ({
  turnId: id,
  askedAt: 10,
  backend: "claudeCli",
  model: "m",
  question: "问",
  answer: "答",
});

it("没有记录时读到 null;第一次写入建出 schemaVersion 1 的记录", () => {
  const d = dir();
  expect(readMatchRecord(d, "m1")).toBeNull();
  writeMatchAudit(d, "m1", {
    auditedAt: 5,
    backend: "anthropic",
    model: "x",
    findings: [finding("A")],
  });
  expect(readMatchRecord(d, "m1")).toEqual({
    schemaVersion: 1,
    matchId: "m1",
    audit: {
      auditedAt: 5,
      backend: "anthropic",
      model: "x",
      findings: [finding("A")],
    },
    turns: [],
  });
});

it("新的审计覆盖页首(换了模型也覆盖),已有问答原样保留", () => {
  const d = dir();
  writeMatchAudit(d, "m1", {
    auditedAt: 5,
    backend: "anthropic",
    model: "x",
    findings: [finding("A")],
  });
  appendMatchTurn(d, "m1", {
    ...turn("t1"),
    analysis: [
      {
        text: "步骤",
        evidenceRefs: [{ kind: "event", eventId: "death:a:30" }],
      },
    ],
  });
  const before = readMatchRecord(d, "m1")!.turns;
  writeMatchAudit(d, "m1", {
    auditedAt: 9,
    backend: "codex",
    model: "y",
    findings: [],
    fallbackReason: "empty-reply",
  });
  const r = readMatchRecord(d, "m1")!;
  expect(r.audit).toEqual({
    auditedAt: 9,
    backend: "codex",
    model: "y",
    findings: [],
    fallbackReason: "empty-reply",
  });
  expect(r.turns).toEqual(before);
});

it("问答按顺序追加;没有分析说明存空数组;定位不了的引用被丢掉,该步引用为空", () => {
  const d = dir();
  appendMatchTurn(d, "m1", turn("t1"));
  appendMatchTurn(d, "m1", {
    ...turn("t2"),
    analysis: [
      {
        text: "看了血线",
        evidenceRefs: [
          { kind: "hpRange", unit: "Me-R", startS: 20, endS: 10 }, // reversed span
          { kind: "event", eventId: "" },
        ] as never,
      },
    ],
  });
  const r = readMatchRecord(d, "m1")!;
  expect(r.audit).toBeNull();
  expect(r.turns.map((t) => t.turnId)).toEqual(["t1", "t2"]);
  expect(r.turns[0]!.analysis).toEqual([]);
  expect(r.turns[1]!.analysis).toEqual([
    { text: "看了血线", evidenceRefs: [] },
  ]);
});

it("更新函数返回 null 时不写文件", () => {
  const d = dir();
  expect(updateMatchRecord(d, "m1", () => null)).toBe(false);
  expect(existsSync(matchRecordPath(d, "m1"))).toBe(false);
});

it("更新版本的记录不覆盖;读它得到 null", () => {
  const d = dir();
  mkdirSync(join(d, "m1"), { recursive: true });
  const newer = JSON.stringify({ schemaVersion: 2, matchId: "m1", extra: 1 });
  writeFileSync(matchRecordPath(d, "m1"), newer);
  expect(readMatchRecord(d, "m1")).toBeNull();
  expect(appendMatchTurn(d, "m1", turn("t1"))).toBe(false);
  expect(readFileSync(matchRecordPath(d, "m1"), "utf-8")).toBe(newer);
});

it("损坏的文件挪到 .invalid,再写入新的记录", () => {
  const d = dir();
  mkdirSync(join(d, "m1"), { recursive: true });
  writeFileSync(matchRecordPath(d, "m1"), "{not json");
  expect(readMatchRecord(d, "m1")).toBeNull();
  expect(appendMatchTurn(d, "m1", turn("t1"))).toBe(true);
  expect(readFileSync(matchRecordPath(d, "m1") + ".invalid", "utf-8")).toBe(
    "{not json",
  );
  expect(readMatchRecord(d, "m1")!.turns).toHaveLength(1);
});

it("别的比赛的记录(matchId 对不上)不当作本场记录", () => {
  const d = dir();
  mkdirSync(join(d, "m1"), { recursive: true });
  writeFileSync(
    matchRecordPath(d, "m1"),
    JSON.stringify({ schemaVersion: 1, matchId: "m2", audit: null, turns: [] }),
  );
  expect(readMatchRecord(d, "m1")).toBeNull();
});

it("文件在但读不出来:不挪走、不覆盖", () => {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const d = dir();
  mkdirSync(join(d, "m1"), { recursive: true });
  const p = matchRecordPath(d, "m1");
  const newer = JSON.stringify({ schemaVersion: 2, matchId: "m1" });
  writeFileSync(p, newer);
  chmodSync(p, 0o000);
  try {
    expect(readMatchRecord(d, "m1")).toBeNull();
    expect(appendMatchTurn(d, "m1", turn("t1"))).toBe(false);
    expect(existsSync(`${p}.invalid`)).toBe(false);
  } finally {
    chmodSync(p, 0o644);
  }
  expect(readFileSync(p, "utf-8")).toBe(newer);
});

it("替换失败(目标是个目录,rename 两次都失败):抛错,不留 .tmp,原来的东西还在", () => {
  const d = dir();
  // A directory where the record should be: unreadable as a file, so never
  // touched...
  mkdirSync(matchRecordPath(d, "m1"), { recursive: true });
  expect(appendMatchTurn(d, "m1", turn("t1"))).toBe(false);
  // ...and for a match with no record, a tmp path that cannot be renamed
  // onto its target leaves nothing behind.
  mkdirSync(join(d, "m2"), { recursive: true });
  appendMatchTurn(d, "m2", turn("t1"));
  const before = readFileSync(matchRecordPath(d, "m2"), "utf-8");
  mkdirSync(`${matchRecordPath(d, "m2")}.tmp`); // the tmp name is taken by a directory
  expect(() => appendMatchTurn(d, "m2", turn("t2"))).toThrow();
  expect(readFileSync(matchRecordPath(d, "m2"), "utf-8")).toBe(before);
});
