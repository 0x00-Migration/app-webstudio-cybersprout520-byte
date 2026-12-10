#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v acdev >/dev/null 2>&1; then
  echo "acdev is required. Install Dopame OS tooling first." >&2
  exit 1
fi

cd "$ROOT"
exec acdev install
