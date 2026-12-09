#!/bin/sh
# The one entry point for scheduled refreshes. Cron and the systemd timer both
# call this, so the token path and the lock live in exactly one place.
set -eu

TOKEN_FILE=${HAPI_TOKEN_FILE:-/home/tejes/.config/hapi/hf_token}
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

cd "$ROOT"
if [ -r "$TOKEN_FILE" ]; then
  HF_TOKEN=$(cat "$TOKEN_FILE")
else
  # A missing token file must not freeze the dataset either: the refresh
  # warns and crawls anonymously, relying on the cache and the coverage guard.
  echo "hapi refresh: WARNING: token file $TOKEN_FILE is not readable; continuing without a token" >&2
  HF_TOKEN=""
fi
export HF_TOKEN
# A dropped cron is covered by the timer and vice versa. The lock makes a
# overlapping trigger a no-op instead of two crawls against the Hub.
exec flock -n data/refresh.lock npm run refresh:server
