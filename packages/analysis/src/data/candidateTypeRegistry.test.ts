/**
 * Anti-rot tests for the candidate type registry (GH #76).
 *
 * Two jobs: (1) prove the 2026-09-12 refactor is a no-op — the derived flag
 * object and allow-list are pinned against the literals they replaced;
 * (2) keep the registry honest against the code — every `type: "…"` literal
 * the emitters produce is registered, deleted entries have no literal left,
 * live/retired entries still have one, and every legend key in
 * buildFindingsPrompt.ts is registered. Wiring (does the assembly still call
 * the emitter) is NOT provable statically here; that stays with the corpus
 * scan (`candidateDiagnostics.ts` → `scanCandidateIncidence`).
 */
import { readdirSync, readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { describe, expect, it } from "vitest";

import { MENU_TYPES } from "../context/promptCarrierGrammar";
import {
  BRACKET_TYPE_ALLOWLIST,
  CANDIDATE_TYPE_FLAGS,
} from "./candidateTypeFlags";
import {
  CANDIDATE_TYPE_FLAG_KEYS,
  CANDIDATE_TYPE_REGISTRY,
  CANDIDATE_TYPE_STRINGS,
  CARD_TYPES,
  deriveCandidateTypeFlags,
  MENU_ONLY_TYPES,
  RETIRED_TYPES,
} from "./candidateTypeRegistry";

const HERE = dirname(fileURLToPath(import.meta.url));
const ANALYSIS_DIR = join(HERE, "..", "analysis");

/** Emitter sources: every non-test .ts under packages/analysis/src that
 * mentions `CandidateEvent` — a producer anywhere in the tree (utils/,
 * nested dirs) is discovered, not nominated (codex review 2026-09-12: the
 * first version listed one file, one directory and one hand-picked utility,
 * which is the curated-list failure shape this registry exists to end). */
function emitterSources(): string[] {
  const SRC = join(HERE, "..");
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (
        ent.name.endsWith(".ts") &&
        !ent.name.endsWith(".test.ts") &&
        !ent.name.endsWith(".d.ts")
      ) {
        const src = readFileSync(p, "utf8");
        if (src.includes("CandidateEvent")) out.push(src);
      }
    }
  };
  walk(SRC);
  return out;
}

/** Resolve only type literals and menu keys actually used by emitters. */
function emittedTypes() {
  const out = new Set<string>();
  const keys = new Set<string>();
  for (const src of emitterSources()) {
    for (const m of src.matchAll(/\btype:\s*"([a-z][a-z0-9-]*)"/g)) {
      out.add(m[1]!);
    }
    for (const m of src.matchAll(/\btype:\s*MENU_TYPES\.(\w+)/g)) {
      keys.add(m[1]!);
      out.add(MENU_TYPES[m[1]! as keyof typeof MENU_TYPES]);
    }
  }
  return { literals: out, keys };
}

