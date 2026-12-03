# Local investor demo data

From the backend checkout, run `bash scripts/investor-demo/setup.sh` with Docker Compose, Node dependencies and OpenSSL installed. The script starts its own MySQL service on loopback port 3360, applies this checkout’s ordinary migrations, and seeds one transaction. To rebuild the synthetic database, run `bash scripts/investor-demo/setup.sh reset`. Stop any demo API before resetting. A second seed on populated data refuses to overwrite it.

Connection settings and generated Maya/Admin passwords are in the ignored, private `.investor-demo/local.env`. The fixture accounts are maya.demo@example.invalid and admin.demo@example.invalid. The other Brighton portfolio users have no distributed password. No payment or mail APIs are invoked. Use a separate demo API/working directory, upload store and Qdrant collections when attaching the frontend; do not point a demo API at the working database or search index.

Brighton v1 originates from the styleguide’s fabricated Brighton address list and John Doe ledger. Stable source keys use properties.source_ref. The investor_demo portfolio_record facts preserve the original property type, listed document names and demo provenance. Ledger entries retain source dates, amounts, vendors and payment states. Listed documents have no invented binaries or vectors. Maya’s PDFs are parsed into private document records; vector indexing is a separate app operation. The manufacturer manual is downloaded from Bosch and hash-checked, outside Git. The schema fingerprint covers table definitions, keys and constraints and excludes next auto-increment values.

Start the isolated product API with `bash scripts/investor-demo/start-api.sh`. It listens on 127.0.0.1:8360 and uses a fresh signing secret on each start. Run `node scripts/investor-demo/verify-api.js` against that process to check real login, admin-only access, portfolio totals, plan filters, dataset boundaries and John’s ledger. Configure the investor frontend proxy to use port 8360. This launcher is for the Data Room rehearsal. External integrations are disabled and vector retrieval requires a separately provisioned local index.

To refresh the private knowledge snapshot, run `node scripts/investor-demo/import-knowledge.js /absolute/path/to/styleguide` once. It reads only the shared knowledge index, checks both namespaces against their source record counts and atomically saves the text to the ignored .investor-demo directory. The admin reader searches this snapshot locally and works with the Styleguide stopped. Preserve .investor-demo when switching to a main checkout (the document rows also point at this demo’s storage directory).

Maya’s home items and existing manual are available in the default local launcher. The optional `--live-manual` mode accepts an explicitly supplied `INVESTOR_DEMO_OPENAI_KEY` and runs the manufacturer lookup with the product’s UK pilot limits. Use this mode only for an authorised provider-backed rehearsal.


## KAN-12 / HT-331 synthetic partner evidence rehearsal

The versioned fixture uses the existing Partner → Programme → Campaign → Cohort →
Member records, matching ConsentRecord scopes and PilotEvent instrumentation.
It creates its own synthetic users and programme; it does not enrol the Brighton
portfolio or Maya, change an unrelated partner, or enable a real programme. The
Admin ontology already maps programme/participation and consent/access records;
PilotEvent supplies recorded engagement rather than property outcomes.

After the ordinary isolated demo setup and migrations, run:

