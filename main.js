const { app, BrowserWindow, ipcMain, Notification, shell, session, dialog, clipboard, Tray, Menu, nativeImage, safeStorage, powerMonitor } = require('electron');
const path = require('path'), fs = require('fs'), crypto = require('crypto');
// Droply transfers data only. Prevent Chromium from opening a real microphone
// even if its internal WebRTC/audio service initializes an input stream.
if (process.platform === 'darwin') app.commandLine.appendSwitch('disable-audio-input');
const startupDiagnostics = process.argv.includes('--diagnose-startup');
function startupTrace(...values) {
  if (!startupDiagnostics) return;
  const line = `${new Date().toISOString()} ${values.map(x => x && x.stack || String(x)).join(' ')}\n`;
  try {
    const file = path.join(require('os').homedir(), 'Library', 'Logs', 'Droply-startup.log');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line);
  } catch {}
  console.error('[Droply startup]', ...values);
}
startupTrace('main module entered', `pid=${process.pid}`, `platform=${process.platform}`, `arch=${process.arch}`);

// Second instance: quit right away and don't run any of the setup below
const gotLock = app.requestSingleInstanceLock();
startupTrace('single-instance lock', gotLock);
if (!gotLock) app.quit();

// Diagnostics: errors go to <userData>/droply.log (Windows: %APPDATA%\Droply\droply.log)
function log(...a) {
  const file = path.join(app.getPath('userData'), 'droply.log');
  try {
    const line = `${new Date().toISOString()} ${a.map(x => x && x.stack || String(x)).join(' ').slice(0, 16000)}\n`;
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size + Buffer.byteLength(line) > 1024 * 1024) {
      const previous = file + '.1';
      try { fs.unlinkSync(previous); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      try { fs.renameSync(file, previous); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    fs.appendFileSync(file, line);
  } catch {}
}
process.on('unhandledRejection', e => { startupTrace('unhandled rejection', e); log('unhandledRejection', e); });
process.on('uncaughtException', e => { startupTrace('uncaught exception', e); log('uncaughtException', e); try { dialog.showErrorBox('Droply error', String(e && e.stack || e)); } catch {} });
process.on('exit', code => startupTrace('process exit', code));

// Windows: tie the taskbar button/pins to this app (must match build.appId in package.json)
if (process.platform === 'win32') app.setAppUserModelId('com.droply.app');

// Window/taskbar icon: from resources when packaged, from build/ during development
const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
const iconPath = () => app.isPackaged ? path.join(process.resourcesPath, iconFile) : path.join(__dirname, 'build', iconFile);

let desktop, tray, quitting = false, installingUpdate = false, activeTransferCount = 0;
const isMac = process.platform === 'darwin';
const macSounds = isMac ? require('./mac-sounds').createMacSounds({
  log,
  player: app.isPackaged ? path.join(process.resourcesPath, 'droply-system-sound') : path.join(__dirname, 'build', 'droply-system-sound'),
  resources: app.isPackaged ? process.resourcesPath : path.join(__dirname, 'build', 'mac-notification-sounds')
}) : null;
const keepInMenuBar = () => isMac || desktop.settings.tray;
let win, profile = { id: crypto.randomUUID(), name: '', avatar: '' };
async function showMainWindow() {
  if (!win || win.isDestroyed()) return;
  try {
    if (process.platform === 'darwin' && app.dock && !app.dock.isVisible()) await app.dock.show();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.setSkipTaskbar(false);
    if (process.platform === 'darwin') app.show();
    win.focus(); win.webContents.focus();
  } catch (e) { log('Could not restore main window', e); }
}
const pf = () => path.join(app.getPath('userData'), 'profile.json');
// Atomic write (temp file + rename) so a crash mid-write can't corrupt the profile / lose the identity
function saveProfile() {
  try { const f = pf(), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(profile)); fs.renameSync(tmp, f); }
  catch (err) { console.error('Could not save profile:', err); }
}
const avatarPattern = /^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;
const okAvatar = a => a === '' || (typeof a === 'string' && a.length < 60000 && avatarPattern.test(a));
const okStoredAvatar = a => a === '' || (typeof a === 'string' && a.length < 300000 && avatarPattern.test(a));

// ---- Friends: stored per installation in <userData>/friends.json (deleted with the app data on uninstall) ----
const ff = () => path.join(app.getPath('userData'), 'friends.json');
const CODE_RE = /^DRP-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;
const okId = x => typeof x === 'string' && x.length > 0 && x.length <= 64;
const okFriendAv = a => okAvatar(a) && a.length < 60000;
const nm = x => Array.from(String(x || '').trim()).slice(0, 40).join('');
const cap = (a, n) => (Array.isArray(a) ? a : []).slice(0, n);
function cleanPerson(x) {
  if (!x || typeof x !== 'object' || !okId(x.id) || !CODE_RE.test(x.code)) return null;
  return { id: x.id, code: x.code, name: nm(x.name) || 'Friend', av: okFriendAv(x.av) ? x.av : '' };
}
function cleanSocial(x) {
  x = x && typeof x === 'object' ? x : {};
  const uniq = (list, key) => { const seen = new Set(); return list.filter(i => i && !seen.has(i[key]) && seen.add(i[key])); };
  return {
    friends: uniq(cap(x.friends, 200).map(cleanPerson), 'id'),
    inc: uniq(cap(x.inc, 50).map(cleanPerson), 'id'),
    out: uniq(cap(x.out, 100).filter(o => o && CODE_RE.test(o.code)).map(o => ({ code: o.code })), 'code'),
    gone: [...new Set(cap(x.gone, 200).filter(okId))]
  };
}
let social = cleanSocial();
function saveSocial() {
  try { const f = ff(), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(social)); fs.renameSync(tmp, f); }
  catch (err) { console.error('Could not save friends:', err); }
}

