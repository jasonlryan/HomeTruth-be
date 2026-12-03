const service = require('../services/quoteRequestService');
module.exports = action => async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const result = await service.run(req.user.id, req.params.propertyId, req.params.taskId, req.body || {}, action);
    res.json({ success: true, data: result });
  } catch (error) {
    const status = error.statusCode || 500;
    if (status >= 500) console.error('Quote request failed:', error);
    res.status(status).json({ success: false, message: status >= 500 ? 'The quote request could not be processed.' : error.message });
  }
};
