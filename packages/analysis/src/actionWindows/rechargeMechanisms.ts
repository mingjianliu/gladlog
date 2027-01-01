/**
 * Buttons whose recharge the game shortens, waives or gives back in a way the
 * shared replay does not model. A mechanism is asked by the action stack only
 * (`stackProvider.cooldownOf`), where the replay says "down" on a priced
 * recharge and before the answer is given up as `recharge-untracked`. What it
 * returns stands, "down" included; undefined leaves the button as it was.
 *
 * What a mechanism may read:
 * - `combat` is the whole round and `ms` the instant asked about, between two
 *   milliseconds: no row is on it.
 * - What HAPPENED by `ms` — a press, a hit that shortens, a stack gained or
 *   spent — is read through `rowsBy(rows, ms)` and no other way. A row after
 *   `ms` has not happened yet, and counting one gives the button back early.
 * - A later row may only say what the button WAS at `ms`: that the player holds
 *   it at all, or that an earlier row was no press. What became of the round
 *   says nothing of it.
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

/** The rows that had happened by the instant a mechanism, or the stack, is
 * asked at. */
export const rowsBy = <R extends { logLine: { timestamp: number } }>(
  rows: readonly R[] | undefined,
  ms: number,
): R[] => (rows ?? []).filter((row) => row.logLine.timestamp < ms);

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
