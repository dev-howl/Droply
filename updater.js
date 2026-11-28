// GitHub feed is embedded by electron-builder; never ship a GitHub token to clients.
function createUpdater({ app, platform = process.platform, showDialog, getUpdater, isBusy,
  canInstall = async () => ({ ok: true }), openRelease = async () => {},
  prepareForInstall = () => {}, recoverInstall = async () => {},
  onStatus = () => {}, log = () => {} }) {
  let updater, running = false, ready = false, installing = false, version = '', installTimer;
  const message = (message, detail = '', buttons = ['OK']) => showDialog({ title: 'DROPLY updates', message, detail, buttons });
  const validVersion = v => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v);
  async function manualInstall(reason) {
    onStatus({ text: 'Automatic installation unavailable. Download the installer instead.' });
    const choice = await message('Install Droply manually', reason + (platform === 'darwin'
      ? ' Download the Universal DMG, quit Droply (including the menu bar icon), then replace Droply.app in Applications. Do not uninstall or clear its data.'
      : ' Download the Windows installer, quit Droply and run the installer over the existing installation. Do not uninstall or clear its data.'),
    ['Open release', 'Later']);
    if (choice.response === 0 && validVersion(version)) await openRelease(version);
  }
  async function installationFailed(error) {
    if (!installing) return;
    installing = false;
    clearTimeout(installTimer);
    log('update installation failed', error);
    onStatus({ text: 'Update installation did not complete. Try again or download the installer.' });
    try {
      await recoverInstall();
      await manualInstall('The installer did not complete successfully.');
    } catch (e) { log('update recovery failed', e); }
  }
  async function install() {
    if (await isBusy()) {
      await message('Finish your transfers first.', 'The update is ready. Use Check for updates when your transfers are finished.');
      return;
    }
    const result = await message('Update downloaded', 'Droply will close, replace the installed application and reopen automatically.', ['Restart and install', 'Later']);
    if (result.response !== 0) return;
    if (await isBusy()) return message('Finish your transfers first.');
    const eligibility = await canInstall();
    if (!eligibility.ok) return manualInstall(eligibility.reason);
    installing = true;
    onStatus({ text: 'Installing update and restarting Droply…', percent: 100 });
    try {
      // The updater closes windows before Electron's ordinary before-quit event.
      // Set the explicit installation flag before the updater tries to close them.
      prepareForInstall();
      installTimer = setTimeout(() => {
        // Do not force-kill the installer or report a successful update while still on the old build.
        void installationFailed(Error('The application has not restarted after 120 seconds'));
      }, 120000);
      installTimer.unref?.();
      if (platform === 'win32') updater.quitAndInstall(true, true);
      else updater.quitAndInstall();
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
    updater.on('download-progress', p => onStatus({ text: `Downloading update ... ${Math.round(p.percent)}%`, percent: p.percent }));
    updater.on('error', e => {
      log('updater error', e);
      if (installing) void installationFailed(e);
      else onStatus({ text: 'Update failed. Check your connection and try again.' });
    });
    updater.on('update-downloaded', () => { ready = true; onStatus({ text: 'Update ready to install.', percent: 100 }); });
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
      if (ready) return await install();
      const result = await updater.checkForUpdates();
      if (!result || !result.isUpdateAvailable) {
        if (manual) await message('DROPLY is up to date.', `Current version: ${app.getVersion()}`);
        return;
      }
      version = result.updateInfo.version;
      const eligibility = await canInstall();
      if (!eligibility.ok) return await manualInstall(eligibility.reason);
      const choice = await message(`DROPLY ${version} is available`, 'Download this update? You can keep using DROPLY while it downloads.', ['Download', 'Later']);
      if (choice.response !== 0) return;
      await updater.downloadUpdate();
      ready = true;
      await install();
    } catch (e) {
      log('update failed', e);
      onStatus({ text: 'Could not complete the update. Try again.' });
      if (manual) await message('Could not complete the update.', 'Check your connection and try again. If installation still fails, download the installer from the Droply website.');
    } finally { running = false; }
  }
  function start() {
    if (!app.isPackaged) return;
    const first = setTimeout(() => check(), 15000);
    const periodic = setInterval(() => check(), 4 * 60 * 60 * 1000);
    first.unref(); periodic.unref();
    app.once('before-quit', () => { clearTimeout(first); clearInterval(periodic); clearTimeout(installTimer); });
  }
  return { check, start };
}
module.exports = { createUpdater };
