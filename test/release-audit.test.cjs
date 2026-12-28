'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('../scripts/audit-source.cjs');
const withCredentials = require('./fixtures/credential-url.cjs');
const inspectText = text => inspect('lib/sample.cjs', Buffer.from(text));

test('release history starts with the current version and dates each public entry', () => {
  const html = require('node:fs').readFileSync(require.resolve('../public/index.html'), 'utf8');
  const entries = [...html.matchAll(/<div class="release-heading"><h3>([^<]+)<\/h3>(.*?)<\/div>/g)];
  assert.equal(entries[0][1], require('../package.json').version);
  for (const [,version,date] of entries) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.match(date, /^<time datetime="(\d{4}-\d{2}-\d{2})">\1<\/time>$/);
  }
});

test('source review blocks unexpected paths, binary assets and opaque text', () => {
  for (const file of ['.env', 'private-publishing.md', 'public/payroll.csv', 'lib/backup.json', 'log/session.jsonl',
    'electron/vault.exe', 'public/assets/fonts/extra.woff2', 'electron/app.ico']) {
    assert.ok(inspect(file, Buffer.from('fixture')).length);
  }
  for (const bytes of [Buffer.from([0xff]), Buffer.from([0]), Buffer.alloc(1024 * 1024 + 1, 65)]) {
    assert.ok(inspect('lib/example.cjs', bytes).length);
  }
  assert.deepEqual(inspectText("const headers = {'x-csrftoken':this.platform.cookies.get('csrftoken')};"), []);
  assert.deepEqual(inspectText("git clone git" + "@github.com:owner/example.git"), []);
});

test('source review identifies credentials and personal data without copying them into messages', () => {
  const value = 'x'.repeat(28);
  for (const text of [
    'sk-' + value, 'github_pat_' + value, 'Bearer ' + value,
    '-----BEGIN ' + 'PRIVATE KEY-----', 'sessionid=' + value,
    JSON.stringify({ apiKey: value }), 'const password = "' + value + '"',
    'https://example.org/?access_token=' + value,
    withCredentials('https://example.org/'), 'sample' + '@' + 'service.org',
    '13' + '0'.repeat(9), ['C:', 'Users', 'fixture', 'secret'].join('\\'),
    'data:image/png;base64,' + 'a'.repeat(1100),
  ]) {
    const findings = inspectText('\n' + text);
    assert.ok(findings.length, 'a sensitive fixture was missed');
    for (const finding of findings) {
      assert.match(finding, /第 2 行/);
      assert(!finding.includes(text));
      assert(!finding.includes(value));
    }
  }
});
