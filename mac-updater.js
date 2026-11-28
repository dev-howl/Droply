// Dedicated, non-privileged macOS updater. Uses the official GitHub release API
// and its SHA-256 asset digest; never disables Gatekeeper or changes quarantine.
const { EventEmitter } = require('node:events');
const fs = require('node:fs'), fsp = fs.promises, path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const exec = promisify(execFile);
const releaseRoot = 'https://github.com/waterme1on7r-byte/Droply/releases/download/';
const apiUrl = 'https://api.github.com/repos/waterme1on7r-byte/Droply/releases/latest';
const maxSize = 1024 * 1024 * 1024;
const versionParts = v => typeof v === 'string' && /^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(v) ? v.split('.').map(Number) : null;
function newer(a, b) {
  const aa = versionParts(a), bb = versionParts(b);
  if (!aa || !bb) return false;
  for (let i = 0; i < 3; i++) if (aa[i] !== bb[i]) return aa[i] > bb[i];
  return false;
}
function releaseAsset(release, current) {
  if (!release || release.draft || release.prerelease || typeof release.tag_name !== 'string' || !release.tag_name.startsWith('v')) return null;
  const version = release.tag_name.slice(1);
  if (!newer(version, current)) return null;
  const name = 'Droply-' + version + '-universal.dmg';
  const url = releaseRoot + release.tag_name + '/' + name;
  const asset = Array.isArray(release.assets) && release.assets.find(a => a?.name === name && a.browser_download_url === url);
  if (!asset || !/^sha256:[0-9a-f]{64}$/i.test(asset.digest || '') || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > maxSize)
    throw Error('Published Universal update is missing a valid SHA-256 digest or size.');
  return { version, url, size: asset.size, digest: asset.digest.slice(7).toLowerCase() };
}
function allowedAssetUrl(url) {
  const u = new URL(url);
  return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
    ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com'].includes(u.hostname);
}
async function assetResponse(url, fetcher, signal) {
  for (let i = 0; i < 6; i++) {
    if (!allowedAssetUrl(url)) throw Error('Unexpected update download host.');
    const response = await fetcher(url, { redirect: 'manual', signal });
    if ([301,302,303,307,308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw Error('Missing update redirect.');
      url = new URL(location, url).href;
      continue;
    }
    if (!response.ok || !response.body) throw Error('Update download failed: HTTP ' + response.status);
    return response;
  }
  throw Error('Too many update download redirects.');
}
async function downloadVerified(asset, file, onProgress = () => {}, fetcher = fetch) {
  const signal = AbortSignal.timeout(15 * 60 * 1000);
  const response = await assetResponse(asset.url, fetcher, signal);
  const hash = crypto.createHash('sha256');
  let received = 0;
  const verify = new Transform({ transform(chunk, _enc, cb) {
    received += chunk.length;
    if (received > asset.size) return cb(Error('Update exceeds the published size.'));
    hash.update(chunk);
    onProgress({ percent: Math.min(100, received / asset.size * 100) });
    cb(null, chunk);
  } });
  try {
    await pipeline(Readable.fromWeb(response.body), verify, fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal });
    if (received !== asset.size || hash.digest('hex') !== asset.digest) throw Error('Update SHA-256 verification failed.');
  } catch (e) { await fsp.rm(file, { force: true }).catch(() => {}); throw e; }
}
function installedTarget(exe, home = os.homedir()) {
  const bundle = path.resolve(exe, '../../..');
  if (exe !== path.join(bundle, 'Contents', 'MacOS', 'Droply') ||
      ![ '/Applications/Droply.app', path.join(home, 'Applications', 'Droply.app') ].includes(bundle))
    throw Error('Automatic updates require an installed Droply copy in Applications.');
  return bundle;
}
async function checkTarget(app) {
  const target = installedTarget(app.getPath('exe'));
  const parent = path.dirname(target);
  if ((await fsp.realpath(target)) !== target || !(await fsp.lstat(target)).isDirectory())
    throw Error('The installed Droply path is not a regular application bundle.');
  await fsp.access(parent, fs.constants.W_OK | fs.constants.X_OK);
  return target;
}
async function plistValue(bundle, key) {
  const { stdout } = await exec('/usr/libexec/PlistBuddy', ['-c', 'Print :' + key, path.join(bundle, 'Contents', 'Info.plist')], { timeout: 10000 });
  return stdout.trim();
}
async function developerTeam(bundle) {
  try {
    const { stderr } = await exec('/usr/bin/codesign', ['-dv', '--verbose=4', bundle], { timeout: 15000 });
    if (!/^Authority=Developer ID Application:/m.test(stderr)) return null;
    return /^TeamIdentifier=([A-Z0-9]+)$/m.exec(stderr)?.[1] || null;
  } catch (_) { return null; }
}
async function verifyBundle(bundle, target, version) {
  if (!(await fsp.lstat(bundle)).isDirectory() || await fsp.realpath(bundle) !== bundle) throw Error('Invalid update bundle.');
  if (await plistValue(bundle, 'CFBundleIdentifier') !== 'com.droply.app' ||
      await plistValue(bundle, 'CFBundleShortVersionString') !== version ||
      await plistValue(bundle, 'CFBundleExecutable') !== 'Droply') throw Error('Unexpected update identity or version.');
  const executable = path.join(bundle, 'Contents', 'MacOS', 'Droply');
  await fsp.access(executable, fs.constants.X_OK);
  const { stdout } = await exec('/usr/bin/lipo', ['-archs', executable], { timeout: 15000 });
  const arches = stdout.trim().split(/\s+/);
  if (!arches.includes('arm64') || !arches.includes('x86_64')) throw Error('Update is not a Universal Mac application.');
  // Never replace a Developer ID signed install with an unsigned/different-team build.
  const oldTeam = await developerTeam(target), newTeam = await developerTeam(bundle);
  if (oldTeam && oldTeam !== newTeam) throw Error('Update signing identity does not match the installed app.');
  if (newTeam) await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { timeout: 120000 });
}
function acknowledgeMacUpdate(app, argv = process.argv) {
  const token = argv.find(a => /^--droply-update-token=[a-f0-9]{32}$/.test(a))?.split('=')[1];
  if (!token) return;
  const file = path.join(app.getPath('userData'), 'mac-update-health-' + token);
  try { fs.writeFileSync(file, app.getVersion() + '\n', { flag: 'wx', mode: 0o600 }); } catch (_) {}
}
function createMacUpdater({ app, fetcher = fetch, log = () => {} }) {
  const updater = new EventEmitter();
  let selected, stage, target;
  updater.canInstall = async () => {
    try { await checkTarget(app); return { ok: true }; }
    catch (e) { return { ok: false, reason: 'Droply needs permission to replace its installed application. ' + e.message }; }
  };
  updater.checkForUpdates = async () => {
    updater.emit('checking-for-update');
    const response = await fetcher(apiUrl, { headers: { Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw Error('Update check failed: HTTP ' + response.status);
    selected = releaseAsset(await response.json(), app.getVersion());
    if (!selected) { updater.emit('update-not-available'); return { isUpdateAvailable: false }; }
    const updateInfo = { version: selected.version };
    updater.emit('update-available', updateInfo);
    return { isUpdateAvailable: true, updateInfo };
  };
  updater.downloadUpdate = async () => {
    if (!selected) throw Error('No verified release selected.');
    target = await checkTarget(app);
    if (stage) await fsp.rm(stage, { recursive: true, force: true });
    stage = await fsp.mkdtemp(path.join(path.dirname(target), '.droply-update-'));
    await fsp.chmod(stage, 0o700);
    const dmg = path.join(stage, 'update.dmg'), mount = path.join(stage, 'mount'), candidate = path.join(stage, 'Droply.app');
    let mounted = false;
    try {
      await downloadVerified(selected, dmg, p => updater.emit('download-progress', p), fetcher);
      await fsp.mkdir(mount);
      await exec('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg], { timeout: 120000 });
      mounted = true;
      await exec('/usr/bin/ditto', [path.join(mount, 'Droply.app'), candidate], { timeout: 180000 });
      await exec('/usr/bin/hdiutil', ['detach', mount], { timeout: 60000 });
      mounted = false;
      await verifyBundle(candidate, target, selected.version);
      await fsp.rm(dmg);
      await fsp.rmdir(mount);
      await fsp.writeFile(path.join(stage, 'install.sh'), await fsp.readFile(path.join(__dirname, 'mac-update-helper.sh')), { flag: 'wx', mode: 0o700 });
      await fsp.chmod(path.join(stage, 'install.sh'), 0o700);
      updater.emit('update-downloaded', { version: selected.version });
    } catch (e) {
      if (mounted) {
        try { await exec('/usr/bin/hdiutil', ['detach', mount], { timeout: 60000 }); mounted = false; }
        catch (detachError) { log('Could not detach update disk image', detachError.message); }
      }
      if (!mounted) await fsp.rm(stage, { recursive: true, force: true }).catch(() => {});
      stage = undefined;
      throw e;
    }
  };
  updater.quitAndInstall = async () => {
    if (!stage || !selected || target !== await checkTarget(app)) throw Error('No staged update or installed location changed.');
    // The private staging directory has already been verified during download.
    // Avoid a lengthy second verification after the transfer-idle check.
    const token = crypto.randomBytes(16).toString('hex');
    const data = app.getPath('userData');
    const logfile = path.join(data, 'mac-update.log');
    const fd = fs.openSync(logfile, 'a', 0o600);
    try {
      const child = spawn('/bin/bash', [path.join(stage, 'install.sh'), String(process.pid), target, stage, data, token, selected.version],
        { detached: true, stdio: ['ignore', fd, fd] });
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.unref();
    } finally { fs.closeSync(fd); }
    app.quit();
  };
  return updater;
}
module.exports = { createMacUpdater, acknowledgeMacUpdate, releaseAsset, newer, installedTarget, allowedAssetUrl, downloadVerified };
