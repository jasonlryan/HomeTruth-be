const test = require("node:test"),
  assert = require("node:assert/strict");
const {
  route,
  passages,
  transition,
} = require("../services/recommendationPolicy");
test("route by scope and current evidence, including a previously unseen combination", () => {
  for (const [scope, origin, q, destination] of [
    ["Home", "item", "subject matched", "Today"],
    ["Personal", "comparison", "comparable", "Personal workspace"],
    ["Programme", "aggregate", "aggregate permitted", "Programme workspace"],
  ]) {
    const facts = {
      scope,
      origin,
      signal: "cause unknown",
      qualifiers: [q],
      current: true,
      authorised: true,
      readable: true,
    };
    assert.deepEqual(route(facts), { verb: "Investigate", destination });
    for (const field of ["authorised", "readable", "current"])
      assert.equal(route({ ...facts, [field]: false }), null);
    assert.equal(route({ ...facts, scope: "guest" }), null);
  }
});
test("explicit instructions preserve their exact locators and do not infer work from observations", () => {
  const text =
    "Observation\nPossible damage.\nRecommendations\nCheck the manual. Schedule an inspection.";
  const found = passages({ text, pageNumber: 2, digest: "revision" });
  assert.deepEqual(
    found.map((x) => x.verb),
    ["Verify", "Schedule"],
  );
  for (const x of found) assert.equal(text.slice(x.start, x.end), x.title);
  assert.equal(
    passages({ text: "Possible damage. No action required." }).length,
    0,
  );
});
test("defer, edit and dispute require valid input and never authorise work", () => {
  const check = (input) =>
    transition({ status: "pending" }, input, "2026-01-01");
  for (const input of [
    { decision: "edit", title: " " },
    { decision: "defer", reviewOn: "2026-02-31" },
    { decision: "dismiss" },
    { decision: "dispute", reason: " " },
  ])
    assert.throws(() => check(input));
  assert.equal(check({ decision: "edit", title: "Check" }).status, "pending");
  assert.throws(() =>
    transition({ status: "disputed" }, { decision: "approve" }),
  );
});
