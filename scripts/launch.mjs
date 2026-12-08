/**
 * Pass Ozone overrides before Chromium initialises; setting the switch in main is too late.
 */
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const probe = args.includes('--input-probe');
const hasPlatformArg = args.some(
  (arg) => arg === '--ozone-platform' || arg.startsWith('--ozone-platform='),
);
const wanted = process.env.AETHER_OZONE_PLATFORM?.trim();

let extra = [];
let reason = 'backend automático de Electron';
if (hasPlatformArg) {
  reason = 'argumento --ozone-platform';
} else if (wanted) {
  extra = [`--ozone-platform=${wanted}`];
  reason = `AETHER_OZONE_PLATFORM=${wanted}`;
} else if (process.env.WAYLAND_DISPLAY && process.env.AETHER_NATIVE_WAYLAND === '1') {
  extra = ['--ozone-platform=wayland'];
  reason = 'Wayland nativo (AETHER_NATIVE_WAYLAND=1)';
}

console.log(`[launch] ${reason}`);
const child = spawn(
  process.execPath,
  [
    join(root, 'node_modules/electron/cli.js'),
    probe ? join(root, 'scripts/input-probe.cjs') : root,
    ...args.filter((arg) => arg !== '--input-probe'),
    ...extra,
  ],
  { stdio: 'inherit', env: process.env },
);
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
