import type { DefensiveState } from "./defensiveLifecycle";
import type { UnitSnapshot } from "./roundState";

export type ObservationMode = "live" | "review";
type ShieldRead = ReturnType<DefensiveState["shieldAt"]>;
type Vital = Pick<UnitSnapshot, "hp" | "maxHp" | "sampleMs" | "sampleLine" | "recordedDeath" | "healthCapWitness">;

type FrameScope = {
  startMs: number;
  recorderId: string;
  subjectId: string;
  atMs: number;
  mode: ObservationMode;
};

/** Frame-local identity. Persisted comparisons additionally require the
 * archive digest, which belongs to the caller, outside the analysis layer. */
function readHealth(scope: FrameScope, u: Vital) {
  const { mode, atMs } = scope;
  function line(ms: number, index: number | null) {
    if (!Number.isSafeInteger(ms) || (mode === "live" && ms > atMs) ||
        (index !== null && (!Number.isSafeInteger(index) || index < 0)))
      throw new Error("Invalid frame evidence");
    return { ms, line: index };
  }
  const sample = u.sampleMs == null ? null : line(u.sampleMs, u.sampleLine);
  const cap = u.healthCapWitness;
  if (mode === "live" && cap) throw new Error("Retrospective HP in live frame");
  const reading = u.hp !== null && sample && u.maxHp !== null
    ? {
        kind: "sample" as const,
        level: cap ? "derived" as const : "observed" as const,
        percent: u.hp, maxHp: u.maxHp, sample,
        capWitness: cap ? line(cap.ms, cap.line) : null,
      }
    : null;
  // A sample describes its own row. It cannot establish life after a death.
  if (u.recordedDeath) return {
    kind: "death" as const, level: "observed" as const,
    event: line(u.recordedDeath.ms, u.recordedDeath.line), lastReading: reading,
  };
  return reading ?? { kind: "unknown" as const, level: "unknown" as const,
    reason: sample ? "no-valid-current-sample" : "no-sample" };
}

export function stateFacts(scope: FrameScope, u: Vital, shield?: ShieldRead) {
  const { mode, subjectId } = scope;
  // Preserve all matching casters. Do not expose other intervals or the full
  // end-of-round history in a live answer.
  const active = mode === "review" ? shield?.active ?? [] : [];
  const covered = mode === "review" && shield?.state === "covered";
  if (covered !== (active.length > 0)) throw Error("Inconsistent shield evidence");
  const pressedShield = covered
    ? {
        level: "derived" as const, state: "covered" as const,
        sources: active.map((s) => {
          if (s.holderId !== subjectId) throw new Error("Wrong shield holder");
          return {
            casterId: s.casterId, spellId: s.spellId, loggedFromMs: s.logged.fromMs,
            inferredEnd: s.inferredEnd, basis: s.evidence?.via ?? "lifecycle",
            pressMs: s.evidence?.pressMs ?? null,
          };
        }),
      }
    : {
        level: "unknown" as const, state: "unknown" as const,
        reason: mode === "live" ? "review-only" : !shield ? "not-evaluated" : "no-coverage-evidence",
      };
  return { ...scope, get health() { return readHealth(scope, u); }, pressedShield };
}
