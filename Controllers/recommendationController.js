const service = require("../services/recommendations");
module.exports = (method) => async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const user = req.user.id,
      home = Number(req.params.propertyId),
      id = Number(req.params.id);
    if (
      !Number.isSafeInteger(home) ||
      home < 1 ||
      (method !== "list" && (!Number.isSafeInteger(id) || id < 1))
    )
      return res.sendStatus(400);
    const data = await service[method](user, home, id, req.body || {});
    return res.json({ success: true, data });
  } catch (e) {
    const code = e.statusCode || 500;
    return res
      .status(code)
      .json({
        success: false,
        message:
          code >= 500 ? "Could not process this review. Try again." : e.message,
      });
  }
};
