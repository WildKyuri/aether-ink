import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist');
const watch = process.argv.includes('--watch');

const common = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
  absWorkingDir: root,
};

const targets = [
  {
    ...common,
    entryPoints: ['src/main/index.ts'],
    outfile: 'dist/main/index.js',
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
  },
  {
    ...common,
    entryPoints: ['src/preload/index.ts'],
    outfile: 'dist/preload/index.js',
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
  },
  {
    ...common,
    entryPoints: ['src/renderer/main.ts'],
    outfile: 'dist/renderer/main.js',
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
  },
];

async function copyStatic() {
  await mkdir(resolve(out, 'renderer'), { recursive: true });
  await copyFile(resolve(root, 'src/renderer/index.html'), resolve(out, 'renderer/index.html'));
  await copyFile(resolve(root, 'src/renderer/styles.css'), resolve(out, 'renderer/styles.css'));
}

if (!watch) await rm(out, { recursive: true, force: true });
await copyStatic();
await Promise.all(targets.map((options) => build(options)));

if (watch) {
  console.log('[build] modo watch: los cambios del renderer requieren F5; main/preload, reiniciar.');
} else {
  console.log('[build] listo en dist/');
}
