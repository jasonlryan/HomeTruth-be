// Unresolved alternatives and missing referents require a new owner-authored revision.
function clarification(title, ambiguous = false) {
  if (
    ambiguous ||
    /\b(?:either|or|and\/or|one of|unspecified|unknown which|tbc|tbd)\b|\?$|^(?:inspect|check|verify|arrange|request|book|monitor|investigate|schedule|confirm|obtain|watch)(?:\s+(?:it|them|this|that|these|those|both))?[.!]?$/i.test(
      title.trim(),
    )
  )
    return "Edit the action to name the specific subject and next step before approval.";
  return null;
}
function prerequisite(id, parent) {
  // Edges always point towards a smaller immutable ID, even across edits.
  if (!Number.isSafeInteger(parent) || parent < 1 || parent >= id)
    throw Object.assign(Error("Choose an earlier suggestion in this review."), {
      statusCode: 422,
    });
}
function outcome(actor, status, evidence = {}) {
  const { basis = "reported", proof, uncertainty } = evidence;
  const valid = (v) => typeof v === "string" && !!v.trim() && v.length <= 500;
  if (
    !["planned", "in_progress", "completed", "cancelled"].includes(status) ||
    !["reported", "observed", "verified", "inconclusive"].includes(basis) ||
    (["observed", "verified"].includes(basis) && !valid(proof)) ||
    (basis === "inconclusive" && !valid(uncertainty)) ||
    (proof != null && !valid(proof)) ||
    (uncertainty != null && !valid(uncertainty))
  )
    throw Object.assign(
      Error("Supply a valid result and its evidence or uncertainty."),
      { statusCode: 422 },
    );
  return {
    actor,
    at: new Date(),
    status,
    basis,
    proof,
    uncertainty:
      uncertainty || (!proof ? "No independent proof supplied" : undefined),
  };
}
module.exports = { clarification, prerequisite, outcome };
