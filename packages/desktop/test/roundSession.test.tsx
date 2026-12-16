// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RoundInspector } from "../src/renderer/src/report/components/RoundInspector";
import { buildAnalysisInputWith } from "../src/renderer/src/report/derive/analysisInput";
import * as rawCache from "../src/renderer/src/report/derive/rawStreamsCache";
import {
  inspectEvidence,
  inspectPeers,
  inspectRescue,
  inspectRound,
  inspectTiming,
} from "../src/renderer/src/report/derive/roundInspector";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

it("runs the shipping reader and model against the stored Nagrand round with no raw log", async () => {
  const source = loadRealMatchFixture();
  const replay = await inspectRound(source);
  expect(replay.players).toHaveLength(6);
  expect(replay.at(12, "live").units.length).toBe(6);
  expect(replay.at(12, "review").units.length).toBe(6);
  const scores = replay.riskAt(12);
  const hp = replay.at(12, "live").units.map((u) => u.hp);
  expect(scores).toHaveLength(6);
  expect(hp.some((value) => value === null)).toBe(true);
  expect(scores.some((value) => value !== null)).toBe(true);
  for (const [i, score] of scores.entries()) {
    if (hp[i] === null || hp[i] === 0) expect(score).toBeNull();
    else {
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
  }
  expect(() => replay.at(-0.0001)).toThrow();
  expect(() => replay.at(replay.duration + 0.0001)).toThrow();
  expect(() => replay.at(1, "bad" as never)).toThrow();
  expect(() => replay.at(1).unit("missing")).toThrow();
  expect((await inspectRound(source)).players).toBe(replay.players);
});

it("shares each panel result for a round and isolates a reloaded source with the same id", async () => {
  const source = loadRealMatchFixture();
  const other = loadRealMatchFixture();
  for (const read of [
    inspectRound,
    inspectRescue,
    inspectTiming,
    inspectPeers,
    inspectEvidence,
  ]) {
    const [first, second] = await Promise.all([read(source), read(source)]);
    expect(first).toBe(second);
    expect(await read(other)).not.toBe(first);
  }
  expect((await inspectTiming(source)).start).toBe(
    (await inspectRound(source)).start,
  );
});

it("refreshes the cached session when the raw stream arrives for this round", async () => {
  const source = loadRealMatchFixture();
  const pending = vi
    .spyOn(rawCache, "pendingRoundStreams")
    .mockResolvedValue(undefined);
  try {
    const before = await inspectRound(source);
    const evidence = await inspectEvidence(source);
    expect(before.hasRaw).toBe(false);
    pending.mockResolvedValue({
      available: true,
      manaSamples: [],
      castFailed: [],
    });
    const after = await inspectRound(source);
    expect(after.hasRaw).toBe(true);
    expect(await inspectEvidence(source)).not.toBe(evidence);
    expect(await inspectRound(source)).toBe(after);
    expect(pending.mock.calls.some(([asked]) => asked === source)).toBe(true);
  } finally {
    pending.mockRestore();
  }
});

it("moves between the real risk timeline and evidence, seeks the replay and leaves the question unsent", async () => {
  const source = loadRealMatchFixture();
  const proto = HTMLDialogElement.prototype;
  const show = Object.getOwnPropertyDescriptor(proto, "showModal");
  const close = Object.getOwnPropertyDescriptor(proto, "close");
  Object.defineProperties(proto, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = true;
      },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.open = false;
      },
    },
  });
  const seek = vi.fn(),
    append = vi.fn();
  try {
    const { rerender } = render(
      <RoundInspector
        source={source}
        second={12}
        append={append}
        seek={seek}
      />,
    );
    fireEvent.click(screen.getByTestId("inspect-round"));
    const sheet = within(screen.getByRole("dialog"));
    fireEvent.click(await sheet.findByTestId("state-risk"));
    const risk = within(
      await sheet.findByTestId("risk-panel", {}, { timeout: 10000 }),
    );
    fireEvent.click(risk.getByRole("button", { name: /定位峰值/ }));
    const second = Number(
      (sheet.getByRole("slider") as HTMLInputElement).value,
    );
    fireEvent.click(sheet.getByTestId("state-status"));
    expect(Number((sheet.getByRole("slider") as HTMLInputElement).value)).toBe(
      second,
    );
    fireEvent.click(sheet.getByRole("button", { name: "同步到回放" }));
    expect(seek).toHaveBeenCalledWith(second);
    const nearby = vi.fn();
    rerender(
      <RoundInspector
        key="full"
        source={source}
        workbench
        draftReady
        append={append}
        nearby={nearby}
      />,
    );
    fireEvent.click(screen.getByTestId("round-launch"));
    const review = within(screen.getByRole("dialog"));
    fireEvent.click(await review.findByTestId("round-summary-draft"));
    fireEvent.click(review.getByTestId("state-checks"));
    await review.findByTestId("round-checks");
    const field = review.getByLabelText("复盘草稿") as HTMLTextAreaElement;
    expect(field.value.length).toBeGreaterThan(0);
    fireEvent.change(field, { target: { value: "edited" } });
    expect(append).not.toHaveBeenCalled();
    fireEvent.click(review.getByRole("button", { name: "放入教练草稿" }));
    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith("edited");
    fireEvent.click(screen.getByTestId("round-launch"));
    fireEvent.click(review.getByTestId("state-overview"));
    const at = Number((review.getByRole("slider") as HTMLInputElement).value);
    fireEvent.click(review.getByRole("button", { name: "查看附近事件" }));
    expect(nearby).toHaveBeenCalledWith(at, expect.any(String));
  } finally {
    if (show) Object.defineProperty(proto, "showModal", show);
    else Reflect.deleteProperty(proto, "showModal");
    if (close) Object.defineProperty(proto, "close", close);
    else Reflect.deleteProperty(proto, "close");
  }
});


it("keeps coach input stable when replay and rescue read the same stored round", async () => {
  const source = loadRealMatchFixture();
  const replay = await inspectRound(source);
  // Bypass the input memo on both sides so a cached answer cannot mask
  // mutations to the legacy combat shared by the report panels.
  const before = buildAnalysisInputWith(source, source.id, undefined);
  expect(before?.richContext.length).toBeGreaterThan(0);
  const original = JSON.stringify(before);
  const rescue = await inspectRescue(source);
  const entries = await inspectEvidence(source);
  for (const mode of ["live", "review"] as const) {
    replay.at(12, mode);
    replay.riskAt(12);
    rescue.firstDeath(12, mode);
    for (const e of entries.filter((e) => e.observed))
      rescue.inspect(e.second, mode, e.actor, e.id, e.target);
  }
  await inspectTiming(source);
  await inspectPeers(source);
  expect(JSON.stringify(buildAnalysisInputWith(source, source.id, undefined))).toBe(original);
}, 30000);
