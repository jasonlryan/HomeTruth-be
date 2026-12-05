"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  createAskConcernService,
  isConcernRequest,
  render,
} = require("../services/askConcernAccount");
const { ContractError } = require("../services/concernAssociationContract");
const account = (id) => ({
  concernId: id,
  propertyId: 3,
  assertions: [
    {
      assertion: "Gutter staining observed",
      sourceText: "Gutter staining observed",
      kind: "observation",
      eventDate: null,
      sourceDate: "2026-01-02",
      author: { status: "unknown" },
      passage: { documentId: 8, page: 2, start: 0, end: 24 },
      workflow: [],
    },
  ],
});
function fixture(read = async (_u, _p, id) => account(id), ids = ["a"], title) {
  const calls = [];
  return {
    calls,
    service: createAskConcernService({
      transaction: async (cb) => cb({ LOCK: { UPDATE: "UPDATE" } }),
      models: {
        PropertyConcern: {
          findOne: async (q) => ({ id: q.where.id, title }),
          findAll: async (q) => {
            calls.push(q);
            return ids.map((id) => ({ id, title }));
          },
        },
      },
      accounts: { readAccount: read },
      resolver: { resolveAccess: async () => {} },
    }),
  };
}
test("ordinary and survey chronology questions use private orchestration", () => {
  assert.ok(isConcernRequest("What happened about the gutter staining?"));
  assert.ok(isConcernRequest("What did the survey say happened about the gutter staining?"));
  assert.equal(isConcernRequest("What is stamp duty?"), false);
});
test("matches only creator selected-home currently readable assertions and returns exact citations", async () => {
  const { service, calls } = fixture();
  const r = await service.execute(2, 3, "What happened about the gutter staining?");
  assert.equal(r.status, "answered");
  assert.deepEqual(calls[0].where, { property_id: 3, created_by_user_id: 2, archived_at: null });
  assert.equal(r.sources[0].excerpt, "Gutter staining observed");
  assert.equal(r.sources[0].documentId, 8);
  assert.match(r.assistantReply, /event date unknown/);
  assert.match(r.assistantReply, /author unknown/);
});
test("no unrelated same-home fallback", async () => {
  const { service } = fixture();
  assert.equal(
    (await service.execute(2, 3, "What happened about the roof repair?")).status,
    "unavailable",
  );
});
test("ambiguity labels use readable evidence rather than concern titles", async () => {
  const { service } = fixture(
    async (_u, _p, id) => {
      const a = account(id);
      a.assertions[0].passage.documentId = id === "a" ? 8 : 9;
      return a;
    },
    ["a", "b"],
  );
  const r = await service.execute(2, 3, "What happened about the gutter staining?");
  assert.equal(r.status, "clarification");
  assert.deepEqual(r.action.options, [
    { concernId: "a", label: "Gutter staining observed — 2026-01-02, document 8, page 2" },
    { concernId: "b", label: "Gutter staining observed — 2026-01-02, document 9, page 2" },
  ]);
});
test("withdrawal between initial retrieval and response releases no assertion or label", async () => {
  let reads = 0;
  const { service } = fixture(async () => {
    if (++reads > 1) throw new ContractError("evidence_unavailable", 404);
    return account("a");
  });
  const r = await service.execute(2, 3, "What happened about the gutter staining?");
  assert.equal(r.status, "unavailable");
  assert.deepEqual(r.assertions, []);
  assert.equal(r.action, undefined);
  assert.doesNotMatch(r.assistantReply, /Gutter/);
});
test("corrected/disputed current record remains qualified with scope", () => {
  const a = account("a");
  Object.assign(a.assertions[0], {
    kind: "inspection_observation",
    disputed: true,
    testedScope: "External water test",
    limits: "Internal damp not tested",
  });
  const text = render(a);
  assert.match(text, /disputed/);
  assert.match(text, /Internal damp not tested/);
  assert.match(text, /do not establish payment, permanent resolution/);
});
test("explicit resolved concern cannot select another creator account", async () => {
  const { service } = fixture();
  assert.equal((await service.execute(2, 3, "What happened?", "other")).status, "unavailable");
});

test("fresh correction which removes topic match cannot release the previous account", async () => {
  let reads = 0;
  const { service } = fixture(async () => {
    const a = account("a");
    if (++reads > 1) {
      a.assertions[0].assertion = "Unrelated roof repair";
      a.assertions[0].sourceText = "Unrelated roof repair";
    }
    return a;
  });
  assert.equal(
    (await service.execute(2, 3, "What happened about the gutter staining?")).status,
    "unavailable",
  );
});

test("existing sharing, manual and public questions keep their routes", () => {
  for (const q of [
    "What happened to my manual request?",
    "What happened to mortgage rates?",
    "Tell the buyer what happened about gutter staining",
  ])
    assert.equal(isConcernRequest(q), false);
});

test("creator label resolves surviving independent topic without becoming answer evidence", async () => {
  const { service } = fixture(
    async () => {
      const a = account("a");
      a.assertions[0].assertion = "External gutter water test";
      a.assertions[0].sourceText = "External gutter water test";
      return a;
    },
    ["a"],
    "Gutter staining",
  );
  const r = await service.execute(2, 3, "What happened about the gutter staining?");
  assert.equal(r.status, "answered");
  assert.doesNotMatch(r.assistantReply, /staining/i);
});
test("creator label alone never admits unrelated evidence", async () => {
  const { service } = fixture(
    async () => {
      const a = account("a");
      a.assertions[0].assertion = "Roof repair";
      a.assertions[0].sourceText = "Roof repair";
      return a;
    },
    ["a"],
    "Gutter staining",
  );
  assert.equal(
    (await service.execute(2, 3, "What happened about the gutter staining?")).status,
    "unavailable",
  );
});

test("safe marker persistence runs inside final locked evidence transaction", async () => {
  const { service } = fixture();
  let persisted;
  const result = await service.execute(
    2,
    3,
    "What happened about the gutter staining?",
    undefined,
    async (current, tx) => {
      assert.equal(tx.LOCK.UPDATE, "UPDATE");
      persisted = current;
    },
  );
  assert.equal(result, persisted);
});