```sh
node scripts/investor-demo/partner-evidence.js seed
node scripts/investor-demo/partner-evidence.js validate
node scripts/investor-demo/partner-evidence.js verify
node scripts/investor-demo/partner-evidence.js probe
node scripts/investor-demo/partner-evidence.js recovery-test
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

Generated sponsor, programme-manager, analyst and privacy-auditor identities and programme IDs are saved in
`.investor-demo/partner-evidence.json` with private file permissions. Never commit,
print or share this file. Participant passwords are random and are not distributed.
The seed stores private credentials through an atomic temporary-file rename before
committing its database transaction, then atomically saves the resulting IDs. Repeating
`seed` reuses the validated synthetic programme, accounts and campaigns. A pending,
truncated or missing manifest is recoverable by rerunning `seed`; lost credentials are
rotated only for its synthetic staff accounts. A stale manifest after a deliberate
database reset is rebuilt against the programme key, never an untrusted saved ID.
No existing participant activity or unrelated data is deleted or recreated. Do not
reset the whole investor demo to recover this fixture.

Seed and explicit mutation/recovery probes share a private writer lock. If a process
is forcibly interrupted, inspect `.investor-demo/partner-evidence.lock` and confirm its
recorded PID is no longer running before removing that stale lock and rerunning the
command. Startup validation does not acquire a writer lock or modify data; an
incomplete identity/credential manifest fails closed and asks for seed recovery.

The partner is **Alder Vale Homes (Demo)** and the programme is **Seasonal Home Care**.
The fixture month is **October 2026**, not the dashboard's default previous month.
Its campaigns have the following expected results:

| Campaign | Eligible population | Expected evidence |
| --- | --- | --- |
| Autumn Home Check-in | 10 | Activation 10 / 100%; setup, task generation, task engagement and repeat use 5 / 50%; feedback participation 0 / 0% |
| Autumn Home Check-in | Same 10 | Document linking numerator 2 and property-question complement 2 are protected; exported counts/rates are null |
| New Homeowner Welcome | 4 | Suppressed, no population total or metric values |
| Winter Maintenance Preview | 0 | No data, no population total or metric values |

`verify` reads the persistent synthetic evidence and emits ordinary access audit
events, without inserting or withdrawing consent/activity. The explicit `probe`
command creates a disposable independently named programme with its own staff and
participants. It inserts a duplicate task event and proves results stay 5/10 = 50%,
then withdraws one member's reporting consent and proves the nine-person population
is suppressed. All disposable records are removed in `finally`. Interruption may
leave disposable probe rows, but never suppresses the persistent fixture or changes
its users' access. Its random credentials are not distributed.

The explicit `recovery-test` command uses another disposable namespace to verify
repeated seed, pending/truncated/missing manifests, stale foreign IDs, a namespace-only
clean reset, writer serialization and read-only startup validation. It confirms the
persistent fixture manifest is unchanged and removes its test namespace in `finally`.
No active API configuration, existing programme, Brighton portfolio or Maya data changes.

The default launcher still enables no partner reporting. `--partner-evidence` performs read-only identity/credential validation of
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
while load and export controls and their API capabilities are unavailable. Finally,
use the existing unrelated Maya account through the ordinary login form: the partner
workspace shows "No partner programme access", and evidence, definitions and export
requests for the synthetic programme return 403. Maya credentials remain in the
private `local.env`; no unrelated-account reporting grant is added.

Monthly metrics measure recorded engagement, not prevention, claims, underwriting,
pricing, credit, valuation or financial outcomes. Population threshold 10 and cell /
complement threshold 5 are disclosure controls, not programme success targets.
Default-off approval, HT-319 governance and HT-320 environment rehearsal remain
separate launch requirements. Previously downloaded evidence cannot be recalled.


### Interpreting the maintenance-reminder decision (KAN-12 AC5)

For October 2026, Autumn Home Check-in shows that five of ten currently
eligible participants recorded at least one task interaction: **5 / 10 = 50%**.
The engagement definition combines `task_completed`, `task_dismissed` and
`task_not_relevant`; one participant counts once across repeated events. It does
not establish that five homes completed maintenance or that the other five have
maintenance overdue. The denominator is people with current eligible membership
and three matching consent scopes, not a count of homes or tasks due that month.

The stored event-to-member mapping is `pilot_events.cohort_member_id` →
`cohort_members.id`, with matching `user_id`, `partner_id`, `partner_cohort_id`,
`partner_programme_id` and `partner_campaign_id`. Events must also carry the
aggregate-analytics consent context and occur within the selected completed UTC
month. `partnerEvidenceService` selects only those counting fields, event names
and activity dates; it deliberately excludes raw events and metadata from reports.

Operational task changes are recorded in `property_task_status_events` and can
emit a PilotEvent with `source_model=PropertyTask`, `source_id`, property context and
metadata including task type and status transition. These are existing entities,
not a new maintenance-reporting model. This fixture's aggregate events do not link
to operational task records. The reporting contract has no approved maintenance
subtype/due-date denominator or governed join from task lifecycle through a property
to eligible programme membership; its minimal event query does not read those fields.

Presenter conclusion: these figures support discussing observed engagement and
whether to investigate a general reminder. They are insufficient to conclude that
a cohort-wide maintenance reminder is warranted or to target individual households.
Before making a maintenance-specific measure, agree the maintenance task definition,
due/completed observation window, task → property → eligible member mapping,
consent/purpose approval and coverage/suppression rules. No individual task, address
or homeowner lookup is part of this partner walkthrough.

The explicit disposable `probe` also checks absent consent, withdrawn/removed
membership and ambiguous duplicate enrolment, then successfully exports before
revoking its analyst assignment and verifying that a fresh export is denied.


### Governed demo roles

The four fixture users all have ordinary `users.role=user` accounts; their authority
comes from an active `partner_programme_accesses` assignment to this exact programme.
They share the generated private manifest password and keep the existing email pattern:

| Manifest staff key | Email | Governed access |
| --- | --- | --- |
| sponsor | sponsor.evidence.demo@example.invalid | Programme overview, aggregate evidence and export |
| programme_manager | programme_manager.evidence.demo@example.invalid | Programme overview, evidence/export and programme access audit |
| analyst | analyst.evidence.demo@example.invalid | Programme overview, aggregate evidence and export |
| privacy_auditor | privacy_auditor.evidence.demo@example.invalid | Programme overview, definitions/access audit; no metrics or export |

The existing HomeTruth admin (`admin.demo@example.invalid`, credentials in private
`local.env`) manages partnerships through the HT admin workspace. It is distinct
from the client-facing programme-manager assignment and does not inherit partner
metrics or export access. No new global role or automatic admin reporting grant exists.

An older two-role manifest remains valid for read-only startup; run `seed` explicitly
once to add the sponsor and programme-manager accounts/assignments and publish the
expanded manifest. Existing programme/campaign/member/event IDs, analyst/auditor
identities and passwords are preserved. Recovery accepts only the known previous demo
labels before applying the names above; no participant activity is rewritten.

## KAN-42 appliance questions

With the typed Ask handoff enabled, appliance usage questions delegate to the
property-scoped `/items/assistance` operation. The server resolves the authorised
physical item and preserves the original question through any necessary choice.
It reads an existing suitable private manual first. Missing evidence uses the
known official-product adapter, then a bounded, transient PDF read. The approved
exact-product-page association may designate a family manual; the answer shows
that provenance and retains model-dependent qualifications. This does not relax
the separate permanent-import validator or establish latest-edition status.

The default demo performs no generation or specialist spend. Its extractive
answer mode requires one uniquely relevant, complete numbered instruction
section identified from PDF heading structure, with an exact source quotation.
Negation, numeric settings, ambiguous headings and unsupported tasks return an
explicit unknown. This is a bounded procedure-reading capability, not general
appliance diagnosis or unrestricted setting recommendations. A separately
configured `HT_APPLIANCE_ANSWER_SYNTHESIS_ENABLED=true` with a legitimate provider
credential can use the existing source-answer operation; it is off by default and
is not enabled by the isolated investor launcher.

When deterministic lookup misses, the existing specialist operation remains
behind `APPLIANCE_AGENT_ENABLED`, write permission, scoped explicit confirmation,
version and request-key checks, and ordinary GBP admission. Provider snippets do
not support an answer: the resulting PDF must pass the strict full-model and
operating-text checks. No answer request automatically writes a document, an
appliance association or a retrieval point. Keeping a supported official
reference, or importing a strict specialist candidate, remains a separate
explicit save action. Source URLs and runtime selection are server-owned.
