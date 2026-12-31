/**
 * Buttons whose recharge the game shortens, waives or gives back in a way the
 * shared replay does not model. A mechanism is asked by the action stack only
 * (`stackProvider.cooldownOf`), where the replay says "down" on a priced
 * recharge and before the answer is given up as `recharge-untracked`. What it
 * returns stands, "down" included; undefined leaves the button as it was.
 *
 * What a mechanism may read:
 * - `combat` is the round as logged up to the place asked about: the first n
 *   rows and none after. `combat.endTime` is where it was cut, no end of the
 *   round, and there is no outcome.
 * - Raw rows only through `roundLinesOf(combat)`.
 * - It is a function of its query: nothing kept but by `unit` or `combat`,
 *   which are the cut's own.
 * - A place where the log's clock runs back, or a round without its rows, is
 *   the stack's to answer for, not a mechanism's.
 */
import type {
  AtomicArenaCombat,
  ICombatUnit,
  ISpellEvent,
} from "@gladlog/parser-compat";

export interface RechargeQuery {
  /** cut at the place asked about */
  readonly combat: AtomicArenaCombat;
  readonly unit: ICombatUnit;
  /** the id the last press really went out as (a variant's own) */
  readonly spellId: string;
  /** the id the reader asked by */
  readonly asked: string;
  readonly ms: number;
  /** the unit's last SPELL_CAST_SUCCESS row of `spellId` */
  readonly past: ISpellEvent | undefined;
  /** what the replay said */
  readonly said: {
    readonly state: "down";
    readonly code: string;
    readonly readyMs?: number;
  };
}

export type RechargeVerdict =
  | { readonly state: "ready" | "unknown"; readonly code: string }
  | {
      readonly state: "down";
      readonly code: string;
      readonly readyMs?: number;
    };

export type RechargeMechanism = (q: RechargeQuery) => RechargeVerdict | undefined;

/** By the id the press goes out as (`spellId`). */
export const RECHARGE_MECHANISMS: Readonly<Record<string, RechargeMechanism>> = {};
