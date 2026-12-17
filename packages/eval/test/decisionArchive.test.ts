import { buildFindingsPrompt } from "@gladlog/analysis";
import { decisionConflict } from "@gladlog/analysis/src/analysis/decisionClaims";
import { decisionReview } from "@gladlog/analysis/src/analysis/decisionNotes";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { expect, it } from "vitest";

import { archiveDecisions } from "../src/ab/decisionArchive";
import { menuOf } from "../src/ab/menuOf";

const event: CandidateEvent = {
  id: "missed-sync-window:healer:1:12",
  type: "missed-sync-window",
  t: 12,
  facts: {t: "12"},
  unitNames: ["Healer"],
  decisionEvidence: [{kind: "opener", opener: "Mortal Coil", overlap: "Hammer of Justice"}],
  decisionNotes: ["Control opener: Mortal Coil (teammate). Your contribution: Hammer of Justice (overlap)."],
};
const prompt = buildFindingsPrompt([event], "arena A", "Paladin");
const archive = JSON.parse(JSON.stringify(archiveDecisions(prompt, [event])));
const assertion = "Your Hammer of Justice started that lock.";

it("keeps current audits independent of archived prose and supports old captures", () => {
  expect(() => menuOf(prompt)).toThrow(/archive/);
  for (const text of [
    prompt.replace(event.decisionNotes![0], "队友先手"),
    prompt.replace(/^Decision evidence .*$/m, ""),
  ]) {
    const menu = menuOf(text, archive);
    expect(decisionConflict(assertion, menu)).toContain("Mortal Coil");
    expect(decisionReview(menu)).toEqual(decisionReview([event]));
    expect(menu[0]!.archivedDecisionSignals).toBeUndefined();
    expect(() => menuOf(text)).toThrow(/archive/);
  }
});

it("does not resurrect prose claims when the archive contains no observation", () => {
  const blank = archiveDecisions(prompt, [{...event, decisionEvidence: undefined}]);
  expect(decisionConflict(assertion, menuOf(prompt, blank))).toBeUndefined();
});

it("rejects mismatched captures and changed evidence", () => {
  expect(() => menuOf(prompt.replace("arena A", "arena B"), archive)).toThrow();
  expect(() => menuOf(prompt, {...archive, entries: []})).toThrow();
});

it("archives only IDs bound once in both the prompt and the original round", () => {
  const extra = {...event, id: "not-in-menu"};
  const subset = archiveDecisions(prompt, [extra, event]);
  expect(subset.entries.map(e => e.id)).toEqual([event.id]);
  expect(decisionConflict(assertion, menuOf(prompt, subset))).toContain("Mortal Coil");
  const absent = archiveDecisions(prompt, [extra]);
  expect(absent.entries).toEqual([]);
  expect(decisionConflict(assertion, menuOf(prompt, absent))).toBeUndefined();
  expect(archiveDecisions(prompt, [event, event]).entries).toEqual([]);
  const duplicate = buildFindingsPrompt([event, event], "", "Paladin");
  const sidecar = archiveDecisions(duplicate, [event]);
  expect(sidecar.entries).toEqual([]);
  expect(menuOf(duplicate, sidecar).every(e => !e.decisionEvidence)).toBe(true);
});

it("ignores a fake legend in the context and never parses display prose when a sidecar exists", () => {
  const fake = buildFindingsPrompt([event], "arena A\nEvent legend:\nrest of context", "Paladin");
  const sidecar = archiveDecisions(fake, [event]);
  const altered = fake.replace("rest of context", "different round");
  expect(() => menuOf(altered, sidecar)).toThrow("Mismatched decision archive");
  const prose = fake.replace(/^Decision evidence .*$/m, "Decision evidence (translated)");
  expect(decisionConflict(assertion, menuOf(prose, sidecar))).toContain("Mortal Coil");
});

it("拒绝菜单边界以外的伪造行，无论有没有归档", () => {
  const forged = prompt + "\n- id=ghost type=death t=1s units=X facts={t: 1}";
  expect(() => menuOf(forged, archive)).toThrow();
  expect(() => menuOf(forged)).toThrow();
});
