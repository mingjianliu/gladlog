/**
 * Proofs of two reasons in the registers (support/lazyTableReaders.tsv) that
 * nothing else tested: the name table is held back, and neither the inline
 * rich text's index nor the derive worker makes do without it.
 */
import { afterEach, expect, it, vi } from "vitest";

import { loadRealMatchFixture } from "./fixtures/loadFixture";

const NAMES = "../../analysis/src/data/spellNames.json";
let arrive!: () => void;
async function held() {
  vi.resetModules();
  const gate = new Promise<void>((r) => (arrive = r));
  vi.doMock(NAMES, async (load) => {
    await gate;
    return (await load()) as Record<string, unknown>;
  });
  const { analysisDataEpoch } =
    await import("@gladlog/analysis/src/data/ensure");
  await vi.waitFor(() => expect(analysisDataEpoch()).toBe(6));
}
afterEach(() => {
  arrive();
  vi.doUnmock(NAMES);
});
const text = "Divine Shield";

it("行内富文本:名字表没到时不建索引,到了同一次会话里就认得出法术名", async () => {
  await held();
  const { makeRichText } =
    await import("../src/renderer/src/report/derive/inlineRich");
  const { ensureAnalysisData } = await import("@gladlog/analysis");
  const source = loadRealMatchFixture() as never;
  expect(makeRichText(source, "en")(text)).toBe(text);
  arrive();
  await ensureAnalysisData();
  expect(makeRichText(source, "en")(text)).not.toBe(text);
});

it("派生 worker:三张表没到齐不作答", async () => {
  await held();
  const { createDeriveWorkerCore } =
    await import("../src/renderer/src/report/derive/offThread/deriveWorkerCore");
  const core = createDeriveWorkerCore();
  let answered = false;
  const reply = core
    .handle({ op: "mistakes", id: 1, token: 1, path: [] })
    .then((r) => {
      answered = true;
      return r;
    });
  await new Promise((r) => setTimeout(r, 100));
  expect(answered).toBe(false);
  arrive();
  // nothing was loaded under token 1: the answer is a refusal, not a guess
  expect(await reply).toMatchObject({ id: 1, ok: false });
});
