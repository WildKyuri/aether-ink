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
const handwriting = process.env.BENCH_HANDWRITING === '1';
const selection = process.env.BENCH_SELECTION === '1';
const detailInterval = process.env.BENCH_DETAIL_MS ? Number(process.env.BENCH_DETAIL_MS) : null;
assert.ok(detailInterval === null || (detailInterval === 8 || detailInterval === 24),
  'BENCH_DETAIL_MS must be 8 or 24');
const profile = mkdtempSync(join(tmpdir(), 'aether-bench-'));
process.env.AETHER_USER_DATA = profile;
delete process.env.AETHER_SMOKE;
const folder = join(profile, 'library/drawings');
const fixture = join(folder, 'Benchmark.blackboard');
mkdirSync(folder, { recursive: true });
const boardSizes = { small: 200, medium: 3000, large: 6000 };
if (Object.hasOwn(boardSizes, spec)) {
  const count = boardSizes[spec];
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
  const keepVisible = process.env.BENCH_KEEP_VISIBLE === '1';
  if (keepVisible) contents.setBackgroundThrottling(false);
  const debug = contents.debugger;
  debug.attach('1.3');
  await debug.sendCommand('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
  });
  await sleep(2000);
  const renderer = contents.getOSProcessId();
  let gpuDevice, gpuInfoError;
  try {
    ({ gpuDevice } = await app.getGPUInfo('complete'));
  } catch (error) {
    // Device details can be unavailable when Chromium falls back to software.
    gpuInfoError = error instanceof Error ? error.message : String(error);
  }
  const gpu = app.getGPUFeatureStatus();
  let inkSample = summarizeBoard();
  console.log('SETUP', JSON.stringify({
    sample: inkSample, electron: process.versions.electron, chrome: process.versions.chrome,
    ozone: app.commandLine.getSwitchValue('ozone-platform'), gpu, gpuDevice, gpuInfoError,
    display: [1440, 900], profile, detailInterval, keepVisible,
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
  await contents.executeJavaScript(`(${installWorkload})(${JSON.stringify(detailInterval)})`);
  if (process.env.BENCH_PROFILE) {
    await debug.sendCommand('Profiler.enable');
    await debug.sendCommand('Profiler.start');
  }
  let lastDigest = digest();
  const phases = selection ? [
    'idle-start', 'select', 'transform', 'undo', 'redo', 'copy', 'duplicate', 'undo', 'paste', 'undo',
    'select', 'scale', 'undo-scale', 'redo-scale', 'idle-end',
  ] : [
    'idle-start', 'ink', ...(handwriting ? ['ink-detail', 'ink-quarter'] : []),
    'erase-slow', 'undo', 'redo', 'erase-fast', 'undo',
    'select', 'transform', 'undo', 'redo', 'zoom', 'pan', 'quarter-erase', 'quarter-pan', 'idle-end',
  ];
  for (const phase of phases) {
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
    if (selection && ['transform', 'scale', 'paste', 'duplicate'].includes(phase)) {
      const sample = summarizeBoard();
      const multiplier = phase === 'paste' || phase === 'duplicate' ? 2 : 1;
      assert.equal(sample.strokes, inkSample.strokes * multiplier);
      assert.equal(sample.points, inkSample.points * multiplier);
    }
    if (handwriting && phase.startsWith('ink')) {
      const sample = summarizeBoard();
      const addedPoints = sample.points - inkSample.points;
      const addedStrokes = sample.strokes - inkSample.strokes;
      console.log('INK', JSON.stringify({ phase, ...sample, addedPoints, addedStrokes }));
      inkSample = sample;
      if (phase === 'ink') {
        assert.equal(addedStrokes, 1);
        assert.equal(addedPoints, 481, 'ink: incomplete coalesced replay');
      } else {
        assert.equal(addedStrokes, 10);
        assert.ok(addedPoints === 45 || addedPoints === 46, `${phase}: incomplete math replay`);
      }
    }
  }
  if (process.env.BENCH_PROFILE) {
    const { profile } = await debug.sendCommand('Profiler.stop');
    writeFileSync(process.env.BENCH_PROFILE, JSON.stringify(profile));
  }
  console.log('FINAL', JSON.stringify(summarizeBoard()));
  app.exit(0);
}

async function installWorkload(detailInterval) {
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
  const inputFrameTimes = [];
  const interruptions = [];
  window.addEventListener('blur', () => interruptions.push('blur'));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) interruptions.push('hidden');
  });
  let pendingInput;
  let frame;
  let last;
  function tick(now) {
    if (last !== undefined) frameTimes.push(now - last);
    if (pendingInput !== undefined) {
      inputFrameTimes.push(performance.now() - pendingInput);
      pendingInput = undefined;
    }
    last = now;
    frame = requestAnimationFrame(tick);
  }
  function record(fn) {
    const mark = performance.now();
    fn();
    motions.push(performance.now() - mark);
  }
  function pointer(type, x, y, samples = 1, pressure = 0.52) {
    const rect = surface.getBoundingClientRect();
    const props = {
      bubbles: true, cancelable: true, pointerType: 'pen', pointerId: 42,
      button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1,
      clientX: rect.left + x, clientY: rect.top + y, pressure: type === 'pointerup' ? 0 : pressure,
    };
    const event = new PointerEvent(type, props);
    if (samples > 1) event.getCoalescedEvents = () => Array.from({ length: samples }, (_, i) =>
      new PointerEvent(type, { ...props, clientX: props.clientX - 1.2 + (i * 1.2) / (samples - 1) }));
    record(() => surface.querySelector('canvas').dispatchEvent(event));
    pendingInput ??= performance.now();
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
  function inkRegion(canvas = ink) {
    // Read from a scratch canvas, so targeting ink does not change the work canvas's backend.
    const { width, height } = canvas;
    const scratch = document.createElement('canvas');
    scratch.width = width;
    scratch.height = height;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(canvas, 0, 0);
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
  let selectionCenter, selectionCorner;
  async function handwritingDetails(w, h) {
    // Small x², a fraction bar, radical, closed zero, a subscript and accents.
    const zero = Array.from({ length: 17 }, (_, i) => [
      37 + 2 * Math.sin(i * Math.PI / 8), 12 - 3 * Math.cos(i * Math.PI / 8),
    ]);
    const marks = [
      [[0, 6], [3, 9], [6, 12]], [[6, 6], [3, 9], [0, 12]],
      [[9, 4], [10, 2], [12, 3], [9, 6], [13, 6]],
      [[1, 16], [6, 16], [12, 16]], [[8, 19], [6, 19], [6, 23], [8, 23]],
      [[17, 11], [19, 12], [21, 15], [24, 5], [31, 5]],
      zero, [[12, 22]], [[23, 22], [24, 20]], [[27, 22], [27.4, 22.3]],
    ];
    for (const [index, mark] of marks.entries()) {
      const [x, y] = mark[0];
      const cx = w / 2 - 22, cy = h / 2 - 54;
      pointer('pointerdown', cx + x, cy + y, 1, 0.12 + index / 24);
      for (const [i, [mx, my]] of mark.slice(1).entries()) {
        pointer('pointermove', cx + mx, cy + my, 1, (i % 5) / 6 + 0.1);
        await sleep(detailInterval ?? (index % 2 === 0 ? 8 : 24));
      }
      // On the last short accent, deliver the terminal position only in pointerup.
      const [px, py] = mark.at(-1);
      pointer('pointerup', cx + px + (index === marks.length - 1 ? 0.5 : 0), cy + py);
      await sleep(16);
    }
  }
  window.runBenchmark = async (phase) => {
    const w = surface.clientWidth, h = surface.clientHeight;
    if (['ink', 'ink-detail', 'erase-slow', 'select', 'zoom', 'quarter-erase', 'ink-quarter'].includes(phase)) fit();
    const requestedZoom = phase === 'ink-detail' ? 100 : 25;
    if (['quarter-erase', 'ink-quarter', 'ink-detail'].includes(phase)) {
      wheel(w / 2, h / 2, 0, -Math.log(requestedZoom / zoom()) / 0.01, true);
    }
    await sleep(180);
    const scale = zoom();
    const region = ['erase-slow', 'erase-fast', 'quarter-erase'].includes(phase)
      ? inkRegion() : null;
    motions.length = 0;
    frameTimes.length = 0;
    inputFrameTimes.length = 0;
    interruptions.length = 0;
    pendingInput = undefined;
    last = undefined;
    frame = requestAnimationFrame(tick);
    const start = performance.now();
    if (phase.startsWith('idle-')) await sleep(650);
    if (phase === 'ink') {
      toolbar('pen');
      await drag(w * 0.25, h * 0.5, 360, 35, { samples: 4, moves: 120, wave: true });
    }
    if (phase === 'ink-detail' || phase === 'ink-quarter') {
      toolbar('pen');
      await handwritingDetails(w, h);
    }
    if (region) {
      toolbar('eraser');
      const fast = phase === 'erase-fast';
      const span = region.right - region.left;
      await drag(region.left - 2, region.row, span + 4, 0, { samples: fast ? 1 : 4, moves: fast ? 12 : 60 });
    }
    if (phase === 'select') {
      toolbar('selection');
      await drag(0, 0, w - 1, h - 1);
    }
    if (phase === 'transform') await drag(...selectionCenter, 30, 18);
    if (phase === 'scale') await drag(...selectionCorner, 30, 18);
    if (phase.startsWith('undo') || phase.startsWith('redo')) record(() => click(`#${phase.split('-')[0]}`));
    if (['copy', 'paste', 'duplicate'].includes(phase)) {
      const key = { copy: 'c', paste: 'v', duplicate: 'd' }[phase];
      record(() => surface.dispatchEvent(new KeyboardEvent('keydown', {
        key, code: `Key${key.toUpperCase()}`, ctrlKey: true, bubbles: true, cancelable: true,
      })));
    }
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
    if (phase === 'select') {
      const { left, right, top, bottom } = inkRegion(surface.querySelector('.aether-canvas-active'));
      selectionCenter = [(left + right) / 2, (top + bottom) / 2];
      selectionCorner = [left + 4, top + 4];
    }
    let saveMs = null;
    if (['ink', 'ink-detail', 'ink-quarter', 'erase-slow', 'erase-fast', 'transform', 'undo', 'redo', 'quarter-erase',
      'paste', 'duplicate', 'scale', 'undo-scale', 'redo-scale'].includes(phase)) {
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
    return { scale, interactionMs, eventMs: summary(motions), frameMs: summary(frameTimes),
      inputFrameMs: summary(inputFrameTimes), interruptions, saveMs };
  };
}

app.on('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', () => {
    measure(win).catch((error) => { console.error(error); app.exit(1); });
  });
});
require(join(root, 'dist/main/index.js'));
