"use strict";
const express = require("express");
const service = require("../services/homeHandoverService");
const router = express.Router({ mergeParams: true });
const action = (method, resource) => async (req, res) => {
  try {
    const args = [req.user.id, req.params.propertyId];
    if (resource) args.push(req.params[resource]);
    if (req.method !== "GET") args.push(req.body);
    else if (method === "workspace") args.push(req.query);
    const data = await service[method](...args);
    res.set("Cache-Control", "no-store");
    return res
      .status(req.method === "POST" ? 201 : 200)
      .json({ success: true, data });
  } catch (error) {
    if (!error.statusCode)
      console.error("Home handover request failed:", error.message);
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.statusCode ? error.message : "Home handover unavailable",
    });
  }
};
router.get("/handover/workspace", action("workspace"));
router.get("/handover/plans", action("plans"));
router.post("/handover/plans", action("savePlan"));
router.post("/handover/statements", action("record"));
router.post("/handover/authority", action("authorize"));
router.post("/handover/preview", action("preview"));
router.post("/handover/offers", action("offer"));
router.post("/handover/offers/:offerId/accept", action("accept", "offerId"));
router.get("/handover/offers/:offerId/read", action("read", "offerId"));
router.post(
  "/handover/offers/:offerId/withdraw",
  action("withdraw", "offerId"),
);
router.post(
  "/handover/fields/:fieldId/release",
  action("releaseDocument", "fieldId"),
);
router.post("/handover/fields/:fieldId/approve", action("approve", "fieldId"));
router.post("/handover/fields/:fieldId/retract", action("retract", "fieldId"));
router.post("/handover/fields/:fieldId/correct", action("correct", "fieldId"));
router.get("/handover/offers/:offerId/documents/:fieldId", async (req, res) => {
  try {
    const file = await service.document(
      req.user.id,
      req.params.propertyId,
      req.params.offerId,
      req.params.fieldId,
    );
    res.set("Cache-Control", "no-store");
    return res.download(file.file_path, file.name);
  } catch (error) {
    return res
      .status(error.statusCode || 500)
      .json({ success: false, message: "Document unavailable" });
  }
});
module.exports = router;
