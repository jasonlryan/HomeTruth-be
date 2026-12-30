## Ontology → database → feature

Every HomeTruth UI capability starts with a connected domain entity and a real data table. Apply this order before coding and again at review.

1. **Ontology.** Record the user outcome, owning person or programme, exact Admin concept IDs, relationship and access boundary in the ticket. Update the domain model and Admin ontology together whenever meaning changes. A planned concept cannot back a live feature.
2. **Database.** Identify the actual tables, columns, joins, constraints and migration. Verify them on an isolated migrated database. Prove authorised read, write where applicable, reload, missing data and denied access. If the connection is missing, implement and verify it first. Reuse existing storage when it expresses the meaning. Derived values must trace to their source records.
3. **Feature.** Bind the scoped service, route, response fields, UI entry points and regression tests. Register the binding in the frontend's `scripts/review/contracts.json`. Never use a fixture, hardcoded value, local storage or a client-side permission check as proof of durable state or authority.

Stop before implementing or approving a feature if any link is missing. Include the evidence in the PR. Run `npm run review` in the paired frontend checkout with an isolated migrated test database. Resolve blocking failures before marking ready. Review advisory findings individually. Preserve existing demo data and ports.

Use separate ticket worktrees. Reserve localhost 3000 and 8360 for the permanent demo. Keep local changes off main. Review the draft PR from current main and fix only on the feature branch. Follow the [delivery playbook](https://github.com/jasonlryan/hometruth/blob/main/docs/product/agent-delivery-playbook.md).

### Schema verification

Run `npm ci` at the workspace root. The root lockfile includes agent-runtime. Use `npm run db:migrate` only on the feature fixture. With APP_ENV=test, DB_HOST=127.0.0.1, an isolated DB_PORT, DB_USER, DB_PASSWORD and DB_NAME ending in _test (or the existing kan62_upgrade fixture), run `npm run check:ontology -- ../frontend`. This performs read-only metadata queries. It fails on a missing or extra column, changed type or nullability, or changed foreign key including composite order. It cannot prove ownership checks or data availability. Run the scoped service and HTTP tests too.
