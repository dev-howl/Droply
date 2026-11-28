const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { renderChime, tones, chimeName, notificationOptions, createMacNotifications } = require('../mac-sounds');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
test('macOS disables real audio input before Electron starts and denies media permissions', () => {
  const main = read('main.js');
  assert.ok(main.indexOf("appendSwitch('disable-audio-input')") < main.indexOf('app.whenReady()'));
  assert.match(main, /process\.platform === 'darwin'\) app\.commandLine\.appendSwitch\('disable-audio-input'\)/);
  assert.match(main, /setPermissionRequestHandler\(\(_wc, perm, cb\) => cb\(perm === 'notifications'\)\)/);
  assert.match(main, /setPermissionCheckHandler\(\(_wc, perm\) => perm === 'notifications'\)/);
  assert.doesNotMatch(main, /askForMediaAccess/);
  assert.match(read('assets/friend-qr.js'), /getUserMedia\(\{ audio: false, video:/);
});
test('Mac notification playback bypasses Web Audio and preserves the existing chimes', () => {
  const html = read('index.html'), main = read('main.js');
  assert.match(read('preload.js'), /nativeNotificationSounds: process\.platform === 'darwin'/);
  assert.match(html, /function unlockNotificationAudio\(\) \{\s*if \(api\.nativeNotificationSounds \|\| !preferences\.sounds\) return/);
  assert.match(html, /if \(api\.nativeNotificationSounds\) return;/);
  assert.match(main, /macNotifications\.send\(kind, titles\[kind\]/);
  assert.doesNotMatch(html, /playMacOutputSound|new window\.Audio\(/);
  assert.doesNotMatch(read('preload.js'), /getNotificationChime|playNativeNotificationSound/);
  assert.doesNotMatch(read('mac-sounds.js'), /child_process|afplay|AudioQueueNewOutput/);
  assert.ok(require('../package.json').build.mac.extraResources.some(x => x.from === 'build/mac-notification-sounds'));
  assert.ok(require('../package.json').build.files.includes('mac-sounds.js'));
  const original = JSON.parse(html.match(/notificationTones = Object\.freeze\((\{[\s\S]*?\})\);/)[1].replace(/(\w+):/g, '"$1":').replace(/([,\[])\s*\./g, (_, prefix) => prefix + '0.'));
  assert.deepEqual(tones, original);
  for (const kind of Object.keys(tones)) {
    const wav = renderChime(kind);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt32LE(24), 44100);
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    let peak = 0;
    for (let i = 44; i < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
    assert.equal(peak, 14500);
  }
  assert.throws(() => renderChime('../other'));
});

test('each event has a distinct system-delivered chime and respects the sounds toggle', () => {
  const names = Object.keys(tones).map(chimeName);
  assert.equal(new Set(names).size, 4);
  for (const kind of Object.keys(tones)) {
    assert.deepEqual(notificationOptions(kind, true), { silent: false, sound: chimeName(kind) });
    assert.deepEqual(notificationOptions(kind, false), { silent: true });
  }
  assert.throws(() => chimeName('../other'));
});
test('preview uses native notification, not an audio process, and reports actual delivery errors', async () => {
  const { EventEmitter } = require('node:events');
  const calls = [];
  let fail = false;
  class Notification extends EventEmitter {
    static isSupported() { return true; }
    constructor(opts) { super(); calls.push(opts); }
    show() { if (fail) this.emit('failed', null, 'not authorized'); else this.emit('show'); }
  }
  const player = createMacNotifications({ Notification });
  try {
    assert.equal((await player.send('completed', 'Test', 'Preview', true, true)).ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].sound, 'Droply-chime-completed.wav');
    assert.equal(calls[0].silent, false);
    fail = true;
    assert.equal((await player.send('completed', 'Test', 'Preview', true, true)).ok, false);
    await player.send('friend', 'Friend', 'Request', false);
    assert.equal(calls[2].silent, true);
    assert.equal(calls[2].sound, undefined);
  } finally { player.dispose(); }
});
test('Mac settings preview uses a validated main-process IPC handler', () => {
  assert.match(read('settings.js'), /'Test sound'/);
  assert.match(read('preload.js'), /ipcRenderer.invoke\('test-notification-sound'\)/);
  assert.match(read('main.js'), /ipcMain.handle\('test-notification-sound', async e => \{\s*if \(!fromUI\(e\) \|\| !isMac\)/);
  assert.match(read('main.js'), /macNotifications\.send\('completed', 'Droply sound test'/);
});
