# KAN-9 synthetic property claims API

This REST slice runs only against the guarded local investor demo database. It
returns 404 outside that target and in production. It does not verify real-world
ownership or tenancy and must not be enabled for real applicants. All responses
use `Cache-Control: no-store`.

Mount: `/api/demo/property-claims`. Authenticate with the existing raw JWT in
`Authorization` (the same convention as the other property APIs). The applicant
is always the authenticated user; actor IDs, property IDs, evidence assertions
and reviewer IDs are not accepted in request bodies.

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| POST | `/` | `{"address_selection_id":"demo-brighton:456","relationship_type":"tenant"}` | Private claim receipt (201); repeat submission reuses the claim. Owner requests can stay pending; this fixture only verifies Maya’s tenancy. Trusted fixture evidence already authorised for that applicant is resolved automatically. |
| GET | `/:claimId` | — | Applicant's own status and evidence requirement, or designated reviewer's restricted view. |
| POST | `/:claimId/evidence` | `{}` | Rechecks available server-controlled synthetic proof. The caller cannot supply a proof URL, document, source reference or verification assertion. |
| GET | `/review-queue` | — | Designated synthetic reviewer only. |
| POST | `/:claimId/review` | `{"decision":"approved","reason":"Checked current tenancy"}` | Audited decision; a nonempty reason is required. Also accepts `rejected` or `needs_more_evidence`. |
| GET | `/:claimId/access` | — | Approved applicant's minimal scoped property summary; otherwise denied. |

Claim IDs are UUIDs. Unsupported body fields are rejected. Expected errors use
400 (invalid input), 401 (authentication), 403 (forbidden), 404 (unavailable),
409 (conflict) or 422 (unusable evidence). Unexpected failures return a generic
500 message without database, filesystem or evidence content.

An address selection establishes only the target dwelling. It confers no access.
Pending or competing claims confer no access and remain private to their
applicants and the designated reviewer. Arrival order confers no priority.
Approval requires current role-specific evidence independently supplied by the
controlled fixture. Reviewer authority is checked from the database, including
its designated identity; a JWT admin role alone is insufficient. Self-review is
forbidden.

The approved summary contains exactly `claim_id`, `scope`, `address`, `postcode`,
`relationship_type`, `synthetic`, `property` and `tenancy`. The `property` object
contains only `property_type`, `dataset` and `source_ref`; `tenancy` contains the
applicant’s synthetic proof `reference`, `valid_from` and `valid_to`. It is not a household
membership or an admin relationship. It does not expose private property facts,
documents, memories, another resident's records, or a competing applicant's proof.
Existing property APIs retain their existing access checks. An approval does not
establish ownership and must not be described as unrestricted property access.

Verification must run against an isolated demo project before changing a shared
demo schema. The HTTP route tests are `node --test
tests/demoPropertyClaimRoutes.test.js`. The database smoke uses the actual JWT
middleware, services and Sequelize transactions; report its result separately
from route tests with injected service responses.

Run the repeatable actual HTTP/MySQL rehearsal against a fresh disposable project:

```sh
COMPOSE_PROJECT_NAME=hometruth-investor-demo-kan9-claims \
KAN9_DISPOSABLE_REHEARSAL=true \
KAN9_DEMO_ENV_FILE=/absolute/path/to/disposable/project/local.env \
node scripts/investor-demo/verify-property-claims.js
```

The saved project must match the explicitly named separate project, and the
shared demo DB port is forbidden. The script refuses an existing claim fixture,
uses the real JWT middleware and Sequelize transactions, then removes only the
exact claim UUIDs created by that run. It tests concurrent submission and approval,
trusted evidence reuse, private competing owner claim, forged reviewer role,
restricted summary fields, existing property/document route denial and expiry.
It does not start the complete product server or exercise the login UI.
