const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { renderChime, tones, createMacSounds } = require('../mac-sounds');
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
  assert.match(main, /path\.join\(process\.resourcesPath, 'droply-audio-output'\)/);
  const native = read('native/mac-audio-output.c');
  assert.match(native, /AudioQueueNewOutput\(/);
  assert.doesNotMatch(native, /AudioQueueNewInput\(|AudioUnitRender\(|AVCapture|AudioDeviceCreateIOProc/);
  assert.ok(require('../package.json').build.mac.extraResources.some(x => x.to === 'droply-audio-output'));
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

test('sandboxed playback fails closed without retrying an unrestricted player', async () => {
  const calls = [], errors = [];
  const player = createMacSounds({ player: '/test/droply-audio-output', log: (...a) => errors.push(a), execute: (exe, args, options, cb) => {
    calls.push({ exe, args });
    const child = { kill() {}, stdin: { on() {}, end() { setImmediate(() => cb(Error('output unavailable'))); } } };
    return child;
  } });
  try {
    const result = await player.play('incoming');
    assert.equal(result.ok, false);
    assert.match(result.reason, /Sound output unavailable/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].exe, '/test/droply-audio-output');
    assert.equal(errors.length, 2);
  } finally { player.dispose(); }
});
test('Mac settings preview uses a validated main-process IPC handler', () => {
  assert.match(read('settings.js'), /'Test sound'/);
  assert.match(read('preload.js'), /ipcRenderer.invoke\('test-notification-sound'\)/);
  assert.match(read('main.js'), /ipcMain.handle\('test-notification-sound', async e => \{\s*if \(!fromUI\(e\) \|\| !isMac\)/);
});


test('packaged Mac uses native output helper for original tones without renderer audio', async () => {
  const calls = [];
  const player = createMacSounds({ player: '/Applications/Droply.app/Contents/Resources/droply-audio-output', execute: (exe, args, opts, cb) => {
    calls.push({ exe, args });
    return { kill() {}, stdin: { on() {}, end(wav) { assert.deepEqual(wav, renderChime('completed')); setImmediate(() => cb(null)); } } };
  } });
  try {
    assert.equal((await player.play('completed')).ok, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].exe, /droply-audio-output$/);
    assert.deepEqual(calls[0].args, []);
  } finally { player.dispose(); }
});

test('player sandbox grants no microphone, audio input, file or inheritance permissions', () => {
  const ent = read('native/mac-audio-output.entitlements.plist');
  assert.deepEqual([...ent.matchAll(/<key>(.*?)<\/key>/g)].map(m => m[1]), ['com.apple.security.app-sandbox']);
  assert.match(read('native/mac-audio-output.c'), /FILE \*file = stdin/);
  assert.doesNotMatch(read('mac-sounds.js'), /\/usr\/bin\/afplay|shell\.beep/);
  assert.match(read('.github/workflows/build.yml'), /verify-mac-audio-sandbox\.sh "\$bundle\/Contents\/Resources\/droply-audio-output"/);
});
