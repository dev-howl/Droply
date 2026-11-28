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

test('native sound playback reports success and retries with a distinct system tone on error', async () => {
  const calls = [], errors = [];
  const player = createMacSounds({ log: (...a) => errors.push(a), execute: (exe, args, options, cb) => {
    calls.push({ exe, args });
    const child = { kill() {} };
    setImmediate(() => cb(calls.length === 1 ? Error('test failure') : null));
    return child;
  } });
  try {
    assert.deepEqual(await player.play('incoming'), { ok: true, source: 'system' });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].exe, '/usr/bin/afplay');
    assert.match(calls[0].args.at(-1), /incoming\.wav$/);
    assert.equal(calls[1].args.at(-1), '/System/Library/Sounds/Ping.aiff');
    assert.equal(errors.length, 1);
  } finally { player.dispose(); }
});
test('native sound failures are visible and trigger the output-only final fallback', async () => {
  let beeps = 0;
  const player = createMacSounds({ beep: () => beeps++, execute: (_exe, _args, _opts, cb) => {
    setImmediate(() => cb(Error('device unavailable')));
    return { kill() {} };
  } });
  try {
    const result = await player.play('friend');
    assert.equal(result.ok, false);
    assert.equal(beeps, 1);
    assert.match(result.reason, /audio playback failed/);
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
    setImmediate(() => cb(null));
    return { kill() {} };
  } });
  try {
    assert.equal((await player.play('completed')).ok, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].exe, /droply-audio-output$/);
    assert.equal(calls[0].args.length, 1);
    assert.match(calls[0].args[0], /completed\.wav$/);
  } finally { player.dispose(); }
});
