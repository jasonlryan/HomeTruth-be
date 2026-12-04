#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
dir="$root/scripts/investor-demo"
source "$dir/demo-env.sh"
umask 077
mkdir -p "$state/storage"
if [[ ! -e "$envfile" ]]; then
  DEMO_DB_PORT="${DEMO_DB_PORT:-3360}"
  DEMO_QDRANT_PORT="${DEMO_QDRANT_PORT:-6360}"
  validate_demo_ports
  tmp=$(mktemp "$state/credentials.XXXXXX")
  {
    echo DB_HOST=127.0.0.1
    echo "DB_PORT=$DEMO_DB_PORT"
    echo "DEMO_DB_PORT=$DEMO_DB_PORT"
    echo "DEMO_QDRANT_PORT=$DEMO_QDRANT_PORT"
    echo "COMPOSE_PROJECT_NAME=$project"
    echo DB_USER=investor_demo
    echo DB_NAME=hometruth_investor_demo
    echo "DB_PASSWORD=$(openssl rand -hex 32)"
    echo "MAYA_PASSWORD=$(openssl rand -hex 24)"
    echo "BUYER_PASSWORD=$(openssl rand -hex 24)"
    echo "ADMIN_PASSWORD=$(openssl rand -hex 24)"
  } > "$tmp"
  ln "$tmp" "$envfile" || { echo "Concurrent setup; retry." >&2; exit 1; }
  rm "$tmp"
fi
load_demo_settings
compose=(docker compose --project-name "$project" --env-file "$envfile" -f "$dir/compose.yaml")
case "${1:-seed}" in
  seed) ;;
  reset)
    # Only the selected project and its private database/search volumes are reset.
    "${compose[@]}" down --volumes
    ;;
  *) echo "Usage: $0 [seed|reset]" >&2; exit 2 ;;
esac
"${compose[@]}" up -d --wait
# Verify the local port belongs to this project before running any migration.
[[ "$("${compose[@]}" port mysql 3306)" == "127.0.0.1:$DB_PORT" ]]
[[ "$("${compose[@]}" port qdrant 6333)" == "127.0.0.1:$DEMO_QDRANT_PORT" ]]
node -e 'const url="http://127.0.0.1:"+process.env.DEMO_QDRANT_PORT+"/readyz";(async()=>{for(let i=0;i<60;i++){try{if((await fetch(url)).ok)return;}catch{}await new Promise(r=>setTimeout(r,1000));}throw Error("Demo Qdrant is not ready")})().catch(e=>{console.error(e.message);process.exitCode=1})'
export APP_ENV=test
npm run db:migrate
manual="$DEMO_STORAGE/bosch-WAN28281GB.pdf"
if [[ ! -f "$manual" ]]; then
  tmp=$(mktemp "$DEMO_STORAGE/download.XXXXXX")
  curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --max-time 90 https://media3.bosch-home.com/Documents/9001551191_B.pdf -o "$tmp"
  node -e 'const fs=require("fs"),crypto=require("crypto");if(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex")!=="0a16c42ca9930e5511a7c163986b84c2bb73b653fde14da810b5270659268845")process.exit(1)' "$tmp"
  mv "$tmp" "$manual"
fi
node "$dir/seed.js"
node "$dir/handover-demo.js"
HANDOVER_DEMO_VERIFY_REQUIRED=true node "$dir/verify.js"
