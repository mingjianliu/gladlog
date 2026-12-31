/**
 * accusedButtons.ts — which buttons an event says somebody held, read off its
 * own facts, and which of them the action stack could show (rehearsal).
 */
import type { CandidateEvent } from "./types";

const NAMES = /、|; /;
/** The buttons an event accuses its presser of holding, off its own facts. */
export function accusedButtons(
  c: CandidateEvent,
  ownerId: string,
): { presser: string; byName: boolean; names: string[] }[] {
  const f = c.facts;
  const own = (names: (string | undefined)[]) => [
    {
      presser: ownerId,
      byName: false,
      names: names.flatMap((n) => (n ? [n.trim()] : [])),
    },
  ];
  const list = (s: string | undefined, by: RegExp) => s?.split(by) ?? [];
  switch (c.type) {
    case "cd-hoarded":
      return own(list(f.readyCds, /; /));
    case "cd-waste":
      return own([c.spell]);
    case "external-unused":
      return own([f.external]);
    case "cc-avoidable":
      return own(list(f.avoidableWith, NAMES));
    case "kick-priority-missed":
      return own([f.kick]);
    case "missed-cleanse":
      return own(list(f.ownerDispelSpell, NAMES));
    case "md-cyclone-window":
      return own([c.spell]);
    case "missed-sync-window":
      // `Combustion (Name-Realm's); …`
      return list(f.readyCds, /; /).flatMap((s) => {
        const m = /^(.+?) \((.+)'s\)$/.exec(s);
        return m
          ? [{ presser: m[2]!, byName: true, names: [m[1]!] }]
          : own([s.replace(/ \(.*\)$/, "")]);
      });
    default:
      return [];
  }
}

/**
 * `demote`: the events that stand on the ledger's answer to an unknown
 * (`kept`) marked by what the same reading without those answers (`proven`)
 * still says. An event is proven only as the same accusation — its id names
 * the moment and the units, not the button: external-unused took the next
 * external in the list and kept the id (codex review of STEP2, P1-6). What
 * the proven one does not say is listed: the buttons it does not name, and
 * the other facts that differ.
 */
export function markUnverified(
  kept: readonly CandidateEvent[],
  proven: readonly CandidateEvent[],
  ownerId: string,
): CandidateEvent[] {
  const byId = new Map<string, CandidateEvent[]>();
  for (const e of proven) byId.set(e.id, [...(byId.get(e.id) ?? []), e]);
  const names = (e: CandidateEvent) =>
    accusedButtons(e, ownerId).flatMap((b) =>
      b.names.map((n) => (b.byName ? `${n} (${b.presser})` : n)),
    );
  return kept.map((e) => {
    const same = byId.get(e.id) ?? [];
    const read = same.map((p) => ({
      buttons: names(e).filter((n) => !names(p).includes(n)),
      facts: [...new Set([...Object.keys(e.facts), ...Object.keys(p.facts)])]
        .filter((k) => e.facts[k] !== p.facts[k])
        .sort(),
      whom:
        e.spellId === p.spellId &&
        e.spell === p.spell &&
        e.unitNames.join("|") === p.unitNames.join("|"),
    }));
    if (read.some((r) => !r.buttons.length && !r.facts.length && r.whom))
      return e;
    const { buttons, facts } = read[0] ?? { buttons: names(e), facts: [] };
    return { ...e, readiness: "unverified", unverified: { buttons, facts } };
  });
}
