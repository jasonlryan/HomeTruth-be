"use strict";
function assertDemoTarget(e) {
  const project = e.COMPOSE_PROJECT_NAME || 'hometruth-investor-demo';
  const port = e.DEMO_DB_PORT || '3360';
  if (!(project === 'hometruth-investor-demo' || /^hometruth-investor-demo-[a-z0-9][a-z0-9_-]*$/.test(project)) || !/^[1-9]\d{3,4}$/.test(port) || Number(port) < 1024 || Number(port) > 65535 ||
      (project === 'hometruth-investor-demo' ? port !== '3360' : ['3360', '6360', '8360'].includes(port)) ||
      e.DB_HOST !== '127.0.0.1' || e.DB_NAME !== 'hometruth_investor_demo' || e.DB_USER !== 'investor_demo' ||
      e.DB_PORT !== port || !e.DB_PASSWORD) {
    throw new Error('Expected dedicated local investor demo settings. See the README.');
  }
}
module.exports = { assertDemoTarget };
