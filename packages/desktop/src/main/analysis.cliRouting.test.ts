import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CandidateEvent } from "@gladlog/analysis";
import { expect, it, vi } from "vitest";

import { createAnalysisService } from "./analysis";
import { agyClientFactory, codexClientFactory } from "./localAiBackends";

vi.mock("./localAiBackends", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./localAiBackends")>();
  return {
    ...actual,
    agyClientFactory: vi.fn(),
    codexClientFactory: vi.fn(),
  };
});

it("默认 agy 时，报表选 Codex 的初轮和深挖都选该槽的 CLI 路径和模型", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gl-cli-routing-"));
  try {
    const matchId = "match";
    mkdirSync(join(dir, matchId));
    const calls: string[] = [];
    const result = JSON.stringify([
      {
        eventIds: ["death:a:30"],
        severity: "high",
        category: "survival",
        title: "Death",
        explanation: "You died at {{t}}s.",
      },
    ]);
    vi.mocked(codexClientFactory).mockImplementation(() => ({
      async *stream({ model }) {
        calls.push(model);
        yield { delta: calls.length === 1 ? result : "[]" };
      },
    }));
    const service = createAnalysisService({
      matchesDir: dir,
      getSettings: () => ({
        anthropicApiKey: null,
        wowDirectory: null,
        aiBackend: "agy",
        aiBackendCommand: "/custom/agy",
        aiBackendCommands: { agy: "/custom/agy", codex: "/custom/codex" },
        language: "zh",
      }),
      emit: () => {},
    });
    const candidates: CandidateEvent[] = [
      {
        id: "death:a:30",
        type: "death",
        t: 30,
        unitNames: ["Me-R"],
        facts: { t: "30", unit: "Me-R" },
      },
    ];
    const backendOverride = { backend: "codex", model: "gpt-6.2-sol" } as const;
    await service.run({
      matchId,
      candidates,
      richContext: "ctx",
      spec: "s",
      backendOverride,
    });
    const active = await service.getCached(matchId);
    expect(active?.findings).toHaveLength(1);
    expect(calls).toEqual([backendOverride.model]);

    await service.deepen({
      contentLang: "zh",
      matchId,
      findings: active!.findings,
      packs: [
        {
          findingIndex: 0,
          anchorFrom: 25,
          anchorTo: 35,
          items: [
            {
              key: "p1",
              kind: "cc",
              t: 28,
              label: "Fear → Healer",
              unitNames: ["Healer-R"],
              facts: { t: "28", spell: "Fear" },
            },
          ],
          facts: { "p1.t": "28", "p1.spell": "Fear" },
        },
      ],
      spec: "s",
    });
    expect(agyClientFactory).not.toHaveBeenCalled();
    expect(vi.mocked(codexClientFactory).mock.calls).toEqual([
      [{ cmd: "/custom/codex", lang: "zh" }],
      [{ cmd: "/custom/codex", lang: "zh" }],
    ]);
    expect(calls).toEqual([backendOverride.model, backendOverride.model]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
