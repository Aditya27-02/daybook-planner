#!/bin/bash
# Gets a fresh computer ready to work on Daybook.
set -e
cd "$(dirname "$0")/.."
npm ci --no-audit --no-fund
npm run typecheck
# Windows uses the installed Edge; everything else needs Playwright's Chromium.
if [ "$(uname -s)" = Linux ]; then
  npx playwright install --with-deps chromium || npx playwright install chromium
fi
echo "Ready. Now: npm test && npm run test:e2e"
