// Native macOS playback: no Chromium AudioContext, input device, or recording API.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFile } = require('node:child_process');
const tones = Object.freeze({
  friend: [[659.25,0,.19],[783.99,.13,.24]],
  accepted: [[523.25,0,.19],[659.25,.105,.20],[783.99,.22,.30]],
  incoming: [[587.33,0,.17],[440,.15,.23]],
  completed: [[659.25,0,.16],[783.99,.10,.19],[1046.50,.21,.32]]
});
function renderChime(kind) {
  if (!Object.hasOwn(tones, kind)) throw Error('Unknown notification');
  const notes = tones[kind], rate = 44100, count = Math.ceil((.015 + Math.max(...notes.map(n => n[1] + n[2])) + .02) * rate);
  const pcm = Buffer.alloc(44 + count * 2);
  pcm.write('RIFF', 0); pcm.writeUInt32LE(pcm.length - 8, 4);
  pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(rate, 24); pcm.writeUInt32LE(rate * 2, 28);
  pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) {
    let sample = 0;
    for (const [hz, offset, duration] of notes) {
      const t = i / rate - .015 - offset;
      if (t < 0 || t >= duration + .02) continue;
      for (const [ratio, volume] of [[1,.055],[2,.009]]) {
        const gain = t < .012 ? .0001 * (volume / .0001) ** (t / .012)
          : volume * (.0001 / volume) ** Math.min(1, (t - .012) / (duration - .012));
        sample += Math.sin(2 * Math.PI * hz * ratio * t) * gain;
      }
    }
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), 44 + 2 * i);
  }
  return pcm;
}
function createMacSounds({ log = () => {} } = {}) {
  let dir;
  const children = new Set();
  function play(kind) {
    if (!Object.hasOwn(tones, kind) || children.size >= 4) return;
    try {
      dir ||= fs.mkdtempSync(path.join(os.tmpdir(), 'droply-chimes-'));
      const file = path.join(dir, kind + '.wav');
      if (!fs.existsSync(file)) fs.writeFileSync(file, renderChime(kind), { mode: 0o600 });
      const child = execFile('/usr/bin/afplay', [file], { timeout: 4000 }, error => {
        children.delete(child);
        if (error && !error.killed) log('native notification sound failed', error.message);
      });
      children.add(child);
    } catch (error) { log('native notification sound failed', error.message); }
  }
  function dispose() {
    for (const child of children) child.kill();
    children.clear();
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} dir = undefined; }
  }
  return { play, dispose };
}
module.exports = { createMacSounds, renderChime, tones };
