"use strict";
const { digest } = require("./recommendationPolicy");
const reject = (
  message = "Check the current source and your access.",
  statusCode = 409,
) => {
  throw Object.assign(new Error(message), { statusCode });
};
function annual(x) {
  if (Number.isFinite(x?.ownerAnnualGBP) && x.ownerAnnualGBP >= 0)
    return x.ownerAnnualGBP;
  const charge = x?.annualServiceCharge ?? x?.serviceCharge;
  if (
    typeof charge === "number" &&
    x.annualServiceCharge != null &&
    x.currency === "GBP" &&
    charge >= 0 &&
    Number.isFinite(charge)
  )
    return charge;
  if (
    charge?.currency === "GBP" &&
    ["annual", "yearly"].includes(charge.period) &&
    Number.isFinite(charge.amount) &&
    charge.amount >= 0
  )
    return charge.amount;
  return null;
}
const today = () => new Date().toISOString().slice(0, 10);
const previewToken = (v) => digest([v.recipient, v.scope, v.priorities]);
function text(v, n = 600) {
  if (typeof v !== "string" || !v.trim() || v.length > n)
    reject("Complete the required fields.", 422);
  return v.trim();
}
function date(v) {
  if (
    typeof v !== "string" ||
    !/^\d{4}-\d\d-\d\d$/.test(v) ||
    !Number.isFinite(Date.parse(v)) ||
    new Date(v).toISOString().slice(0, 10) !== v
  )
    reject("Choose a valid date.", 422);
  return v;
}
const household = new Set(["event", "item", "transfer"]);
function prepare(c, d) {
  switch (c.origin) {
    case "comparison":
      if (!c.values.pair.some((x) => x.id === d.choice)) reject();
      return { choice: d.choice, reason: text(d.reason) };
    case "claim":
      return {
        prompt: "Please provide the service record and last confirmed date.",
      };
    case "transfer":
      return { field: c.reference[1], date: null };
    case "event":
      return {
        device: c.values.itemId,
        event: c.reference[1],
        state: "suspected",
        simulated: true,
      };
    case "item":
      if (date(d.due) < today()) reject("Choose today or a later date.", 422);
      return { due: d.due, item: c.values.itemId, manual: c.values.manual };
    case "plan":
      return {
        scope: text(d.scope),
        priorities: text(d.priorities),
        budget: d.budget ? text(d.budget) : "",
        constraints: d.constraints ? text(d.constraints) : "",
        disclosures: [],
      };
    case "preference": {
      const selected = {};
      for (const key of ["communication_tone", "communication_style"])
        if (d[key] === true && c.values.prefs[key])
          selected[key] = c.values.prefs[key];
      if (!Object.keys(selected).length || d.confirm !== true)
        reject("Select and confirm the settings to carry forward.", 422);
      return {
        selected,
        target: c.reference,
        expires: new Date(Date.now() + 90 * 86400000).toISOString(),
        from: "profile_preferences",
      };
    }
    case "aggregate":
      return {
        campaign: c.reference[1],
        period: c.reference[2],
        metric: c.reference[3],
        state: "queued",
        reason: text(d.reason),
      };
    default:
      reject();
  }
}
function amend(c, prior, d, op) {
  switch (c.origin) {
    case "claim":
      return { ...prior, reply: text(d.reply) };
    case "transfer":
      return {
        ...prior,
        date: d.date ? date(d.date) : null,
        proof: d.date ? text(d.proof) : null,
      };
    case "item":
      if (date(d.date) > today()) reject();
      return { ...prior, performed: d.date, result: text(d.result) };
    case "event":
      if (prior.state === "suspected")
        return {
          ...prior,
          state: "observed",
          observation: text(d.observation),
        };
      if (prior.state === "observed" && op === "confirm")
        return { ...prior, state: "confirmed", proof: text(d.proof) };
      if (["observed", "confirmed"].includes(prior.state) && op === "close")
        return { ...prior, state: "closed", result: text(d.result) };
      reject();
      break;
    case "plan":
      if (op === "preview")
        return {
          ...prior,
          preview: {
            recipient: text(d.recipient, 120),
            scope: prior.scope,
            priorities: prior.priorities,
          },
        };
      if (op === "share") {
        if (
          !prior.preview ||
          previewToken(prior.preview) !== d.token ||
          d.confirm !== true
        )
          reject();
        return {
          ...prior,
          preview: null,
          disclosures: [
            ...prior.disclosures,
            { ...prior.preview, simulated: true, at: new Date().toISOString() },
          ],
        };
      }
      return { ...prepare(c, d), disclosures: prior.disclosures };
    case "preference":
      if (op !== "withdraw") reject();
      return { ...prior, withdrawnAt: new Date().toISOString(), selected: {} };
    case "aggregate":
      return { ...prior, state: "reviewed", result: text(d.result) };
    default:
      reject();
  }
}
module.exports = {
  annual,
  prepare,
  amend,
  previewToken,
  household,
  reject,
  today,
};
