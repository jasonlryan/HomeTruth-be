#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
source scripts/investor-demo/demo-env.sh
load_demo_settings
if [[ -z "${BUYER_PASSWORD:-}" ]]; then
  BUYER_PASSWORD=$(openssl rand -hex 24)
  printf '\nBUYER_PASSWORD=%s\n' "$BUYER_PASSWORD" >> "$envfile"
  export BUYER_PASSWORD
fi
export APP_ENV=test
node scripts/investor-demo/handover-demo.js
