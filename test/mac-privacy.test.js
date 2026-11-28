const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { renderChime, tones } = require('../mac-sounds');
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
  assert.match(main, /if \(isMac && desktop\.settings\.sounds\) macSounds\.play\(kind\)/);
  assert.match(read('mac-sounds.js'), /execFile\('\/usr\/bin\/afplay', \[file\]/);
  assert.ok(require('../package.json').build.files.includes('mac-sounds.js'));
  const original = JSON.parse(html.match(/notificationTones = Object\.freeze\((\{[\s\S]*?\})\);/)[1].replace(/(\w+):/g, '"$1":').replace(/([,\[])\s*\./g, '$10.').replace(/,(\s*)\./g, ',10.'));
  assert.deepEqual(tones, original);
  for (const kind of Object.keys(tones)) {
    const wav = renderChime(kind);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt32LE(24), 44100);
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.ok(wav.subarray(44).some(n => n !== 0));
  }
  assert.throws(() => renderChime('../other'));
});
