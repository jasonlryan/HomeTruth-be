const express = require("express");
const PropertyTaskController = require("../Controllers/propertyTaskController");

const router = express.Router({ mergeParams: true });

router.get("/tasks", PropertyTaskController.listPropertyTasks);
if (process.env.HT_CONTROL_CENTRE_FOLLOWUPS_ENABLED === "true") {
  router.post("/tasks", PropertyTaskController.createFollowUp);
  router.get("/tasks/:taskId/passage", PropertyTaskController.getFollowUpPassage);
}
// Explicitly isolated simulator: there is no external contractor transport.
if (process.env.HT_QUOTE_SIMULATOR_ENABLED === 'true') {
  const quote = require('../Controllers/quoteRequestController');
  router.get('/tasks/:taskId/quote-request', quote('read'));
  router.put('/tasks/:taskId/quote-request', quote('save'));
  for (const action of ['approve', 'dispatch', 'reconcile', 'reply']) {
    router.post(`/tasks/:taskId/quote-request/${action}`, quote(action));
  }
}
router.post("/tasks/generate", PropertyTaskController.generatePropertyTasks);
router.patch("/tasks/:taskId", PropertyTaskController.updatePropertyTask);
router.get(
  "/tasks/:taskId/status-events",
  PropertyTaskController.listTaskStatusEvents
);

const review = require('../Controllers/recommendationController');
router.get('/recommendations', review('list'));
router.post('/recommendations/:id/decision', review('decide'));
router.post('/recommendation-sources/:id/retry', review('scan'));

module.exports = router;
