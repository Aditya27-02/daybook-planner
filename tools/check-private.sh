#!/bin/bash
# Stops keys, key files, private mail addresses and private planning notes from being uploaded.
cd "$(dirname "$0")/.."
bad=$(
  git grep -lE 'gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9]|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}|BEGIN [A-Z ]*PRIVATE KEY|ya29\.[A-Za-z0-9]' -- . ':!tools/check-private.sh'
  git ls-files | grep -E '(^|/)(\.env[^/]*|\.dev\.vars|node_modules/.*|.*\.(jks|keystore|p12|pem|xlsx))$'
  git grep -liE '[A-Za-z0-9._%+-]+@gmail\.com' -- . ':!e2e'
  git ls-files | grep -E '(^|/)\.context/'
)
[ -z "$bad" ] && { echo "Nothing private found."; exit 0; }
echo "STOPPED, possible private data in:"; echo "$bad"; exit 1
