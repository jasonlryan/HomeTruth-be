const test = require("node:test");
const assert = require("node:assert/strict");
const create = require("../services/manualSpecialistFallback");
const dispatcher = require("../services/agentDispatcher");
const operation = require("../services/applianceAgentOperation");

const question = "How do I clean my washing machine's drawer?";
const confirmation = {
  confirmed: true,
  requestKey: "1c976a63-d21c-4a36-a6d0-77a3d6e2dfed",
  itemVersion: 3,
};
const pdf = {
  title: "Operating instructions",
  url: "https://media3.bsh-group.com/Documents/manual.pdf",
  model: "WAN28281GB",
  quote: "Operating instructions for WAN28281GB",
  kind: "pdf",
  matchStatus: "needs_review",
};
function fixture({ enabled = true, run = {}, invokeError } = {}) {
  const item = {
    id: 5,
    version: 3,
    record: { identity: { brand: "Bosch", model: "WAN28281GB" } },
  };
  let current = structuredClone(item);
  const calls = [];
  const items = {
    find: async (...args) => {
      calls.push(["find", ...args]);
      return structuredClone(current);
    },
  };
  const agents = dispatcher([
    operation(async (user, home, itemId, input) => {
      calls.push(["invoke", user, home, itemId, input]);
      if (invokeError) throw invokeError;
      return {
        id: 9,
        revision: 1,
        agent: "HomeTruth appliance information agent",
        status: "needs_review",
        identity: item.record.identity,
        updatedAt: new Date(),
        candidates: [pdf],
        ...run,
      };
    }),
  ]);
  return {
    item,
    items,
    calls,
    setCurrent(value) {
      current = value;
    },
    fallback: create({ items, agents, policy: { enabled } }),
  };
}
const input = (f) => ({ user: 7, home: 8, item: f.item, question });
const invokes = (f) => f.calls.filter(([name]) => name === "invoke");

test("disabled lookup and enabled offer retain question without invoking specialist", async () => {
  const off = fixture({ enabled: false });
  const unavailable = await off.fallback({ ...input(off), confirmation });
  assert.equal(unavailable.status, "unavailable");
  assert.match(unavailable.notice, /disabled; no paid search/);
  assert.deepEqual(invokes(off), []);
  const on = fixture();
  const offer = await on.fallback(input(on));
  assert.equal(offer.status, "needs_search_confirmation");
  assert.equal(offer.question, question);
  assert.equal(offer.itemId, 5);
  assert.equal(offer.itemVersion, 3);
  assert.deepEqual(invokes(on), []);
  assert.deepEqual(on.calls[0], ["find", 7, 8, 5, true]);
});

test("explicit confirmation uses existing registered operation and exact authorized context", async () => {
  const f = fixture();
  const result = await f.fallback({ ...input(f), confirmation });
  assert.equal(result.question, question);
  assert.equal(result.runId, 9);
  assert.deepEqual(result.candidate, pdf);
  assert.equal(
    result.source,
    undefined,
    "A candidate is not readable answer evidence",
  );
  assert.equal(result.answer, undefined);
  assert.deepEqual(invokes(f), [
    ["invoke", 7, 8, 5, { requestKey: confirmation.requestKey }],
  ]);
  assert.equal(f.calls.filter(([name]) => name === "find").length, 2);
});

test("malformed confirmation or stale version never invokes the specialist", async () => {
  for (const supplied of [
    { ...confirmation, confirmed: false },
    { ...confirmation, requestKey: "not-a-key" },
    { ...confirmation, itemVersion: 2 },
    { ...confirmation, itemVersion: "3" },
    { ...confirmation, user: 99 },
  ]) {
    const f = fixture();
    await assert.rejects(f.fallback({ ...input(f), confirmation: supplied }));
    assert.deepEqual(invokes(f), []);
  }
});

