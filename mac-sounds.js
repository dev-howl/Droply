// Native macOS playback: no Chromium AudioContext, input device, or recording API.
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
  // Normalize the output to an audible, but non-clipping peak. Keep the original
  // four melodies and envelopes; the previous ~0.05 peak was barely audible.
  let peak = 0;
  for (let i = 44; i < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  if (peak) for (let i = 44; i < pcm.length; i += 2)
    pcm.writeInt16LE(Math.round(pcm.readInt16LE(i) * 14500 / peak), i);
  return pcm;
}
// Pass the PCM over a pipe; the sandboxed player requires no file or input permissions.
function createMacSounds({ log = () => {}, execute = execFile, player } = {}) {
  let disposed = false;
  const children = new Set();
  async function play(kind) {
    if (!Object.hasOwn(tones, kind)) return { ok: false, reason: 'Unknown notification' };
    if (disposed || children.size >= 4) return { ok: false, reason: 'Sound player busy' };
    try {
      if (!player) throw Error('Sandboxed sound player not configured');
      const wav = renderChime(kind);
      log('sandboxed audio output started', kind);
      await new Promise((resolve, reject) => {
        const child = execute(player, [], { timeout: 8000 }, (error, _stdout, stderr) => {
          children.delete(child);
          if (error) reject(Error(error.message + (stderr ? ': ' + String(stderr).trim().slice(0, 300) : '')));
          else resolve();
        });
        children.add(child);
        if (!child.stdin) { children.delete(child); child.kill(); reject(Error('Sound pipe unavailable')); return; }
        child.stdin.on('error', reject);
        child.stdin.end(wav);
      });
      log('sandboxed audio output completed', kind);
      return { ok: true, source: 'sandboxed-output' };
    } catch (error) {
      // Fail closed: never try an unrestricted native player or renderer audio.
      log('sandboxed audio output failed', error.message);
      return { ok: false, reason: 'Sound output unavailable. Microphone access is not required; see the Droply log.' };
    }
  }
  function dispose() {
    disposed = true;
    for (const child of children) child.kill();
    children.clear();
  }
  return { play, dispose };
}
module.exports = { createMacSounds, renderChime, tones };
