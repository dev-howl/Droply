// Generate original chimes as PCM assets for macOS Notification Center.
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
// Delegate sound delivery to macOS Notification Center. No audio engine,
 // capture APIs, playback subprocess, or device enumeration is needed.
function chimeName(kind) {
  if (!Object.hasOwn(tones, kind)) throw Error('Unknown notification');
  return 'Droply-chime-' + kind + '.wav';
}
function notificationOptions(kind, sounds) {
  return sounds ? { silent: false, sound: chimeName(kind) } : { silent: true };
}
function createMacNotifications({ Notification, log = () => {}, onClick = () => {} }) {
  const live = new Map();
  function send(kind, title, body, sounds, preview = false) {
    if (!Notification.isSupported()) return Promise.resolve({ ok: false, reason: 'macOS notifications are unavailable.' });
    return new Promise(resolve => {
      let notice, timer;
      const finish = result => { clearTimeout(timer); resolve(result); };
      try {
        notice = new Notification({ title, body, ...notificationOptions(kind, sounds) });
        // Retain active notification references; don't dismiss user's alerts.
        const expiry = setTimeout(() => live.delete(notice), 120000);
        expiry.unref?.();
        live.set(notice, expiry);
        if (live.size > 64) {
          const oldest = live.keys().next().value;
          clearTimeout(live.get(oldest)); live.delete(oldest);
        }
        notice.on('click', onClick);
        notice.on('close', () => { clearTimeout(live.get(notice)); live.delete(notice); });
        notice.once('failed', (_event, error) => {
          log('macOS notification delivery failed', kind, String(error || 'unknown error'));
          clearTimeout(live.get(notice)); live.delete(notice);
          finish({ ok: false, reason: 'macOS could not deliver the notification. Check System Settings → Notifications → Droply.' });
        });
        notice.once('show', () => {
          log('macOS notification delivered', kind, sounds ? 'sound requested' : 'silent');
          finish({ ok: true, source: 'macos-notification' });
        });
        timer = setTimeout(() => finish({ ok: false, reason: 'Notification delivery was not confirmed. Check System Settings → Notifications → Droply.' }), 5000);
        timer.unref?.();
        notice.show();
        if (!preview) finish({ ok: true, source: 'macos-notification-submitted' });
      } catch (error) {
        log('macOS notification submission failed', kind, error.message);
        finish({ ok: false, reason: 'macOS could not post the notification.' });
      }
    });
  }
  return { send, dispose() { for (const timer of live.values()) clearTimeout(timer); live.clear(); } };
}
module.exports = { renderChime, tones, chimeName, notificationOptions, createMacNotifications };
