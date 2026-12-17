// @vitest-environment jsdom
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureAnalysisData } from "@gladlog/analysis";
import type { RawFinding } from "@gladlog/analysis/src/analysis/types";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { traceFindings } from "../../eval/src/ab/traceFindings";
import {
  type AnalysisService,
  createAnalysisService,
} from "../src/main/analysis";
import type { GladlogApi } from "../src/preload/api";
import { LangProvider } from "../src/renderer/src/i18n/LangProvider";
import { StructuredAnalysisPanel } from "../src/renderer/src/report/components/StructuredAnalysisPanel";
import { buildAnalysisInput } from "../src/renderer/src/report/derive/analysisInput";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

const settings = {
  anthropicApiKey: "offline-fixture",
  aiBackend: "anthropic" as const,
  language: "en" as const,
  wowDirectory: null,
};

it("真实对局候选经模型菜单、审核和磁盘缓存进入桌面战报", async () => {
  await ensureAnalysisData();
  const source = loadRealMatchFixture();
  // Replay the existing, anonymized combat from the Paladin's perspective.
  // Only the report owner changes. His logged actions produce real cd-waste
  // candidates without injecting candidate objects or combat events.
  source.playerId = "Player-1-00000001";
  const matchId = "offline-coach-flow";
  const input = buildAnalysisInput(source, matchId);
  expect(input?.ownerName).toBe("Player1-Test");
  const event = input?.candidates.find(
    (e) => e.type === "cd-waste" && e.facts.spell === "Blessing of Spellwarding",
  );
  if (!input || !event) throw new Error("Missing fixture coaching candidate");

  const advice: RawFinding = {
    eventIds: [event.id],
    severity: "low",
    category: "cooldowns",
    title: "Review {{spell}}",
    explanation:
      "Review when {{unit}} could use {{spell}} to answer enemy pressure.",
  };
  const rejected = [
    {
      ...advice,
      eventIds: ["unknown:fixture-event"],
      title: "Invented event advice",
    },
    {
      ...advice,
      title: "Unsupported stat advice",
      explanation: "{{spell}} prevented 300 damage.",
    },
    {
      ...advice,
      title: "Unresolved placeholder advice",
      explanation: "Move at {{unobservedTime}}.",
    },
    {
      ...advice,
      title: "Overclaimed outcome advice",
      explanation: "Holding {{spell}} directly caused the loss.",
    },
  ];
  const output = JSON.stringify([advice, ...rejected]);
  const finalTitle = "Review Blessing of Spellwarding";
  const finalExplanation =
    "Review when Player1-Test could use Blessing of Spellwarding to answer enemy pressure.";
  const root = mkdtempSync(join(tmpdir(), "gladlog-offline-coach-"));
  const ipc = new EventEmitter();
  let sent = "";
  let recordFirstDelta!: () => void;
  let finishStream!: () => void;
  const firstDeltaSent = new Promise<void>((resolve) => {
    recordFirstDelta = resolve;
  });
  const streamCanFinish = new Promise<void>((resolve) => {
    finishStream = resolve;
  });
  const subscribe = (name: string) => (callback: (payload: unknown) => void) => {
    const channel = `gladlog:analysis:${name}`;
    ipc.on(channel, callback);
    return () => {
      ipc.off(channel, callback);
    };
  };
  let view: ReturnType<typeof render> | undefined;
  const previousBridge = window.__gladlogFixture;
  try {
    mkdirSync(join(root, matchId));
    const main = createAnalysisService({
      getSettings: () => settings,
      matchesDir: root,
      emit: (channel, payload) => ipc.emit(channel, payload),
      clientFactory: () => ({
        async *stream(request) {
          sent = request.messages[0]!.content;
          yield { delta: output };
          recordFirstDelta();
          await streamCanFinish;
        },
      }),
    });
    const run = vi.fn(main.run);
    const done = vi.fn();
    const errors = vi.fn();
    const rawStream = vi.fn();
    ipc.on("gladlog:analysis:delta", rawStream);
    ipc.on("gladlog:analysis:done", done);
    ipc.on("gladlog:analysis:error", errors);

    const mount = (service: AnalysisService, runAnalysis: typeof run) => {
      window.__gladlogFixture = {
        settings: { get: async () => settings },
        analysis: {
          getState: (id: string) => service.getState(id),
          run: runAnalysis,
          onDelta: subscribe("delta"),
          onDone: subscribe("done"),
          onError: subscribe("error"),
          // This test ends at first-round findings. The optional follow-up
          // is a separate model call and is not needed to render the cards.
          deepen: async () => {},
        },
      } as unknown as GladlogApi;
      return render(
        <LangProvider>
          <StructuredAnalysisPanel source={source} matchId={matchId} />
        </LangProvider>,
      );
    };

    const expectAuditedReport = (container: HTMLElement) => {
      const cards = container.querySelectorAll(".rpt-finding");
      expect(cards).toHaveLength(1);
      expect(cards[0]?.textContent).toContain(finalTitle);
      expect(cards[0]?.textContent).toContain(finalExplanation);
      expect(screen.queryByTestId("ai-preview")).toBeNull();
      for (const { title } of rejected) {
        expect(container.textContent).not.toContain(title);
      }
    };

    view = mount(main, run);
    const start = await screen.findByRole("button", { name: "AI analysis" });
    await waitFor(() => expect(start).toHaveProperty("disabled", false));
    await act(async () => {
      fireEvent.click(start);
      await firstDeltaSent;
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ candidates: input.candidates, matchId }),
    );

    // The model has supplied all five findings but the audit has not run.
    expect(screen.getByTestId("analysis-running-status")).toBeTruthy();
    expect(screen.queryByTestId("ai-preview")).toBeNull();
    expect(view.container.querySelector(".rpt-finding")).toBeNull();
    for (const { title } of [advice, ...rejected]) {
      expect(view.container.textContent).not.toContain(title);
    }
    expect(rawStream).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();

    const trace = traceFindings(
      matchId,
      sent,
      `MATCHID: ${matchId}\n${output}`,
      input.candidates,
      input.rosterSpecs,
    );
    expect(
      trace.events.find(({ candidate }) => candidate.id === event.id),
    ).toMatchObject({
      menu: { id: event.id, type: event.type, facts: event.facts },
    });
    expect(
      trace.answers.map(({ desktopBeforeReview }) =>
        desktopBeforeReview.status === "dropped"
          ? desktopBeforeReview.reason
          : desktopBeforeReview.status,
      ),
    ).toEqual([
      "kept",
      "grounding: unanchored / unknown eventId",
      expect.stringMatching(/^numeric:/),
      expect.stringMatching(/^numeric:.*unobservedTime/),
      expect.stringMatching(/^causal:/),
    ]);

    await act(async () => {
      finishStream();
      await run.mock.results[0]!.value;
    });
    expect(rawStream).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledTimes(1);
    expect(errors).not.toHaveBeenCalled();
    const result = {
      findings: [
        {
          ...advice,
          title: finalTitle,
          explanation: finalExplanation,
        },
      ],
      dropped: rejected.length,
      hadNarration: true,
    };
    expect(done).toHaveBeenCalledWith(expect.objectContaining({ result }));
    expectAuditedReport(view.container);
    view.unmount();

    // Read the committed slot from a fresh main service, then reload the
    // panel through its normal getState path. No injected result or rerun.
    const readback = createAnalysisService({
      getSettings: () => settings,
      matchesDir: root,
      emit: () => {},
      clientFactory: () => {
        throw new Error("Reload attempted to invoke the model");
      },
    });
    expect(await readback.getCached(matchId)).toEqual({
      ...result,
      contentLang: "en",
    });
    const rerun = vi.fn(readback.run);
    view = mount(readback, rerun);
    const reloaded = view.container;
    await waitFor(() => expectAuditedReport(reloaded));
    expect(screen.getByTestId("ai-status").textContent).toContain(
      "Cached · 1 finding",
    );
    expect(rerun).not.toHaveBeenCalled();
  } finally {
    finishStream();
    view?.unmount();
    window.__gladlogFixture = previousBridge;
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);
