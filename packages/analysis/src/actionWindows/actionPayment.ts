import { parseLine } from "@gladlog/parser";
import { type AtomicArenaCombat, type ICombatUnit, LogEvent } from "@gladlog/parser-compat";

import { reviewedBuild } from "../data/mechanismBuilds";
import { manaCostRowFor } from "../data/spellManaCost";
import inventory from "../data/talentEffectInventoryGenerated.json";
import { COMPANION_CAST_ROWS } from "../utils/castPress";
import { ESSENCE_BURST_AURA_IDS } from "../utils/combatStates";
import { manaPrice } from "../utils/resourceAt";
import { isResyncBatchAt, RESYNC_BATCH_SPAN_MS } from "../utils/resyncBatch";
import { uniqueOpeningRoster, verifiedOpeningTalents } from "./actionOpening";
import shapes from "./actionPower.json";
import type { RescueStep } from "./actionSequence";
import { prefixUnit } from "./actionUnitPrefix";
import { manaAfterPayment, observationMs, paymentBarrier, type Pool, singleInteriorStart, statedManaDebit, validPool } from "./paymentReadings";
import { channelCost, indexPower, type ManaWaiver, regrowthManaWaiver, stepCost, type TokenBudget, tokenBudget } from "./stepPower";

const manaOnly = new Set(shapes.manaOnly);
const multiple = new Set(shapes.multiple);
const zeroObserved = new Set(shapes.zeroObserved);
// A zero-cost row can have a paid companion in either direction.
const paired = new Set([...COMPANION_CAST_ROWS].flatMap(([id, others]) => [id, ...others]));
const bearTheBurden = 468454;
const bearTheBurdenEffect = 1182148;
const wordOfGlory = "85673";
// DB2 OrderIndex 2 is the third cost slot even after selecting the Protection rows.
const protectionManaRow = 305305;
const protectionMana = 50000;
const protectionManaMask = reviewedBuild("bearTheBurdenMana", inventory._meta.build) && inventory.rows.some(row =>
  row.spellId === String(bearTheBurden) && row.rowId === String(bearTheBurdenEffect) &&
  row.effect === 6 && row.aura === 108 && row.misc0 === 39 && row.activation === "passive" &&
  row.basePoints === -100 && row.pvpMultiplier === 1 &&
  row.targets.some(target => target.spellId === wordOfGlory && target.via === "mask"),
);
type Reading = { at: number; line: number; pools: Pool[]; barrier: boolean; start?: string };
type OpeningManaWaiver = { talent: number; effect: number; powerRow: number; rosterLine: number };
export type StepPayment = {
  buttonId: string;
  basis: "no-base-debit" | "mana" | "multiple" | "power" | "unpriced";
  token?: TokenBudget;
  powerRows?: number[];
  channel?: NonNullable<ReturnType<typeof channelCost>> & { firstBalance?: StepPayment["balance"] };
  nominalMana?: number;
  /** Follow-up only, before separate raw waiver proofs. The original
   * budget veto remains in balance until a coaching ruling. */
  adjustedMana?: number;
  adjustedBalance?: StepPayment["balance"];
  breakMana?: number | null;
  zeroStarts?: { id: string; line: number }[];
  sample?: { ageMs: number; line: number; mana: number };
  balance?: "covered" | "short" | "thin-margin" | "stale" | "intervening" | "missing";
  manaWaiver?: ManaWaiver | OpeningManaWaiver;
  grant?: { auraId: string; line: number; ageMs: number; scope: "essence" };
};

function noBaseDebit(id: string, spec: string) {
  return zeroObserved.has(id) && !paired.has(id) && manaCostRowFor(id, spec) == null;
}

// A success row can contain the pre-debit balance. Include intervening
// payer changes even on lines with no power payload or at the query time.
function index(combat: AtomicArenaCombat) {
  const byId = new Map<string, Reading[]>();
  const powers: Parameters<typeof indexPower>[0] = new Map();
  for (const [line, raw] of (combat.rawLines ?? []).entries()) {
    const r = parseLine(raw);
    if (!r) continue;
    const add = (id: string, pools: Pool[], barrier: boolean, start?: string) => {
      if (!combat.units[id]) return;
      const list = byId.get(id) ?? [];
      list.push({ at: r.timestamp, line, pools, barrier, start });
      byId.set(id, list);
    };
    const a = r.advanced;
    const pools = a?.powers.filter(p => p.powerType === 0);
    if (a && pools?.length) {
      const debit = statedManaDebit(r.eventName, r.params[0], a.actorGuid,
        r.castCosts?.find(c => c.powerType === 0)?.cost);
      add(a.actorGuid, debit ? pools.map(p => ({
        ...p, current: manaAfterPayment(p.current, debit),
      })) : pools, false);
    }
    const barrier = paymentBarrier(r);
    indexPower(powers, r, line, barrier);
    if (barrier) add(barrier, [], true,
      r.eventName === "SPELL_CAST_START" && r.spell ? String(r.spell.spellId) : undefined);
  }
  return { byId, powers };
}

