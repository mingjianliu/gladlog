import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import {
  deriveEventRows,
  groupEventRows,
  isGroupRow,
} from "../src/renderer/src/report/derive/eventsView";
import { displaySpellName } from "../src/renderer/src/report/derive/spellDisplay";
import { spellLabel } from "../src/renderer/src/report/derive/spellLabel";
import { loadRealMatchFixture } from "./fixtures/loadFixture";

// User ruling 12-05 「桌面也单列」(R126 on the desktop; codex
// 85-tk-L2-T491-1 #2 #3): Unstable Affliction's dispel backlash 196364 is its
// own ability in the damage tables, the death recap and the Events grouping.
const DOT = "1259790";
const BACKLASH = "196364";

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("UA 驱散反噬单列(桌面)", () => {
  it("中英文名字都带反噬后缀;DoT 与 Sin and Punishment 不变", () => {
    expect(spellLabel(BACKLASH, "Unstable Affliction", "en")).toBe(
      "Unstable Affliction (dispel backlash)",
    );
    expect(spellLabel(DOT, "Unstable Affliction", "en")).toBe(
      "Unstable Affliction",
    );
    expect(displaySpellName(BACKLASH, "痛苦无常", "zh")).toBe(
      "痛苦无常（驱散反噬）",
    );
    expect(displaySpellName(DOT, "痛苦无常", "zh")).toBe("痛苦无常");
    expect(displaySpellName(BACKLASH, "Unstable Affliction", "en")).toBe(
      "Unstable Affliction (dispel backlash)",
    );
    expect(displaySpellName("87204", "Sin and Punishment", "en")).toBe(
      "Sin and Punishment",
    );
  });

  it("事件视图:反噬不会并进同一术士对同一目标的 DoT 跳伤组", () => {
    const m = structuredClone(loadRealMatchFixture());
    const units = Object.values(m.units) as unknown as Array<{
      damageOut?: Array<Record<string, unknown>>;
    }>;
    const u = units.find((x) => (x.damageOut ?? []).length > 0)!;
    const tpl = u.damageOut![0]!;
    const t0 = (tpl.timestamp as number) + 100_000;
    const row = (spellId: string, dt: number, amount: number) => ({
      ...tpl,
      spellId,
      spellName: "Unstable Affliction",
      timestamp: t0 + dt,
      logLine: { ...(tpl.logLine as object), timestamp: t0 + dt },
      amount: -amount,
      effectiveAmount: -amount,
    });
    u.damageOut = [
      row(DOT, 0, 5_000),
      row(DOT, 1_000, 5_000),
      row(DOT, 2_000, 5_000),
      row(BACKLASH, 3_000, 300_000),
    ];
    for (const lang of ["en", "zh"] as const) {
      const rows = deriveEventRows(m, lang).filter(
        (r) => r.spellId === DOT || r.spellId === BACKLASH,
      );
      expect(rows.length).toBe(4);
      const grouped = groupEventRows(rows);
      const group = grouped.find(isGroupRow);
      expect(group && "count" in group ? group.count : 0).toBe(3);
      expect(
        grouped.some((r) => !isGroupRow(r) && r.spellId === BACKLASH),
      ).toBe(true);
    }
  });
});
