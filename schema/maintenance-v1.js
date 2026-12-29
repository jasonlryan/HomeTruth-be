// Frozen contract for migration 20261229090000. Never revise historical DDL in place.
// One immutable row per decision/evidence revision. Later services enforce authority,
// source visibility, explicit approval, current versions and allocation totals.
module.exports = function maintenance(S) {
  const field = (type, allowNull = false) => ({ type, allowNull });
  const int = field(S.INTEGER),
    optional = field(S.INTEGER, true),
    uuid = field(S.STRING(36));
  const text = field(S.TEXT),
    json = field(S.JSON),
    date = field(S.DATEONLY, true);
  const str = (n = 64) => field(S.STRING(n));
  const money = { amount: field(S.DECIMAL(15, 2)), currency: field(S.CHAR(3)) };
  const scoped = (key, parent) => [
    ["property_id", key],
    parent,
    ["property_id", "id"],
  ];
  const concern = [
    ["property_id", "concern_id"],
    "property_concerns",
    ["property_id", "id"],
  ];
  const review = [
    ["property_id", "concern_id", "association_revision_id"],
    "concern_association_revisions",
    ["property_id", "concern_id", "id"],
  ];
  const actualSource = scoped("evidence_source_id", "evidence_sources");
  const order = scoped("work_order_id", "work_orders");
  const provider = scoped("provider_contact_id", "provider_contacts");
  const request = scoped("quote_request_id", "quote_requests");
  const unique = (...fields) => ({ fields, unique: true });
  const homeKey = (...fields) => unique("property_id", ...fields);
  const parentKeys = {
    property_people: ["property_id", "user_id", "id"],
    property_tasks: ["property_id", "id"],
    concern_association_revisions: ["property_id", "concern_id", "id"],
    evidence_sources: ["property_id", "id"],
    home_items: ["property_id", "id"],
    quote_requests: ["property_id", "id"],
    quote_dispatches: ["quote_request_id", "revision", "id"],
    contractor_quotations: ["quote_request_id", "id"],
    handover_fields: ["property_id", "id"],
  };
  const tables = {};
  function define(name, fields, refs = [], indexes = [], checks = {}) {
    tables[name] = {
      fields: {
        id: { ...int, primaryKey: true, autoIncrement: true },
        property_id: int,
        actor_user_id: int,
        relationship_id: int,
        request_key: str(96),
        recorded_at: field(S.DATE),
        ...fields,
      },
      refs: [
        [
          ["property_id", "actor_user_id", "relationship_id"],
          "property_people",
          parentKeys.property_people,
        ],
        ...refs,
      ],
      indexes: [
        homeKey("id"),
        homeKey("actor_user_id", "request_key"),
        ...indexes,
      ],
      checks,
    };
  }
  define("provider_contacts", {
    name: str(180),
    contact_method: json,
    archived_at: field(S.DATE, true),
  });
  define(
    "concern_task_links",
    { concern_id: uuid, task_id: int, association_revision_id: uuid },
    [review, scoped("task_id", "property_tasks")],
    [homeKey("task_id", "association_revision_id")],
  );
  define(
    "quote_request_revisions",
    {
      quote_request_id: int,
      revision: int,
      provider_contact_id: optional,
      recipient_snapshot: json,
      scope: text,
      private_source: json,
      outbound_payload: json,
      approved_at: field(S.DATE, true),
      approved_by_user_id: optional,
      approval_purpose: field(S.STRING(120), true),
    },
    [request, provider, [["approved_by_user_id"], "users", ["id"]]],
    [homeKey("quote_request_id", "revision")],
    {
      approval:
        "(approved_at IS NULL AND approved_by_user_id IS NULL AND approval_purpose IS NULL) OR (approved_at IS NOT NULL AND approved_by_user_id IS NOT NULL AND approval_purpose IS NOT NULL)",
      revision: "revision > 0",
    },
  );
  define(
    "quotation_versions",
    {
      quote_request_id: int,
      request_revision: int,
      version: int,
      dispatch_id: optional,
      legacy_quotation_id: optional,
      external_reference: field(S.STRING(191), true),
      provider_snapshot: json,
      evidence_source_id: optional,
      origin: str(24),
      ...money,
      vat_statement: field(S.STRING(255), true),
      scope: text,
      exclusions: field(S.TEXT, true),
      issued_on: date,
      valid_until: date,
      supersedes_id: optional,
    },
    [
      [
        ["property_id", "quote_request_id", "request_revision"],
        "quote_request_revisions",
        ["property_id", "quote_request_id", "revision"],
      ],
      [
        ["quote_request_id", "request_revision", "dispatch_id"],
        "quote_dispatches",
        parentKeys.quote_dispatches,
      ],
      [
        ["quote_request_id", "legacy_quotation_id"],
        "contractor_quotations",
        parentKeys.contractor_quotations,
      ],
      actualSource,
      [
        ["property_id", "quote_request_id", "supersedes_id"],
        "quotation_versions",
        ["property_id", "quote_request_id", "id"],
      ],
    ],
    [homeKey("quote_request_id", "version"), homeKey("quote_request_id", "id")],
    {
      origin: "origin IN ('synthetic','owner_recorded','provider_confirmed')",
      basis:
        "dispatch_id IS NOT NULL OR evidence_source_id IS NOT NULL OR CHAR_LENGTH(TRIM(COALESCE(external_reference, ''))) > 0",
      terms:
        "amount >= 0 AND version > 0 AND (issued_on IS NULL OR valid_until IS NULL OR valid_until >= issued_on)",
    },
  );
  define(
    "quote_decisions",
    {
      quotation_version_id: int,
      decision: str(16),
      decided_at: field(S.DATE),
      capacity: str(64),
      basis: text,
    },
    [scoped("quotation_version_id", "quotation_versions")],
    [homeKey("quotation_version_id"), homeKey("id", "decision")],
    { decision: "decision IN ('accepted','declined')" },
  );
  define(
    "work_orders",
    {
      concern_id: uuid,
      decision_id: int,
      decision: str(16),
      agreed_terms: json,
      provider_snapshot: json,
      ...money,
      supersedes_id: optional,
    },
    [
      concern,
      [
        ["property_id", "decision_id", "decision"],
        "quote_decisions",
        ["property_id", "id", "decision"],
      ],
      [
        ["property_id", "concern_id", "supersedes_id"],
        "work_orders",
        ["property_id", "concern_id", "id"],
      ],
    ],
    [
      homeKey("decision_id"),
      homeKey("concern_id", "id"),
      homeKey("id", "currency"),
    ],
    { accepted: "decision = 'accepted' AND amount >= 0" },
  );
  define(
    "work_order_events",
    {
      work_order_id: int,
      revision: int,
      state: str(32),
      effective_on: date,
      basis: text,
    },
    [order],
    [homeKey("work_order_id", "revision")],
    {
      state:
        "state IN ('authorised','in_progress','partial','reported_complete','cancelled') AND revision > 0",
    },
  );
  define(
    "work_visits",
    {
      work_order_id: int,
      home_item_id: optional,
      item_visit_id: field(S.STRING(36), true),
    },
    [order, scoped("home_item_id", "home_items")],
    [homeKey("work_order_id", "id"), homeKey("home_item_id", "item_visit_id")],
    { item_pair: "(home_item_id IS NULL) = (item_visit_id IS NULL)" },
  );
  define(
    "work_visit_events",
    {
      visit_id: int,
      revision: int,
      state: str(32),
      scheduled_on: date,
      window_start: field(S.DATE, true),
      window_end: field(S.DATE, true),
      time_zone: str(64),
      actual_at: field(S.DATE, true),
      basis: text,
    },
    [scoped("visit_id", "work_visits")],
    [
      homeKey("visit_id", "revision"),
      { fields: ["property_id", "scheduled_on"] },
    ],
    {
      state:
        "state IN ('proposed','confirmed','rescheduled','missed','cancelled','attended') AND revision > 0",
      schedule: "state <> 'confirmed' OR scheduled_on IS NOT NULL",
      times:
        "(window_start IS NULL AND window_end IS NULL) OR (window_start IS NOT NULL AND window_end IS NOT NULL AND window_start < window_end)",
    },
  );
  define(
    "work_evidence_links",
    {
      work_order_id: int,
      concern_id: uuid,
      visit_id: optional,
      association_revision_id: uuid,
    },
    [
      review,
      [
        ["property_id", "concern_id", "work_order_id"],
        "work_orders",
        ["property_id", "concern_id", "id"],
      ],
      [
        ["property_id", "work_order_id", "visit_id"],
        "work_visits",
        ["property_id", "work_order_id", "id"],
      ],
    ],
    [homeKey("work_order_id", "association_revision_id")],
  );
  const currencyOrder = [
    ["property_id", "work_order_id", "currency"],
    "work_orders",
    ["property_id", "id", "currency"],
  ];
  const finance = {
    work_order_id: int,
    ...money,
    revision: int,
    provider_reference: str(120),
    evidence_source_id: optional,
    source_basis: text,
    status: str(24),
    supersedes_id: optional,
  };
  const key = ["property_id", "work_order_id", "currency", "id"];
  for (const table of ["work_invoices", "payment_records"]) {
    const invoice = table === "work_invoices";
    define(
      table,
      {
        ...finance,
        ...(invoice
          ? { issued_on: date, due_on: date }
          : { paid_on: date, kind: str(16) }),
      },
      [
        currencyOrder,
        actualSource,
        [[...key.slice(0, 3), "supersedes_id"], table, key],
      ],
      [
        unique(...key),
        homeKey("work_order_id", "provider_reference", "revision"),
      ],
      {
        amount: "amount >= 0 AND revision > 0",
        status:
          "status IN ('reported','evidenced','disputed','reversed') AND (status <> 'evidenced' OR evidence_source_id IS NOT NULL)",
        ...(invoice ? {} : { kind: "kind IN ('payment','credit','refund')" }),
      },
    );
  }
  define(
    "payment_allocations",
    {
      work_order_id: int,
      ...money,
      invoice_id: int,
      payment_id: int,
      reversal_of_id: optional,
    },
    [
      [
        ["property_id", "work_order_id", "currency", "invoice_id"],
        "work_invoices",
        key,
      ],
      [
        ["property_id", "work_order_id", "currency", "payment_id"],
        "payment_records",
        key,
      ],
      [
        ["property_id", "invoice_id", "payment_id", "reversal_of_id"],
        "payment_allocations",
        ["property_id", "invoice_id", "payment_id", "id"],
      ],
    ],
    [homeKey("invoice_id", "payment_id", "id"), homeKey("reversal_of_id")],
    { positive: "amount > 0" },
  );
  define(
    "handover_field_links",
    { field_id: int, concern_id: uuid, association_revision_id: uuid },
    [review, scoped("field_id", "handover_fields")],
    [homeKey("field_id", "association_revision_id")],
  );
  return { tables, parentKeys };
};
