"use strict";
function isPurchaseRequest(message) {
  if (typeof message !== "string") return false;
  if (/^(?:show )?purchase [1-9]\d*[.!?]?$/i.test(message.trim())) return true;
  return (
    /\bgarage\b/i.test(message) &&
    (/\b(?:my|our|this|the) garage\b/i.test(message) ||
      /\b(?:I|we)\b/i.test(message)) &&
    /\b(?:bought|purchased?|paperwork|title|recorded|on record)\b/i.test(
      message,
    ) &&
    !/\b(?:sale|selling|should|worth|tax|how to buy|how much)\b/i.test(message)
  );
}
const safe = (value) => String(value || "").replace(/[\\`*_[\]<>]/g, "\\$&");
function render(purchases, message, propertyId) {
  let selected = purchases;
  const requestedId = /\bpurchase\s+([1-9]\d*)\b/i.exec(message);
  const contains = (value) =>
    new RegExp(
      "(?:^|[^a-z0-9/-])" +
        String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
        "(?:$|[^a-z0-9/-])",
      "i",
    ).test(message);
  if (requestedId)
    selected = purchases.filter((p) => p.id === Number(requestedId[1]));
  else if (purchases.length > 1) {
    selected = purchases.filter(
      (p) =>
        (p.titleMetadata.titleNumber &&
          contains(p.titleMetadata.titleNumber)) ||
        (p.label.trim().toLowerCase() !== "garage" && contains(p.label)),
    );
    if (selected.length !== 1)
      return {
        propertyId,
        status: "selection_required",
        assistantReply:
          "Which garage purchase do you mean? " +
          purchases
            .map((p) => `${safe(p.label)} (purchase ${p.id})`)
            .join("; ") +
          ".",
        purchases: purchases.map((p) => ({ id: p.id, label: p.label })),
      };
  }
  if (!selected.length)
    return {
      propertyId,
      status: "missing",
      assistantReply:
        "There is no garage purchase recorded by you for this home yet. Record the purchase, then add its title details and link the relevant Vault paperwork when available.",
    };
  const p = selected[0],
    e = p.evidence;
  let reply = `You recorded buying ${safe(p.label)}${p.reportedPurchase.purchasedOn ? ` on ${safe(p.reportedPurchase.purchasedOn)}` : ""}.`;
  if (p.reportedPurchase.buyerName)
    reply += ` You recorded ${safe(p.reportedPurchase.buyerName)} as the buyer.`;
  reply += p.titleMetadata.titleNumber
    ? `\n\nYou recorded title ${safe(p.titleMetadata.titleNumber)}.`
    : "\n\nYou haven't added a title number.";
  if (e.status === "available") {
    reply += `\n\n${e.synthetic ? "Synthetic example paperwork. " : ""}Linked paperwork: [${safe(e.documentName)}](/documents?preview=${e.documentId}).\n\n> ${safe(e.excerpt).replace(/\n/g, "\n> ")}`;
    if (p.titleMetadata.titleNumber && !e.titleMentioned)
      reply += "\n\nThis passage does not mention the title you recorded.";
    if (p.reportedPurchase.buyerName && !e.reportedBuyerMentioned)
      reply += "\n\nThis passage does not mention the buyer name you recorded.";
    reply +=
      "\n\nThis is the linked paperwork, not a current title-register check.";
  } else if (e.status === "processing") {
    reply += `\n\nYour paperwork is still processing: [${safe(e.documentName)}](/documents?preview=${e.documentId}). I can check its contents when the text is available.`;
  } else if (e.status === "unavailable") {
    reply +=
      "\n\nYour linked paperwork isn't currently readable, so I can't check it against what you recorded.";
  } else {
    reply += "\n\nYou haven't linked any paperwork yet.";
  }
  if (e.status !== "available")
    reply += `\n\n[Add purchase paperwork](/property-profile?propertyId=${propertyId}#purchase-${p.id}).`;
  return {
    propertyId,
    status: e.status === "available" ? "source_available" : "reported_only",
    purchaseId: p.id,
    assistantReply: reply,
  };
}
async function execute(userId, propertyId, message) {
  if (!isPurchaseRequest(message)) return null;
  return render(
    await require("./propertyPurchases").list(userId, propertyId),
    message,
    Number(propertyId),
  );
}
module.exports = { isPurchaseRequest, render, execute };
