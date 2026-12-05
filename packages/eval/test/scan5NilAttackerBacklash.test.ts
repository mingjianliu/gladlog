/**
 * scan5 fact9f `nilAttackerUnknown` (codex 85-tk-L9-T491-2 #5): the rendered
 * `Unknown — <spell>` of a dispel backlash carries its suffix (R126,
 * `damageSpellLabel`); the audit pairs it with the log's nil-attacker absorb
 * under that same label, so a named twin row is still caught.
 */
import { ensureAnalysisData } from "@gladlog/analysis";
import { beforeAll, describe, expect, it } from "vitest";

import { run } from "../scripts/scan5/fact9f";

const HEAD = "12/5/2026 21:40:09.797-5  ";
const ABSORBED = `${HEAD}SPELL_ABSORBED,0000000000000000,nil,0x0,0x0,Player-2,"Victim",0x511,0x0,196364,"Unstable Affliction",0x20,Player-3,"Priest",0x511,0x0,17,"Power Word: Shield",0x2,30000,30000,nil`;
const TWIN = `${HEAD}SPELL_MISSED,Player-9,"Warlock",0x548,0x0,Player-2,"Victim",0x511,0x0,196364,"Unstable Affliction",0x20,ABSORB,nil,30000,30000,nil`;

function violations(rendered: string): string[] {
  const out: string[] = [];
  run({
    owner: { id: "Player-2", name: "Victim", reaction: 1 },
    ownerName: "Victim",
    players: [],
    units: [],
    menu: "",
    lines: [`  Top sources: Unknown — ${rendered} [Shadow] (30k)`],
    rawLines: [ABSORBED, TWIN],
    start: 0,
    firstOwnerOfRound: false,
    bump: () => {},
    violate: (check: string, _kind: string, _t: number, spell: string) => {
      if (check === "nilAttackerUnknown") out.push(spell);
    },
  } as never);
  return out;
}

beforeAll(async () => {
  await ensureAnalysisData();
});

describe("scan5 nilAttackerUnknown — the backlash label", () => {
  it("带反噬后缀的 Unknown 来源仍和日志里的具名孪生行配对", () => {
    expect(violations("Unstable Affliction (dispel backlash)")).toEqual([
      "Unstable Affliction (dispel backlash)",
    ]);
  });
});
