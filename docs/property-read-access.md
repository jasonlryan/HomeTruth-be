# Property read access (KAN-52)

The authenticated actor and selected property are checked in the domain services,
independently of a web session. An active relationship must have a read permission,
start on or before today, and have no end date or end strictly after today. The end
date is the first inactive day. This work adds no transport, UI, or delegated grant.

## Caller and field decisions

| Reader / callers | Fields protected | Decision before projection |
| --- | --- | --- |
| Ask `buildPropertyContext` / assistant retrieval | fact value, evidence name, action title, recommendation, dates | Shared request-scoped source policy before context limits |
| `listPropertyFacts` → `listCurrentFactsForProperty` / property HTTP facts and all profile builders | flat facts, grouped namespaces, values, source names, excerpts, locators | Actor required; source policy before serialization and grouping |
| `listPropertyTasks` / Control Centre and generation response | action title, description, recommendation, metadata, dates | Source policy before task response mapping |
| `listTaskStatusEvents` / task history | reason, metadata, prior basis and source labels | Parent task must be readable; each HomeItem cycle in event metadata also readable |
| `getFollowUpPassage` / saved citation | source ID, page text, digest, selected offsets | Readable parent, exact original active link, owned active upload; home and link rechecked after page read |
| `listPropertyDocuments` → `listLinkedDocumentsForProperty` / document HTTP and profile builders | document title and metadata, linked document count | Actor required; active home links and active owned uploads before mapping/count |
| `createPropertyFact`, `createEvidenceSource` / existing fact POST responses | source name, excerpt, locator and returned fact | Evidence permission checked before fact mutation; upload ownership checked before source creation |
| `updateTaskStatus`, follow-up retry / existing write response projections | returned task, including no-op status update | Same task policy before mutation or idempotent readback |
| `generateTasksForProperty` / existing generation response | task list, created/updated/proposal totals | Property-wide generation unchanged; only permitted generated rows contribute to response totals |

`propertyRecordService.buildProfile` is shared by list, single, create and update
responses. It carries `relationship.user_id` into both domain readers. No implicit
actor-free helper remains. The internal helpers accept `{ userId, transaction }`;
there are no other repository callers. The source policy preserves transaction
context and batches dependency layers rather than querying once per task.

## Provenance and compatibility

Property Fact → Evidence Source → original Property Document → User Document is
checked for the selected home, original link identity and activity, matching upload
identity, and active uploader ownership. Direct and legacy task discriminators
resolve PropertyFact, EvidenceSource and PropertyDocument paths. Missing or foreign
rows are denied individually; a dependency query failure propagates rather than
becoming an empty success. Replacing a withdrawn link does not restore derived
survey access. Deliberate unsourced manual/rule/system property records and scoped
manual evidence retain their existing visibility. Task → Property/PropertyAddress
sources remain home-scoped.

HomeItem service reminders are a distinct existing domain path. They must resolve
the exact item in the selected home and the recorded completed service event from
`metadata.eventId/visitId`. An owner declaration is property-visible. An event with
an evidence ID needs the current confirmed HomeItemEvidence for that item and an
active upload owned by the caller. Archived items retain legitimate closed reminder
history. Older cycles in `metadata.priorBasis` are checked independently; an event
with an inaccessible prior cycle is omitted. A valid latest cycle cannot reveal an
older private source. Missing basis records fail closed.

HomeItemEvidence stores no original PropertyDocument ID, and recording item visits
never required a property-document association. Withdrawing an item evidence link
or upload denies private item-derived cycles; withdrawing a separate property
association alone does not revoke the distinct item evidence relationship. Adding
an original property-link requirement here would hide valid existing reminders.

## Known legacy storage gap (KAN-54)

Deleting EvidenceSource uses SET NULL on PropertyFact.evidence_source_id. A manually
entered fact formerly supported by private evidence is then indistinguishable from
an intentionally unsourced manual fact. KAN-52 denies orphaned OCR/AI facts, missing
referenced sources and broken original associations; it preserves ordinary manual
facts rather than claiming that erased lineage can be recovered. This remains an
explicit unresolved legacy case, not an access guarantee.

KAN-54 owns durable origin classification and migration/backfill: add an immutable
origin classification and original source/link references (or tombstone), populate
these on all writes before FK removal, backfill only where audit evidence proves
origin, and quarantine/owner-scope ambiguous historical rows until reviewed. Do not
infer that a NULL FK proves property-wide publication. A schema migration and its
compatibility rollout are separate from this change.

## Verification

`NODE_PATH=/private/tmp/ht-roof-qa/backend/node_modules node --test tests/*.test.js`
passes 147 tests, including domain regression coverage of private/shared actors,
flat/grouped facts, profiles and document totals, history, exact source withdrawal,
replacement links, missing sources, upload inactivity, effective membership dates,
HomeItem current/prior cycles and bounded dependency queries. Existing first-party
response shapes are preserved for permitted records. Independent configured-database
rehearsal is recorded in the Jira/PR evidence; unit fixtures alone are not a hosted
environment or deployment claim.
