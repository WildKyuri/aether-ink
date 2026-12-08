const { app, BrowserWindow, Menu } = require('electron');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

app.setPath('userData', mkdtempSync(join(tmpdir(), 'aether-input-probe-')));
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  const { electron, chrome } = process.versions;
  const ozone = app.commandLine.getSwitchValue('ozone-platform') || 'auto';
  const title = `Sonda Aether Ink — Electron ${electron} / ${ozone}`;
  console.log('[sonda]', JSON.stringify({ electron, chrome, ozone, pid: process.pid }));
  Menu.setApplicationMenu(null);
  const window = new BrowserWindow({
    title,
    width: 900,
    height: 650,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  window.on('page-title-updated', (event) => event.preventDefault());
  window.webContents.on('console-message', (event, _level, message) => {
    const line = event.message ?? message;
    if (line?.startsWith('[entrada] ')) console.log(line);
  });
  await window.loadFile(join(__dirname, '../dist/renderer/input-probe.html'), {
    query: { runtime: `${title} — Chromium ${chrome}` },
  });

  if (process.env.AETHER_PROBE_SMOKE !== '1') return;
  const { x, y } = await window.webContents.executeJavaScript(`(() => {
    const box = document.querySelector('#sample').getBoundingClientRect();
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  })()`);
  window.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', x, y, clickCount: 1 });
  window.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', x, y, clickCount: 1 });
  const result = await window.webContents.executeJavaScript(`(async () => {
    window.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'pen', pointerId: 9 }));
    for (let x = 0; x < 100; x++) window.dispatchEvent(new PointerEvent('pointermove', { clientX: x }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const log = document.querySelector('#events').textContent;
    return { clicks: Number(document.querySelector('#clicks').textContent), log };
  })()`);
  const ok = result.clicks === 1 &&
    ['pointerdown', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click'].every(
      (name) => result.log.includes(name),
    );
  console.log('PROBE-SMOKE', JSON.stringify({ ok, ...result }));
  app.exit(ok ? 0 : 1);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