// Only a recent, uncontested observation of the nominal budget. Never
// extrapolate regeneration or reuse this reading at a simulated delay.
export function readBudget(rows: Reading[], since: number, ms: number, price: number, spec?: string):
  Pick<StepPayment, "balance" | "sample" | "zeroStarts"> {
  const prefix = rows.filter(r => r.at >= since && r.at <= ms);
  const last = prefix.filter(r => r.pools.length && r.at < ms).at(-1);
  if (!last || last.pools.length !== 1) return { balance: "missing" };
  const { current, max } = last.pools[0];
  if (!validPool(last.pools[0]))
    return { balance: "missing" };
  const ageMs = ms - last.at;
  const sample = { ageMs, line: last.line, mana: current };
  if (ageMs > observationMs) return { sample, balance: "stale" };
  // One strictly interior start can be distinguished from a debit.
  // Success, other costs and endpoint ordering remain independent vetoes.
  const zeroStarts: NonNullable<StepPayment["zeroStarts"]> = [];
  for (const r of prefix) {
    if (r === last || (r.at < last.at && r.line < last.line)) continue;
    if (r.barrier && spec && r.start && r.line > last.line &&
        singleInteriorStart(zeroStarts.length > 0, last.at, r.at, ms) && noBaseDebit(r.start, spec)) {
      zeroStarts.push({ id: r.start, line: r.line });
      continue;
    }
    if (r.barrier || r.pools.length !== 1 || r.pools[0].max !== max || r.pools[0].current !== current)
      return { sample, balance: "intervening" };
  }
  if (current < price) return { sample, balance: "short" };
  // Calibration reserve, not a bound on what the game can deduct.
  return { sample, ...(zeroStarts.length ? { zeroStarts } : {}), balance: current - price >= shapes.reserve ? "covered" : "thin-margin" };
}

// A grant is separate evidence. In particular an Essence Burst charge
// does not establish that all components of a composite cost are free.
function grant(u: ICombatUnit, button: string, since: number, ms: number): StepPayment["grant"] {
  if (button !== "364343" || String(u.spec) !== "1468") return;
  const changes = u.auraEvents.filter(r => r.destUnitId === u.id && r.timestamp >= since && r.timestamp <= ms &&
    r.spellId === "369299" && ESSENCE_BURST_AURA_IDS.has(r.spellId));
  const r = changes.at(-1);
  if (!r?.spellId || !r.srcUnitId || r.auraType !== "BUFF" || r.logLine.lineIndex == null ||
      r.timestamp !== r.logLine.timestamp || ms <= r.timestamp + RESYNC_BATCH_SPAN_MS ||
      isResyncBatchAt(u, r.timestamp)) return;
  const ageMs = ms - r.timestamp;
  if (ageMs >= 15000) return;
  const event = r.logLine.event;
  const prior = changes.at(-2);
  if (event !== LogEvent.SPELL_AURA_APPLIED &&
      !(event === LogEvent.SPELL_AURA_REFRESH && prior?.spellId === r.spellId &&
        prior.srcUnitId === u.id && prior.timestamp === r.timestamp && prior.amount === 1 &&
        prior.logLine.event === LogEvent.SPELL_AURA_REMOVED_DOSE)) return;
  if (r.srcUnitId !== u.id) return;
  return { auraId: r.spellId, line: r.logLine.lineIndex, ageMs, scope: "essence" };
}

