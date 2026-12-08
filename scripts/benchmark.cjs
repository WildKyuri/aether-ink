/* Run with the project's Electron after building. The application uses a fresh profile. */
const { app } = require('electron');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');

const root = resolve(process.env.BENCH_ROOT || join(__dirname, '..'));
const spec = process.env.BENCH_BOARD || 'small';
const profile = mkdtempSync(join(tmpdir(), 'aether-bench-'));
process.env.AETHER_USER_DATA = profile;
delete process.env.AETHER_SMOKE;
const folder = join(profile, 'library/drawings');
const fixture = join(folder, 'Benchmark.blackboard');
mkdirSync(folder, { recursive: true });
if (spec === 'small' || spec === 'large') {
  const count = spec === 'small' ? 200 : 6000;
  const columns = spec === 'small' ? 20 : 64;
  const strokes = Array.from({ length: count }, (_, i) => ({
    id: `stroke-${i}`, timestamp: i, tool: i % 17 === 0 ? 'highlighter' : 'pen',
    color: i % 17 === 0 ? '#f8d070' : '#eae6e1', opacity: i % 17 === 0 ? 0.3 : 1,
    size: i % 17 === 0 ? 14 : 2.5, hasPressure: true,
    points: Array.from({ length: 40 }, (_, j) => [
      (i % columns) * 51 + j * 1.17,
      Math.floor(i / columns) * 25 + Math.sin(j * 0.43 + i) * 5 + (j % 7) * 0.45,
      0.25 + 0.5 * ((i + j) % 17) / 16,
    ]),
  }));
  writeFileSync(fixture, JSON.stringify({
    version: 3, width: 51 * columns, height: Math.ceil(count / columns) * 25,
    strokes, background: { color: 'transparent' },
  }));
} else {
  copyFileSync(resolve(spec), fixture);
}
function summarizeBoard() {
  const { strokes } = JSON.parse(readFileSync(fixture, 'utf8'));
  return {
    strokes: strokes.length,
    points: strokes.reduce((count, stroke) => count + stroke.points.length, 0),
    vectorDigest: createHash('sha256').update(JSON.stringify(
      strokes.map(({ tool, groupId, color, size, opacity, hasPressure, points }) =>
        [tool, groupId, color, size, opacity, hasPressure, points]),
    )).digest('hex'),
  };
}

function digest() {
  return createHash('sha256').update(readFileSync(fixture)).digest('hex');
}

