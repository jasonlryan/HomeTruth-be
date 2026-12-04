#!/usr/bin/env bash
# Shared launcher validation; source after changing to the backend root.
project="${COMPOSE_PROJECT_NAME:-hometruth-investor-demo}"
[[ "$project" == hometruth-investor-demo || "$project" =~ ^hometruth-investor-demo-[a-z0-9][a-z0-9_-]*$ ]] || { echo 'Invalid COMPOSE_PROJECT_NAME' >&2; exit 2; }
state="$PWD/.investor-demo"
if [[ "$project" != hometruth-investor-demo ]]; then state="$state/projects/$project"; fi
envfile="$state/local.env"
requested_db_port="${DEMO_DB_PORT:-}"
requested_qdrant_port="${DEMO_QDRANT_PORT:-}"
validate_demo_ports() {
  for value in "$DEMO_DB_PORT" "$DEMO_QDRANT_PORT" "${DEMO_API_PORT:-8360}"; do
    [[ "$value" =~ ^[1-9][0-9]{3,4}$ && "$value" -ge 1024 && "$value" -le 65535 ]] || { echo 'Invalid demo port' >&2; exit 2; }
  done
  [[ "$DEMO_DB_PORT" != "$DEMO_QDRANT_PORT" && "$DEMO_DB_PORT" != "${DEMO_API_PORT:-8360}" && "$DEMO_QDRANT_PORT" != "${DEMO_API_PORT:-8360}" ]] || { echo 'Demo services need distinct ports' >&2; exit 2; }
  if [[ "$project" == hometruth-investor-demo ]]; then
    [[ "$DEMO_DB_PORT" == 3360 && "$DEMO_QDRANT_PORT" == 6360 ]] || { echo 'Use a separate COMPOSE_PROJECT_NAME for alternate ports' >&2; exit 2; }
  else
    for value in "$DEMO_DB_PORT" "$DEMO_QDRANT_PORT" "${DEMO_API_PORT:-8360}"; do
      [[ "$value" != 3360 && "$value" != 6360 && "$value" != 8360 ]] || { echo 'Separate projects cannot use default demo ports' >&2; exit 2; }
    done
  fi
}
load_demo_settings() {
  set -a
  source "$envfile"
  set +a
  DEMO_DB_PORT="${DEMO_DB_PORT:-$DB_PORT}"
  DEMO_QDRANT_PORT="${DEMO_QDRANT_PORT:-6360}"
  [[ -z "$requested_db_port" || "$requested_db_port" == "$DEMO_DB_PORT" ]] || { echo 'DEMO_DB_PORT differs from saved project settings' >&2; exit 2; }
  [[ -z "$requested_qdrant_port" || "$requested_qdrant_port" == "$DEMO_QDRANT_PORT" ]] || { echo 'DEMO_QDRANT_PORT differs from saved project settings' >&2; exit 2; }
  [[ "${COMPOSE_PROJECT_NAME:-$project}" == "$project" && "$DB_NAME" == hometruth_investor_demo && "$DB_USER" == investor_demo && "$DB_HOST" == 127.0.0.1 && "$DB_PORT" == "$DEMO_DB_PORT" ]] || { echo 'Unexpected demo target' >&2; exit 1; }
  export COMPOSE_PROJECT_NAME="$project" DEMO_DB_PORT DEMO_QDRANT_PORT DEMO_STORAGE="$state/storage"
  validate_demo_ports
}
