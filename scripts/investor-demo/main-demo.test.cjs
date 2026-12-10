'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const net = require('node:net');
const { checkout, readConfig, environment, freePort, launcherSource } = require('./main-demo.cjs');
function fixture(t) {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'main-launcher-')));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const demoRoot = path.join(temp, 'demo-main');
  const runtime = path.join(demoRoot, 'runtime');
  fs.mkdirSync(runtime, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(runtime, name), value, { mode: 0o600 });
  write('jwt', 'x'.repeat(48));
  write('admin.env', 'LOCAL_ADMIN_EMAIL=admin.demo@example.invalid\nLOCAL_ADMIN_PASSWORD=synthetic-test-password\n');
  write('partner.json', JSON.stringify({ synthetic: true, programmeId: 5, programmeKey: 'ht331-synthetic-evidence-v1', staff: [{}], password: 'synthetic' }));
  const config = { apiEnv: { DB_NAME: 'hometruth_investor_demo', DB_HOST: '127.0.0.1', DB_PORT: '3360', DB_USER: 'investor_demo', DB_PASSWORD: 'synthetic-password', SENDGRID_API_KEY: 'SG.demo-disabled', APP_NAME: 'HomeTruth', AGENCY_REF: 'demo', CLIENT_ID: 'demo', CLIENT_SECRET: 'demo', QDRANT_URL: 'http://127.0.0.1:6360', QDRANT_COLLECTION_NAME: 'investor_demo_documents', QDRANT_USER_DOCUMENTS_COLLECTION: 'investor_demo_user_documents', OPENAI_API_KEY: 'synthetic-test-key' },
    jwtFile: 'jwt', adminFile: 'admin.env', partnerFile: 'partner.json', mayaPassword: 'synthetic-maya', buyerPassword: 'synthetic-buyer', approvedProgrammeIds: '5' };
  write('config.json', JSON.stringify(config));
  return { demoRoot, runtime, config, configPath: path.join(runtime, 'config.json'), write };
}
test('durable config builds locked local service environments and preserves optional AI', t => {
  const f = fixture(t);
  assert.throws(() => readConfig(f.configPath, f.runtime), /permanent/);
  const settings = readConfig(f.configPath, f.demoRoot);
  settings.config.apiEnv.PORT = '9999';
  settings.config.apiEnv.AUTO_SYNC_DB = 'true';
  const api = environment(settings, 'backend');
  assert.equal(api.PORT, '8360');
  assert.equal(api.LISTEN_HOST, '127.0.0.1');
  assert.equal(api.AUTO_SYNC_DB, 'false');
  assert.equal(api.OPENAI_API_KEY, 'synthetic-test-key');
  const fe = environment(settings, 'frontend');
  assert.equal(fe.PORT, '3000');
  assert.equal(fe.REACT_APP_HOMEPAGE_QUESTIONS, 'true');
  assert.equal(fe.HOMETRUTH_LOCAL_CORE_API_PORT, '8360');
  assert.equal(fe.REACT_APP_LOCAL_INSURER_API, undefined);
  f.write('insurer.json', '{}');
  settings.config.insurer = { port: 8364, manifest: 'insurer.json' };
  assert.equal(environment(settings, 'frontend').HOMETRUTH_LOCAL_INSURER_API_PORT, '8364');
});
test('rejects public credentials and escaped private paths', t => {
  const f = fixture(t);
  fs.chmodSync(f.configPath, 0o644);
  assert.throws(() => readConfig(f.configPath, f.demoRoot), /0600/);
  fs.chmodSync(f.configPath, 0o600);
  f.config.apiEnv.DB_HOST = 'remote.invalid';
  f.write('config.json', JSON.stringify(f.config));
  assert.throws(() => readConfig(f.configPath, f.demoRoot), /loopback investor/);
  f.config.apiEnv.DB_HOST = '127.0.0.1';
  f.config.jwtFile = '../jwt';
  f.write('config.json', JSON.stringify(f.config));
  assert.throws(() => readConfig(f.configPath, f.demoRoot), /inside runtime/);
});
test('checkout rejects feature branches, dirty main, stale refs and external dependencies', t => {
  const f = fixture(t);
  const root = path.join(f.demoRoot, 'backend');
  fs.mkdirSync(root);
  const git = (...args) => cp.execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Launcher test'); git('config', 'user.email', 'launcher@example.invalid');
  fs.writeFileSync(path.join(root, '.gitignore'), 'node_modules\n');
  git('add', '.'); git('commit', '-m', 'fixture'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.mkdirSync(path.join(root, 'node_modules', 'dotenv'), { recursive: true });
  fs.writeFileSync(path.join(root, 'node_modules', 'dotenv', 'index.js'), '');
  assert.doesNotThrow(() => checkout(root, 'backend', f.demoRoot));
  git('switch', '-c', 'feature');
  assert.throws(() => checkout(root, 'backend', f.demoRoot), /clean main/);
  git('switch', 'main');
  fs.writeFileSync(path.join(root, 'untracked'), 'dirty');
  assert.throws(() => checkout(root, 'backend', f.demoRoot), /clean main/);
  fs.unlinkSync(path.join(root, 'untracked'));
  fs.writeFileSync(path.join(root, 'tracked'), 'new'); git('add', '.'); git('commit', '-m', 'ahead');
  assert.throws(() => checkout(root, 'backend', f.demoRoot), /clean main/);
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  fs.renameSync(path.join(root, 'node_modules'), path.join(f.runtime, 'external-modules'));
  fs.symlinkSync(path.join(f.runtime, 'external-modules'), path.join(root, 'node_modules'));
  assert.throws(() => checkout(root, 'backend', f.demoRoot), /inside its checkout/);
});
test('busy-port guard uses an ephemeral test port and leaves listener intact', async t => {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  await assert.rejects(freePort(server.address().port), /busy/);
  assert.equal(server.listening, true);
});

test('rejects unrelated DB identities, programme fixtures and missing API integration settings', t => {
  const f = fixture(t);
  f.config.apiEnv.DB_USER = 'root';
  f.write('config.json', JSON.stringify(f.config));
  assert.throws(() => readConfig(f.configPath, f.demoRoot), /loopback investor/);
  f.config.apiEnv.DB_USER = 'investor_demo';
  for (const key of ['DB_PASSWORD', 'SENDGRID_API_KEY', 'OPENAI_API_KEY', 'APP_NAME', 'AGENCY_REF', 'CLIENT_ID', 'CLIENT_SECRET']) {
    const original = f.config.apiEnv[key];
    delete f.config.apiEnv[key];
    f.write('config.json', JSON.stringify(f.config));
    assert.throws(() => readConfig(f.configPath, f.demoRoot), new RegExp(key));
    f.config.apiEnv[key] = original;
  }
  f.write('config.json', JSON.stringify(f.config));
  const partner = JSON.parse(fs.readFileSync(path.join(f.runtime, 'partner.json'), 'utf8'));
  partner.programmeKey = 'unrelated-fixture';
  f.write('partner.json', JSON.stringify(partner));
  assert.throws(() => readConfig(f.configPath, f.demoRoot), /synthetic partner/);
});
test('rejects private runtime credentials symlinked to temporary external targets', t => {
  const f = fixture(t);
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'external-main-credential-'));
  t.after(() => fs.rmSync(external, { recursive: true, force: true }));
  for (const name of ['jwt', 'admin.env', 'partner.json', 'config.json']) {
    const original = fs.readFileSync(path.join(f.runtime, name));
    const target = path.join(external, name);
    fs.writeFileSync(target, original, { mode: 0o600 });
    fs.unlinkSync(path.join(f.runtime, name));
    fs.symlinkSync(target, path.join(f.runtime, name));
    assert.throws(() => readConfig(f.configPath, f.demoRoot), /symlinks/);
    fs.unlinkSync(path.join(f.runtime, name));
    f.write(name, original);
  }
});

