import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { build, version } = require('../../package.json');
const workflow = await readFile(new URL('../../.github/workflows/build.yml', import.meta.url), 'utf8');

test('The production macOS package is a single Universal DMG', () => {
  assert.equal(build.appId, 'com.droply.app');
  assert.equal(build.productName, 'Droply');
  assert.deepEqual(build.mac.target, [{ target: 'dmg', arch: ['universal'] }]);
  assert.equal(build.mac.mergeASARs, false);
  assert.equal(build.mac.artifactName, 'Droply-${version}-universal.${ext}');
  assert.equal(require('../../package-lock.json').version, version);
});

test('The combined release waits for all three installers and verifies the Universal DMG', () => {
  assert.match(workflow, /needs: \[build-desktop, build-android\]/);
  assert.match(workflow, /node .github\/verify-universal-mac-release\.cjs dist/);
  assert.match(workflow, /sha256sum -c SHA256SUMS-Universal-Mac\.txt/);
  assert.match(workflow, /for installer in "Droply-\$version-universal\.dmg" "Droply-Setup-\$version\.exe" "Droply-Android-\$version\.apk"/);
  assert.match(workflow, /gh release create .*--verify-tag --draft/);
});
