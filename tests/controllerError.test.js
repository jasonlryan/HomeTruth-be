const test = require('node:test');
const assert = require('node:assert/strict');
const controllerError = require('../utils/controllerError');

test('client errors disclose only approved fields and server errors stay private', t => {
  t.mock.method(console, 'error', () => {});
  const res = { status(code) { this.code = code; return this; }, json(body) { return body; } };
  const send = controllerError('Partner onboarding', ['inviteStatus']);
  const error = { statusCode: 403, message: 'Expired', inviteStatus: 'expired', token: 'secret' };
  assert.deepEqual(send(res, error), { success: false, message: 'Expired', inviteStatus: 'expired' });
  assert.equal(res.code, 403);
  assert.deepEqual(controllerError('Property task')(res, error), { success: false, message: 'Expired' });
  for (const statusCode of [undefined, 503]) {
    assert.deepEqual(send(res, { ...error, statusCode }), {
      success: false, message: 'Partner onboarding request failed',
    });
    assert.equal(res.code, statusCode || 500);
  }
});