test('preserves explicit appliance admission choice with safe default and validates API policy offline', t => {
  const f = fixture(t);
  let settings = readConfig(f.configPath, f.demoRoot);
  assert.equal(environment(settings, 'backend').APPLIANCE_AGENT_ENABLED, 'false');
  for (const enabled of ['true', 'false']) {
    f.config.apiEnv.APPLIANCE_AGENT_ENABLED = enabled;
    f.write('config.json', JSON.stringify(f.config));
    settings = readConfig(f.configPath, f.demoRoot);
    assert.equal(environment(settings, 'backend').APPLIANCE_AGENT_ENABLED, enabled);
  }
  f.config.apiEnv.APPLIANCE_AGENT_ENABLED = 'yes';
  f.write('config.json', JSON.stringify(f.config));
  assert.throws(() => readConfig(f.configPath, f.demoRoot), /Invalid APPLIANCE_AGENT_ENABLED/);
  f.config.apiEnv.APPLIANCE_AGENT_ENABLED = 'true';
  f.config.apiEnv.APPLIANCE_AGENT_MAX_CONCURRENT = '2';
  f.write('config.json', JSON.stringify(f.config));
  assert.throws(() => readConfig(f.configPath, f.demoRoot), /MAX_CONCURRENT/);
  delete f.config.apiEnv.APPLIANCE_AGENT_MAX_CONCURRENT;
  f.config.apiEnv.OPENAI_API_KEY = 'demo-disabled';
  f.write('config.json', JSON.stringify(f.config));
  assert.throws(() => readConfig(f.configPath, f.demoRoot), /configured OPENAI_API_KEY/);
});

test('launcher source rejects feature copies and symlink invocation before reading private configuration', t => {
  const f = fixture(t);
  const expected = path.join(f.demoRoot, 'backend', 'scripts', 'investor-demo', 'main-demo.cjs');
  fs.mkdirSync(path.dirname(expected), { recursive: true });
  fs.writeFileSync(expected, 'synthetic launcher');
  assert.doesNotThrow(() => launcherSource(f.demoRoot, expected));
  const feature = path.join(f.runtime, 'feature-launcher.cjs');
  fs.writeFileSync(feature, 'synthetic feature copy');
  assert.throws(() => launcherSource(f.demoRoot, feature), /feature copies and symlinks/);
  const linked = path.join(f.runtime, 'linked-launcher.cjs');
  fs.symlinkSync(expected, linked);
  assert.throws(() => launcherSource(f.demoRoot, linked), /feature copies and symlinks/);
  fs.unlinkSync(expected);
  fs.symlinkSync(feature, expected);
  assert.throws(() => launcherSource(f.demoRoot, expected), /feature copies and symlinks/);
  // Even a genuine permanent-config argument cannot authorize this feature copy.
  const result = cp.spawnSync(process.execPath, [path.join(__dirname, 'main-demo.cjs'), 'backend', f.configPath, '--check-config'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invoke the launcher directly/);
});
