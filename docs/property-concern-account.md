# Property concern account

A homeowner can record why a particular survey, invoice or inspection passage belongs to one concern. The account reader returns the currently supported assertions for that concern. It derives dates and workflow references from source records each time it reads. Ask integration belongs to the next KAN-56 phase.

## Authenticated HTTP operations

All paths below are relative to /api/property-records/:propertyId. The existing authentication middleware supplies the principal. A contributor needs a current home relationship and access to the exact source. In this version, the creator controls the concern and its associations. An additional home owner receives no access to the creator’s private account.

| Operation | Request and response |
| --- | --- |
| POST /concerns | Send a title and one confirmed observation. Returns the concern and association identifiers, revision and replay status. |
| POST /concerns/:concernId/associations | Send another reviewed passage with expectedRevision 0 and a new idempotencyKey. To correct or dispute an association, include its associationId, current expectedRevision and correctionReason. |
| GET /concerns/:concernId/account | Returns dated, attributable assertions with their current passage, exact locator and applicable task and quote references. A disputed assertion carries an explicit flag. Missing authority or an account with no readable sources returns 404. |

For each review supply kind (observation, recorded_work or inspection_observation), assertion, basis, decision, eventDate (nullable), author and passage. Inspection observations require testedScope and limits. A passage identifies sourceId, version, digest, page, start and end. Obtain these values from the exact reviewed Evidence Source and current page. The server checks the selected text and authenticated uploader at write and read time. A recorded-work assertion can cite a contractor’s statement. Payment and lasting resolution require their own evidence.

Reuse an idempotency key only for an identical request. A valid current retry returns a receipt. A stale revision or a superseded review returns a conflict. A new claim about a different source gets its own association. The server supplies reviewer identity and review time.

## Storage and verification

The shared migration adds property_concerns, concern_associations and concern_association_revisions. Creation writes the observation anchor in the same transaction as the concern. Each accepted change updates the current association and appends a review revision. Historical review data is internal. The account excludes documents a viewer can no longer read, even when they still have access to the home.

Existing homes start with zero reviewed associations. There is no automatic match or historical backfill. The down migration removes the three new tables and their contents. Rehearse rollback against a disposable database and retain a backup before rolling back a populated installation.

Run node --test tests/*.test.js for the regression suite. After applying the product migrations to a disposable MySQL schema, run node scripts/verify-concern-http.js with the local test database settings shown at the top of that script. It starts an isolated HTTP service and creates synthetic rows and selectable PDFs.

[Product contract](https://github.com/jasonlryan/hometruth/blob/54caff9/docs/product/property-concern-account.md) · [KAN-56](https://jasonryanhello.atlassian.net/browse/KAN-56)