const MAX_OPEN = 8;
const open = new Map();        // tid -> { ws, dest, fd }  (files currently being received)
const MAX_CHUNK_BYTES = 256 * 1024, MAX_PENDING_PER_TRANSFER = 64 * 1024 * 1024, MAX_PENDING_TOTAL = 512 * 1024 * 1024;
let pendingSaveBytes = 0;
const pendingByTransfer = new Map();
const savedPaths = new Set();  // files we saved ourselves (the only ones "show in folder" may reveal)

// Only accept IPC coming from our own window
const fromUI = e => !!win && !win.isDestroyed() && e.sender === win.webContents;
const toUI = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
const pendingDialogs = new Map(); let dialogId = 0;
function showAppDialog(options = {}) {
  const id = ++dialogId;
  return new Promise(resolve => {
    const buttons = Array.isArray(options.buttons) && options.buttons.length ? options.buttons.slice(0, 4) : ['OK'];
    pendingDialogs.set(id, { resolve, count: buttons.length });
    toUI('app-dialog', { id, title: options.title || 'Droply', message: options.message || '', detail: options.detail || '', buttons });
  });
}
ipcMain.handle('dialog-response', (e, id, response) => {
  if (!fromUI(e) || !Number.isSafeInteger(id) || !pendingDialogs.has(id)) return false;
  const pending = pendingDialogs.get(id); pendingDialogs.delete(id);
  const choice = Number.isInteger(response) && response >= 0 && response < pending.count ? response : 0;
  pending.resolve({ response: choice });
  return true;
});

