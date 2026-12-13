// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { RoundInspector } from "../src/renderer/src/report/components/RoundInspector";
import { inspectRound } from "../src/renderer/src/report/derive/roundInspector";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

it("runs the shipping reader and model against the stored Nagrand round with no raw log", async () => {
  const source = loadRealMatchFixture();
  const replay = await inspectRound(source);
  expect(replay.players).toHaveLength(6);
  expect(replay.at(12, "live").units.length).toBe(6);
  expect(replay.at(12, "review").units.length).toBe(6);
  expect(replay.riskAt(12)).toHaveLength(6);
  expect(replay.riskAt(12).every((v) => v !== null && v >= 0 && v <= 1)).toBe(
    true,
  );
  expect(() => replay.at(-0.0001)).toThrow();
  expect(() => replay.at(replay.duration + 0.0001)).toThrow();
  expect(() => replay.at(1, "bad" as never)).toThrow();
  expect(() => replay.at(1).unit("missing")).toThrow();
  expect((await inspectRound(source)).players).toBe(replay.players);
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
    render(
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
    expect(append).not.toHaveBeenCalled();
  } finally {
    if (show) Object.defineProperty(proto, "showModal", show);
    else Reflect.deleteProperty(proto, "showModal");
    if (close) Object.defineProperty(proto, "close", close);
    else Reflect.deleteProperty(proto, "close");
  }
});
