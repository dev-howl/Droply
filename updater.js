// GitHub feed is embedded by electron-builder; never ship a GitHub token to clients.
function createUpdater({ app, platform = process.platform, showDialog, getUpdater, isBusy,
  canInstall = async () => ({ ok: true }),
  prepareForInstall = () => {}, recoverInstall = async () => {},
  onStatus = () => {}, onAvailable = () => {}, log = () => {}, retryDelayMs = 1500,
  now = Date.now, pollMs = 5 * 60 * 1000, remindMs = 4 * 60 * 60 * 1000 }) {
  let updater, running = false, ready = false, approved = false, installing = false, version = '', installTimer, retryTimer;
  let lastCheck = -Infinity, announcedVersion = '', deferredVersion = '', deferredUntil = 0, started = false;
  const message = (message, detail = '', buttons = ['OK']) => showDialog({ title: 'DROPLY updates', message, detail, buttons });
  function snooze() { deferredVersion = version; deferredUntil = now() + remindMs; }
  function announce(next, eligible) {
    if (announcedVersion === next) return;
    announcedVersion = next;
    onAvailable({ version: next, eligible: !!eligible.ok, reason: eligible.reason || '' });
  }
  async function unavailable(reason, manual = true) {
    onStatus({ text: 'Automatic update unavailable. ' + reason });
    // Never send users to a website or instruct them to move application files.
    // A blocked update stays visible in Settings; the current app is untouched.
    if (manual) await message('Automatic update unavailable', reason + ' Your current version and data are unchanged.');
  }
  async function installationFailed(error) {
    if (!installing) return;
    installing = false;
    approved = false;
    clearTimeout(installTimer);
    clearTimeout(retryTimer);
    log('update installation failed', error);
    onStatus({ text: 'Update installation did not complete. Try again in Droply.' });
    try {
      await recoverInstall();
      await message('Could not install the update', 'Droply could not complete the installation. Try Check for updates again. Your current version and data are unchanged.');
    } catch (e) { log('update recovery failed', e); }
  }
  function deferUntilIdle() {
    onStatus({ text: 'Update downloaded. Installing automatically after your transfers finish.', percent: 100, phase: 'waiting' });
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!approved || installing) return;
      if (running) return deferUntilIdle();
      void check();
    }, retryDelayMs);
    retryTimer.unref?.();
  }
  async function install() {
    if (!ready || !approved || installing) return;
    if (await isBusy()) return deferUntilIdle();
    const eligibility = await canInstall();
    if (!eligibility.ok) {
      approved = false;
      return unavailable(eligibility.reason);
    }
    // Eligibility checks can take time. Never close during a newly started transfer.
    if (await isBusy()) return deferUntilIdle();
    clearTimeout(retryTimer);
    retryTimer = undefined;
    installing = true;
    onStatus({ text: 'Installing update and restarting Droply…', percent: 100, phase: 'installing' });
    try {
      // The updater closes windows before Electron's ordinary before-quit event.
      // Set the explicit installation flag before the updater tries to close them.
      prepareForInstall();
      installTimer = setTimeout(() => {
        // Do not force-kill the installer or report a successful update while still on the old build.
        void installationFailed(Error('The application has not restarted after 120 seconds'));
      }, 120000);
      installTimer.unref?.();
      if (platform === 'win32') await updater.quitAndInstall(true, true);
      else await updater.quitAndInstall();
    } catch (e) { await installationFailed(e); }
  }
  function init() {
    if (updater) return updater;
    updater = getUpdater();
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.logger = { info: (...a) => log('updater', ...a), warn: (...a) => log('updater', ...a), error: (...a) => log('updater', ...a), debug: () => {} };
    updater.on('checking-for-update', () => onStatus({ text: 'Checking for updates...' }));
    updater.on('update-not-available', () => onStatus({ text: 'You are up to date.' }));
    updater.on('update-available', i => onStatus({ text: `Version ${i.version} is available.` }));
    updater.on('download-progress', p => onStatus({ text: `Downloading update ... ${Math.round(p.percent)}%`, percent: p.percent, phase: 'downloading' }));
    updater.on('error', e => {
      log('updater error', e);
      if (installing) void installationFailed(e);
      else onStatus({ text: 'Update failed. Check your connection and try again.' });
    });
    updater.on('update-downloaded', () => { ready = true; });
    return updater;
  }
  async function check(manual = false) {
    if (!app.isPackaged) {
      if (manual) await message('Updates are available in installed builds.', 'Development copies do not install updates.');
      return;
    }
    if (running || installing) {
      if (manual) await message('An update check, download or installation is already in progress.');
      return;
    }
    running = true;
    try {
      init();
      lastCheck = now();
      if (ready && approved) return await install();
      if (ready && !approved) {
        if (!manual && deferredVersion === version && now() < deferredUntil) return;
        const eligibility = await canInstall();
        if (!eligibility.ok) return await unavailable(eligibility.reason, manual);
        const choice = await message(`DROPLY ${version} is ready`, 'Update now? Droply will install and reopen automatically after any active transfers finish.', ['Update', 'Later']);
        if (choice.response !== 0) { snooze(); return; }
        approved = true;
        return await install();
      }
      const result = await updater.checkForUpdates();
      if (!result || !result.isUpdateAvailable) {
        if (announcedVersion) { announcedVersion = ''; onAvailable(null); }
        if (manual) await message('DROPLY is up to date.', `Current version: ${app.getVersion()}`);
        return;
      }
      version = result.updateInfo.version;
      const eligibility = await canInstall();
      announce(version, eligibility);
      log('update available', version, eligibility.ok ? 'eligible' : 'blocked');
      if (!eligibility.ok) return await unavailable(eligibility.reason, manual);
      if (!manual && deferredVersion === version && now() < deferredUntil) return;
      const choice = await message(`DROPLY ${version} is available`, 'Droply will download and install the update, then reopen automatically. Any active transfers will finish first.', ['Update', 'Later']);
      if (choice.response !== 0) { snooze(); return; }
      approved = true;
      onStatus({ text: 'Downloading update…', percent: 0, phase: 'downloading' });
      await updater.downloadUpdate();
      ready = true;
      await install();
    } catch (e) {
      log('update failed', e);
      const wasApproved = approved;
      approved = false;
      clearTimeout(retryTimer); retryTimer = undefined;
      onStatus({ text: 'Could not complete the update. Try again.' });
      if (manual || wasApproved) await message('Could not complete the update.', 'Check your connection and try Check for updates again in Droply.');
    } finally { running = false; }
  }
  function start() {
    if (!app.isPackaged || started) return;
    started = true;
    const first = setTimeout(() => check(), 3000);
    const periodic = setInterval(() => check(), pollMs);
    first.unref(); periodic.unref();
    app.once('before-quit', () => { clearTimeout(first); clearInterval(periodic); clearTimeout(installTimer); clearTimeout(retryTimer); });
  }
  function checkOnActivity() {
    if (started && !running && !installing && now() - lastCheck >= 60000) return check();
  }
  return { check, start, checkOnActivity };
}
module.exports = { createUpdater };
