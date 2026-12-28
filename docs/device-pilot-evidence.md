# KAN-60 synthetic LeakBot owner journey and device pilot

The shared HomeItem model represents a physical device. Its readonly `deviceJourney` stores a dated, synthetic installation, suspected continuous-flow alert, plumber investigation, repair and closure. HomeItemEvidence links each event to an actual persisted UserDocument PDF and property link. This introduces no vendor integration, telemetry feed or new table. The device is clamped onto incoming mains; it does not identify the fault location or automatically close a valve. The plumber supplies the fault and repair evidence.

## Owner visibility

The existing owner-scoped item detail route adds a top-level `deviceJourney`. Each event source is returned only from currently readable, confirmed item evidence. Any missing required evidence withholds the whole timeline and derived resolution state, preventing event count/order from reconstructing a hidden outcome. Dates, titles, summaries and source identifiers are not returned for an incomplete sequence. Malformed journeys fail closed. Raw journey and pilot observation metadata are excluded from list, detail, create, edit and visit/retry responses. Ordinary item edits preserve the readonly source record; clients cannot forge a lifecycle through the existing strict editable-record schema.

The separate December illustration belongs to the existing synthetic homeowner at home 1002, item 43. Installation is dated 15 December, suspected alert 17 December, investigation 18 December, repair 19 December and closure 20 December. All five owner PDFs are explicitly synthetic. This illustration contributes no observation to the November cohort.

## Aggregate scope

Only campaign `kan60-leakbot-device-v1` adds `partition.devicePilot` version `device-pilot-v1` through the existing authenticated partner evidence and independently authorized export routes. Current consent, membership, fixed UTC months, campaign separation, duplicate enrolment exclusions and final authorization/settings/source rechecks remain enforced. HomeItem, confirmed evidence links and active owner document metadata must match each observation. Source dates and spending must agree with the recorded chronology and document proofs. No household, item, document, event identifier, source title, address or owner name appears in the sponsor aggregate.

The November fixture contains 40 distinct device households: 20 recorded with no alert, 10 with a plumber-recorded fault and repair, 5 investigated with no leak found and 5 unresolved. No leak found is not classified as a false alarm. There are 20 suspected-alert and investigated homes, 10 repairs and 15 closed investigations. The repair row uses the 20 alerted homes as its denominator; other rows use the 40 eligible device homes. Missing observations are never classified as no alert.

Minimum population is 10. Any positive category, metric cell or complement below 5 withholds the complete block, including totals, costs and decision copy, to prevent reconstruction across overlapping measures. Readiness campaign data remains unchanged. Programme list/detail exposes only validated complete-month `reportingDefaults` metadata, seeded to November and the device campaign, so the UI can select the appropriate period without hardcoded counts.

The simulated ledger totals GBP 3,000 installation, 400 support, 600 investigation and 1,200 repair, total 5,200. The decision prioritises operational follow-up for the unresolved cases before widening the pilot. It cannot establish avoided claims, financial return, device sensitivity, manufacturer performance or causal prevention. Any further test requires product/privacy approval and a predefined comparator; there is no broad-rollout or funding approval.

## Durable isolation and verification

`seed-device-pilot.js` requires the exact saved synthetic Harbour programme and `hometruth-investor-demo-kan25-20261210` database namespace on loopback port 3375. It runs under a programme-row transaction lock, writes deterministic private PDFs and asserts existing identities/proof instead of replacing them. It does not reset volumes, restore withdrawn consent or touch the shared database on port 3360. The second run must report `added: 0`.

`verify-device-pilot.js` checks source population, report defaults, sponsor/analyst report and fresh export, restricted-role denials, private owner item access and all five readable source previews. `verify-water-pilot.js` checks previous campaigns remain unchanged. Focused node tests cover owner-source loss, metadata stripping, normal edit preservation, forgery rejection, visit retries, source dates/costs, consent populations, whole-block suppression and authorization/source races. All statements and fixtures are synthetic reconstructions, not observed customer activity.
