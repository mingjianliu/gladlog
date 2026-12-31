/** The closed rules of `roundPrefix.ts`: a field added to the round without a
 * rule does not compile. Checked by `tsc` (this file is in its scope): an
 * `@ts-expect-error` with no error under it is one itself. */
import type { AtomicArenaCombat, ICombatUnit } from "@gladlog/parser-compat";
import { expect, it } from "vitest";

import {
  type FieldRules,
  ROUND_FIELDS,
  UNIT_FIELDS,
} from "../src/actionWindows/roundPrefix";

type UnitWith<T> = FieldRules<ICombatUnit & T, never>;
// @ts-expect-error a new field of a unit
export const wider: UnitWith<{ brandNew: number }> = UNIT_FIELDS;
// @ts-expect-error …an optional one too
export const optional: UnitWith<{ brandNew?: number }> = UNIT_FIELDS;
// @ts-expect-error a new field of the round, on one of its two forms alone
export const round: FieldRules<
  AtomicArenaCombat | (AtomicArenaCombat & { brandNew: string }),
  never
> = ROUND_FIELDS;
// @ts-expect-error rows are never taken over whole
export const rows: UnitWith<{ brandNew: object[] }>["brandNew"] = "opening";
// @ts-expect-error a field every unit has cannot be left empty
export const empty: UnitWith<{ brandNew: number }>["brandNew"] = "unset";

it("每个字段都有规则,没有写了「不填」却有值的", () => {
  expect(Object.values(UNIT_FIELDS).every(Boolean)).toBe(true);
  expect(Object.values(ROUND_FIELDS).every(Boolean)).toBe(true);
});
