/**
 * Start Electron with the Ozone backend this application needs.
 *
 * `--ozone-platform` is read while Chromium initialises, before the app's JavaScript runs, so
 * `app.commandLine.appendSwitch` cannot change the browser's own backend: the switch has to be
 * a real argument. This launcher decides, and the app only reports what it received.
 *
 * Why XWayland by default: Chromium's Wayland backend never binds `zwp_tablet_manager_v2`
 * (checked with `WAYLAND_DEBUG=1` on Electron 33.4.11 / Chromium 130: the connection that owns
 * the window only receives the announcement), and Hyprland does not turn tablet tools into
 * pointer events. The pen therefore never reaches the page, while the mouse keeps working.
 * XWayland exposes the tablet as an XInput2 stylus, which Chromium does read.
 * `AETHER_NATIVE_WAYLAND=1` runs native Wayland again, for testing.
 */
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const hasPlatformArg = args.some(
  (arg) => arg === '--ozone-platform' || arg.startsWith('--ozone-platform='),
);
const wanted = process.env.AETHER_OZONE_PLATFORM?.trim();

let extra = [];
let reason = 'X11 del sistema';
if (hasPlatformArg) {
  reason = 'argumento --ozone-platform';
} else if (wanted) {
  extra = [`--ozone-platform=${wanted}`];
  reason = `AETHER_OZONE_PLATFORM=${wanted}`;
} else if (process.env.WAYLAND_DISPLAY && process.env.AETHER_NATIVE_WAYLAND === '1') {
  extra = ['--ozone-platform=wayland'];
  reason = 'Wayland nativo (AETHER_NATIVE_WAYLAND=1)';
} else if (process.env.WAYLAND_DISPLAY) {
  extra = ['--ozone-platform=x11'];
  reason = 'XWayland: el lápiz no llega en Wayland nativo (AETHER_NATIVE_WAYLAND=1 para comparar)';
}

console.log(`[launch] ${reason}`);
const child = spawn(
  process.execPath,
  [join(root, 'node_modules/electron/cli.js'), root, ...args, ...extra],
  { stdio: 'inherit', env: process.env },
);
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
