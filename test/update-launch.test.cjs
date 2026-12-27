'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {generateKeyPairSync} = require('node:crypto');
const {createUpdateStore} = require('../lib/update-store.cjs');
const {archive, bundle} = require('../scripts/build-update.cjs');
const {inspect} = require('../scripts/audit-source.cjs');

test('a signed application starts from ASAR in a separate Windows Electron process', {skip:process.platform !== 'win32'}, async t => {
  const tmp = fs.realpathSync(os.tmpdir());
  const profile = fs.mkdtempSync(path.join(tmp, 'app-first-run-'));
  t.after(() => {
    if (path.dirname(fs.realpathSync(profile)) === tmp && path.basename(profile).startsWith('app-first-run-')) {
      fs.rmSync(profile, {recursive:true, force:true, maxRetries:5, retryDelay:150});
    }
  });
  const root = path.resolve(__dirname, '..');
  const contents = new Map();
  function include(name) {
    const data = fs.readFileSync(path.join(root, name));
    if (!inspect(name, data).length) contents.set(name, data);
  }
  for (const name of ['package.json','server.cjs','electron/app.ico']) include(name);
  for (const folder of ['lib','electron','public','public/assets/fonts']) {
    const files = fs.readdirSync(path.join(root, folder), {withFileTypes:true});
    for (const file of files) {
      if (file.isFile() && /\.(?:cjs|css|js|html|woff2|txt|md)$/.test(file.name)) include(folder + '/' + file.name);
    }
  }
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  const options = {root:path.join(profile, 'updates'), baseVersion:'0.0.0',
    runtime:'a'.repeat(64), publicKey:publicKey.export({type:'spki',format:'der'}).toString('base64')};
  const version = require('../package.json').version;
  const store = createUpdateStore(options);
  store.start();
  store.install(version, bundle(await archive(contents), {...options, key:privateKey, version}));
  const env = {...process.env, PROJECT_UPDATE_OPTIONS:JSON.stringify(options)};
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawnSync(require('electron'), [
    path.join(__dirname,'fixtures','check-update.cjs'), '--user-data-dir=' + profile,
  ], {env, timeout:30000, windowsHide:true, encoding:'utf8'});
  if (child.error) throw child.error;
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const boot = createUpdateStore(options).start();
  assert.equal(boot.version, version);
  assert.equal(boot.trial, false);
  assert(boot.archive.endsWith('.asar'));
});
