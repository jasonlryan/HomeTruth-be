"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
function fixture() {
  const writes = [];
  const service = {
    workspace: async () => ({
      statements: [
        {
          id: "gutter",
          fields: [
            {
              kind: "work",
              value: "Rear gutter joint repaired and outlet cleared",
            },
          ],
        },
        {
          id: "garden",
          fields: [
            { kind: "work", value: "Hedge planted and drainage installed" },
          ],
        },
        {
          id: "boiler",
          fields: [{ kind: "work", value: "Boiler serviced by engineer" }],
        },
      ],
      recipients: [{ id: 3, relationshipType: "buyer" }],
    }),
    discoveryDocuments: async () => [
      {
        text_content:
          "External staining at rear elevation below gutter joint. The gutter outlet needs clearing.",
      },
    ],
    savePlan: async (u, p, b) => writes.push({ kind: "plan", ...b }),
    record: async (u, p, b) => writes.push({ kind: "record", ...b }),
  };
  const module = { exports: {} };
  vm.runInNewContext(
    `(function(require,module,exports){${fs.readFileSync(path.join(__dirname, "../services/askHomeHandover.js"), "utf8")}\n})`,
    {},
  )(
    (name) => (name === "./homeHandoverService" ? service : require(name)),
    module,
    module.exports,
  );
  return { helper: module.exports, writes, service };
}
test("private advice never creates a record; explicit private plan and scoped saves execute once with stable keys", async () => {
  const f = fixture();
  assert.equal(
    await f.helper.execute(1, 10, "What plants should I buy?"),
    null,
  );
  await f.helper.execute(1, 10, "Remember my plan for this garden");
  assert.equal(f.writes[0].kind, "plan");
  const text =
    "Add the hedge planted in March; care: water monthly to the home record";
  await f.helper.execute(1, 10, text);
  await f.helper.execute(1, 10, text);
  assert.equal(f.writes[1].work, "the hedge planted in March");
  assert.equal(f.writes[1].care, "water monthly");
  assert.equal(f.writes[1].idempotencyKey, f.writes[2].idempotencyKey);
});
test("mixed cost and unspecified care commands clarify privately without writing or selecting a package", async () => {
  const f = fixture();
  for (const text of [
    "Add the hedge and the £30,000 cost to the home record",
    "Add the hedge and its care instructions to the home record",
    'Add "do not share this" to the home record',
  ]) {
    const result = await f.helper.execute(1, 10, text);
    assert.ok(result.assistantReply);
    assert.equal(result.action, undefined);
  }
  assert.equal(f.writes.length, 0);
});
test("staining and alternate repair requests resolve actual source terms and preserve exact statement and buyer scope", async () => {
  const f = fixture();
  for (const text of [
    "Tell the buyer what was done about the staining",
    "Please let the incoming owner know about the gutter",
  ]) {
    const result = await f.helper.execute(1, 10, text);
    assert.equal(result.action.statementId, "gutter");
    assert.equal(result.action.recipientUserId, 3);
    assert.doesNotMatch(
      result.assistantReply,
      /caused|fixed the staining|360|30000/,
    );
  }
  assert.equal(
    (await f.helper.execute(1, 10, "Show the buyer the boiler service")).action
      .statementId,
    "boiler",
  );
  assert.equal(f.writes.length, 0);
});
test("negative instructions and educational questions do not initiate sharing", async () => {
  const f = fixture();
  for (const text of [
    "Do not share the repair",
    "What does handover mean?",
    "Do not tell the buyer about the gutter",
    'I read "share the repair with the buyer"',
  ])
    assert.equal(await f.helper.execute(1, 10, text), null);
});
test("ambiguous and missing matches carry a bounded candidate choice, never an unrestricted picker", async () => {
  const f = fixture();
  f.service.workspace = async () => ({
    statements: [
      { id: "a", fields: [{ kind: "work", value: "Boiler serviced" }] },
      { id: "b", fields: [{ kind: "work", value: "Boiler repaired" }] },
    ],
    recipients: [{ id: 3, relationshipType: "buyer" }],
  });
  let result = await f.helper.execute(1, 10, "Tell the buyer about the boiler");
  assert.equal(result.action.requireStatementSelection, true);
  assert.equal(result.action.statementIds.length, 2);
  f.service.discoveryDocuments = async () => [];
  result = await f.helper.execute(1, 10, "Tell the buyer about the windows");
  assert.equal(result.action.statementIds.length, 0);
});
