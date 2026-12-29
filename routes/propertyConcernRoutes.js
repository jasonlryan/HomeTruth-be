const express = require("express");
const {
  createConcern,
  reviewAssociation,
} = require("../services/propertyConcernWrite");
const { readAccount } = require("../services/propertyConcernAccount");

const router = express.Router({ mergeParams: true });

function handle(operation) {
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const propertyId = Number(req.params.propertyId);
    if (
      !/^[1-9]\d*$/.test(req.params.propertyId) ||
      !Number.isSafeInteger(propertyId)
    ) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid property ID" });
    }
    try {
      const data = await operation(req.user.id, propertyId, req);
      return res.json({ success: true, data });
    } catch (error) {
      if (!error.statusCode || error.statusCode >= 500) {
        return res
          .status(500)
          .json({ success: false, message: "Property concern unavailable" });
      }
      return res
        .status(error.statusCode)
        .json({ success: false, message: error.message });
    }
  };
}

router.post(
  "/concerns",
  handle((principalId, propertyId, req) =>
    createConcern(principalId, propertyId, req.body),
  ),
);
router.post(
  "/concerns/:concernId/associations",
  handle((principalId, propertyId, req) =>
    reviewAssociation(principalId, propertyId, req.params.concernId, req.body),
  ),
);
router.get(
  "/concerns/:concernId/account",
  handle((principalId, propertyId, req) =>
    readAccount(principalId, propertyId, req.params.concernId),
  ),
);

if (process.env.HT_QUOTE_SIMULATOR_ENABLED === "true") {
  const repair = require("../services/repairWorkflow");
  const path = "/tasks/:taskId/works";
  router.get(
    path,
    handle((user, home, req) => repair(user, home, Number(req.params.taskId))),
  );
  router.post(
    path,
    handle((user, home, req) =>
      repair(user, home, Number(req.params.taskId), req.body || {}),
    ),
  );
}
module.exports = router;
