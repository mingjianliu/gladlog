import assert from "node:assert/strict";
import { test } from "node:test";

import { check, inspect, isStateBoundaryFile, protocolViolations } from "./check-state-boundaries.mjs";

const read = (text) => inspect("Card.tsx", text);

test("new timer, identity, raw-event and duplicate producer paths are detected", () => {
  for (const [code, rule] of [
    ["const x = player?.spellCastEvents", "raw-history"],
    ['const { auraEvents: rows } = p', "raw-history"],
    ["const x = p['castStartEvents']", "raw-history"],
    ["const due = press + entry.cooldownSeconds * 1000", "timer-arithmetic"],
    ["const remaining = readyMs - now", "timer-arithmetic"],
    ["if (e.spellId === '47788') save()", "spell-branch"],
    ["switch (spellId) {case 123: break}", "spell-branch"],
    ["const radianceTrigger = () => true", "duplicate-producer"],
    ["function castCompletionTimes() {}", "duplicate-producer"],
  ]) {
    const sites = read(code);
    assert.equal(sites.length, 1, code);
    assert.equal(sites[0].rule, rule);
    assert.equal(check(sites, {}).length, 1);
  }
});

test("facts, sorting, types and notes do not create time rules", () => {
  assert.deepEqual(read(`
    // player.spellCastEvents and chargeStateAt
    type One = Unit["castStartEvents"];
    const label = "u.auraEvents";
    const view = <span>{facts.readyMs}</span>;
    const n = rows.sort((a,b) => a.cooldownSeconds - b.cooldownSeconds);
    const id = spellId ?? 0;
    const state = castBarOutcomesOf(input);
  `), []);
});

test("exceptions pin expression, file and multiplicity and disappear with the old read", () => {
  const source = "const rows = unit.auraEvents;";
  const [site] = read(source);
  const allow = { "Card.tsx": ["raw-history auraEvents " + site.signature] };
  assert.deepEqual(check(read("\n" + source), allow), []);
  assert.equal(check(read(source + source), allow).length, 1);
  assert.equal(check(inspect("Other.ts", source), allow).length, 2);
  assert.equal(check(read("const rows = unit.auraEvents.filter(isFree);"), allow).length, 2);
  assert.equal(check([], allow).length, 1);
});

test("historical and current scans cover only production files under the same three roots", () => {
  for (const root of [
    "packages/analysis/src/context",
    "packages/analysis/src/analysis/candidates",
    "packages/desktop/src/renderer/src",
  ]) {
    for (const suffix of ["a.ts", "a/b.tsx", "a.mjs", "nested/foo.cjs"])
      assert.equal(isStateBoundaryFile(root + "/" + suffix), true);
    for (const suffix of ["a.test.ts", "a.spec.jsx", "a.d.mts", "a.json", "a.ts.txt"])
      assert.equal(isStateBoundaryFile(root + "/" + suffix), false);
    assert.equal(isStateBoundaryFile(root + "Extra/a.ts"), false);
  }
  assert.equal(isStateBoundaryFile("packages/analysis/src/utils/cooldowns.ts"), false);
});

test("display-only notes and historical decoders stay out of business rules", () => {
  for (const code of [
    "const {decisionNotes: facts} = e", "e?.['decisionNotes']",
    "import {restoreDecisionNotes} from './legacyDecisionNotes'",
    "f.readyCds?.split(';')", "c.facts.postKick?.includes('later')",
  ]) assert.equal(protocolViolations("newConsumer.ts", code).length, 1, code);
  assert.deepEqual(protocolViolations("newConsumer.ts", "readyKitNames(e); c.postKickTiming"), []);
});
