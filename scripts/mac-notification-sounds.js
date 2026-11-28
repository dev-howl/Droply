const fs = require('node:fs'), path = require('node:path');
const { tones, renderChime, chimeName } = require('../mac-sounds');
const verify = process.argv[2] === '--verify';
const dir = verify ? process.argv[3] : path.join(__dirname, '..', 'build', 'mac-notification-sounds');
if (!dir) throw Error('Missing resource directory');
if (!verify) fs.mkdirSync(dir, { recursive: true });
for (const kind of Object.keys(tones)) {
  const file = path.join(dir, chimeName(kind));
  const expected = renderChime(kind);
  if (verify) {
    if (!fs.readFileSync(file).equals(expected)) throw Error('Invalid notification sound: ' + file);
  } else fs.writeFileSync(file, expected);
}
if (verify && ['droply-audio-output', 'droply-default-output'].some(name => fs.existsSync(path.join(dir, name)))) throw Error('Legacy audio player must not be packaged');
console.log((verify ? 'Verified' : 'Generated') + ' four original notification sounds.');