export function buildStepPayment(combat: AtomicArenaCombat, clock: (ms: number) => number | null) {
  let activity: ReturnType<typeof index> | undefined;
  return (u: ICombatUnit, step: RescueStep, ms: number, breakId: string): RescueStep => {
    if (!step.openInputs.includes("resource") || inventory._meta.build !== shapes.build || shapes.observationMs !== observationMs) return step;
    const id = step.spellId;
    const buttonId = id === "155777" && COMPANION_CAST_ROWS.get("774")?.includes(id) ? "774" : id;
    const payment: StepPayment = { buttonId, basis: "unpriced" };
    const since = clock(ms);
    const roster = uniqueOpeningRoster(combat, u, ms);
    if (since != null && roster && String(roster.info.specId) === String(u.spec)) {
      const spec = String(u.spec);
      // Reconstruct only evidence available at the decision. Never use
      // later casts to price this prefix or an unmatched talent purchase.
      const payer = prefixUnit(u, ms);
      if (payer.info) payer.info = {
        ...payer.info,
        talents: verifiedOpeningTalents(combat, u, ms) ? payer.info.talents : [],
        pvpTalents: roster.info.pvpTalents.map(String),
      };
      const bounds = { startTime: Math.max(combat.startTime, since), endTime: ms + 1 };
      const quote = (spell: string) => manaPrice(payer, spell, bounds, "accusation");
      if (!noBaseDebit(breakId, spec)) {
        const cost = manaOnly.has(breakId) && !paired.has(breakId) ? quote(breakId)?.required(ms) : null;
        payment.breakMana = cost != null && cost > 0 ? cost : null;
        if (payment.breakMana == null) return { ...step, payment };
      }
      const follow = quote(buttonId);
      const price = follow?.required(ms);
      if (noBaseDebit(buttonId, String(u.spec))) payment.basis = "no-base-debit";
      if (multiple.has(buttonId)) payment.basis = "multiple";
      if ((manaOnly.has(buttonId) || multiple.has(buttonId)) && price != null && price > 0) {
        if (manaOnly.has(buttonId)) payment.basis = "mana";
        payment.nominalMana = price;
        const witness = grant(u, buttonId, since, ms);
        if (witness) payment.grant = witness;
      }
      const model = stepCost(buttonId, spec, shapes.build);
      if (model && !paired.has(buttonId) && payment.basis !== "no-base-debit") {
        activity ??= index(combat);
        payment.powerRows = model.costs.map(c => c.row);
        const token = model.costs.find(c => c.type !== 0);
        const mana = model.costs.find(c => c.type === 0);
        if (mana && !mana.rate && price !== mana.units) return { ...step, payment };
        const channel = channelCost(model.costs[0], model);
        if (channel) {
          payment.channel = channel;
          if (mana) payment.channel.firstBalance = readBudget(activity.byId.get(u.id) ?? [], since, ms,
            channel.firstUnits + (payment.breakMana ?? 0), spec).balance;
        }
        payment.basis = token ? (mana ? "multiple" : "power") : "mana";
        if (mana) payment.nominalMana = channel?.fullUnits ?? mana.units;
        if (token) payment.token = tokenBudget(u, activity.powers.get(u.id) ?? [], since, ms,
          { ...token, units: channel?.fullUnits ?? token.units }, noBaseDebit, model.grants);
      }
      // Each waiver covers an exact DB2 slot on the follow-up.
      // The breaker keeps its nominal price and budget check.
      if (buttonId === "8936" && payment.basis === "mana" && payment.nominalMana !== undefined) {
        activity ??= index(combat);
        const waiver = regrowthManaWaiver(u, activity.powers.get(u.id) ?? [], since, ms, breakId, payment.nominalMana, roster);
        if (waiver) payment.manaWaiver = waiver;
      }
      // This occurrence establishes only the Mana component of a composite
      // price. The missing Holy Power model keeps resource open below.
      if (!model && protectionManaMask && buttonId === wordOfGlory && spec === "66" &&
          payment.basis === "multiple" && payment.nominalMana === protectionMana &&
          roster.info.pvpTalents.filter(id => id === bearTheBurden).length === 1) {
        payment.manaWaiver = { talent: bearTheBurden, effect: bearTheBurdenEffect,
          powerRow: protectionManaRow, rosterLine: roster.row };
      }
      const waived = payment.manaWaiver !== undefined || payment.token?.waiver?.manaEffect !== undefined;
      const total = (payment.breakMana ?? 0) + (waived ? 0 : payment.nominalMana ?? 0);
      if (total > 0) {
        activity ??= index(combat);
        const rows = activity.byId.get(u.id) ?? [];
        Object.assign(payment, readBudget(rows, since, ms, total, spec));
        // Keep the observed break and the follow-up separate. A computed
        // discount alone cannot satisfy the raw waiver or release a veto.
        if (!waived && follow && !payment.channel && payment.nominalMana === follow.nominal) {
          const adjusted = follow.at(ms);
          if (adjusted < follow.nominal) {
            payment.adjustedMana = adjusted;
            payment.adjustedBalance = readBudget(rows, since, ms,
              adjusted + (payment.breakMana ?? 0), spec).balance;
          }
        }
      }
    }
    // A missing DB2 row or an aura alone never proves affordability.
    const funded = payment.balance === "covered" ||
      ((payment.nominalMana === undefined || payment.token?.waiver?.manaEffect !== undefined) &&
        payment.breakMana === undefined);
    const covered = payment.token
      ? funded && (payment.token.state === "covered" || payment.token.state === "granted")
      : payment.basis === "no-base-debit"
      ? payment.breakMana === undefined || payment.balance === "covered"
      : payment.basis === "mana" && (payment.balance === "covered" ||
        (payment.manaWaiver !== undefined && payment.breakMana === undefined));
    return { ...step, payment, openInputs: covered ? step.openInputs.filter(k => k !== "resource") : step.openInputs };
  };
}
