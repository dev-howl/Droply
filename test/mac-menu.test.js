const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8').replace(/\r\n/g, '\n');

test('macOS closes to a persistent native menu bar and retains explicit quit', () => {
  const main = read('main.js');
  assert.match(main, /keepInMenuBar = \(\) => isMac \|\| desktop\.settings\.tray/);
  assert.match(main, /image\.setTemplateImage\(true\)/);
  assert.match(main, /if \(quitting \|\| installingUpdate \|\| !keepInMenuBar\(\)\) return/);
  assert.match(main, /if \(!tray\) return;[^\n]*\n\s*e\.preventDefault\(\);\n\s*win\.hide\(\)/);
  assert.match(main, /app\.dock\.hide\(\)/);
  assert.match(main, /await app\.dock\.show\(\)/);
  assert.match(main, /label: 'Quit Droply', accelerator: 'Command\+Q', click: \(\) => app\.quit\(\)/);
  assert.match(main, /!isMac \|\| !fromUI\(e\)/);
  assert.match(main, /Transfers \(' \+ activeTransferCount/);
  const preload = read('preload.js'), renderer = read('index.html');
  assert.match(preload, /'menu-bar-action'/);
  assert.match(renderer, /api\.updateMenuBarTransfers\?\.\(active\.length \+ asks\.length\)/);
  assert.match(renderer, /api\.on\('menu-bar-action'/);
  for (const [name, size] of [['droplyTrayTemplate.png', 18], ['droplyTrayTemplate@2x.png', 36]]) {
    const png = fs.readFileSync(path.join(__dirname, '..', 'assets', name));
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});

test('macOS menu bar omits redundant background status label', () => {
  const main = read('main.js');
  assert.doesNotMatch(main, /label: 'Running in the background'/);
  assert.match(main, /label: 'droply', enabled: false/);
  assert.match(main, /label: 'Open Droply'/);
});
