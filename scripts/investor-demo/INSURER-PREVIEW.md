# KAN-25 insurer synthetic preview

This preview uses the shared programme/cohort/campaign/consent/reporting model.
`PartnerProgramme.entitlement.contentPack = { key: "insurer-home-care", version: 1 }`
selects a server-curated public content pack for an insurer. No schema change,
new global role, new reporting metric, task rule fork or individual partner access
is introduced. Unknown versions and mismatched partner types produce no pack.
Future packs extend the registry with their own version/type; no mortgage-provider
or developer pack is implemented here. This is a bounded KAN-24 configuration
extension, not approval of the complete integration contract.

The six document suggestions cover policy, renewal, EPC, survey, service and
maintenance records. HSE homeowner gas guidance and GOV.UK EPC information were
checked on 3 December 2026. Their URLs, editorial interpretations and review status
are attached to the content. HomeTruth record-keeping suggestions are labelled as
editorial and awaiting product approval. Source checking is not commercial copy
approval. No mandatory insurer upload, policy requirement or causal outcome is
asserted.

## Run locally

After ordinary isolated investor-demo setup/migrations, from this backend checkout:

```sh
node scripts/investor-demo/insurer-pack.js seed
node scripts/investor-demo/insurer-pack.js validate
bash scripts/investor-demo/start-insurer-api.sh
node scripts/investor-demo/verify-insurer-api.js
node scripts/investor-demo/insurer-pack.js verify
```

The destination guard is exactly the existing loopback MySQL investor demo on
127.0.0.1:3360. The seed adds only `kan25-insurer-preview-v1` and its synthetic
identities/property/events; it never enrols Maya or modifies another programme.
The seed uses a writer lock and transaction, writes its random private password
before creating rows, and refuses a conflicting/invalid/missing manifest for an
existing programme. Interrupted creation can reuse a valid pending manifest;
malformed manifests fail without mutation. Restore a lost manifest rather than
rotating credentials or overwriting a programme. Reruns preserve record identities
and task status; ordinary task generation may record another generation event.
After an interrupted process, inspect the lock PID before removing a stale lock.

The ignored `.investor-demo/insurer-pack.json` holds random fixture credentials and
IDs with private file permissions. Do not commit or print it. The launcher validates
the exact programme, insurer identity, pack selection, synthetic staff passwords,
scoped roles, home ownership and campaign/cohort mapping before enabling reporting
for only this synthetic programme in this separate process. It ignores ambient
allowlists and provider credentials. It has no provider-backed manual mode.
It listens on 8364; existing 8360/8361 processes stay independent. Qdrant/provider
features are unavailable and are not part of this rehearsal.

Run the frontend feature checkout on loopback 3024, proxying to 8364 with the
ordinary investor-demo proxy flags. Sign in using the private homeowner credentials
and open `/partner/kan25-insurer-preview-v1`. Processing is required; analytics,
reporting and partner contact remain optional. Connect the existing synthetic home,
follow the property-specific home link, review the saved service-date fact and
update the existing service review task. The rule is the ordinary
`maintenance.next_service_due` → `PropertyTask(service_due)` mapping, with owner
`PropertyPerson` permissions. A date in this synthetic fixture is not an actual
engineer's recommendation.

The HTTP verifier deliberately claims the synthetic membership, grants processing/
analytics/reporting with contact off, attaches its home, and toggles only the
fixture's service task open/dismissed. It checks scoped reporting/export and denied
individual partner access. `insurer-pack.js verify` reads persisted PilotEvents to
prove task activity is linked to the exact programme and property task under the
aggregate-analytics context. It does not mutate the action.

The analyst can view/export October 2026 evidence: ten eligible synthetic members,
five task interactions, 50%. Robin joins in December and is excluded from October's
population. December browser/API task activity remains in December and does not
change the October pack. The monthly service only supports completed months; the
current action will enter a later eligible completed-month report subject to then
current consent, membership and disclosure rules. This preview does not invent a
backdated operational action to manufacture an immediate report change.

`taskEngagement` counts people with completion, dismissal or not-relevant activity;
it is not completed maintenance, prevention, claims reduction or policy compliance.
October events are explicitly synthetic and do not prove underlying maintenance.
No maintenance-specific due-task denominator or outcome measure is added. The
privacy auditor can read definitions but cannot load/export metrics. The analyst
cannot read the homeowner's tasks or documents. The homeowner gains no reporting
staff assignment.

KAN-19 interpretation/privacy acceptance, KAN-24 full contract acceptance,
commercial editorial/source approval, real co-branding and target-environment
rehearsal remain open. This local synthetic run does not satisfy those gates or
approve a real programme. HomeTruth currently has no hosted staging/production.
