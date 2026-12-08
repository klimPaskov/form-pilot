// Builds the unpacked extension.
//   node build.mjs                 -> dist/ (API key from config.local.json baked in, for private use)
//   node build.mjs --no-key        -> dist/ without a key (safe to publish)
//   node build.mjs --zip           -> also form-pilot.zip and form-pilot.crx
//   node build.mjs --out <dir>     -> build somewhere else (used by the browser tests; never keyed)
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const out = arg('--out') ?? 'dist';

// Optional private key baked into the build so the extension works with zero setup.
const local = fs.existsSync('config.local.json') ? JSON.parse(fs.readFileSync('config.local.json', 'utf8').replace(/^﻿/, '')) : {};
const noKey = process.argv.includes('--no-key') || out !== 'dist';
// "apiKey" is Claude's; "keys" holds any service's, by its id in src/shared/apis.ts; "api" is the one used by default.
const baked = { keys: {} };
if (!noKey) {
  for (const [id, value] of Object.entries({ anthropic: local.apiKey, ...local.keys })) {
    const key = typeof value === 'string' && value.startsWith('env:') ? process.env[value.slice(4)] : value; // "env:NAME" reads an environment variable
    if (typeof key === 'string' && key && !key.endsWith('...')) baked.keys[id] = key;
  }
  if (local.api) baked.api = local.api;
}
const bakedIds = Object.keys(baked.keys).join(', ');

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  minify: true,
  target: 'chrome120',
  define: { __BAKED__: JSON.stringify(baked) },
  logLevel: 'warning',
};
await build({ ...common, entryPoints: ['src/background/index.ts'], outfile: `${out}/background.js`, format: 'esm' });
for (const [entry, file] of [
  ['src/content/index.ts', 'content.js'],
  ['src/popup/popup.ts', 'popup.js'],
  ['src/options/options.ts', 'options.js'],
  ['src/content/touch.ts', 'touch.js'],
  ['src/content/watch.ts', 'watch.js'],
]) {
  await build({ ...common, entryPoints: [entry], outfile: `${out}/${file}`, format: 'iife' });
}
for (const f of ['manifest.json', 'popup/popup.html', 'options/options.html']) fs.copyFileSync(`src/${f}`, `${out}/${f.split('/').pop()}`);

console.log(`${out}: ${bakedIds ? `API key baked in from config.local.json (${bakedIds})` : 'no API key inside'}`);
if (process.argv.includes('--zip') && out === 'dist') {
  fs.rmSync('form-pilot.zip', { force: true });
  // Windows' built-in bsdtar writes a real zip for a .zip name (GNU tar on PATH would not).
  const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'bsdtar';
  execFileSync(tar, ['-a', '-c', '-f', 'form-pilot.zip', '-C', 'dist', ...fs.readdirSync('dist')]);
  // A signed .crx for browsers that install from a file. The key is created on first use and kept
  // locally so the extension ID stays the same between builds.
  const { default: crx3 } = await import('crx3');
  await crx3(fs.readdirSync('dist').map((f) => `dist/${f}`), { keyPath: 'key.pem', crxPath: 'form-pilot.crx' });
  console.log('Wrote form-pilot.zip and form-pilot.crx');
}
