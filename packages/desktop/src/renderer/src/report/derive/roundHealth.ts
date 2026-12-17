import type { useT } from "../../i18n/LangProvider";
import type { inspectRound } from "./roundInspector";

type Replay = Awaited<ReturnType<typeof inspectRound>>;
type Unit = ReturnType<Replay["at"]>["units"][number];

// Aged readings belong in the display only. Keep the current HP bar,
// scoring inputs and the coach's draft independent of these hints.
export function roundHealthHint(unit: Pick<Unit, "hp" | "healthDeath" | "hpEstimate" | "hpHistory">, t: ReturnType<typeof useT>["t"]) {
  if (unit.hp != null || unit.healthDeath) return null;
  const reading = unit.hpEstimate ?? unit.hpHistory;
  if (!reading) return null;
  return t(
    unit.hpEstimate ? "report.state.hpEstimate" : "report.state.hpHistory",
    {
      hp: reading.hp.toFixed(1),
      seconds: (reading.ageMs / 1000).toFixed(2),
    },
  );
}
