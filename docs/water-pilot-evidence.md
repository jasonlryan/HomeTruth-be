# KAN-59 synthetic escape-of-water pilot evidence

This additive `water-readiness-v1` contract is returned only for campaign key `kan59-water-readiness-v1` inside the existing authenticated partner evidence and export routes. Other campaigns retain `partner-evidence-v1` metrics and behaviour. No new database tables or migration are required.

## Source and interpretation

The exact guarded `seed-water-pilot.js` uses only the existing named synthetic Harbour Mutual programme in the isolated port 3375 database. It commits 40 distinct synthetic user/home/owner/member enrolments, current scoped synthetic consent, 40 PropertyTask assessment sources and matching typed `water_pilot_observation` PilotEvent rows, plus ordinary synthetic onboarding/task events. It never changes port 3360 or restores withdrawn consent. One programme row lock serialises the transactional idempotent seed. Repeated runs assert source identities/checklists and add nothing; no known user passwords are created for the 40 households.

A dated October assessment records ability to locate the stop tap, choose a safe next step, and no unresolved help issue. It does **not** assert physical tap operation, prevented leakage, maintenance completion or an insurance outcome. `evidenced` means a persisted **simulated checklist source**, not an independent real-world inspection; `homeowner_reported` is also a reconstructed synthetic scenario. JSON metadata on the task must match its observation exactly, with matching property, assigned user and generation namespace. Assessments must be within the report UTC month and not after their event; event cannot precede membership.

The fixture has 20 guided and 20 usual-journey households, 15 versus 10 ready (10 versus 5 simulated checklist evidence; 5 versus 5 self-report). Each household has one mutually exclusive readiness evidence category and help reason. Guided: 15 need no help and 5 cannot locate the tap. Usual: 10 need no help, 5 cannot operate the tap and 5 need professional help. Missing assessments are excluded, not failures. Duplicate observations and shared homes are excluded.

## Governance and privacy

Reuse current programme authorization, independent export authorization, approval allowlisting, current three-scope consent, membership/duplicate enrolment filtering, complete UTC months, campaign isolation and final revocation/consent/settings rechecks. Source tasks are read again before returning; changes produce409retry. Sponsor output contains no household/source/user/property/task identifiers or event rows.

The minimum source population and each arm is 10. Any positive readiness/evidence/help-reason cell or complement below 5 withholds the **entire water block**, including arm totals, costs and derived comparisons. This conservative secondary suppression prevents category sums and equivalent cross-table measures reconstructing a hidden cell. No-data/suppressed blocks return empty arms and null comparison/decision. Existing campaign metric suppression remains unchanged; downloaded copies cannot be recalled.

## Comparison and decision

Equal-sized eligible tested arms are required for incremental counts/costs. Simulated delivery/support costs are GBP 900 guided versus 400 usual; the arithmetic difference of GBP 500 for 5 additional ready households is GBP 100 per additional ready household. This is not claim savings or proof of value for money. A Newcombe 95% interval using Wilson score limits gives the 25 percentage-point readiness difference an interval of approximately -4.7 to 49.4 points. It is descriptive; deterministic synthetic allocation establishes no causal effect.

Positive simulated improvement below an explicitly **illustrative, unapproved GBP 150 ceiling** permits only a proposed bounded further test, maximum 100 households, after product/privacy approval and a preregistered success/cost gate. Neutral/adverse outcomes require revising the test; higher simulated incremental cost says not to expand at that cost. Unequal/protected/incomplete comparison evidence cannot justify expansion. These are demonstration decision rules, not an approved insurer budget or funding/launch decision.

Claims frequency/severity, escaped-water incidents, comparable insured exposure, device performance, premiums, long-term readiness and financial benefits remain unmeasured. Service reminders are not evidence of water prevention.

## Verification

Run `node --test tests/waterPilot.test.js tests/waterPilotService.test.js`, existing `node scripts/verifyPartnerEvidence.js` and `node scripts/verifyPilotReportingCoverage.js`. The guarded seed runs only from the durable demo backend with its exact private synthetic state. Verify a second run reports `added:0`; verify source row counts and live authorized evidence/export plus sponsor/analyst/auditor/household denial boundaries. No production or real-partner reporting approval is conveyed.
