#!/bin/sh
# From the repo root, point to a completed paired capture, not the live library.
set -eu
run=${1:?capture directory required}
tool=packages/eval/scripts/roundState
if test -e "$run/product/components/arms"; then
  echo 'Use a fresh directory for the production capture.' >&2
  exit 1
fi
mkdir -p "$run/product"
cp "$run/manifest.json" "$run/product/manifest.json"
node_modules/.bin/tsx "$tool/production.ts" "$run"
python3 "$tool/production.py" "$run"