/** Legend keys: `"kebab-case": \`- "kebab-case": …` in buildFindingsPrompt.ts. */
function legendKeys(): Set<string> {
  const src = readFileSync(
    join(ANALYSIS_DIR, "buildFindingsPrompt.ts"),
    "utf8",
  );
  const out = new Set<string>();
  for (const m of src.matchAll(/"([a-z][a-z0-9-]*)":\s*`- "\1"/g)) {
    out.add(m[1]!);
  }
  return out;
}

describe("candidateTypeRegistry: the 2026-09-12 derivation is a no-op", () => {
  it("CANDIDATE_TYPE_FLAGS equals the literal it replaced, field for field", () => {
    // The object literal that lived in candidateTypeFlags.ts until 99cad7af,
    // minus the four flags deleted with their code on 2026-11-18 (ruling A11:
    // unsyncedBurst, cdSpentIdle, attemptIntoTrinket, teammateCrisis).
    expect(CANDIDATE_TYPE_FLAGS).toEqual({
      missedSyncWindow: true,
      cdHoarded: true,
      // paused 2027-01-01 (user ruling 37)
      mdCycloneWindow: false,
      missedPurge: false,
      backlashDispel: true,
      // + kick-priority (GH #78, 2026-09-12) — the first flag added AFTER the derivation
      kickPriority: true,
    });
  });

  it("the flag object is a fresh mutable object (A/B harness contract), derived once at load", () => {
    const again = deriveCandidateTypeFlags();
    expect(again).toEqual(CANDIDATE_TYPE_FLAGS);
    expect(again).not.toBe(CANDIDATE_TYPE_FLAGS);
    expect(Object.isFrozen(CANDIDATE_TYPE_FLAGS)).toBe(false);
  });

  it("BRACKET_TYPE_ALLOWLIST is unchanged: 2v2 keeps only cd-hoarded / missed-cleanse, other brackets untouched", () => {
    expect(Object.keys(BRACKET_TYPE_ALLOWLIST)).toEqual(["2v2"]);
    expect([...BRACKET_TYPE_ALLOWLIST["2v2"]!].sort()).toEqual([
      "cd-hoarded",
      "missed-cleanse",
    ]);
  });

  it("the desktop's former IGNORED_CANDIDATE_TYPES hand list is reproduced member for member", () => {
    // mistakes.ts literal until 99cad7af, plus the five entries it had simply
    // forgotten (mana-*, off-target-in-window, unconverted-burst — none of
    // which can reach the renderer, so adding them changes no behaviour).
    const former = [
      "death",
      "death-setup",
      "juked-kick",
      "missed-cleanse",
      "missed-purge",
      "cc-locked",
      "kick-eaten",
      "wasted-trinket",
      "death-unused-defensive",
      "dr-clipped-cc",
      "burst-into-immunity",
      "md-cyclone-window",
    ];
    const forgotten = [
      "mana-pressure",
      "mana-efficiency",
      "off-target-in-window",
      "unconverted-burst",
    ];
    // cc-held was a flag-retired card type on 2026-09-12 (so not ignored
    // then); its producer and flag were deleted 2026-11-11 (GH #150 D1), and
    // a deleted type is ignored like the other four.
    // attempt-into-trinket / unsynced-burst / cd-spent-idle / teammate-crisis-*
    // were flag-retired card types until 2026-11-18 (ruling A11), deleted then.
    const deletedSince = [
      "cc-held",
      "attempt-into-trinket",
      "unsynced-burst",
      "cd-spent-idle",
      "teammate-crisis-idle",
      "teammate-crisis-triage",
    ];
    const derived = [...MENU_ONLY_TYPES, ...RETIRED_TYPES].filter(
      (t) => !CARD_TYPES.has(t),
    );
    expect([...new Set(derived)].sort()).toEqual(
      [...former, ...forgotten, ...deletedSince].sort(),
    );
  });

  it("CARD_TYPES equals the desktop MISTAKE_RULES roster as of 99cad7af (19 types) + kick-priority-missed/-team (GH #78), minus the types deleted since", () => {
    expect([...CARD_TYPES].sort()).toEqual(
      [
        "burst-into-mitigation",
        "cd-waste",
        "missed-kick",
        "missed-purge-kill-window",
        "crisis-no-response",
        "backlash-dispel",
        "backlash-dispel-window",
        "kick-priority-missed",
        "kick-priority-team",
        "external-unused",
        "questionable-external",
        "healing-gap",
        "position-mistake",
        "cc-avoidable",
        "slow-defensive-response",
        "missed-sync-window",
        "cd-hoarded",
      ].sort(),
    );
  });
});

describe("candidateTypeRegistry: registry ⇄ code", () => {
  const { literals, keys } = emittedTypes();

  it("all registered menu keys are used by emitters", () => {
    expect(keys).toEqual(new Set(Object.keys(MENU_TYPES)));
  });

  it("every type literal an emitter produces is registered", () => {
    const unregistered = [...literals].filter(
      (t) => !(t in CANDIDATE_TYPE_REGISTRY),
    );
    expect(
      unregistered,
      "candidateFindings.ts / candidates/*.ts emit a type the registry does not know — add a row (status/surface/origin/since/issue/reason)",
    ).toEqual([]);
  });

  it("deleted entries have no type literal left; live and retired candidate entries still have one", () => {
    for (const [type, e] of Object.entries(CANDIDATE_TYPE_REGISTRY)) {
      if (e.virtual || e.origin !== "candidate") continue;
      if (e.status === "deleted") {
        expect(
          literals.has(type),
          `${type} is 'deleted' but an emitter still produces it`,
        ).toBe(false);
      } else {
        expect(
          literals.has(type),
          `${type} is '${e.status}' but no emitter produces the literal — set status 'deleted' or restore the emitter`,
        ).toBe(true);
      }
    }
  });

  it("desktop-origin rows are never emitted by analysis (they are built in mistakes.ts)", () => {
    for (const [type, e] of Object.entries(CANDIDATE_TYPE_REGISTRY)) {
      if (e.origin === "desktop") expect(literals.has(type)).toBe(false);
    }
  });

  it("every legend key in buildFindingsPrompt.ts is registered", () => {
    const unknown = [...legendKeys()].filter(
      (t) => !(t in CANDIDATE_TYPE_REGISTRY),
    );
    expect(unknown).toEqual([]);
  });

  it("every key in CANDIDATE_TYPE_FLAG_KEYS is carried by at least one entry (checked against the const list, not a registry-derived object), every entry flag is in the list, and shared flags agree", () => {
    const carried = new Set(
      Object.values(CANDIDATE_TYPE_REGISTRY)
        .map((e) => e.flag)
        .filter((f): f is NonNullable<typeof f> => f !== undefined),
    );
    expect([...carried].sort()).toEqual([...CANDIDATE_TYPE_FLAG_KEYS].sort());
    expect(Object.keys(CANDIDATE_TYPE_FLAGS).sort()).toEqual(
      [...CANDIDATE_TYPE_FLAG_KEYS].sort(),
    );
    expect(() => deriveCandidateTypeFlags()).not.toThrow();
  });

  it("virtual rows are excluded from CANDIDATE_TYPE_STRINGS and from every derived set", () => {
    for (const [type, e] of Object.entries(CANDIDATE_TYPE_REGISTRY)) {
      if (!e.virtual) continue;
      expect(CANDIDATE_TYPE_STRINGS).not.toContain(type);
      expect(MENU_ONLY_TYPES.has(type)).toBe(false);
      expect(RETIRED_TYPES.has(type)).toBe(false);
      expect(CARD_TYPES.has(type)).toBe(false);
    }
  });

  it("every entry carries a date, an issue and a reason (no silent rulings)", () => {
    for (const [type, e] of Object.entries(CANDIDATE_TYPE_REGISTRY)) {
      expect(e.since, type).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(e.issue.length, type).toBeGreaterThan(0);
      expect(e.reason.length, type).toBeGreaterThan(20);
    }
  });

  it("BRACKET_TYPE_ALLOWLIST names only live types", () => {
    for (const set of Object.values(BRACKET_TYPE_ALLOWLIST)) {
      for (const t of set!) {
        expect(CANDIDATE_TYPE_REGISTRY[t]?.status, t).toBe("live");
      }
    }
  });
});