// The file name comes from the other person: never trust it as a path
function safeName(name) {
  let n = path.basename(String(name || '')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim();
  if (!n || /^\.+$/.test(n)) n = 'file';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(n)) n = '_' + n; // reserved names on Windows
  if (n.length > 200) { const ext = path.extname(n).slice(0, 20); n = n.slice(0, 200 - ext.length) + ext; }
  return n;
}
// Show actionable Windows save failures without exposing private paths to peers.
function describeSaveError(error) {
  const code = error?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return 'Download folder not found. Choose a valid folder in Settings.';
  if (code === 'EACCES' || code === 'EPERM') return 'Cannot write to the download folder. Check folder permissions or choose another folder in Settings.';
  if (code === 'ENAMETOOLONG' || code === 'EINVAL') return 'Windows rejected the filename or destination path. Try a shorter download folder path.';
  if (code === 'ENOSPC') return 'Disk is full';
  return "Couldn't save the incoming file. Check the download folder and available space.";
}
// Create the file exclusively ('wx') so two transfers can never grab the same name (no check-then-write race)
function createUnique(dir, name) {
  const ext = path.extname(name), base = path.basename(name, ext);
  for (let n = 0; n < 1000; n++) {
    const p = path.join(dir, n ? `${base} (${n})${ext}` : name);
    try { return { fd: fs.openSync(p, 'wx'), p }; }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  throw new Error('No free file name');
}
// Stop writing and delete the partial file (after the descriptor is closed, which Windows requires)
function removeFile(o) {
  const rm = () => fs.unlink(o.dest, () => {});
  if (o.ws.closed) rm(); else { o.ws.once('close', rm); o.ws.destroy(); }
}

ipcMain.handle('get-profile', e => fromUI(e) ? profile : null);
ipcMain.handle('save-profile', (e, p) => {
  if (!fromUI(e) || !p || typeof p !== 'object') return profile;
  const name = Array.from(String(p.name || '').trim()).slice(0, 24).join('');
  if (name) profile.name = name;
  if (p.avatar !== undefined && okAvatar(p.avatar)) profile.avatar = p.avatar;
  saveProfile(); return profile;
});

ipcMain.handle('get-friends', e => fromUI(e) ? social : null);
ipcMain.handle('save-friends', (e, x) => { if (fromUI(e)) { social = cleanSocial(x); saveSocial(); } return social; });
// Clipboard: only device codes can be copied (the page itself has no clipboard permission)
ipcMain.on('notify', (e, kind, body) => {
  const categories = { friend: 'friendNotifications', accepted: 'friendNotifications', incoming: 'incomingNotifications', completed: 'completedNotifications' };
  if (!fromUI(e) || typeof kind !== 'string' || !Object.hasOwn(categories, kind) || typeof body !== 'string' || !desktop.settings[categories[kind]]) return;
  if (isMac && desktop.settings.sounds) void macSounds.play(kind);
  if (Notification.isSupported()) {
    const titles = { friend: 'Friend request', accepted: 'Friend request accepted', incoming: 'File transfer request', completed: 'File transfer finished' };
    const notice = new Notification({ title: isMac ? titles[kind] : 'DROPLY', body: body.slice(0, 240), silent: true });
    if (isMac) notice.on('click', showMainWindow);
    notice.show();
  }
});
// Preview is independent of Notification Center permission.
let lastSoundPreview = 0;
ipcMain.handle('test-notification-sound', async e => {
  if (!fromUI(e) || !isMac) return { ok: false, reason: 'Sound preview unavailable' };
  if (Date.now() - lastSoundPreview < 1000) return { ok: false, reason: 'Please try again shortly.' };
  lastSoundPreview = Date.now();
  return macSounds.play('completed');
});
ipcMain.on('copy', (e, text) => { if (fromUI(e) && typeof text === 'string' && CODE_RE.test(text)) clipboard.writeText(text); });
ipcMain.handle('copy-image', (e, dataUrl) => {
  if (!fromUI(e) || typeof dataUrl !== 'string' || dataUrl.length > 1_500_000 ||
      !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)) return false;
  const png = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (png.length < 64 || png.length > 1_000_000 || !png.subarray(0, 8).equals(signature)) return false;
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (width < 100 || width > 2048 || height < 100 || height > 2048) return false;
  const image = nativeImage.createFromBuffer(png);
  if (image.isEmpty()) return false;
  clipboard.writeImage(image);
  return true;
});

