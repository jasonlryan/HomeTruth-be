"use strict";
const router = require("express").Router();
const auth = require("../Middleware/authMiddleware");
const { assertDemoTarget } = require("../scripts/investor-demo/target");
const service = require("../services/demoPropertyClaimService");

// Hide the entire surface outside the isolated synthetic rehearsal, before auth.
router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  try {
    if (process.env.NODE_ENV === "production") return res.sendStatus(404);
    assertDemoTarget(process.env);
  } catch { return res.sendStatus(404); }
  return next();
});
router.use(auth);
router.use((req, res, next) => {
  if (!req.user || !Number.isSafeInteger(Number(req.user.id)) || Number(req.user.id) <= 0)
    return res.status(401).json({ success: false, message: "Authentication required" });
  return next();
});

function action(method, fields, created = false) {
  return async (req, res) => {
    try {
      const args = [Number(req.user.id)];
      if (req.params.claimId !== undefined) {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(req.params.claimId))
          return res.status(400).json({ success: false, message: "Invalid claim identifier" });
        args.push(req.params.claimId);
      }
      if (fields) {
        const body = req.body === undefined ? {} : req.body;
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !fields.includes(key)))
          return res.status(400).json({ success: false, message: "Unsupported claim fields" });
        args.push(body);
      }
      const data = await service[method](...args);
      return res.status(created ? 201 : 200).json({ success: true, data });
    } catch (error) {
      const status = error.statusCode || error.status;
      const expected = [400, 401, 403, 404, 409, 422].includes(status);
      if (!expected) console.error("Demo property claim request failed");
      return res.status(expected ? status : 500).json({
        success: false,
        message: expected ? error.message : "Property claim unavailable",
      });
    }
  };
}

router.post("/", action("create", ["address_selection_id", "relationship_type"], true));
router.get("/review-queue", action("reviewQueue"));
router.get("/:claimId", action("status"));
router.post("/:claimId/evidence", action("addEvidence", []));
router.post("/:claimId/review", action("review", ["decision", "reason"]));
router.get("/:claimId/access", action("access"));
module.exports = router;
