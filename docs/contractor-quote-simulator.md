# Contractor quotation simulator (KAN-5)

This isolated capability records a homeowner's request for proposed work from an existing saved survey follow-up. It does not contact a contractor. Enable only with `HT_QUOTE_SIMULATOR_ENABLED=true`; the frontend separately requires `REACT_APP_QUOTE_SIMULATOR_ENABLED=true`.

Run `npm run db:migrate` against the intended isolated database before enabling. Migration `20261203090000-create-quote-requests` creates:

- `quote_requests`: creator/property/task/evidence identity, recipient snapshot, editable scope, exact PDF page/offset/digest/excerpt snapshot, revision and revision-bound homeowner approval.
- `quote_dispatches`: immutable simulated delivery payload and request key. A later reconciliation preserves the original ambiguous outcome and records a checked result/time.
- `contractor_quotations`: one explicitly synthetic response associated with request and delivered attempt, recipient, amount/currency, supplied VAT statement and nullable validity.

The current boundary is a private request per creator/follow-up. Every operation requires an active contributing property relationship. The originating task and document must belong to that account. Recipient email addresses must end in `.invalid`. A recipient is a contact snapshot, not a verified contractor or a new property access grant.

Endpoints under `/api/property-records/:propertyId/tasks/:taskId/quote-request` use existing authentication:

- GET restores saved request and source availability.
- PUT saves `{ recipientName, recipientEmail, scope, revision? }`; changed fields invalidate approval and advance revision. An unchanged retry returns the saved request.
- POST `/approve` binds `{ revision }` to the currently validated source/recipient/scope.
- POST `/dispatch` takes `{ revision, requestId, outcome }`, where outcome is `sent`, `failed` or `ambiguous`. Same-key retries recover one stored attempt; conflicting reuse fails. No external delivery occurs.
- POST `/reconcile` takes `{ revision, dispatchId, outcome }` (`sent` or `failed`), checks the original ambiguous delivery identity, and records its simulated checked result without dispatching again. Confirmed failure permits a new-key retry; confirmed delivery blocks duplicate delivery.
- POST `/reply` takes `{ revision }` and idempotently creates the simulator's fixed synthetic GBP 360 quotation. VAT is explicitly included; validity is not supplied. The draft scope is returned as proposed work, never as evidence that work occurred.

Evidence validation occurs on save, approval, delivery, reconciliation and reply. Changed/missing/revoked evidence blocks these actions; GET preserves the private saved draft with an unavailable-source state. Relationship and request row locks serialize requests; dispatch retry keys and one-reply constraints also protect persistence.

No booking, payment, completed maintenance, condition resolution, contractor verification or production delivery is implied. The historical Maya quote/invoice documents remain unchanged. The simulator does not interpret them as a new quote or a payment record.

Focused checks: `node --test tests/quoteRequest.test.js`. Broader checks: `node --test tests/*.test.js`. Real MySQL migration, concurrent API and exact-head browser evidence must be recorded separately; the focused service harness is not a substitute for those checks.
