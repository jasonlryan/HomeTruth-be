"use strict";
const { ContractError } = require("./concernAssociationContract");
function check(value, message, status = 422) {
  if (!value) throw new ContractError(message, status);
}
function str(v, max = 6000) {
  check(
    typeof v === "string" && v.trim() && v.trim().length <= max,
    "Complete the required details.",
  );
  return v.trim();
}
function choose(v, options) {
  check(options.includes(v), "Choose a valid option.");
  return v;
}
function day(v, optional = false) {
  if (!v && optional) return null;
  check(
    typeof v === "string" &&
      /^\d{4}-\d\d-\d\d$/.test(v) &&
      !isNaN(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    "Enter a valid date.",
  );
  return v;
}
function amount(v) {
  check(
    typeof v === "string" && /^\d{1,13}(\.\d{1,2})?$/.test(v),
    "Enter a non-negative amount with up to two decimal places.",
  );
  return v;
}
function units(v) {
  const [a, b = ""] = String(v).split(".");
  return BigInt(a + b.padEnd(2, "0"));
}
function display(n) {
  const v = n < 0n ? -n : n;
  return (
    (n < 0n ? "-" : "") + v / 100n + "." + String(v % 100n).padStart(2, "0")
  );
}
const current = (rows, row) => !rows.some((r) => r.supersedes_id === row.id);
function balances(order) {
  const results = new Map();
  for (const i of order.invoices) {
    if (!current(order.invoices, i)) {
      results.set(i.id, { superseded: true });
      continue;
    }
    const chain = new Set([i.id]);
    for (const prior of [...order.invoices].reverse())
      if (chain.has(prior.id) && prior.supersedes_id)
        chain.add(prior.supersedes_id);
    let net = 0n,
      known = false,
      uncertain = i.unavailable || ["disputed", "reversed"].includes(i.status);
    for (const a of order.allocations.filter((a) => chain.has(a.invoice_id))) {
      const p = order.payments.find((p) => p.id === a.payment_id);
      if (!p || !current(order.payments, p)) continue;
      if (p.unavailable || p.status === "disputed") {
        uncertain = true;
        continue;
      }
      if (p.status === "reversed") continue;
      known = true;
      net += units(a.amount) * (p.kind === "refund" ? -1n : 1n);
    }
    results.set(
      i.id,
      known && !uncertain
        ? { applied: display(net), remaining: display(units(i.amount) - net) }
        : { remaining: null },
    );
  }
  return results;
}
async function financial(o, b, add, attach, today) {
  check(
    b.currency === o.currency && b.providerEmail === o.provider_snapshot.email,
    "Provider or currency differs from the order.",
  );
  const invoice = b.action === "invoice",
    rows = invoice ? o.invoices : o.payments;
  const ref = str(b.reference, 120);
  const prior = rows.findLast(
    (r) => r.provider_reference.toLowerCase() === ref.toLowerCase(),
  );
  check(
    (prior?.id || null) === (b.supersedes || null) && !prior?.unavailable,
    "This reference already exists or changed. Select the current version to correct it.",
    409,
  );
  const date = day(b.date);
  check(date <= today, "Check the transaction date.");
  const data = {
    work_order_id: o.id,
    amount: amount(b.amount),
    currency: o.currency,
    provider_reference: prior?.provider_reference || ref,
    revision: (prior?.revision || 0) + 1,
    supersedes_id: prior?.id,
    source_basis: str(b.basis),
    status: choose(b.status, ["reported", "evidenced", "disputed", "reversed"]),
    evidence_source_id: await attach(b.sourceId),
  };
  check(
    data.status !== "evidenced" || data.evidence_source_id,
    "Choose the supporting evidence first.",
  );
  check(data.status !== "reversed" || prior, "Choose the entry to reverse.");
  if (invoice)
    return add("work_invoices", {
      ...data,
      issued_on: date,
      due_on: day(b.due, true),
    });
  const target = o.invoices.find((i) => i.id === b.invoiceId);
  check(
    target &&
      current(o.invoices, target) &&
      !target.unavailable &&
      target.status !== "reversed" &&
      units(data.amount) > 0n,
    "Choose the current invoice and a positive amount.",
  );
  check(
    !data.evidence_source_id ||
      !rows.some(
        (r) =>
          r.evidence_source_id === data.evidence_source_id &&
          r.provider_reference !== data.provider_reference,
      ),
    "This receipt has already been used.",
    409,
  );
  const p = await add("payment_records", {
    ...data,
    kind: choose(b.kind, ["payment", "credit", "refund"]),
    paid_on: date,
  });
  return add("payment_allocations", {
    work_order_id: o.id,
    invoice_id: target.id,
    payment_id: p.id,
    currency: o.currency,
    amount: data.amount,
  });
}
module.exports = { check, str, day, choose, amount, financial, balances };
