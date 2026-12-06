"use strict";
const router = require('express').Router();
const { assertDemoTarget } = require('../scripts/investor-demo/target');
const { lookupAddresses } = require('../services/demoAddressLookup');

router.use('/address-lookup', (req, res, next) => {
  // Reuse the dedicated local demo launcher settings. Fail closed elsewhere.
  try {
    if (process.env.NODE_ENV === 'production') return res.sendStatus(404);
    assertDemoTarget(process.env);
  } catch { return res.sendStatus(404); }
  res.set('Cache-Control', 'no-store');
  next();
});
router.get('/address-lookup', (req, res) => {
  try { return res.json(lookupAddresses(req.query.q)); }
  catch (error) {
    if (error.status === 400) return res.status(400).json({ error: error.message });
    throw error;
  }
});
module.exports = router;
