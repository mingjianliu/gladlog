import * as allyShield from "../scan5/allyShield";
import type { IRoundCtx } from "../scan5/ctx";
import * as listGap from "../scan5/listGap";
import * as t98 from "../scan5/t98";
import * as t100 from "../scan5/t100";
import * as t101 from "../scan5/t101";
import * as t102 from "../scan5/t102";
import * as t103 from "../scan5/t103";
import * as t104 from "../scan5/t104";
import * as t105 from "../scan5/t105";
import * as t106 from "../scan5/t106";
import * as t107 from "../scan5/t107";
import * as t112 from "../scan5/t112";
import * as t114 from "../scan5/t114";
import * as t119 from "../scan5/t119";
import * as t153 from "../scan5/t153";
import * as t156 from "../scan5/t156";
import * as t165 from "../scan5/t165";
import * as t169 from "../scan5/t169";
import * as t173 from "../scan5/t173";
import * as t189 from "../scan5/t189";
import * as t190 from "../scan5/t190";
import * as t554 from "../scan5/t554";
import * as t556 from "../scan5/t556";
import * as t559 from "../scan5/t559";
import type { IContext } from "../verify/rounds";
import type { RegressionResult } from "./regressionLibrary";

export interface SpecialtyWitness {
  check: string;
  kind: string;
  offMs: number;
  fact: string;
  detail: string;
  line?: string;
}

const modules = [allyShield, listGap, t106, t107, t119, t153, t156, t165, t190, t554, t556, t559, t98, t100, t101, t102, t103, t104, t105, t112, t114, t169, t173, t189];
const byCheck = new Map<string, (context: IRoundCtx) => void>(
  modules.flatMap((module) => module.CHECKS.map((name) => [name, module.run])),
);

export function runHistoricalSpecialty(base: IContext, check: string) {
  const run = byCheck.get(check);
  if (!run) throw new Error("Historical specialty is not registered: " + check);
  let checked = 0;
  const hits: SpecialtyWitness[] = [];
  run({
    ...base, ref: base, firstOwnerOfRound: true,
    bump(name, n = 1) {
      if (name === check) checked += n;
    },
    violate(name, kind, atMs, factId, detail, line) {
      if (name !== check) return;
      hits.push({ check: name, kind, offMs: atMs - base.start,
        fact: `${base.roundKey}#${name}#${kind}#${factId}`, detail, line });
    },
  });
  return { checked, hits };
}

export function matchSpecialtyWitness(
  hits: readonly SpecialtyWitness[],
  witness: SpecialtyWitness,
) {
  return hits.find((hit) => hit.check === witness.check && hit.kind === witness.kind &&
    hit.offMs === witness.offMs && hit.fact === witness.fact);
}

export function compareHistoricalSpecialty(
  id: string,
  witness: SpecialtyWitness,
  before: ReturnType<typeof runHistoricalSpecialty>,
  current: ReturnType<typeof runHistoricalSpecialty>,
  warning: boolean,
): RegressionResult {
  const old = matchSpecialtyWitness(before.hits, witness);
  const live = matchSpecialtyWitness(current.hits, witness);
  return {
    id, method: "specialty-replay",
    status: !old ? "positive-control-missed" : live ? "present" : "witness-not-reproduced",
    before: { hit: old, checked: before.checked, warning },
    current: { hit: live, checked: current.checked, otherHits: current.hits.length - Number(Boolean(live)) },
    note: warning ? "This case tests a warning, not established game mechanics" : undefined,
  };
}
