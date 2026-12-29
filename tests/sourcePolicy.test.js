const test = require("node:test"),
  assert = require("node:assert/strict");
const { annual } = require("../services/actionPolicy");
const { prepare, amend } = require("../services/actionPolicy");
test("annual terms are never guessed from a monthly amount, missing unit, foreign currency or price", () => {
  for (const x of [
    { price: 2 },
    { serviceCharge: 12 },
    { annualServiceCharge: 100 },
    { serviceCharge: { amount: 12, currency: "GBP", period: "monthly" } },
    { annualServiceCharge: 4, currency: "EUR" },
  ])
    assert.equal(annual(x), null);
  assert.equal(annual({ annualServiceCharge: 0, currency: "GBP" }), 0);
});
test("no inherited preferences, budget disclosure, automatic damage or unsupported date", () => {
  assert.throws(() =>
    prepare(
      {
        origin: "preference",
        values: { prefs: { communication_tone: "formal" } },
      },
      { confirm: true },
    ),
  );
  const brief = { origin: "plan" },
    privateDraft = prepare(brief, {
      scope: "Insulation",
      priorities: "Heat",
      budget: "900",
      constraints: "secret",
    });
  const next = amend(
    brief,
    privateDraft,
    { recipient: "Installer" },
    "preview",
  );
  assert.deepEqual(next.preview, {
    recipient: "Installer",
    scope: "Insulation",
    priorities: "Heat",
  });
  assert.throws(() =>
    amend(brief, next, { confirm: true, token: "stale" }, "share"),
  );
  assert.throws(() =>
    amend(
      { origin: "event" },
      { state: "suspected" },
      { proof: "assumed" },
      "confirm",
    ),
  );
  assert.throws(() =>
    amend({ origin: "transfer" }, {}, { date: "2026-12-01" }, "save"),
  );
});
