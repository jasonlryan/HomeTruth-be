const { createHash } = require("node:crypto");
const rules = require("./recommendationRules.json");
const vocabulary = require("./actionVocabulary.json");
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const verbs = new Set(vocabulary.verbs.map((v) => v.name));
function route(facts) {
  const guard = rules.guards[facts.origin],
    verb = rules.signals[facts.signal];
  if (
    !guard ||
    !verbs.has(verb) ||
    guard.scope !== facts.scope ||
    !facts.qualifiers?.includes(guard.requires) ||
    !rules.requires.every((k) => facts[k] === true)
  )
    return null;
  return { verb, destination: rules.routes[guard.scope] };
}
// Only explicit, bounded author instructions. Never derive a diagnosis from a keyword.
function passages(page) {
  const rows = [],
    pattern =
      /^(?:recommended follow[- ]?up|recommendations?|recommended action|maintenance instructions?|next steps?)\s*[:–-]?\s*([^\n]+(?:\n(?![A-Z][a-z]+(?: [a-z]+)?\s*$)[^\n]+)*)/gim;
  for (const section of page.text.matchAll(pattern)) {
    const start = section.index + section[0].indexOf(section[1]);
    for (const part of section[1].matchAll(
      /(?:^|(?<=[.!?])\s+|\n(?=[•*-]))[•*-]?\s*([^.!?]+[.!?]?)/g,
    )) {
      const words = part[1].replace(/\s+/g, " ").trim();
      if (!words || words.length > 180) continue;
      const verb = /^(inspect|investigate|ask .{1,90} to inspect)\b/i.test(
        words,
      )
        ? "Investigate"
        : /^(arrange|book|schedule)\b/i.test(words)
          ? "Schedule"
          : /^(check|verify|confirm)\b/i.test(words)
            ? "Verify"
            : /^(request|obtain|ask)\b/i.test(words)
              ? "Request"
              : /^(monitor|watch)\b/i.test(words)
                ? "Monitor"
                : null;
      if (!verb) continue;
      const offset = start + part.index + part[0].indexOf(part[1]);
      rows.push({
        verb,
        title: words,
        start: offset,
        end: offset + part[1].length,
        digest: page.digest,
        pageNumber: page.pageNumber,
      });
    }
  }
  return rows;
}
function transition(row, input, today) {
  const { decision, reason, reviewOn } = input;
  const fail = () => {
    throw Object.assign(Error("Check your decision, date or reason."), {
      statusCode: 422,
    });
  };
  const date = (d) =>
    typeof d === "string" &&
    /^\d{4}-\d\d-\d\d$/.test(d) &&
    Number.isFinite(Date.parse(d)) &&
    new Date(d).toISOString().slice(0, 10) === d;
  if (
    decision === "reconsider" &&
    ["dismissed", "disputed", "deferred"].includes(row.status)
  )
    return { status: "pending" };
  if (row.status !== "pending") fail();
  if (decision === "edit") {
    if (
      typeof input.title !== "string" ||
      !input.title.trim() ||
      input.title.length > 180 ||
      (input.dueDate != null && !date(input.dueDate))
    )
      fail();
    return {
      title: input.title.trim(),
      due_date: input.dueDate ?? null,
      status: "pending",
    };
  }
  if (decision === "defer" && date(reviewOn) && reviewOn > today)
    return { status: "deferred", review_on: reviewOn };
  if (
    ["dismiss", "dispute"].includes(decision) &&
    typeof reason === "string" &&
    reason.trim() &&
    reason.length <= 500
  )
    return {
      status: decision === "dismiss" ? "dismissed" : "disputed",
      reason: reason.trim(),
    };
  if (decision === "approve") return { status: "approved" };
  fail();
}
module.exports = {
  digest,
  passages,
  transition,
  route,
  version: rules.version,
};
