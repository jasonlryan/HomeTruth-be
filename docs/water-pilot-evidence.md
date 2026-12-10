# KAN-59 synthetic escape-of-water pilot evidence

This additive `water-readiness-v1` contract is returned only for campaign key `kan59-water-readiness-v1` inside the existing authenticated partner evidence and export routes. Other campaigns retain `partner-evidence-v1` metrics and behaviour. No new database tables or migration are required.

## Source and interpretation

The exact guarded `seed-water-pilot.js` uses only the existing named synthetic Harbour Mutual programme in the isolated3375 database. It commits40distinct synthetic user/home/owner/member enrolments, current scoped synthetic consent,40PropertyTask assessment sources and matching typed `water_pilot_observation` PilotEvent rows, plus ordinary synthetic onboarding/task events. It never changes3360 or restores withdrawn consent. One programme row lock serialises the transactional idempotent seed. Repeated runs assert source identities/checklists and add nothing; no known user passwords are created for the40households.

A dated October assessment records ability to locate the stop tap, choose a safe next step, and no unresolved help issue. It does **not** assert physical tap operation, prevented leakage, maintenance completion or an insurance outcome. `evidenced` means a persisted **simulated checklist source**, not an independent real-world inspection; `homeowner_reported` is also a reconstructed synthetic scenario. JSON metadata on the task must match its observation exactly, with matching property, assigned user and generation namespace. Assessments must be within the report UTC month and not after their event; event cannot precede membership.

The fixture has20guided and20usual-journey households,15versus10ready (10versus5simulated checklist evidence;5versus5self-report). Each household has one mutually exclusive readiness evidence category and help reason. Guided:15nohelp/5cannotlocate. Usual:10nohelp/5cannotoperate/5needsprofessional. Missing assessments are excluded, not failures. Duplicate observations and shared homes are excluded.

## Governance and privacy

Reuse current programme authorization, independent export authorization, approval allowlisting, current three-scope consent, membership/duplicate enrolment filtering, complete UTC months, campaign isolation and final revocation/consent/settings rechecks. Source tasks are read again before returning; changes produce409retry. Sponsor output contains no household/source/user/property/task identifiers or event rows.

Minimum source population and each arm is10. Any positive readiness/evidence/help-reason cell or complement below5withholds the **entire water block**, including arm totals, costs and derived comparisons. This conservative secondary suppression prevents category sums and equivalent cross-table measures reconstructing a hidden cell. No-data/suppressed blocks return emptyarms and nullcomparison/decision. Existing campaign metric suppression remains unchanged; downloaded copies cannot be recalled.

## Comparison and decision

Equal-sized eligible tested arms are required for incremental counts/costs. Simulated delivery/support costs are GBP900guided versus400usual; arithmetic difference500for5additional ready households is100per additional ready household. This is not claim savings or proof of value for money. A Newcombe95% interval using Wilson score limits gives the25percentage-point readiness difference an interval of approximately-4.7to49.4points. It is descriptive; deterministic synthetic allocation establishes no causal effect.

Positive simulated improvement below an explicitly **illustrative, unapproved GBP150 ceiling** permits only a proposed bounded further test, maximum100households, after product/privacy approval and a preregistered success/cost gate. Neutral/adverse outcomes require revising the test; higher simulated incremental cost says not to expand at that cost. Unequal/protected/incomplete comparison evidence cannot justify expansion. These are demonstration decision rules, not an approved insurer budget or funding/launch decision.

Claims frequency/severity, escaped-water incidents, comparable insured exposure, device performance, premiums, long-term readiness and financial benefits remain unmeasured. Service reminders are not evidence of water prevention.

## Verification

Run `node --test tests/waterPilot.test.js tests/waterPilotService.test.js`, existing `node scripts/verifyPartnerEvidence.js` and `node scripts/verifyPilotReportingCoverage.js`. The guarded seed runs only from the durable demo backend with its exact private synthetic state. Verify a second run reports`added:0`; verify source row counts and live authorized evidence/export plus sponsor/analyst/auditor/household denial boundaries. No production or real-partner reporting approval is conveyed.
