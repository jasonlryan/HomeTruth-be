const router = require("express").Router({ mergeParams: true });
const purchases = require("../services/propertyPurchases");
const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    res
      .status(error.statusCode || 500)
      .json({
        success: false,
        message: error.statusCode ? error.message : "Purchase request failed",
      });
  }
};
router.get(
  "/purchases",
  handle(async (req, res) =>
    res.json({
      success: true,
      data: {
        purchases: await purchases.list(req.user.id, req.params.propertyId),
      },
    }),
  ),
);
router.post(
  "/purchases",
  handle(async (req, res) =>
    res
      .status(201)
      .json({
        success: true,
        data: {
          purchase: await purchases.create(
            req.user.id,
            req.params.propertyId,
            req.body,
          ),
        },
      }),
  ),
);
router.patch(
  "/purchases/:purchaseId",
  handle(async (req, res) =>
    res.json({
      success: true,
      data: {
        purchase: await purchases.patch(
          req.user.id,
          req.params.propertyId,
          req.params.purchaseId,
          req.body,
        ),
      },
    }),
  ),
);
module.exports = router;