ipcMain.on('save-open', (e, tid, name, size) => {
  if (!fromUI(e) || typeof tid !== 'string') return;
  if (open.has(tid)) {
    const prev = open.get(tid); open.delete(tid); removeFile(prev);
    return toUI('save-error', { tid, message: 'Unexpected file sequence' });
  }
  if (open.size >= MAX_OPEN) return toUI('save-error', { tid, message: 'Too many files open at once' });
  let made;
  try { const target = desktop.target(tid, name, size); made = createUnique(target.dir, target.name); }
  catch (err) {
    log('Incoming transfer destination rejected', err.code || 'unknown');
    return toUI('save-error', { tid, message: describeSaveError(err) });
  }
  const ws = fs.createWriteStream(made.p, { fd: made.fd });
  const o = { ws, dest: made.p, fd: made.fd, size, received: 0 };
  // Without this handler a disk-full / permission error would crash the whole app
  ws.on('error', err => {
    console.error('Write failed:', err);
    if (open.get(tid) === o) open.delete(tid);
    removeFile(o);
    toUI('save-error', { tid, message: describeSaveError(err) });
  });
  open.set(tid, o);
});
ipcMain.on('save-chunk', (e, tid, u8) => {
  if (!fromUI(e)) return;
  const o = open.get(tid); if (!o || !u8) return;
  if (!(ArrayBuffer.isView(u8) && u8.BYTES_PER_ELEMENT === 1) && !(u8 instanceof ArrayBuffer)) {
    open.delete(tid); removeFile(o); return toUI('save-error', { tid, message: 'Invalid file data' });
  }
  // Wrap the received bytes instead of copying them a second time.
  const buf = ArrayBuffer.isView(u8) ? Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength) : Buffer.from(u8);
  const transferPending = pendingByTransfer.get(tid) || 0;
  if (!buf.length || buf.length > MAX_CHUNK_BYTES || buf.length > o.size - o.received
      || pendingSaveBytes + buf.length > MAX_PENDING_TOTAL
      || transferPending + buf.length > MAX_PENDING_PER_TRANSFER) {
    open.delete(tid); o.failed = true; removeFile(o); return toUI('save-error', { tid, message: 'Transfer exceeded its safe receive limits' });
  }
  o.received += buf.length;
  pendingSaveBytes += buf.length; pendingByTransfer.set(tid, transferPending + buf.length);
  // Tell the renderer once the bytes are really written: it relays this to the sender as flow control
  o.ws.write(buf, err => {
    pendingSaveBytes = Math.max(0, pendingSaveBytes - buf.length);
    const left = Math.max(0, (pendingByTransfer.get(tid) || 0) - buf.length);
    if (left) pendingByTransfer.set(tid, left); else pendingByTransfer.delete(tid);
    if (!err && !o.failed) toUI('save-wrote', { tid, n: buf.length });
  });
});
ipcMain.on('save-close', (e, tid) => {
  if (!fromUI(e)) return;
  const o = open.get(tid); if (!o) return;
  if (o.received !== o.size) {
    open.delete(tid); o.failed = true; removeFile(o);
    return toUI('save-error', { tid, message: 'Received file did not match its approved size' });
  }
  open.delete(tid);
  o.ws.once('finish', () => {
    savedPaths.add(o.dest);
    const info = { tid, name: path.basename(o.dest), path: o.dest };
    desktop.record({ name: info.name, path: info.path, direction: 'in', state: 'done' });
    toUI('saved', info);

  });
  o.ws.end();
});
// Transfer cancelled / failed: drop the half-written file
ipcMain.on('save-abort', (e, tid) => {
  if (!fromUI(e)) return;
  const o = open.get(tid); if (!o) return; open.delete(tid); o.failed = true; removeFile(o);
});
// Free space in Downloads (null = unknown), so a transfer that can't fit is refused up front
ipcMain.handle('free-space', async (e, tid) => {
  if (!fromUI(e)) return null;
  try { const st = await fs.promises.statfs(desktop.directory(tid)); return st.bavail * st.bsize; } catch { return null; }
});
ipcMain.on('show-file', (e, p) => { if (fromUI(e) && savedPaths.has(p)) shell.showItemInFolder(p); });