test("permission, identity and item changes block offering or invoking", async () => {
  for (const statusCode of [403, 404]) {
    const f = fixture();
    f.items.find = async () => {
      throw Object.assign(Error("denied"), { statusCode });
    };
    await assert.rejects(f.fallback({ ...input(f), confirmation }), {
      statusCode,
    });
    assert.deepEqual(invokes(f), []);
  }
  for (const mutate of [
    (item) => {
      item.version++;
    },
    (item) => {
      item.record.identity.model += "A";
    },
  ]) {
    const f = fixture();
    const current = structuredClone(f.item);
    mutate(current);
    f.setCurrent(current);
    await assert.rejects(f.fallback({ ...input(f), confirmation }), {
      statusCode: 409,
    });
    assert.deepEqual(invokes(f), []);
  }
});

test("post-run revoked access, model change and run identity mismatch invalidate candidates", async () => {
  const f = fixture();
  let reads = 0;
  f.items.find = async () => {
    if (++reads === 2)
      throw Object.assign(Error("revoked"), { statusCode: 403 });
    return structuredClone(f.item);
  };
  await assert.rejects(f.fallback({ ...input(f), confirmation }), {
    statusCode: 403,
  });
  const changed = fixture();
  reads = 0;
  changed.items.find = async () => ({
    ...structuredClone(changed.item),
    version: ++reads === 2 ? 4 : 3,
  });
  await assert.rejects(changed.fallback({ ...input(changed), confirmation }), {
    statusCode: 409,
  });
  const wrong = fixture({
    run: { identity: { brand: "Bosch", model: "WAN28281GBA" } },
  });
  await assert.rejects(wrong.fallback({ ...input(wrong), confirmation }), {
    statusCode: 409,
  });
});

test("only official exact-model reviewed PDFs proceed to the caller's text verification", async () => {
  for (const candidate of [
    { ...pdf, url: "https://example.com/manual.pdf" },
    { ...pdf, url: "https://bosch-home.co.uk/support", kind: "support_page" },
    { ...pdf, model: "WAN28281GBA" },
    { ...pdf, quote: "WAN28281GBA operating instructions" },
  ]) {
    const f = fixture({ run: { candidates: [candidate] } });
    const result = await f.fallback({ ...input(f), confirmation });
    assert.equal(result.status, "unavailable");
    assert.equal(result.candidate, undefined);
  }
});

test("existing in-flight runs and unsuccessful states stay honest and never import", async () => {
  for (const status of ["running", "no_match", "failed", "saved"]) {
    const f = fixture({ run: { status } });
    const result = await f.fallback({ ...input(f), confirmation });
    assert.equal(result.status, "unavailable");
    assert.equal(result.runId, 9);
    assert.equal(result.candidate, undefined);
    if (status === "running") assert.match(result.notice, /same request key/);
    assert.equal(invokes(f).length, 1);
  }
});

test("admission limits and unavailable provider do not become answer evidence", async () => {
  for (const statusCode of [429, 503, 502]) {
    const f = fixture({
      invokeError: Object.assign(Error("unavailable"), { statusCode }),
    });
    const result = await f.fallback({ ...input(f), confirmation });
    assert.equal(result.status, "unavailable");
    assert.equal(result.candidate, undefined);
    if (statusCode === 429) assert.match(result.notice, /allowance/);
  }
  const f = fixture({
    invokeError: Object.assign(Error("stale bound request key"), {
      statusCode: 409,
    }),
  });
  await assert.rejects(f.fallback({ ...input(f), confirmation }), {
    statusCode: 409,
  });
});

test('candidate preserves its original index for separate explicit save',async()=>{
 const f=fixture({run:{candidates:[{...pdf,kind:'support_page',url:'https://www.bosch-home.co.uk/support'},pdf]}});
 assert.equal((await f.fallback({...input(f),confirmation})).candidateIndex,1);
});
test('in-place changes during provider work cannot move the version or identity snapshot',async()=>{
 for(const mutate of [item=>item.version++,item=>item.record.identity.model='OTHER']){
   const item={id:5,version:3,record:{identity:{brand:'Bosch',model:'WAN28281GB'}}};
   const fallback=create({items:{find:async()=>item},policy:{enabled:true},agents:{invoke:async()=>{mutate(item);return {id:9,status:'needs_review',identity:{brand:'Bosch',model:'WAN28281GB'},candidates:[pdf]};}}});
   await assert.rejects(fallback({user:7,home:8,item,question,confirmation}),{statusCode:409});
 }
});