async function measure(win) {
  const contents = win.webContents;
  const debug = contents.debugger;
  debug.attach('1.3');
  await debug.sendCommand('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await sleep(1000);
  const renderer = contents.getOSProcessId();
  let gpuDevice, gpuInfoError;
  try {
    ({ gpuDevice } = await app.getGPUInfo('complete'));
  } catch (error) {
    // Device details can be unavailable when Chromium falls back to software.
    gpuInfoError = error instanceof Error ? error.message : String(error);
  }
  const gpu = app.getGPUFeatureStatus();
  console.log('SETUP', JSON.stringify({
    sample: summarizeBoard(), electron: process.versions.electron, chrome: process.versions.chrome,
    ozone: app.commandLine.getSwitchValue('ozone-platform'), gpu, gpuDevice, gpuInfoError,
    display: [1440, 900], profile,
  }));
  const round = (n) => Number((n ?? 0).toFixed(2));
  function metrics() {
    const processes = app.getAppMetrics();
    return Object.fromEntries(['Renderer', 'Browser', 'GPU'].map((type) => {
      const process = processes.find((entry) => type === 'Renderer' ? entry.pid === renderer : entry.type === type);
      return [type, {
        cpu: process?.cpu.cumulativeCPUUsage ?? 0,
        rss: (process?.memory.workingSetSize ?? 0) / 1024,
      }];
    }));
  }
  await contents.executeJavaScript(`(${installWorkload})()`);
  if (process.env.BENCH_PROFILE) {
    await debug.sendCommand('Profiler.enable');
    await debug.sendCommand('Profiler.start');
  }
  let lastDigest = digest();
  for (const phase of [
    'idle-start', 'ink', 'erase-slow', 'undo', 'redo', 'erase-fast', 'undo',
    'select', 'transform', 'undo', 'redo', 'zoom', 'pan', 'quarter-erase', 'quarter-pan', 'idle-end',
  ]) {
    const baseline = metrics();
    let peak = 0;
    const monitor = setInterval(() => { peak = Math.max(peak, metrics().Renderer.rss); }, 75);
    let result;
    try {
      result = await contents.executeJavaScript(`window.runBenchmark(${JSON.stringify(phase)})`);
    } finally {
      clearInterval(monitor);
    }
    const after = metrics();
    const currentDigest = result.saveMs === null ? lastDigest : digest();
    const savedChange = currentDigest !== lastDigest;
    lastDigest = currentDigest;
    console.log('PHASE', JSON.stringify({
      phase, ...result, savedChange, rendererCpuMs: round((after.Renderer.cpu - baseline.Renderer.cpu) * 1000),
      browserCpuMs: round((after.Browser.cpu - baseline.Browser.cpu) * 1000),
      gpuCpuMs: round((after.GPU.cpu - baseline.GPU.cpu) * 1000),
      rendererRssMiB: round(after.Renderer.rss), rendererPeakMiB: round(Math.max(peak, after.Renderer.rss)),
      gpuRssMiB: round(after.GPU.rss), browserRssMiB: round(after.Browser.rss),
    }));
    if (result.saveMs !== null) assert.equal(savedChange, true, `${phase}: no change on disk`);
  }
  if (process.env.BENCH_PROFILE) {
    const { profile } = await debug.sendCommand('Profiler.stop');
    writeFileSync(process.env.BENCH_PROFILE, JSON.stringify(profile));
  }
  console.log('FINAL', JSON.stringify(summarizeBoard()));
  app.exit(0);
}

async function installWorkload() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const surface = document.getElementById('surface');
  const ink = surface.querySelector('.aether-canvas-static');
  const [documentInfo] = await window.aether.documents.list();
  if (!documentInfo) throw new Error('No se abrió la pizarra de prueba.');
  const zoom = () => Number.parseInt(document.getElementById('zoom-level').textContent, 10);
  const click = (selector) => document.querySelector(selector).click();
  const fit = () => click('#zoom-reset');
  const toolbar = (tool) => click(`[data-tool="${tool}"]`);
  const motions = [];
  const frameTimes = [];
  let frame;
  let last;
  function tick(now) {
    if (last !== undefined) frameTimes.push(now - last);
    last = now;
    frame = requestAnimationFrame(tick);
  }
  function record(fn) {
    const mark = performance.now();
    fn();
    motions.push(performance.now() - mark);
  }
  function pointer(type, x, y, samples = 1) {
    const rect = surface.getBoundingClientRect();
    const props = {
      bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 42,
      button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: rect.left + x, clientY: rect.top + y, pressure: type === 'pointerup' ? 0 : 0.52,
    };
    const event = new PointerEvent(type, props);
    if (samples > 1) event.getCoalescedEvents = () => Array.from({ length: samples }, (_, i) =>
      new PointerEvent(type, { ...props, clientX: props.clientX - 1.2 + (i * 1.2) / (samples - 1) }));
    record(() => surface.querySelector('canvas').dispatchEvent(event));
  }
  async function drag(x, y, dx, dy, { samples = 1, moves = 30, wave = false } = {}) {
    pointer('pointerdown', x, y);
    for (let i = 1; i <= moves; i++) {
      const t = i / moves;
      const lift = wave && i < moves ? Math.sin(t * 2 * Math.PI) * 16 : 0;
      pointer('pointermove', x + t * dx, y + t * dy + lift, samples);
      await sleep(16);
    }
    pointer('pointerup', x + dx, y + dy);
  }
  function wheel(x, y, dx, dy, ctrlKey = false) {
    const rect = surface.getBoundingClientRect();
    record(() => surface.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, ctrlKey, clientX: rect.left + x, clientY: rect.top + y,
      deltaX: dx, deltaY: dy,
    })));
  }
  function summary(values) {
    const sorted = values.sort((a, b) => a - b);
    const at = (fraction) => Math.round((sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)] ?? 0) * 100) / 100;
    return { n: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
  }
  function inkRegion() {
    // Read from a scratch canvas, so targeting ink does not change the work canvas's backend.
    const { width, height } = ink;
    const scratch = document.createElement('canvas');
    scratch.width = width;
    scratch.height = height;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(ink, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    let left = width, top = height, right = 0, bottom = 0, row = 0, rowHits = 0;
    for (let y = 1; y < height - 1; y++) {
      let hits = 0;
      for (let x = 1; x < width - 1; x++) {
        if (data[(y * width + x) * 4 + 3] < 200) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = y;
        hits++;
      }
      if (hits > rowHits) {
        row = y;
        rowHits = hits;
      }
    }
    if (!rowHits) throw new Error('No hay píxeles de tinta para dirigir el gesto.');
    const sx = surface.clientWidth / width;
    const sy = surface.clientHeight / height;
    return { left: left * sx, top: top * sy, right: right * sx, bottom: bottom * sy, row: row * sy };
  }
  let selectionCenter;
  window.runBenchmark = async (phase) => {
    const w = surface.clientWidth, h = surface.clientHeight;
    if (['ink', 'erase-slow', 'select', 'zoom', 'quarter-erase'].includes(phase)) fit();
    if (phase === 'quarter-erase') {
      wheel(w / 2, h / 2, 0, -Math.log(25 / zoom()) / 0.01, true);
    }
    await sleep(180);
    const scale = zoom();
    const region = ['erase-slow', 'erase-fast', 'quarter-erase', 'select'].includes(phase)
      ? inkRegion() : null;
    motions.length = 0;
    frameTimes.length = 0;
    last = undefined;
    frame = requestAnimationFrame(tick);
    const start = performance.now();
    if (phase.startsWith('idle-')) await sleep(650);
    if (phase === 'ink') {
      toolbar('pen');
      await drag(w * 0.25, h * 0.5, 360, 35, { samples: 4, moves: 120, wave: true });
    }
    if (region && phase !== 'select') {
      toolbar('eraser');
      const fast = phase === 'erase-fast';
      const span = region.right - region.left;
      await drag(region.left - 2, region.row, span + 4, 0, { samples: fast ? 1 : 4, moves: fast ? 12 : 60 });
    }
    if (phase === 'select' && region) {
      toolbar('selection');
      selectionCenter = [(region.left + region.right) / 2, (region.top + region.bottom) / 2];
      await drag(0, 0, w - 1, h - 1);
    }
    if (phase === 'transform') await drag(...selectionCenter, 30, 18);
    if (phase === 'undo' || phase === 'redo') record(() => click(`#${phase}`));
    if (phase === 'zoom' || phase === 'pan' || phase === 'quarter-pan') {
      for (let i = 0; i < 30; i++) {
        if (phase === 'zoom') wheel(w / 2, h / 2, 0, i < 15 ? -4 : 4, true);
        else wheel(w / 2, h / 2, i < 15 ? 9 : -9, i < 15 ? 3 : -3);
        await sleep(16);
      }
    }
    const interactionMs = Math.round(performance.now() - start);
    await sleep(35);
    cancelAnimationFrame(frame);
    let saveMs = null;
    if (['ink', 'erase-slow', 'erase-fast', 'transform', 'undo', 'redo', 'quarter-erase'].includes(phase)) {
      const status = document.getElementById('save-state');
      const saveStart = performance.now();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
      await window.aether.documents.flush(documentInfo.id);
      if (status.dataset.state !== 'saved') {
        for (let i = 0; i < 60 && status.dataset.state !== 'saved'; i++) await sleep(20);
      }
      if (status.dataset.state !== 'saved') throw new Error(`Guardado no confirmado: ${status.dataset.state}`);
      saveMs = Math.round(performance.now() - saveStart);
    }
    return { scale, interactionMs, eventMs: summary(motions), frameMs: summary(frameTimes), saveMs };
  };
}

app.on('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', () => {
    measure(win).catch((error) => { console.error(error); app.exit(1); });
  });
});
require(join(root, 'dist/main/index.js'));
