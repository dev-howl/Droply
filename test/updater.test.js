const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdater } = require('../updater');
function fixture({ packaged = true, available = true, busy = false, choices = [0], fail = false, platform = 'win32', eligible = true, installError = false, retryDelayMs = 1500, now = Date.now, remindMs = 4 * 60 * 60 * 1000 } = {}) {
  const updater = new EventEmitter(), messages = []; let downloads = 0, installs = 0, checks = 0, prepared = false, recovered = false, installArgs; const statuses = [], alerts = [];
  updater.checkForUpdates = async () => { checks++; if (fail) throw Error('offline'); return { isUpdateAvailable: available, updateInfo: { version: '2.7.0' } }; };
  updater.downloadUpdate = async () => { downloads++; updater.emit('update-downloaded'); };
  updater.quitAndInstall = (...args) => { assert.equal(prepared, true); installs++; installArgs = args; if (installError) throw Error('install failed'); };
  const controller = createUpdater({ app: { isPackaged: packaged, getVersion: () => '2.6.0' }, getUpdater: () => updater,
    showDialog: async o => { messages.push(o); return { response: choices.shift() ?? 0 }; },
    platform, retryDelayMs, now, remindMs, onAvailable: info => alerts.push(info), isBusy: async () => busy, canInstall: async () => ({ ok: eligible, reason: 'Unsigned build' }),
    prepareForInstall: () => { prepared = true; }, recoverInstall: async () => { recovered = true; },
    onStatus: s => statuses.push(s) });
  return { controller, updater, messages, get downloads() { return downloads; }, get installs() { return installs; }, get checks() { return checks; }, get installArgs() { return installArgs; }, get recovered() { return recovered; }, setBusy(value) { busy = value; }, statuses, alerts };
}
test('development builds never query or install updates', async () => {
  const f = fixture({ packaged: false }); await f.controller.check(true); assert.equal(f.checks, 0); assert.equal(f.installs, 0);
});
test('one Update click downloads, installs and relaunches without another prompt', async () => {
  const f = fixture(); await f.controller.check(true); assert.equal(f.downloads, 1); assert.equal(f.installs, 1);
  assert.equal(f.messages.length, 1); assert.deepEqual(f.messages[0].buttons, ['Update', 'Later']);
  assert.equal(f.updater.autoInstallOnAppQuit, false); assert.equal(f.updater.autoDownload, false);
});
test('declining Update leaves installation alone', async () => {
  const f = fixture({ choices: [1] }); await f.controller.check(); assert.equal(f.downloads, 0); assert.equal(f.installs, 0);
});
test('active transfers defer installation, then resume automatically without another click', async () => {
  const f = fixture({ busy: true, retryDelayMs: 5 }); await f.controller.check();
  assert.equal(f.downloads, 1); assert.equal(f.installs, 0);
  assert.equal(f.statuses.at(-1).phase, 'waiting');
  f.setBusy(false);
  for (let i = 0; i < 40 && !f.installs; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(f.installs, 1); assert.equal(f.checks, 1);
  assert.equal(f.messages.length, 1);
});
test('no update is quiet in background and visible on manual check', async () => {
  const f = fixture({ available: false }); await f.controller.check(); assert.equal(f.messages.length, 0);
  await f.controller.check(true); assert.match(f.messages[0].message, /up to date/);
});
test('network failures are handled without installing', async () => {
  const f = fixture({ fail: true }); await f.controller.check(true); assert.equal(f.installs, 0); assert.match(f.messages[0].message, /Could not/);
});

test('Windows requests silent in-place installation and forced relaunch', async () => {
  const f = fixture(); await f.controller.check(true); assert.deepEqual(f.installArgs, [true, true]);
});
test('unsigned Mac builds do not attempt an unsupported native install', async () => {
  const f = fixture({ platform: 'darwin', eligible: false }); await f.controller.check(true);
  assert.equal(f.downloads, 0); assert.equal(f.installs, 0);
  assert.match(f.messages[0].detail, /Unsigned build/);
  assert.deepEqual(f.messages[0].buttons, ['OK']);
});
test('signed Mac build uses the native updater after preparing to quit', async () => {
  const f = fixture({ platform: 'darwin' }); await f.controller.check(true); assert.deepEqual(f.installArgs, []);
});
test('installation errors recover the application and keep the user inside Droply', async () => {
  const f = fixture({ installError: true }); await f.controller.check(true);
  assert.equal(f.recovered, true); assert.match(f.messages.at(-1).message, /Could not install/); assert.deepEqual(f.messages.at(-1).buttons, ['OK']);
});

test('unsupported background Mac updates are quiet and show the reason in settings', async () => {
  const f = fixture({ platform: 'darwin', eligible: false }); await f.controller.check();
  assert.equal(f.messages.length, 0); assert.equal(f.downloads, 0); assert.equal(f.installs, 0);
  assert.match(f.statuses.at(-1).text, /Unsigned build/);
});

test('background availability announces once, Later snoozes repeat prompts, and manual checks override snooze', async () => {
  let time = 1000;
  const f = fixture({ choices: [1, 1, 0], now: () => time, remindMs: 10000 });
  await f.controller.check();
  assert.equal(f.alerts.length, 1);
  assert.equal(f.alerts[0].version, '2.7.0');
  time += 5000;
  await f.controller.check();
  assert.equal(f.messages.length, 1);
  assert.equal(f.alerts.length, 1);
  await f.controller.check(true);
  assert.equal(f.messages.length, 2);
  time += 11000;
  await f.controller.check();
  assert.equal(f.messages.length, 3);
  assert.equal(f.installs, 1);
});
test('blocked automatic updates still announce availability without attempting install', async () => {
  const f = fixture({ eligible: false });
  await f.controller.check();
  assert.equal(f.alerts.length, 1);
  assert.equal(f.alerts[0].eligible, false);
  assert.equal(f.installs, 0);
});
