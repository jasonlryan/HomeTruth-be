# KAN-64 · Review before work

A recommendation is an owner's proposed next step. Its basis records the source, locator, rule version and supporting language. Each decision appends an event with actor, authority, revision and wording. Approval creates one approved action and, for a household follow-up, a linked property task. The separate task event history remains authoritative for work status. Reported completion cannot establish a diagnosis or repair outcome.

The migration adds recommendations, recommendation_events and approved_actions. The approved revision is the version read by the reviewer. A decision increments the current revision. No prior tasks are converted. Down refuses to erase decisions. Back up before applying and restore a verified snapshot if recovery is necessary after writes. Apply the migration before deploying the API. The KAN-64 schema has 81 tables, 183 foreign keys and 267 linked column pairs.

## Contract

All paths below use the authenticated /api/property-records/{propertyId} prefix. Source eligibility and authority are checked by the server. Use an authorised home-scoped multipart POST /api/user-documents/upload with propertyId and documents. Each saved file returns recommendation_review with count and coverage, unsupported or retry. The parser reads explicit instructions in searchable PDFs up to page 50. It does not infer work from arbitrary prose or scanned images. Search indexing and metadata classification are independent.

- GET /recommendations returns private review items for the active contributor. Approved work is read through the existing tasks API.
- POST /recommendation-sources/{documentId}/retry repeats extraction against the owned linked source.
- POST /recommendations/{id}/decision takes revision and decision. Edit uses title and optional dueDate, defer uses reviewOn, dismiss and dispute require reason. Reconsider returns to pending. Approve returns taskId. Reload after conflicts. Replaying an approved revision returns its prior result.
- POST /tasks/generate stages eligible rules for review. Direct user-created tasks remain supported. An approved passage uses the existing evidence-backed follow-up contract for KAN-70. No contractor disclosure, booking, payment or sharing is authorised here.
- KAN-65 source adapters call scopedReview with an authenticated user ID and a server-side resolver that reloads the source within the supplied transaction. Never pass client claims as the resolver. Programme adapters must check campaign authorisation, suppression and consent before producing aggregate-only facts. Keep personal work outside property queues.

The rules and action vocabulary are data files in services. Test scenarios live separately. Run node --test tests/*.test.js and scripts/verify-repair-http.js using a migrated, disposable localhost kan64_* database. The latter stubs only external analysis and search for the upload fixture. It exercises real PDF extraction, SQL, approval rollback, duplicate handling and repair services. Real provider transport remains outside this rehearsal.

## Clarification, ordering and outcome evidence

The review displays clarification for unresolved alternatives and vague instructions. An edit creates a new revision. The API repeats the check at approval. This is a bounded text check. Personal and programme adapters must also set ambiguous when a source lookup has multiple candidates.

A home edit can supply after with one earlier recommendation ID, omit to preserve or explicitly clear with null. Only an accessible predecessor in the same review scope is eligible. Earlier IDs ensure acyclic chains. The API checks the result again on approval. Completing the predecessor never approves its successor. Dependency and outcome history use the existing basis, decision snapshot and outcome JSON.

Trusted scopedReview resolvers may return after for an earlier same-owner, same-scope and same-grant recommendation. Pass decision progress with id, revision and status to record progress. Only the resolver can supply evidence, using basis reported, observed, verified or inconclusive. Observations and verifications require a scoped proof reference. Inconclusive results require uncertainty and cannot release a dependent action. A household task update only reports status. Separate inspection evidence remains authoritative for the condition of the home.
