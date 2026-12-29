const router = require("express").Router();
router.post("/", require("../Middleware/authMiddleware"), async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const data = await require("../services/actionReview").review(
      req.user.id,
      req.body,
    );
    res.json({ data });
  } catch (e) {
    res
      .status([403, 404, 409, 422].includes(e.statusCode) ? e.statusCode : 500)
      .json({
        message:
          e.statusCode === 422
            ? "Check your selection, wording and dates."
            : "This review is unavailable. Refresh your evidence and access.",
      });
  }
});
module.exports = router;
