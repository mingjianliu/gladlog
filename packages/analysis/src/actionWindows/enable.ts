/**
 * enable.ts — switching the readers over to the action stack
 * (`ACTION_STACK_FLAGS`). Loading this file loads the stack; with it unloaded
 * or every switch off the readers run on the cooldown ledger alone.
 */
import "./stackProvider";

import { ACTION_STACK_FLAGS } from "../utils/stackReadiness";

/** The rehearsal's four arms, each the one before it plus one condition. */
export const ACTION_STACK_ARMS = {
  A: { cooldown: true, control: false, gcd: false, reach: false },
  B: { cooldown: true, control: true, gcd: false, reach: false },
  C: { cooldown: true, control: true, gcd: true, reach: false },
  D: { cooldown: true, control: true, gcd: true, reach: true },
} as const;
export type ActionStackArm = keyof typeof ACTION_STACK_ARMS;

/** Returns what puts the switches back. Under "drop" the opening proof is on:
 * it is evidence that a button is in hand, and without it every kick nobody
 * had pressed yet went unsaid. */
export function setActionStack(
  arm: ActionStackArm | "off",
  opts: Partial<Pick<typeof ACTION_STACK_FLAGS, "unknown" | "foeOpening">> = {},
): () => void {
  const before = { ...ACTION_STACK_FLAGS };
  Object.assign(
    ACTION_STACK_FLAGS,
    arm === "off"
      ? { cooldown: false, control: false, gcd: false, reach: false }
      : ACTION_STACK_ARMS[arm],
    { foeOpening: opts.unknown === "drop", unknown: "accuse" },
    opts,
  );
  return () => void Object.assign(ACTION_STACK_FLAGS, before);
}
