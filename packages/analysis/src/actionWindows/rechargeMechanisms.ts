/**
 * Buttons whose recharge the game shortens, waives or gives back in a way the
 * shared replay does not model. A mechanism is asked by the action stack only
 * (`stackProvider.cooldownOf`), where the replay says "down" on a priced
 * recharge and before the answer is given up as `recharge-untracked`. What it
 * returns stands, "down" included; undefined leaves the button as it was.
 *
 * What a mechanism may read:
 * - `combat` is the whole round and `ms` the instant asked about, between two
 *   milliseconds. What the button was at `ms` may be shown by a later row; what
 *   became of the round is no evidence of it.
 * - Raw rows only through `roundLinesOf(combat)`.
 * - It is a function of its query: nothing kept but by `unit` or `combat`.
 * - A place where the log's clock runs back, or a round without its rows, is
 *   the stack's to answer for, not a mechanism's.
 */
import type {
  AtomicArenaCombat,
  ICombatUnit,
  ISpellEvent,
} from "@gladlog/parser-compat";

export interface RechargeQuery {
  readonly combat: AtomicArenaCombat;
  readonly unit: ICombatUnit;
  /** the id the last press really went out as (a variant's own) */
  readonly spellId: string;
  /** the id the reader asked by */
  readonly asked: string;
  readonly ms: number;
  /** the unit's last SPELL_CAST_SUCCESS row of `spellId` by `ms` */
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