function start() {
  startupTrace('start() entered');
  log('startup: app ready', JSON.stringify({ version: app.getVersion?.() || 'unknown', platform: process.platform, arch: process.arch, packaged: app.isPackaged }));
  desktop = require('./desktop').createDesktop({ app, ipcMain, dialog, shell, clipboard, fromUI, toUI, window: () => win, safeName, log });
  startupTrace('desktop services initialized');
  log('startup: desktop services ready');
  // Eski 'Yolla' sürümünden profili taşı
  try {
    const prev = path.join(app.getPath('appData'), 'Yolla', 'profile.json');
    if (!fs.existsSync(pf()) && fs.existsSync(prev)) fs.copyFileSync(prev, pf());
  } catch {}
  try {
    const p = JSON.parse(fs.readFileSync(pf(), 'utf8'));
    if (p && typeof p === 'object') {
      if (typeof p.id === 'string' && p.id) profile.id = p.id;
      if (typeof p.name === 'string') profile.name = p.name.slice(0, 24);
      if (okStoredAvatar(p.avatar)) profile.avatar = p.avatar;
    }
  } catch (err) {
    // Unreadable profile: keep a copy instead of silently overwriting it with a new identity
    if (err.code !== 'ENOENT') { try { fs.copyFileSync(pf(), pf() + '.corrupt'); } catch {} }
  }
  saveProfile();
  try { social = cleanSocial(JSON.parse(fs.readFileSync(ff(), 'utf8'))); }
  catch (err) { if (err.code !== 'ENOENT') { try { fs.copyFileSync(ff(), ff() + '.corrupt'); } catch {} } }

  // The app only needs notifications; refuse every other permission request
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'notifications'));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => perm === 'notifications');

  win = new BrowserWindow({
    width: 780, height: 740, minWidth: 640, minHeight: 560, backgroundColor: '#0f1b2e', show: false, titleBarStyle: 'hidden',
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 13 } } : process.platform === 'win32' ? { frame: false, thickFrame: true } : { titleBarOverlay: { color: '#0e1523', symbolColor: '#9aa7bd', height: 40 } }),
    autoHideMenuBar: true, title: 'Droply', icon: iconPath(),
    // Friend invitations must be processed even if Droply is hidden in the tray.
    // Electron otherwise throttles background renderer execution.
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false }
  });
  startupTrace('main window created');
  log('startup: main window created');
  ipcMain.handle('get-window-chrome', e => fromUI(e) ? { platform: process.platform, custom: process.platform === 'win32', rightControls: process.platform !== 'darwin', maximized: win.isMaximized() } : null);
  ipcMain.handle('window-control', (e, action) => {
    if (!fromUI(e) || !['minimize', 'toggle-maximize', 'close'].includes(action)) return false;
    if (action === 'minimize') win.minimize();
    else if (action === 'toggle-maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
    else win.close();
    return true;
  });
  win.on('maximize', () => toUI('window-state', { maximized: true }));
  win.on('unmaximize', () => toUI('window-state', { maximized: false }));
  const accessConfig = { window: {} };
  require('vm').runInNewContext(fs.readFileSync(path.join(__dirname, 'config.js'), 'utf8'), accessConfig, { timeout: 1000 });
  const nativeAccess = require('./access').createAccess({ app, ipcMain, safeStorage, fromUI, toUI, getProfile: () => profile, serverURL: accessConfig.window.CONFIG.SERVER_URL });
  log('startup: device access initialized');
  // An OS sleep or network change may leave a WebSocket appearing connected.
  // Refresh signaling immediately on wake, and test it when the window returns.
  powerMonitor.on('resume', () => nativeAccess.resume());
  desktop.appearance();
  function ensureTray() {
    if (tray || !keepInMenuBar()) return;
    try {
      const image = isMac
        ? nativeImage.createFromPath(path.join(__dirname, 'assets', 'droplyTrayTemplate.png'))
        : nativeImage.createFromPath(iconPath()).resize({ width: 20, height: 20 });
      if (isMac) {
        if (image.isEmpty()) throw Error('Missing Droply menu bar template image');
        image.setTemplateImage(true);
      }
      tray = new Tray(image);
      tray.setToolTip('Droply');
      if (isMac) refreshMacMenu();
      else {
        tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open DROPLY', click: showMainWindow }, { label: 'Quit DROPLY', click: () => app.quit() }]));
        tray.on('double-click', showMainWindow); tray.on('click', showMainWindow);
      }
    } catch (e) {
      if (tray) { try { tray.destroy(); } catch {} tray = null; }
      log('tray unavailable', e);
    }
  }
  async function openMacSection(section) {
    await showMainWindow();
    toUI('menu-bar-action', section);
  }
  let availableUpdate = null, updateNotice;
  function refreshMacMenu() {
    if (!isMac || !tray) return;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'droply', enabled: false },
      { type: 'separator' },
      { label: 'Open Droply', click: showMainWindow },
      ...(availableUpdate ? [{ label: 'Update available · ' + availableUpdate.version, click: () => { void showMainWindow(); void updates.check(true); } }] : []),
      { label: 'Add Friend', click: () => openMacSection('add-friend') },
      { label: activeTransferCount ? 'Transfers (' + activeTransferCount + ')' : 'Transfers', click: () => openMacSection('transfers') },
      { type: 'separator' },
      { label: 'Settings…', click: () => openMacSection('settings') },
      { type: 'separator' },
      { label: 'Quit Droply', accelerator: 'Command+Q', click: () => app.quit() }
    ]));
  }
  ipcMain.on('menu-bar-transfer-count', (e, count) => {
    if (!isMac || !fromUI(e) || !Number.isSafeInteger(count) || count < 0 || count > 10000 || count === activeTransferCount) return;
    activeTransferCount = count;
    refreshMacMenu();
  });
  ensureTray();
  win.on('close', e => {
    if (quitting || installingUpdate || !keepInMenuBar()) return;
    ensureTray();
    if (!tray) return; // Do not hide the only way back into Droply.
    e.preventDefault();
    win.hide();
    if (isMac && app.dock) app.dock.hide();
  });
  // The window only ever shows our own local page: no popups, no navigating away
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (url !== win.webContents.getURL()) e.preventDefault(); });

  if (process.platform === 'darwin' && !app.isPackaged) { try { app.dock.setIcon(path.join(__dirname, 'build', 'icon.png')); } catch {} }
  // Show the window as soon as it has painted, but never stay invisible: also show on load failure / crash / after 4 s
  let shown = false;
  const show = () => { if (shown || !win || win.isDestroyed()) return; shown = true; win.show(); win.focus(); win.webContents.focus(); };
  win.once('ready-to-show', () => { startupTrace('renderer ready-to-show event'); log('startup: renderer ready to show'); show(); });
  const t = setTimeout(show, 4000); if (t.unref) t.unref();
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => { if (isMain) { log('did-fail-load', code, desc, url); show(); } });
  win.webContents.on('render-process-gone', (_e, d) => { log('render-process-gone', JSON.stringify(d)); show(); });
  win.webContents.on('preload-error', (_e, file, err) => log('preload-error', file, err));
  const macUpdater = isMac && app.isPackaged ? require('./mac-updater').createMacUpdater({ app, log }) : null;
  const updates = require('./updater').createUpdater({
    app, platform: process.platform,
    showDialog: async options => {
      if (!win || win.isDestroyed()) return dialog.showMessageBox(options);
      // Native update confirmation works even if a hidden renderer misses IPC.
      // Never allow closing/Escape to count as consent to install.
      const buttons = options.buttons || ['OK'];
      if (buttons.includes('Update')) {
        await showMainWindow();
        return dialog.showMessageBox(win, { ...options, buttons, defaultId: 0, cancelId: buttons.indexOf('Later'), noLink: true });
      }
      await showMainWindow();
      return showAppDialog(options);
    },
    onAvailable: info => {
      availableUpdate = info;
      if (isMac) refreshMacMenu();
      if (updateNotice) { try { updateNotice.close(); } catch {} updateNotice = null; }
      if (!info || !Notification.isSupported()) return;
      try {
        const notice = new Notification({
          title: 'Droply update available',
          body: 'Version ' + info.version + (info.eligible ? ' is ready. Open Droply to update.' : ' is available. Open Droply for details.'),
          silent: true
        });
        updateNotice = notice;
        notice.on('click', () => { void showMainWindow(); });
        notice.on('failed', (_event, error) => log('update desktop notification failed', error));
        notice.on('close', () => { if (updateNotice === notice) updateNotice = null; });
        notice.show();
      } catch (error) { log('update desktop notification unavailable', error); }
    },
    onStatus: status => {
      toUI('update-status', status);
      if (win && !win.isDestroyed()) win.setProgressBar?.(status.phase === 'downloading' ? Math.max(0, Math.min(1, (status.percent || 0) / 100)) : status.phase === 'installing' ? 2 : -1);
    },
    getUpdater: () => macUpdater || require('electron-updater').autoUpdater, log,
    canInstall: async () => macUpdater ? macUpdater.canInstall() : { ok: true },
    prepareForInstall: () => { installingUpdate = true; },
    recoverInstall: async () => {
      installingUpdate = false;
      if (win && !win.isDestroyed()) await showMainWindow();
    },
    isBusy: async () => {
      if (open.size) return true;
      try { return await win.webContents.executeJavaScript('Object.keys(sess).length > 0 || asks.length > 0'); }
      catch { return true; }
    }
  });
  ipcMain.handle('check-updates', e => fromUI(e) ? updates.check(true) : undefined);
  ipcMain.on('update-startup-ready', e => {
    if (!fromUI(e) || !macUpdater) return;
    // Acknowledge only after the renderer has loaded the local identity and settings.
    require('./mac-updater').acknowledgeMacUpdate(app);
    try {
      const resultPath = path.join(app.getPath('userData'), 'mac-update-result');
      const result = fs.readFileSync(resultPath, 'utf8').trim().slice(0, 500);
      if (result) toUI('update-status', { text: result });
      fs.unlinkSync(resultPath);
    } catch (_) {}
  });
  win.webContents.once('did-finish-load', () => {
    startupTrace('renderer did-finish-load'); log('startup: renderer loaded');
    updates.start();
  });
  win.loadFile(path.join(__dirname, 'index.html')).catch(err => { startupTrace('loadFile failed', err); log('loadFile failed', err); show(); });
  // Windows'ta klavye odağı pencereye geçmeyebiliyor (özellikle installer'dan otomatik açılınca)
  win.on('focus', () => { win.webContents.focus(); nativeAccess.checkConnection(); void updates.checkOnActivity(); });
  powerMonitor.on('resume', () => { void updates.checkOnActivity(); });
}
if (!gotLock) { startupTrace('another instance already owns the app lock'); log('startup: another instance already owns the app lock'); }
if (gotLock) app.whenReady().then(() => { startupTrace('app.whenReady resolved'); start(); }).catch(err => {
  startupTrace('startup failed', err);
  log('startup failed', err);
  try { dialog.showErrorBox('Droply could not start', String(err && err.stack || err)); } catch {}
  app.quit();
});
app.on('second-instance', showMainWindow);
app.on('activate', showMainWindow);
app.on('window-all-closed', () => { if (!installingUpdate) app.quit(); });
app.on('will-quit', () => macSounds?.dispose());
// Quitting mid-transfer: don't leave half-written files in Downloads
app.on('before-quit', () => {
  quitting = true;
  for (const o of open.values()) {
    o.ws.on('error', () => {});
    try { fs.closeSync(o.fd); } catch {}
    try { fs.unlinkSync(o.dest); } catch {}
  }
  open.clear();
});
