const service = require('../services/surveyFindingService');
exports.getSurveyFindings = async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  try {
    const data = await service.answer(req.user.id, { propertyId: req.query.propertyId, documentId: req.query.documentId, topic: req.query.topic });
    return res.json({ success: true, data });
  } catch (error) {
    const status = error instanceof service.SurveyFindingError ? error.statusCode : 500;
    if (status === 500) console.error('Survey finding request failed:', error.message);
    return res.status(status).json({ success: false, message: status === 500 ? 'Survey findings could not be read.' : error.message });
  }
};
