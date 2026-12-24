/** Pure one-instant intersection. Callers resolve individual mechanics and
 * select the instant and observation mode first. No state crosses instants.
 * "Conditional" never establishes a press, delivery or a missed save. */
export interface ActionConstraint {
  state: "supported" | "restricted" | "unknown" | "not-applicable";
  /** Only waives a missing reading. A witnessed restriction still blocks. */
  required?: boolean;
}

export function actionFeasibility(constraints: readonly ActionConstraint[]) {
  let applicable = false;
  let missing = false;
  for (const c of constraints) {
    if (c.state === "not-applicable") continue;
    if (c.state === "restricted") return "blocked";
    if (c.state === "unknown") {
      if (c.required !== false) missing = true;
    } else if (c.state === "supported") applicable = true;
    else throw new Error("Invalid action constraint state");
  }
  return missing || !applicable ? "unknown" : "conditional";
}
