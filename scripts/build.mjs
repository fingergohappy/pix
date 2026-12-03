#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TSC_BIN = path.join(
  ROOT,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'tsc.cmd' : 'tsc'
);

if (!fs.existsSync(TSC_BIN)) {
  if (fs.existsSync(path.join(ROOT, 'dist', 'cli.js'))) {
    process.exit(0);
  }
  console.error('Error: typescript not installed. Run "npm install" first.');
  process.exit(1);
}

execFileSync(TSC_BIN, ['-p', path.join(ROOT, 'tsconfig.json')], { stdio: 'inherit' });
execFileSync(TSC_BIN, ['-p', path.join(ROOT, 'tsconfig.web.json')], { stdio: 'inherit' });

const webOut = path.join(ROOT, 'dist', 'web');
fs.mkdirSync(webOut, { recursive: true });
for (const file of ['index.html', 'style.css']) {
  fs.copyFileSync(path.join(ROOT, 'web', file), path.join(webOut, file));
}
