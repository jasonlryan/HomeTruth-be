# KAN-62 · Maintenance storage

[Logical model and rehearsal](https://github.com/jasonlryan/hometruth/blob/main/docs/product/home-maintenance-and-works.md)

Migration 20261229090000 adds fourteen tables and scoped unique indexes. It makes no changes to existing records. Legacy synthetic replies stay in contractor_quotations. No review, payment or acceptance is inferred. Use models/maintenance.js with the caller's Sequelize connection. Keep AUTO_SYNC_DB disabled. The versioned schema module is immutable after release.

## Verification

Use two isolated MySQL 8 instances with empty databases kan62_upgrade on 127.0.0.1 port 3462 and kan62_clean on port 3463. Configure DB_HOST, DB_PORT, DB_USER, DB_PASSWORD and DB_NAME explicitly for each. The optional transaction test expects the disposable user kan62.

1. On the upgrade target run npm run db:migrate -- --to 20261210110000-create-property-purchases.js then load tests/fixtures/maintenance-upgrade.sql once using the MySQL client. Capture exact per-table counts.
2. Run npm run db:migrate twice on each instance, then node scripts/verifyMaintenanceSchema.js on each. The verifier also replays the migration directly against disposable targets to exercise recovery from independently committed MySQL DDL.
3. On the upgrade instance run KAN62_MYSQL_TEST=yes node --test tests/maintenanceSchema.test.js. Check counts again. Only the migration ledger should grow. Compare metadata, indexes and ordered foreign key columns across both targets.
4. Before a shared cutover, verify the database identity, current migrations and a restorable backup. Apply only the reviewed migration. Check counts, run the read-only exported verifier and compare the Admin snapshot. Preserve existing volumes. If DDL is interrupted, inspect drift before resuming. Downgrade requires a verified recovery copy or a separately reviewed forward repair.

## Boundary

Composite keys protect the home, actor relationship and matching parent identifiers. SQL checks enforce structural conditions such as an accepted decision for an order, a scheduled date for confirmation and an evidence reference for evidenced payments. A valid key does not grant read or write permission. KAN-63 must enforce current authority, disclosure, scope agreement, immutable history, supersession, aggregate allocation limits and item visit identity. KAN-70 must recheck all source and recipient permissions. No transport, payment processing or new household APIs are enabled here.
