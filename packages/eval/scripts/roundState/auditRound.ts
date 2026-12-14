import { vitalTimeline } from "@gladlog/analysis/src/utils/roundState";
import type { ICombatUnit } from "@gladlog/parser-compat";

import type { IContext } from "../verify/rounds";
import { auditClaims } from "./claimAudit";
import { checkCoachingView, type CoachingView } from "./coachingChecks";
import {
  bound,
  combineEvidence,
  type Evidence,
  evidence,
  observedAt,
} from "./confidence";
import { collectMechanisms } from "./mechanisms";
import { fingerprint } from "./reconciliation";

export interface AuditFinding {
  rule: string;
  subject: string;
  key: string;
  detail: string;
  state: "conflict" | "review" | "unresolved";
  evidence: Evidence;
}

export function dispelActor(
  players: readonly ICombatUnit[],
  atMs: number,
  targetId: string,
  removedId: string,
) {
  const observations = players.flatMap((u) =>
    u.actionOut
      .filter(
        (row) =>
          row.logLine.event === "SPELL_DISPEL" &&
          row.timestamp === atMs &&
          row.destUnitId === targetId &&
          String(row.extraSpellId) === removedId &&
          row.srcUnitId === u.id,
      )
      .map((row) => ({
        atMs,
        value: u.id,
        ref: [u.id, targetId, removedId, atMs, row.logLine.lineIndex].join(":"),
      })),
  );
  return observedAt("SPELL_DISPEL.actor", atMs, observations, "live");
}

