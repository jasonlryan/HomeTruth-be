# KAN-58: permanent main demo launcher

This launcher starts existing data services; it never seeds, migrates, resets,
recreates volumes, installs packages, fetches code or kills an existing listener.
It uses normal server.js and react-scripts callers. Keep database and Qdrant
settings pointed at the established investor demo. Never run setup.sh for a restart.

Layout (outside disposable feature worktrees):

```
demo-main/
  backend/        # HomeTruth-be, clean main
  frontend/       # HomeTruth-frontend, clean main
  runtime/        # private, untracked persistent configuration
    config.json
    jwt
    admin.env
    partner-evidence.json
```

In each checkout run `git fetch origin`, `git switch main`,
`git merge --ff-only origin/main`, then `npm ci`. Each checkout must own its
node_modules; external dependency symlinks are rejected. Both siblings must be
clean, including untracked files, and exactly match their fetched origin/main.
The launcher does not verify the remote again: fetch immediately before cutover.

Create runtime with mode 0700 and its private files with mode 0600. Keep it outside
both repositories. Provision configuration privately from the existing working
runtime, never commit it or paste credentials into a PR. Example structure below
uses placeholders, not operational credentials:

```json
{
  "apiEnv": {
    "DB_HOST": "127.0.0.1",
    "DB_PORT": "3360",
    "DB_NAME": "hometruth_investor_demo",
    "DB_USER": "investor_demo",
    "DB_PASSWORD": "<existing database password>",
    "APP_NAME": "HomeTruth",
    "SSL": "false",
    "SENDGRID_API_KEY": "SG.demo-disabled",
    "OPENAI_API_KEY": "demo-disabled",
    "APPLIANCE_AGENT_ENABLED": "false",
    "SERPAPI_KEY": "demo-disabled",
    "AGENCY_REF": "demo",
    "CLIENT_ID": "demo",
    "CLIENT_SECRET": "demo",
    "QDRANT_URL": "http://127.0.0.1:6360",
    "QDRANT_COLLECTION_NAME": "investor_demo_documents",
    "QDRANT_USER_DOCUMENTS_COLLECTION": "investor_demo_user_documents"
  },
  "jwtFile": "jwt",
  "adminFile": "admin.env",
  "partnerFile": "partner-evidence.json",
  "mayaPassword": "<existing synthetic Maya password>",
  "buyerPassword": "<optional existing synthetic buyer password>"
}
```

The permanent root is resolved from the current home directory as
`~/Developer/HomeTruth/demo-main`; temporary lookalike folders are rejected.
Database host/name/port and Qdrant URL/collections are checked against the
established investor targets shown above.

Private files and their containing paths must not be symlinks, including links
to disposable temporary files. The partner fixture must identify
`ht331-synthetic-evidence-v1`. API integration settings shown as inert placeholders
are required by the normal server configuration; replace the AI/search placeholders
privately when live homepage answers are needed.

Persist the existing JWT secret in jwt (minimum 32 characters); do not regenerate
it on restarts. admin.env contains LOCAL_ADMIN_EMAIL and LOCAL_ADMIN_PASSWORD.
partner-evidence.json is the existing role-login fixture. Preserve its schema
and programme IDs; approval is derived from its validated synthetic programmeId. Carry all currently required API environment settings into
apiEnv, including mail/service placeholders already used locally and optional
OPENAI_API_KEY/SERPAPI_KEY or model settings. The launcher never reads credentials
from another worktree. Configured AI is optional; a live homepage answer still
requires the working provider configuration. Secrets remain on server callers.

Optional KAN-57 frontend integration (frontend PR #49 must be merged first):

```json
"insurer": { "port": 8364, "manifest": "insurer-pack.json" }
```

The manifest can also point to the existing persistent partner backend manifest.
It must be private. This enables both local insurer flags and port 8364 routing;
it does not start that dedicated backend. Without this block, insurer flags are
disabled even if inherited from a shell. Core journeys stay on 8360. Homepage
questions stay enabled with their existing four suggestions plus free question.

During a presentation leave the running services alone. At an agreed restart
window, stop the known frontend/API processes gracefully in their owning
terminals. Do not kill by port. Then run these commands from backend in separate
terminals, substituting the absolute private config path:

```sh
node scripts/investor-demo/main-demo.cjs backend /path/to/demo-main/runtime/config.json --preflight
node scripts/investor-demo/main-demo.cjs frontend /path/to/demo-main/runtime/config.json --preflight
node scripts/investor-demo/main-demo.cjs backend /path/to/demo-main/runtime/config.json
node scripts/investor-demo/main-demo.cjs frontend /path/to/demo-main/runtime/config.json
```

`--check-config` performs the same configuration/checkout checks without binding
any port, including while the demo is running. Preflight checks configuration, both checkouts, installed dependency locations
and the selected service's vacant port; it starts no app and prints no secrets.
A busy port fails closed. Startup always binds loopback API 8360/frontend 3000,
forces database auto-sync off and retains configured storage. Ctrl-C/SIGTERM is
forwarded to the child. Keep the two owning terminals or a private process
supervisor for durable use; the launcher does not detach itself.

After cutover verify localhost:3000 homepage (a live sourced answer), Maya's
populated Control Centre/documents/tasks, Admin's Brighton Data Room and each
partner role. Verify insurer preview separately if enabled. No live restart or
browser journey is implied by passing unit tests.

Run isolated guard tests with:

```sh
node --test scripts/investor-demo/main-demo.test.cjs
```

Tests use temporary synthetic repositories/config only and an ephemeral loopback
port. They do not open ports 3000, 8360 or any demo database.

For the operator-approved paid manual lookup demo, set
`apiEnv.APPLIANCE_AGENT_ENABLED` to the string `"true"` and privately supply the
approved `OPENAI_API_KEY`. Explicit `"true"` and `"false"` are preserved; omitted
means false. Preflight validates the actual agentExecutionPolicy without provider
calls, including GBP admission and budget/turn/deadline limits. The paid runtime
uses `OPENAI_API_KEY`, optional `OPENAI_LLM_MODEL` and
`APPLIANCE_AGENT_SEARCH_MODEL`; it uses hosted OpenAI search, so SERPAPI_KEY is not
required for that path. Embeddings use optional OPENAI_EMBEDDINGS_API_KEY and
otherwise the same OpenAI key. Preserve any existing policy/model overrides in
apiEnv. This launcher neither tests credential validity remotely nor invokes a
lookup. Normal scoped confirmation and admission checks remain in the API.

The CLI itself must be invoked directly from the permanent backend main checkout.
A launcher copied into a feature checkout or reached through a symlink is refused
before private configuration is read, even when passed the permanent config path.
