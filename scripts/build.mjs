import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist');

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
    entryPoints: ['src/renderer/main.ts', 'src/renderer/input-probe.ts'],
    outdir: 'dist/renderer',
    platform: 'browser',
    format: 'iife',
    target: 'chrome120',
  },
];

async function copyStatic() {
  await mkdir(resolve(out, 'renderer'), { recursive: true });
  await copyFile(resolve(root, 'src/renderer/index.html'), resolve(out, 'renderer/index.html'));
  await copyFile(resolve(root, 'src/renderer/input-probe.html'), resolve(out, 'renderer/input-probe.html'));
  await copyFile(resolve(root, 'src/renderer/styles.css'), resolve(out, 'renderer/styles.css'));
  await copyFile(resolve(root, 'src/renderer/aether-ink.png'), resolve(out, 'renderer/aether-ink.png'));
  for (const font of ['inter', 'plus-jakarta-sans']) {
    const source = resolve(root, 'node_modules', '@fontsource-variable', font);
    await copyFile(resolve(source, 'files', `${font}-latin-wght-normal.woff2`),
      resolve(out, 'renderer', `${font}.woff2`));
    await copyFile(resolve(source, 'LICENSE'), resolve(out, 'renderer', `${font}-LICENSE`));
  }
}

await rm(out, { recursive: true, force: true });
await copyStatic();
await Promise.all(targets.map((options) => build(options)));

console.log('[build] listo en dist/');
