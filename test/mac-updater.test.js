const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { releaseAsset, newer, allowedAssetUrl, downloadVerified, installedTarget, createMacUpdater } = require('../mac-updater');
const data = Buffer.from('test installer contents');
const sha = crypto.createHash('sha256').update(data).digest('hex');
const url = 'https://github.com/waterme1on7r-byte/Droply/releases/download/v2.8.27/Droply-2.8.27-universal.dmg';
function release() { return { tag_name: 'v2.8.27', draft: false, prerelease: false, assets: [{ name: 'Droply-2.8.27-universal.dmg', browser_download_url: url, digest: 'sha256:' + sha, size: data.length }] }; }
test('only newer stable official Universal assets with a published SHA-256 are selected', () => {
  assert.equal(newer('2.8.27', '2.8.26'), true);
  assert.equal(newer('2.8.9', '2.8.26'), false);
  assert.equal(releaseAsset(release(), '2.8.27'), null);
  assert.equal(releaseAsset({ ...release(), prerelease: true }, '2.8.26'), null);
  assert.deepEqual(releaseAsset(release(), '2.8.26'), { version: '2.8.27', url, size: data.length, digest: sha });
  const bad = release(); bad.assets[0].browser_download_url = 'https://example.com/update.dmg';
  assert.throws(() => releaseAsset(bad, '2.8.26'));
  const noDigest = release(); delete noDigest.assets[0].digest;
  assert.throws(() => releaseAsset(noDigest, '2.8.26'));
});
test('update cannot redirect to untrusted hosts or plaintext HTTP', () => {
  assert.equal(allowedAssetUrl(url), true);
  assert.equal(allowedAssetUrl('https://release-assets.githubusercontent.com/a?x=1'), true);
  assert.equal(allowedAssetUrl('http://github.com/a'), false);
  assert.equal(allowedAssetUrl('https://github.com.example.org/a'), false);
  assert.equal(allowedAssetUrl('https://evil@github.com/a'), false);
});
test('download accepts exactly the published bytes and rejects tampering', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droply-test-'));
  const file = path.join(dir, 'update.dmg');
  const asset = releaseAsset(release(), '2.8.26');
  try {
    await downloadVerified(asset, file, () => {}, async () => new Response(data));
    assert.deepEqual(await fs.readFile(file), data);
    await fs.rm(file);
    await assert.rejects(downloadVerified(asset, file, () => {}, async () => new Response(Buffer.alloc(data.length))), /SHA-256/);
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    await assert.rejects(downloadVerified(asset, file, () => {}, async () => new Response(null, { status: 302, headers: { location: 'https://evil.example/a' } })), /Unexpected update download host/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
test('custom updater discovers release without requiring native Electron signing', async () => {
  const events = [];
  const updater = createMacUpdater({ app: { getVersion: () => '2.8.26' }, fetcher: async () => new Response(JSON.stringify(release())) });
  updater.on('update-available', x => events.push(x.version));
  assert.deepEqual(await updater.checkForUpdates(), { isUpdateAvailable: true, updateInfo: { version: '2.8.27' } });
  assert.deepEqual(events, ['2.8.27']);
});
test('bundle replacement is restricted to the two Applications locations', { skip: process.platform === 'win32' }, () => {
  assert.equal(installedTarget('/Applications/Droply.app/Contents/MacOS/Droply'), '/Applications/Droply.app');
  assert.equal(installedTarget('/Users/test/Applications/Droply.app/Contents/MacOS/Droply', '/Users/test'), '/Users/test/Applications/Droply.app');
  assert.throws(() => installedTarget('/Volumes/Droply/Droply.app/Contents/MacOS/Droply'));
  assert.throws(() => installedTarget('/tmp/Droply.app/Contents/MacOS/Droply'));
});

test('startup receipt is written only for a valid update token and real app version', async () => {
  const { acknowledgeMacUpdate } = require('../mac-updater');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'droply-receipt-'));
  try {
    const app = { getPath: () => dir, getVersion: () => '2.8.27' };
    acknowledgeMacUpdate(app, ['--droply-update-token=../../evil']);
    assert.deepEqual(await fs.readdir(dir), []);
    const token = 'a'.repeat(32);
    acknowledgeMacUpdate(app, ['--droply-update-token=' + token]);
    assert.equal(await fs.readFile(path.join(dir, 'mac-update-health-' + token), 'utf8'), '2.8.27\n');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
