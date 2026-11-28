const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { renderChime, tones, chimeName, createMacSounds } = require('../mac-sounds');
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
  assert.match(main, /if \(isMac && desktop\.settings\.sounds\) void macSounds\.play\(kind\)/);
  assert.doesNotMatch(html, /playMacOutputSound|new window\.Audio\(/);
  assert.doesNotMatch(read('preload.js'), /getNotificationChime|playNativeNotificationSound/);
  assert.doesNotMatch(read('mac-sounds.js'), /afplay|AudioQueueNewOutput/);
  const native = read('native/mac-system-sound.c');
  assert.match(native, /AudioServicesCreateSystemSoundID\(/);
  assert.match(native, /AudioServicesPlaySystemSoundWithCompletion\(/);
  assert.doesNotMatch(native, /AudioComponentInstanceNew|AudioUnitInitialize|AudioOutputUnitStart|AudioQueueNewInput|AudioQueueNewOutput|AudioUnitRender|AudioObjectGetPropertyData|AVCapture/);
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

test('all four tones have local validated playback paths', () => {
  assert.equal(new Set(Object.keys(tones).map(chimeName)).size, 4);
  assert.throws(() => chimeName('../other'));
});
test('playback is independent of notification authorization and logs exit diagnostics without fallback', async () => {
  const calls = [], logs = [];
  let fail = false;
  const sound = createMacSounds({ player: '/test/droply-system-sound', resources: '/test/resources', log: (...args) => logs.push(args),
    execute: (exe, args, _opts, cb) => {
      calls.push({ exe, args });
      setImmediate(() => fail ? cb(Object.assign(Error('failed'), { code: 1, signal: null, killed: false }), '', 'create system sound: OSStatus -50') : cb(null, 'SystemSound playback completed', ''));
      return { kill() {} };
    } });
  try {
    assert.equal((await sound.play('completed')).ok, true);
    assert.equal(calls[0].exe, '/test/droply-system-sound');
    assert.match(calls[0].args[0], /Droply-chime-completed\.wav$/);
    fail = true;
    assert.equal((await sound.play('incoming')).ok, false);
    assert.equal(calls.length, 2);
    assert.match(logs.at(-1).at(-1), /code=1.*create system sound: OSStatus -50/);
  } finally { sound.dispose(); }
});
test('Mac settings preview uses validated main-process IPC and independent output player', () => {
  assert.match(read('settings.js'), /'Test sound'/);
  assert.match(read('preload.js'), /ipcRenderer.invoke\('test-notification-sound'\)/);
  assert.match(read('main.js'), /ipcMain.handle\('test-notification-sound', async e => \{\s*if \(!fromUI\(e\) \|\| !isMac\)/);
  assert.match(read('main.js'), /return macSounds\.play\('completed'\)/);
});