export function auditRound(c: IContext, view: CoachingView) {
  const claims = auditClaims(c);
  const cards = checkCoachingView(view);
  const findings: AuditFinding[] = [];
  const extra: Record<string, number> = {};
  const bump = (key: string) => {
    extra[key] = (extra[key] ?? 0) + 1;
  };
  const put = (
    rule: string,
    subject: string,
    identity: unknown,
    detail: string,
    state: AuditFinding["state"],
    proof: Evidence,
  ) => {
    findings.push({
      rule,
      subject,
      key: fingerprint([rule, subject, identity]),
      detail,
      state,
      evidence: proof,
    });
  };
  for (const h of claims.hits) {
    const refs = [h.key, h.detail, ...(h.line ? [h.line] : [])];
    const gap =
      h.rule === "fixed" ? / ([\d.]+) gap ([\d.]+)$/.exec(h.detail) : null;
    const [actor, name] = h.key.split("|");
    const matches = gap
      ? collectMechanisms(c).filter(
          (row) =>
            row.actor === actor &&
            row.name === name &&
            row.fromMs === Math.round(Number(gap[1]) * 1000) &&
            row.toMs - row.fromMs === Math.round(Number(gap[2]) * 1000),
        )
      : [];
    const interval = matches.length === 1 ? matches[0] : undefined;
    const supported = interval && interval.state !== "ambiguous";
    const proof =
      h.rule === "fixed"
        ? supported && gap
          ? bound(
              "cooldown.returnSeconds",
              "Upper bound under the independent press assumption (" +
                gap[2] +
                "s). Exact return and cause unknown.",
              [...refs, interval.ref],
              { upper: Number(gap[2]) },
            ).evidence
          : evidence(
              "unknown",
              "cooldown.returnSeconds",
              interval?.reason ?? "No unique corroborating interval",
              refs,
            )
        : evidence(
            h.rule === "shield" ? "hypothesis" : "derived",
            h.rule,
            h.rule === "shield"
              ? "An absorb alone cannot establish continuity"
              : "Rendered statement compared with the same playable round",
            refs,
          );
    put(
      h.rule,
      h.rule === "fixed" || h.rule === "shield"
        ? h.key.split("|").at(-1)!
        : h.rule,
      h.key,
      h.detail,
      proof.level === "unknown"
        ? "unresolved"
        : h.rule === "shield" || h.rule === "fixed"
          ? "review"
          : "conflict",
      proof,
    );
  }
  for (const h of cards.findings) {
    // Perspective drift alone is not a contradiction. Check the actor in the
    // event below instead of counting both a missing candidate and its card.
    if (
      h.code === "sync-perspective-drift" ||
      h.code === "recorder-backlash-routed-to-teammates" ||
      (h.code === "owner-card-without-recorder-candidate" &&
        h.evidence.type === "backlash-dispel")
    )
      continue;
    const who = String(
      h.evidence.spell ??
        h.evidence.type ??
        h.candidateId?.split(":")[0] ??
        h.code,
    );
    const conflict =
      h.tier === "contradiction" ||
      h.code === "sync-detail-labels-other-holder-as-yours";
    put(
      h.code,
      who,
      [h.candidateId, h.anchor, h.evidence.subject],
      JSON.stringify(h.evidence),
      conflict ? "conflict" : "review",
      evidence(
        conflict ? "derived" : "hypothesis",
        "card.projection",
        "Compare candidate with rendered card",
        [h.candidateId ?? h.code, "second:" + h.anchor],
      ),
    );
  }
  for (const row of view.rows) {
    if (row.type !== "backlash-dispel") continue;
    const removed = row.text?.facts?.refKey;
    const target = c.byName.get(row.text?.facts?.target ?? row.unitName);
    const at = c.start + Math.round(row.tS * 1000);
    const actor =
      target && removed
        ? dispelActor(c.players, at, target.id, removed)
        : undefined;
    const id = [at, target?.id, removed];
    if (!actor?.value) {
      put(
        "dispel-identity",
        row.type,
        id,
        "Missing or ambiguous cast identity",
        "unresolved",
        actor?.evidence ??
          evidence("unknown", "SPELL_DISPEL", "Missing target or spell", []),
      );
      continue;
    }
    bump("dispel-actor");
    if ((actor.value === c.owner.id) !== row.isOwner)
      put(
        "dispel-wrong-group",
        row.type,
        id,
        JSON.stringify({
          t: row.tS,
          actor: actor.value,
          recipient: target.id,
          recorder: c.owner.id,
          shownInOwn: row.isOwner,
        }),
        "conflict",
        combineEvidence(
          "card.owner",
          "Recorded dispeller and displayed group disagree",
          [
            actor.evidence,
            evidence("observed", "card", "Actual displayed group", [
              "card:" + row.tS + ":" + row.isOwner,
            ]),
          ],
        ),
      );
  }
  // Sample the live evidence layer at the actual candidate anchors, with no
  // substitution of later evidence when the previous sample has expired.
  const anchors = [
    ...new Set(
      view.candidates
        .filter((r) => r.type !== "cd-waste")
        .map((r) => Math.round(r.t * 1000)),
    ),
  ];
  const read = vitalTimeline(c.owner, c.roundEndAt);
  const samples = anchors.map((offset) => {
    const ms = c.start + offset;
    const v = read(ms, "live");
    const p = v.positionSample;
    const ref = (at: number | null, line: number | null) =>
      at === null ? [] : [c.owner.id + ":" + at + ":" + (line ?? "unknown")];
    const hp =
      v.hp !== null
        ? evidence(
            "derived",
            "hp",
            "Ratio of the last valid sample",
            ref(v.sampleMs, v.sampleLine),
          )
        : v.hpEstimate
          ? evidence(
              "hypothesis",
              "hp",
              "Estimate only",
              ref(v.sampleMs, v.sampleLine),
            )
          : evidence(
              "unknown",
              "hp",
              "No usable live sample",
              ref(v.sampleMs, v.sampleLine),
            );
    const position = evidence(
      p.state !== "fresh"
        ? "unknown"
        : p.sampleMs === ms
          ? "observed"
          : "derived",
      "position",
      p.state === "fresh" ? "Latest valid coordinates" : p.state,
      ref(p.sampleMs, p.sampleLine),
    );
    return {
      offset,
      hp: { value: v.hp, estimate: v.hpEstimate, evidence: hp },
      position: {
        value: p.state === "fresh" ? p.point : null,
        evidence: position,
      },
    };
  });
  return {
    findings,
    samples,
    counts: { ...claims.counts, ...cards.checked, ...extra },
    coverage: cards.coverage,
    inventory: claims.inventory,
  };
}
