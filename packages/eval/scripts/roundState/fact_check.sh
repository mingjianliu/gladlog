#!/usr/bin/env bash
# Run at the repo root. A failed shard or partial corpus cannot pass.
set -euo pipefail
if [[ $# -lt 3 || $# -gt 4 ]]; then
  echo 'usage: fact_check.sh manifest round-count new-output [baseline-output]' >&2
  exit 2
fi
scripts=packages/eval/scripts/roundState
output=$3
mkdir "$output"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}"
for shard in 0 1 2 3; do
  node_modules/.bin/tsx "$scripts/factCapture.ts" "$1" "$output" "$shard"
done
if [[ $# == 4 ]]; then
  python3 "$scripts/fact_gate.py" --group "$2" "$4" "$output" --out "$output/report.json"
else
  python3 "$scripts/fact_gate.py" --inventory --group "$2" "$output" --out "$output/report.json"
fi
