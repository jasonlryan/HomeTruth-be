"use strict";

const Joi = require("joi");
const { ItemError, validate } = require("./itemContract");
const { readPolicy } = require("./agentExecutionPolicy");
const {
  assertSameIdentity,
  domainsFor,
  officialURL,
  containsModel,
} = require("./applianceManualPolicy");

const confirmationSchema = Joi.object({
  confirmed: Joi.valid(true).required(),
  requestKey: Joi.string().guid().required(),
  itemVersion: Joi.number().integer().positive().required(),
}).required();

// Used only after the ordinary readable-source lookup misses. This wrapper does
// not create a runtime, bypass admission, attach a manual or answer from snippets.
module.exports = function createManualSpecialistFallback({
  items,
  agents,
  policy = readPolicy(),
}) {
  return async function fallback({ user, home, item, question, confirmation }) {
    // Resolve the principal's current write scope before offering a paid action.
    // No IDs, identity or version from the confirmation select another appliance.
    const itemId=item.id, expectedVersion=item.version, expectedIdentity={...item.record.identity};
    const current = await items.find(user, home, itemId, true);
    assertSameIdentity(current, expectedIdentity);
    if (current.version !== expectedVersion) {
      throw new ItemError(
        "The appliance changed. Ask again before searching.",
        409,
      );
    }
    const { brand, model } = current.record.identity;
    const currentVersion=current.version;
    const base = { question, itemId: current.id, itemVersion: current.version };
    if (!brand || !model) {
      return {
        ...base,
        status: "unavailable",
        notice:
          "Confirm the brand and complete model before searching for a manual.",
      };
    }
    if (policy.enabled !== true) {
      return {
        ...base,
        status: "unavailable",
        notice:
          "No readable manual was found by the configured lookup. Specialist search is disabled; no paid search or save has run.",
      };
    }
    if (!domainsFor(brand).length) {
      return {
        ...base,
        status: "unavailable",
        notice:
          "Specialist manufacturer search is not configured for this brand. No paid search or save has run. Use the manufacturer's finder or attach your own manual.",
      };
    }
    if (confirmation === undefined || confirmation === null) {
      return {
        ...base,
        status: "needs_search_confirmation",
        notice:
          "No readable manual was found by the configured lookup. You can confirm a bounded specialist manufacturer search for this appliance. It may use the pilot lookup allowance; nothing will be saved automatically.",
      };
    }
    validate(confirmationSchema, confirmation);
    if (confirmation.itemVersion !== current.version) {
      throw new ItemError(
        "The appliance changed. Review it before confirming a search.",
        409,
      );
    }

    let run;
    try {
      // Retain the existing registered revision, idempotent request-key binding,
      // per-principal allowance, candidate verification and interrupted-run rules.
      run = await agents.invoke({
        agent: "appliance-information",
        operation: "findManual",
        context: { principal: user, homeId: home, itemId: current.id },
        input: { requestKey: confirmation.requestKey },
      });
    } catch (error) {
      if ([400, 403, 404, 409].includes(error.statusCode)) throw error;
      return {
        ...base,
        status: "unavailable",
        notice:
          error.statusCode === 429
            ? "The specialist lookup allowance is unavailable right now. Try again later; nothing was saved."
            : "The specialist search could not finish or is unavailable. Nothing was saved. You can retry or use the manufacturer's finder.",
      };
    }
    const after = await items.find(user, home, current.id, true);
    assertSameIdentity(after, {brand,model});
    if (after.version !== currentVersion) {
      throw new ItemError(
        "The appliance changed during the search. Ask again.",
        409,
      );
    }
    assertSameIdentity(after, run.identity);
    // The registered operation returns source-cited, policy-reviewed candidates.
    // Apply its public-source/model boundary again before the caller reads a PDF.
    // The caller must still verify readable operating text and exact model before
    // answering; a candidate or model-bearing snippet is never answer evidence.
    const candidate =
      run.status === "needs_review"
        ? (run.candidates || []).find((entry) => {
            const url = officialURL(entry.url, domainsFor(brand));
            return (
              url &&
              entry.kind === "pdf" &&
              /\.pdf$/i.test(new URL(url).pathname) &&
              entry.matchStatus === "needs_review" &&
              entry.model?.toLowerCase() === model.toLowerCase() &&
              containsModel(entry.quote || "", model)
            );
          })
        : null;
    if (candidate) {
      return { ...base, candidate, candidateIndex:run.candidates.indexOf(candidate), runId: run.id };
    }
    return {
      ...base,
      status: "unavailable",
      runId: run.id,
      notice:
        run.status === "running" || run.status === "importing"
          ? "The existing specialist lookup is still in progress. Retry this request later with the same request key. Nothing was saved by this question."
          : "The specialist search did not establish an exact-model official operating PDF. This question did not save a manual. You can retry the search or use the manufacturer's finder.",
    };
  };
};
