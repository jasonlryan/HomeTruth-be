# Local investor demo data

From the backend checkout, run `bash scripts/investor-demo/setup.sh` with Docker Compose, Node dependencies and OpenSSL installed. The script starts its own MySQL service on loopback port 3360, applies this checkout’s ordinary migrations, and seeds one transaction. To rebuild the synthetic database, run `bash scripts/investor-demo/setup.sh reset`. Stop any demo API before resetting. A second seed on populated data refuses to overwrite it.

Connection settings and generated Maya/Admin passwords are in the ignored, private `.investor-demo/local.env`. The fixture accounts are maya.demo@example.invalid and admin.demo@example.invalid. The other synthetic users have no distributed password. No payment or mail APIs are invoked. Use a separate demo API/working directory, upload store and Qdrant collections when attaching the frontend; do not point a demo API at the working database or search index.

Brighton v1 originates from the styleguide’s fabricated Brighton address list and John Doe ledger. Stable source keys use properties.source_ref. The investor_demo portfolio_record facts preserve the original property type, listed document names and demo provenance. Ledger entries retain source dates, amounts, vendors and payment states. Listed documents have no invented binaries or vectors. Maya’s PDFs are parsed into private document records; vector indexing is a separate app operation. The manufacturer manual is downloaded from Bosch and hash-checked, outside Git. The schema fingerprint covers table definitions, keys and constraints and excludes next auto-increment values.

Start the isolated product API with `bash scripts/investor-demo/start-api.sh`. It listens on 127.0.0.1:8360 and uses a fresh signing secret on each start. Run `node scripts/investor-demo/verify-api.js` against that process to check real login, admin-only access, portfolio totals, plan filters, dataset boundaries and John’s ledger. Configure the investor frontend proxy to use port 8360. This launcher is for the Data Room rehearsal. External integrations are disabled and vector retrieval requires a separately provisioned local index.

To refresh the private knowledge snapshot, run `node scripts/investor-demo/import-knowledge.js /absolute/path/to/styleguide` once. It reads only the shared knowledge index, checks both namespaces against their source record counts and atomically saves the text to the ignored .investor-demo directory. The admin reader searches this snapshot locally and works with the Styleguide stopped. Preserve .investor-demo when switching to a main checkout (the document rows also point at this demo’s storage directory).

Maya’s home items and existing manual are available in the default local launcher. The optional `--live-manual` mode accepts an explicitly supplied `INVESTOR_DEMO_OPENAI_KEY` and runs the manufacturer lookup with the product’s UK pilot limits. Use this mode only for an authorised provider-backed rehearsal.


## KAN-12 / HT-331 synthetic partner evidence rehearsal

The versioned fixture uses the existing Partner → Programme → Campaign → Cohort →
Member records, matching ConsentRecord scopes and PilotEvent instrumentation.
It creates its own synthetic users and programme; it does not enrol the Brighton
portfolio or Maya, change an existing partner, or enable a real programme. The
Admin ontology already maps programme/participation and consent/access records;
PilotEvent supplies recorded engagement rather than property outcomes.

After the ordinary isolated demo setup and migrations, run:

```sh
node scripts/investor-demo/partner-evidence.js seed
node scripts/investor-demo/partner-evidence.js verify
DEMO_API_PORT=8361 bash scripts/investor-demo/start-api.sh --partner-evidence
# In another terminal, from the same checkout:
DEMO_API_PORT=8361 node scripts/investor-demo/verify-partner-api.js
```

Install both the backend dependencies and `agent-runtime` dependencies when using
this checkout to run the full product API. The fixture needs only ordinary backend
dependencies. The fixed database guard requires loopback `127.0.0.1:3360`, database
`hometruth_investor_demo`, and user `investor_demo` before importing application
models. Automatic schema sync and external service credentials are disabled in the
fixture process. Migrations remain the ordinary schema authority; none is added.

Generated analyst and privacy-auditor credentials and programme IDs are saved in
`.investor-demo/partner-evidence.json` with private file permissions. Never commit,
print or share this file. Participant passwords are random and are not distributed.
The seed is one transaction and refuses a second seed or an existing programme key;
use the existing `setup.sh reset` only when deliberately rebuilding the entire
isolated demo database, then remove the old private partner manifest before seeding.
Do not reset a running demo or an existing investor portfolio just for this rehearsal.

The fixture month is **October 2026**, not the dashboard's default previous month.
Its campaigns have the following expected results:

| Campaign | Eligible population | Expected evidence |
| --- | --- | --- |
| Synthetic measured | 10 | Activation 10 / 100%; setup, task generation, task engagement and repeat use 5 / 50%; feedback participation 0 / 0% |
| Synthetic measured | Same 10 | Document linking numerator 2 and property-question complement 2 are protected; exported counts/rates are null |
| Synthetic small | 4 | Suppressed, no population total or metric values |
| Synthetic empty | 0 | No data, no population total or metric values |

The verifier inserts one duplicate task event and proves results stay unchanged,
then removes only that duplicate. It inserts a withdrawal of one measured member's
reporting consent, proves the resulting nine-person partition is suppressed, removes
only that inserted withdrawal in `finally`, and verifies the original report returns.
Run this mutating verification before opening the fixture in the browser; do not run
concurrent fixture verifiers. Persistent effects are the new synthetic programme,
users, membership/consent/activity records and normal access audit events. Temporary
test rows are cleaned up; no existing programme or active API configuration changes.

The default launcher still enables no partner reporting. `--partner-evidence` verifies
the synthetic fixture and passes only its programme ID to the new API process. This
is a synthetic local test gate, not HT-324 privacy/product approval. `DEMO_API_PORT`
allows a separate loopback API without restarting the active demo on 8360. Without
that flag, the HTTP verifier's `--approval-required` mode checks default-off evidence
and blocked exports. The API never inherits an ambient partner approval allowlist.

For the browser, run clean frontend main on loopback port 3021 with:

```sh
HOST=127.0.0.1 PORT=3021 BROWSER=none REACT_APP_LOCAL_DEMO_PORT=3021 \
HOMETRUTH_PREVIEW_API_PROXY=true REACT_APP_LOCAL_APPLIANCE_FLOW=true \
REACT_APP_LOCAL_INVESTOR_DATA_ROOM=true HOMETRUTH_LOCAL_INVESTOR_API_PORT=8361 npm start
```

Use the ordinary login form with the private analyst credentials, then open
`/partner-programmes`, select October 2026 and load evidence. Check 10 eligible
participants and 5 / 50% task engagement, protected document/question cells, small
and empty campaign explanations. Download the JSON review pack and compare its
partitions, definitions and period with the screen; no participant/property/event
rows or feedback content/ratings belong in it. Selecting one campaign clears stale
results until reloaded and never adds a programme-total rollup. Check the same view
at 390px width. Sign out and use the privacy-auditor account: definitions are visible,
while load and export controls and their API capabilities are unavailable.

Monthly metrics measure recorded engagement, not prevention, claims, underwriting,
pricing, credit, valuation or financial outcomes. Population threshold 10 and cell /
complement threshold 5 are disclosure controls, not programme success targets.
Default-off approval, HT-319 governance and HT-320 environment rehearsal remain
separate launch requirements. Previously downloaded evidence cannot be recalled.
