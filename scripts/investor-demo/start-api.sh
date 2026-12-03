#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
set -a
source .investor-demo/local.env
set +a
[[ "$DB_NAME" == hometruth_investor_demo && "$DB_USER" == investor_demo && "$DB_HOST" == 127.0.0.1 && "$DB_PORT" == 3360 ]] || exit 1
api_port=${DEMO_API_PORT:-8360}
[[ "$api_port" =~ ^[0-9]+$ && "$api_port" -ge 1024 && "$api_port" -le 65535 ]] || { echo "Invalid DEMO_API_PORT" >&2; exit 2; }
evidence_ids=
if [[ "${1:-}" == "--partner-evidence" ]]; then
  # Only the versioned synthetic fixture may be enabled by this local launcher.
  node scripts/investor-demo/partner-evidence.js validate
  evidence_ids=$(node -e 'const fs=require("fs");const f=JSON.parse(fs.readFileSync(".investor-demo/partner-evidence.json"));if(f.synthetic!==true||f.programmeKey!=="ht331-synthetic-evidence-v1"||!Number.isSafeInteger(f.programmeId)||f.programmeId<1)process.exit(1);process.stdout.write(String(f.programmeId))')
  shift
fi
lookup=false
openai_key=demo-disabled
if [[ "${1:-}" == "--live-manual" ]]; then
  : "${INVESTOR_DEMO_OPENAI_KEY:?Provide an approved investor lookup credential}"
  lookup=true
  openai_key="$INVESTOR_DEMO_OPENAI_KEY"
elif [[ $# != 0 ]]; then
  echo "Usage: $0 [--partner-evidence] [--live-manual]" >&2
  exit 2
fi
# Keep the demo independent of developer credentials and shared retrieval collections.
exec env -i PATH="$PATH" HOME="$HOME" NODE_ENV=development APP_ENV=local AUTO_SYNC_DB=false \
  DB_HOST="$DB_HOST" DB_PORT="$DB_PORT" DB_NAME="$DB_NAME" DB_USER="$DB_USER" DB_PASSWORD="$DB_PASSWORD" \
  JWT_SECRET="$(openssl rand -hex 48)" PORT="$api_port" LISTEN_HOST=127.0.0.1 \
  PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS="$evidence_ids" \
  FRONTEND_URL=http://localhost:3014 SERVER_BASE_URL="http://127.0.0.1:$api_port" APP_NAME=HomeTruth \
  HT_APPLIANCE_ITEMS_ENABLED=true HT356_ASK_MANUAL_HANDOFF=true APPLIANCE_AGENT_ENABLED="$lookup" APPLIANCE_AGENT_BUDGET_CURRENCY=GBP \
  SENDGRID_API_KEY=SG.demo-disabled OPENAI_API_KEY="$openai_key" SERPAPI_KEY=demo-disabled \
  AGENCY_REF=demo CLIENT_ID=demo CLIENT_SECRET=demo SSL=false QDRANT_URL=http://127.0.0.1:6360 \
  QDRANT_COLLECTION_NAME=investor_demo_documents QDRANT_USER_DOCUMENTS_COLLECTION=investor_demo_user_documents \
  node server.js
