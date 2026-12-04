# Durable fact/source access classification (KAN-54)

Property Fact → Evidence Source → Property Document → User Document remains the
authoritative live chain. A current property relationship does not grant access
to another uploader's document. Both nullable evidence/document foreign keys use
`ON DELETE SET NULL`, so their absence cannot establish public origin.

The retention minimum is two non-content enum columns. They retain no excerpt,
filename, document content, or uploader identifier:

| Record | Classification | Read rule |
| --- | --- | --- |
| Fact | `property_shared` | Explicit unsourced manual/system property declaration |
| Fact | `source_required` | A currently readable surviving evidence chain is required |
| Fact | `unknown` | Denied; historical ambiguity is not an access grant |
| Evidence | `property_reference` | Explicit new non-document reference |
| Evidence | `private_document` | Exact live, authorised document association required |
| Evidence | `unknown` | Denied; a manual source may have lost its private associations |

Current services choose classifications; request bodies cannot set them. Model
instance hooks retain restricted origin on updates; bulk origin/association
changes are refused. Same-key replacement retires only facts the actor can
currently read, leaving another uploader's private and ambiguous records intact.
An explicit new property declaration can replace the homeowner's visible view;
it never relabels an ambiguous historical record as shared.

## Migration and compatibility

Apply `20261204090000-add-property-fact-source-access.js` before starting the new
model/writer version. It resumes safely after a partially applied additive DDL
step. It uses ordinary column additions and updates, with no trigger or `SUPER`
privilege requirement. Provable current document links/private extraction types
become restricted; all other historical records remain `unknown`. Even genuine
old unsourced manual facts and standalone manual references may therefore be
hidden. A missing FK, author, namespace, or old verification flag cannot resolve
that ambiguity. Review/recreate an explicitly authorised declaration rather than
perform a blanket shared backfill.

Database defaults are non-null `unknown`, covering omitted columns in raw SQL or
rolling older INSERT writers. Existing supported updates retire facts only;
foreign-key deletion preserves both classification columns. Current model hooks
cover validated instance changes. This is not a database trigger guarantee for
arbitrary privileged SQL UPDATEs: directly rewriting origin/classification or
attaching private evidence to a previously shared row outside these writers is
unsupported and must be reviewed/migrated deliberately. Audit such external
integrations before enabling them. Do not mix old readers with the enforcement
cutover: they cannot understand the new classifications.

Stop old API/job readers and writers, apply/retry the migration, verify the
classification counts and synthetic deletion proof, then start the updated
stack. A forward fix retaining the columns is the recovery path for populated
protected data. `down` refuses before removing either column when any fact/source
is unknown, restricted, or still document-associated. With writers stopped, an
empty database or demonstrably shared-only/reference-only safe state may reverse;
that rollback intentionally removes this feature and its future guarantees.

## Synthetic fixtures

New investor-demo raw seed rows explicitly declare the versioned, synthetic
portfolio and ledger facts `property_shared`; the insurer fixture explicitly
declares its owner-entered service date. Older seed facts are not promoted merely
because their namespace is `investor_demo`. Rebuilding a fresh isolated fixture
from the verified versioned inputs supplies explicit classifications.

The separate local admin-only Brighton/ledger register reads its validated
synthetic fixture namespace for Data Room presentation. That register is not a
homeowner fact-access grant or a generic legacy-classification exception. Its
synthetic rows do not justify exposing ambiguous real homeowner records.
