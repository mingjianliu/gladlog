import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildFindingsPrompt } from "@gladlog/analysis";
import { decisionConflict } from "@gladlog/analysis/src/analysis/decisionClaims";
import { decisionReview } from "@gladlog/analysis/src/analysis/decisionNotes";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";
import { expect, it, vi } from "vitest";

import { archiveDecisions, archiveMenu } from "../src/ab/decisionArchive";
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

it("keeps current audits independent of archived prose and requires signed captures", () => {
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

it("拒绝旧版、重算摘要、更换签名和无效证据", () => {
  expect(() => menuOf(prompt, {...archive, version: 1})).toThrow(/archive/);
  expect(() => menuOf(prompt, {...archive, signature: undefined})).toThrow(/archive/);
  const entries = structuredClone(archive.entries);
  entries[0].decisionEvidence[0].opener = "another opener";
  const checksum = createHash("sha256").update(JSON.stringify([archiveMenu(prompt).prefix, entries])).digest("hex");
  expect(() => menuOf(prompt, {...archive, entries, checksum})).toThrow(/signature/);
  for (const bad of [[{kind: "fake"}], {kind: "cover"}, [{kind: "release", cause: "fake"}], [{kind: "cover", extra: true}]]) {
    expect(() => archiveDecisions(prompt, [{...event, decisionEvidence: bad as never}])).toThrow(/evidence/);
  }
});

it("只信任独立配置的公钥，验签端不能签名", () => {
  const dir = mkdtempSync(join(tmpdir(), "decision-test-"));
  try {
    const pair = generateKeyPairSync("ed25519");
    const other = generateKeyPairSync("ed25519");
    const secret = join(dir, "key");
    const pub = join(dir, "key.pub");
    writeFileSync(secret, pair.privateKey.export({type: "pkcs8", format: "pem"}), {mode: 0o600});
    writeFileSync(pub, pair.publicKey.export({type: "spki", format: "pem"}));
    vi.stubEnv("GLADLOG_ARCHIVE_SIGNING_KEY", secret);
    vi.stubEnv("GLADLOG_ARCHIVE_VERIFY_KEY", pub);
    const signed = archiveDecisions(prompt, [event]);
    vi.stubEnv("GLADLOG_ARCHIVE_SIGNING_KEY", "");
    expect(menuOf(prompt, signed)[0]?.decisionEvidence).toEqual(event.decisionEvidence);
    expect(() => archiveDecisions(prompt, [event])).toThrow(/Verify-only/);
    writeFileSync(pub, other.publicKey.export({type: "spki", format: "pem"}));
    expect(() => menuOf(prompt, signed)).toThrow(/signature/);
    vi.stubEnv("GLADLOG_ARCHIVE_SIGNING_KEY", secret);
    expect(() => archiveDecisions(prompt, [event])).toThrow(/Conflicting/);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, {recursive: true, force: true});
  }
});

it("archives the source of a team save without invalidating pre-attribution crises", () => {
  const crisis = {kind:"crisis" as const, recipient:"Rogue", atS:64, hp:38, readyIds:[], nearby:[]};
  const save = {caster:"Warrior", self:false, spell:"Rallying Cry", spellId:"97462", atS:65.022};
  for (const item of [crisis,{...crisis,teamSaves:[save]}]) {
    const next = archiveDecisions(prompt,[{...event,decisionEvidence:[item]}]);
    expect(next.entries[0]?.decisionEvidence).toEqual([item]);
  }
  const malformed = {...crisis,teamSaves:[{...save,self:"false"}]};
  expect(()=>archiveDecisions(prompt,[{...event,decisionEvidence:[malformed as never]}])).toThrow(/evidence/);
});

it("preserves death healing totals and accepts previous count-only evidence", () => {
  const count = { kind: "healsUnlisted" as const, recipient: "Mage", count: 2 };
  const totals = { fromS: 0, throughS: 10, hp: 34, bySource: [{ source: "Priest", hp: 30 }, { hp: 4 }] };
  for (const item of [count, { ...count, totals }]) {
    const next = archiveDecisions(prompt, [{ ...event, decisionEvidence: [item] }]);
    expect(next.entries[0]?.decisionEvidence).toEqual([item]);
  }
  const malformed = { ...count, totals: { ...totals, bySource: [{ hp: NaN }] } };
  expect(() => archiveDecisions(prompt, [{ ...event, decisionEvidence: [malformed as never] }])).toThrow(/evidence/);
});
