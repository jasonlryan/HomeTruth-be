#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const net = require('node:net');

const fail = message => { throw new Error(message); };
const permanentRoot = () => path.join(require('node:os').homedir(), 'Developer', 'HomeTruth', 'demo-main');
function launcherSource(demoRoot, invokedFile) {
  const expected = path.join(demoRoot, 'backend', 'scripts', 'investor-demo', 'main-demo.cjs');
  if (path.resolve(invokedFile) !== expected || fs.realpathSync(invokedFile) !== expected) {
    fail('Invoke the launcher directly from the permanent demo-main/backend main checkout; feature copies and symlinks are refused');
  }
}
function privateFile(file) {
  if (fs.realpathSync(file) !== path.resolve(file) || fs.lstatSync(file).isSymbolicLink()) fail('Private configuration files must not use symlinks: ' + file);
  const stat = fs.statSync(file);
  if (!stat.isFile() || (stat.mode & 0o077)) fail('Private configuration files must have mode 0600: ' + file);
  return file;
}
function within(root, file) {
  const relative = path.relative(fs.realpathSync(root), fs.realpathSync(file));
  if (relative.startsWith('..') || path.isAbsolute(relative)) fail('Dependency must be installed inside its checkout: ' + file);
}
function checkout(root, service, demoRoot) {
  const expected = path.join(demoRoot, service);
  if (fs.realpathSync(root) !== expected) fail('Expected permanent demo-main/' + service + ' checkout');
  const git = (...args) => cp.execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  if (git('rev-parse', '--show-toplevel') !== expected || git('branch', '--show-current') !== 'main' ||
      git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main') || git('status', '--porcelain')) {
    fail(service + ' requires clean main matching fetched origin/main; fetch and fast-forward before starting');
  }
  const modules = path.join(root, 'node_modules');
  within(root, modules);
  if (fs.lstatSync(modules).isSymbolicLink()) fail('node_modules must be installed by npm ci in this checkout');
  const entry = service === 'backend' ? 'dotenv' : 'react-scripts/scripts/start.js';
  within(root, require.resolve(entry, { paths: [root] }));
}
function readConfig(configPath, expectedRoot = permanentRoot()) {
  privateFile(configPath);
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const runtime = path.dirname(fs.realpathSync(configPath));
  const demoRoot = path.dirname(runtime);
  if (demoRoot !== fs.realpathSync(expectedRoot)) fail('Config must belong to the permanent HomeTruth/demo-main root');
  if (path.basename(runtime) !== 'runtime' || path.basename(demoRoot) !== 'demo-main') fail('Config belongs in persistent demo-main/runtime');
  const file = name => {
    if (!config[name] || path.isAbsolute(config[name])) fail(name + ' must name a file relative to runtime');
    const resolved = path.resolve(runtime, config[name]);
    const relative = path.relative(runtime, resolved);
    if (relative.startsWith('..')) fail(name + ' must remain inside runtime');
    privateFile(resolved);
    return resolved;
  };
  if (!config.apiEnv || !config.apiEnv.DB_NAME || !config.apiEnv.DB_HOST || !config.apiEnv.DB_PORT || !config.apiEnv.DB_USER) fail('Explicit existing database settings required in apiEnv');
  if (config.apiEnv.DB_USER !== 'investor_demo' || config.apiEnv.DB_NAME !== 'hometruth_investor_demo' || config.apiEnv.DB_HOST !== '127.0.0.1' || String(config.apiEnv.DB_PORT) !== '3360' ||
      config.apiEnv.QDRANT_URL !== 'http://127.0.0.1:6360' || config.apiEnv.QDRANT_COLLECTION_NAME !== 'investor_demo_documents' ||
      config.apiEnv.QDRANT_USER_DOCUMENTS_COLLECTION !== 'investor_demo_user_documents') fail('Use the established loopback investor database and Qdrant collections');
  for (const key of ['DB_PASSWORD', 'SENDGRID_API_KEY', 'OPENAI_API_KEY', 'APP_NAME', 'AGENCY_REF', 'CLIENT_ID', 'CLIENT_SECRET']) {
    if (typeof config.apiEnv[key] !== 'string' || !config.apiEnv[key].trim()) fail('Missing required API configuration: ' + key);
  }
  const policy = require('../../services/agentExecutionPolicy').readPolicy(config.apiEnv);
  if (config.apiEnv.APPLIANCE_AGENT_ENABLED === 'true' && !policy.enabled) fail('Paid demo lookups require an active GBP appliance policy');
  if (policy.enabled && config.apiEnv.OPENAI_API_KEY === 'demo-disabled') fail('Enabled appliance lookups require a configured OPENAI_API_KEY');
  for (const key of ['mayaPassword']) if (!config[key]) fail('Missing ' + key);
  const jwtFile = file('jwtFile');
  const jwt = fs.readFileSync(jwtFile, 'utf8').trim();
  if (jwt.length < 32) fail('Persist a JWT secret of at least 32 characters');
  const adminFile = file('adminFile');
  const admin = fs.readFileSync(adminFile, 'utf8');
  if (!/^LOCAL_ADMIN_EMAIL=.+/m.test(admin) || !/^LOCAL_ADMIN_PASSWORD=.+/m.test(admin)) fail('Admin file needs LOCAL_ADMIN_EMAIL and LOCAL_ADMIN_PASSWORD');
  const partnerFile = file('partnerFile');
  const partner = JSON.parse(fs.readFileSync(partnerFile, 'utf8'));
  if (partner.synthetic !== true || !Number.isSafeInteger(partner.programmeId) || partner.programmeId < 1 || partner.programmeKey !== 'ht331-synthetic-evidence-v1' || !partner.staff || !partner.password) fail('Valid synthetic partner role fixture required');
  config.approvedProgrammeIds = String(partner.programmeId);
  return { config, demoRoot, runtime, jwt, adminFile, partnerFile };
}
function environment(settings, service) {
  const { config: c, demoRoot, jwt, adminFile, partnerFile } = settings;
  // Only basic operating-system settings cross the launcher boundary.
  const env = {};
  for (const key of ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'TERM']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  if (service === 'backend') return { ...env, ...c.apiEnv,
    AUTO_SYNC_DB: 'false', NODE_ENV: 'development', APP_ENV: 'local', PORT: '8360', LISTEN_HOST: '127.0.0.1',
    JWT_SECRET: jwt, FRONTEND_URL: 'http://127.0.0.1:3000', SERVER_BASE_URL: 'http://127.0.0.1:8360',
    PARTNER_EVIDENCE_APPROVED_PROGRAMME_IDS: String(c.approvedProgrammeIds),
    HT_APPLIANCE_ITEMS_ENABLED: 'true', HT356_ASK_MANUAL_HANDOFF: 'true', APPLIANCE_AGENT_ENABLED: c.apiEnv.APPLIANCE_AGENT_ENABLED ?? 'false',
    HT_CONTROL_CENTRE_FOLLOWUPS_ENABLED: 'true', HT_QUOTE_SIMULATOR_ENABLED: 'true',
    DEMO_STORAGE: path.join(demoRoot, 'backend', '.investor-demo', 'storage') };
  Object.assign(env, { NODE_ENV: 'development', HOST: '127.0.0.1', PORT: '3000', BROWSER: 'none',
    REACT_APP_HOMEPAGE_QUESTIONS: 'true', REACT_APP_LOCAL_DEMO_PORT: '3000', REACT_APP_API_BASE_URL: '',
    HOMETRUTH_PREVIEW_API_PROXY: 'true', HOMETRUTH_LOCAL_CORE_API_PORT: '8360', HOMETRUTH_LOCAL_ASK_API_PORT: '8360',
    HOMETRUTH_LOCAL_ITEMS_API_PORT: '8360', REACT_APP_LOCAL_APPLIANCE_FLOW: 'true', REACT_APP_HOMEOWNER_DEMO: 'true',
    REACT_APP_LOCAL_INVESTOR_DATA_ROOM: 'true', HOMETRUTH_LOCAL_INVESTOR_API_PORT: '8360',
    REACT_APP_CONTROL_CENTRE_ENABLED: 'true', REACT_APP_QUOTE_SIMULATOR_ENABLED: 'true',
    HOMETRUTH_LOCAL_MAYA_EMAIL: 'maya.demo@example.invalid', HOMETRUTH_LOCAL_MAYA_PASSWORD: c.mayaPassword,
    ...(c.buyerPassword ? { HOMETRUTH_LOCAL_BUYER_PASSWORD: c.buyerPassword } : {}), REACT_APP_LOCAL_PARTNER_ROLE_LOGIN: 'true',
    REACT_APP_LOCAL_ANALYST_LOGIN: 'true', HOMETRUTH_LOCAL_PARTNER_EVIDENCE_FILE: partnerFile,
    REACT_APP_LOCAL_ADMIN_LOGIN: 'true', HOMETRUTH_LOCAL_ADMIN_ENV_FILE: adminFile });
  if (c.insurer) {
    const manifest = path.resolve(settings.runtime, c.insurer.manifest || '');
    privateFile(manifest);
    if (String(c.insurer.port) !== '8364') fail('Optional insurer API must use port 8364');
    Object.assign(env, { REACT_APP_LOCAL_INSURER_API: 'true', REACT_APP_LOCAL_INSURER_PREVIEW: 'true',
      HOMETRUTH_LOCAL_INSURER_API_PORT: '8364', HOMETRUTH_LOCAL_INSURER_MANIFEST: manifest });
  }
  return env;
}
function freePort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error('Port ' + port + ' is busy; coordinate a clean restart, never kill it automatically')));
    server.listen(port, '127.0.0.1', () => server.close(resolve));
  });
}
async function main(args) {
  const [service, configPath, option] = args;
  if (!['backend', 'frontend'].includes(service) || !configPath || (option && !['--preflight', '--check-config'].includes(option))) fail('Usage: node main-demo.cjs backend|frontend /path/to/demo-main/runtime/config.json [--preflight|--check-config]');
  launcherSource(permanentRoot(), process.argv[1]);
  const settings = readConfig(configPath);
  // Check both siblings so a cutover cannot silently mix feature and main builds.
  for (const sibling of ['backend', 'frontend']) checkout(path.join(settings.demoRoot, sibling), sibling, settings.demoRoot);
  const env = environment(settings, service);
  if (option === '--check-config') { console.log(service + ' config and checkout checks passed; no port touched'); return; }
  await freePort(service === 'backend' ? 8360 : 3000);
  if (option === '--preflight') { console.log(service + ' preflight passed (no service started; origin/main is the last fetched ref)'); return; }
  const root = path.join(settings.demoRoot, service);
  const entry = service === 'backend' ? path.join(root, 'server.js') : require.resolve('react-scripts/scripts/start.js', { paths: [root] });
  const child = cp.spawn(process.execPath, [entry], { cwd: root, env, stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', (code, signal) => { process.exitCode = code === null ? (signal ? 1 : 0) : code; });
}
module.exports = { checkout, readConfig, environment, freePort, launcherSource };
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
