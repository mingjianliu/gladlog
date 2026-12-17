#!/bin/sh
# Run from repository root with an isolated, frozen capture and its baseline.
set -eu
run=${1:?pass the experiment directory}
tool=packages/eval/scripts/roundState
tsx=node_modules/.bin/tsx
py=${PYTHON:-python3}
export OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 MKL_NUM_THREADS=1
mkdir -p "$run/components/arms"
"$tsx" "$tool/scan.ts" "$run"
# Bound memory by decoding one shard at a time.
for module in arms controlAudit spatial; do
  for shard in s0 s1 s2 s3; do
    "$tsx" "$tool/$module.ts" "$run" "$shard"
  done
  if [ "$module" != arms ]; then "$tsx" "$tool/$module.ts" "$run" merge; fi
done
"$py" "$tool/compare.py" "$run"
for module in defense scenario; do
  "$tsx" "$tool/$module.ts" "$run"
done
for module in cooldown_audit peers querycheck risk ablate drcheck; do
  "$py" "$tool/$module.py" "$run"
done
"$py" "$tool/pack.py" "$run" --components
