import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'pix');

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pix-test-'));
const stateDir = path.join(tmpBase, 'state');
const cacheDir = path.join(tmpBase, 'cache');
const imgDir = path.join(tmpBase, 'imgs');
fs.mkdirSync(imgDir, { recursive: true });

// Minimal valid 1x1 PNG + SVG fixtures
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const SVG_SAMPLE = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#3b82f6"/></svg>',
  'utf8'
);

const imgA = path.join(imgDir, 'alpha.png');
const imgB = path.join(imgDir, 'beta.png');
const imgC = path.join(imgDir, 'gamma.svg');
const imgD = path.join(imgDir, 'delta.png');
fs.writeFileSync(imgA, PNG_1X1);
fs.writeFileSync(imgB, PNG_1X1);
fs.writeFileSync(imgC, SVG_SAMPLE);
fs.writeFileSync(imgD, PNG_1X1);

const TEST_PORT = 18765;

function makeEnv(extra = {}) {
  const clean = { ...process.env };
  delete clean.ANTIGRAVITY_CONVERSATION_ID;
  delete clean.CLAUDE_SESSION_ID;
  delete clean.CODEX_THREAD_ID;
  delete clean.TMUX_PANE;
  delete clean.KITTY_WINDOW_ID;
  delete clean.WEZTERM_PANE;
  delete clean.ITERM_SESSION_ID;
  delete clean.SSH_TTY;
  delete clean.PIX_TAB;
  return {
    ...clean,
    PIX_STATE_DIR: stateDir,
    PIX_CACHE_DIR: cacheDir,
    PIX_PORT: String(TEST_PORT),
    PIX_NO_SYSTEMD: '1',
    ...extra,
  };
}

async function runPix(args, envExtra = {}) {
  const { stdout, stderr } = await execFileAsync(process.execPath, [BIN, ...args], {
    env: makeEnv(envExtra),
    timeout: 15_000,
  });
  return { stdout, stderr };
}

async function httpReq(method, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: TEST_PORT, path: reqPath, method },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function waitForSseEvent(triggerFn) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for SSE update')), 6000);
    const req = http.get({ host: '127.0.0.1', port: TEST_PORT, path: '/api/events' }, (res) => {
      let buf = '';
      let eventCount = 0;
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        while (buf.includes('\n\n')) {
          const idx = buf.indexOf('\n\n');
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const dataLine = frame
            .split('\n')
            .find((l) => l.startsWith('data: '));
          if (!dataLine) continue;
          eventCount++;
          const parsed = JSON.parse(dataLine.slice(6));
          if (eventCount === 1) {
            triggerFn().catch((err) => {
              clearTimeout(timer);
              req.destroy();
              reject(err);
            });
          } else {
            clearTimeout(timer);
            req.destroy();
            resolve(parsed);
            return;
          }
        }
      });
    });
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  try {
    console.log('1. Testing concurrent cold-start from 3 separate agents...');
    const [r1, r2, r3] = await Promise.all([
      runPix(['show', '--title', 'Agent One', '--json', imgA], {
        ANTIGRAVITY_CONVERSATION_ID: 'conv-1',
      }),
      runPix(['show', '--title', 'Agent Two', '--json', imgB], {
        ANTIGRAVITY_CONVERSATION_ID: 'conv-2',
      }),
      runPix(['show', '--title', 'Agent Three', '--json', imgC], {
        TMUX_PANE: '%99',
      }),
    ]);
    const p1 = JSON.parse(r1.stdout);
    const p2 = JSON.parse(r2.stdout);
    const p3 = JSON.parse(r3.stdout);
    assert.equal(new Set([p1.tab.id, p2.tab.id, p3.tab.id]).size, 3, '3 distinct tabs');
    assert.equal(p1.port, TEST_PORT);

    console.log('2. Testing same-agent seamless tab reuse without --tab...');
    const r1Update = await runPix(['show', '--json', imgB], {
      ANTIGRAVITY_CONVERSATION_ID: 'conv-1',
    });
    const p1Update = JSON.parse(r1Update.stdout);
    assert.equal(p1Update.tab.id, p1.tab.id, 'same agent reuses same tab ID');
    assert.deepEqual(
      p1Update.tab.items.map((x) => x.name),
      ['beta.png']
    );

    console.log('3. Testing pix add (append) and explicit --tab...');
    const r1Add = await runPix(['add', '--json', imgA], {
      ANTIGRAVITY_CONVERSATION_ID: 'conv-1',
    });
    const p1Add = JSON.parse(r1Add.stdout);
    assert.equal(p1Add.tab.id, p1.tab.id);
    assert.deepEqual(
      p1Add.tab.items.map((x) => x.name),
      ['beta.png', 'alpha.png']
    );

    const rExtra = await runPix(['show', '--tab', 'extra', '--title', 'Extra Set', '--json', imgD], {
      ANTIGRAVITY_CONVERSATION_ID: 'conv-1',
    });
    const pExtra = JSON.parse(rExtra.stdout);
    assert.equal(pExtra.tab.id, 'extra');
    assert.notEqual(pExtra.tab.id, p1.tab.id);

    console.log('4. Testing pix open (reserved hidden tab until images arrive)...');
    const rOpen = await runPix(['open', '--tab', 'reserved-slot', '--title', 'Reserved', '--json']);
    const pOpen = JSON.parse(rOpen.stdout);
    assert.equal(pOpen.id, 'reserved-slot');
    const apiBefore = JSON.parse((await httpReq('GET', '/api/tabs')).body.toString('utf8'));
    assert.ok(
      !apiBefore.tabs.some((t) => t.id === 'reserved-slot'),
      'empty pre-opened tab stays hidden in browser'
    );

    console.log('5. Testing real-time SSE push on publish...');
    const sseSnapshot = await waitForSseEvent(async () => {
      await runPix(['show', '--tab', 'reserved-slot', imgC]);
    });
    assert.ok(
      sseSnapshot.tabs.some((t) => t.id === 'reserved-slot' && t.items.length === 1),
      'SSE delivered new tab immediately'
    );

    console.log('6. Testing read-only HTTP security (zero path leakage + CSP headers)...');
    const rawTabsJson = (await httpReq('GET', '/api/tabs')).body.toString('utf8');
    assert.ok(!rawTabsJson.includes(tmpBase), 'no local paths in /api/tabs');
    const imgRes = await httpReq('GET', `/img/${encodeURIComponent('reserved-slot')}/0`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers['content-type'], 'image/svg+xml');
    assert.equal(imgRes.headers['content-security-policy'], "script-src 'none'");
    assert.equal(imgRes.headers['x-content-type-options'], 'nosniff');

    const rootRes = await httpReq('GET', '/');
    assert.equal(rootRes.status, 200);
    const cssRes = await httpReq('GET', '/assets/style.css');
    assert.equal(cssRes.status, 200);
    const jsRes = await httpReq('GET', '/assets/app.js');
    assert.equal(jsRes.status, 200);

    console.log('7. Testing browser POST /api/tabs/:id/close...');
    const closeRes = await httpReq('POST', '/api/tabs/extra/close');
    assert.equal(closeRes.status, 200);
    const afterClose = JSON.parse(closeRes.body.toString('utf8'));
    assert.ok(!afterClose.tabs.some((t) => t.id === 'extra'), 'closed tab removed');

    console.log('8. Testing daemon restart persistence...');
    await runPix(['restart']);
    const afterRestart = JSON.parse((await httpReq('GET', '/api/tabs')).body.toString('utf8'));
    assert.ok(
      afterRestart.tabs.some((t) => t.id === p1.tab.id),
      'tabs persisted across restart'
    );

    console.log('9. Stopping test daemon...');
    await runPix(['stop']);
    const statusAfterStop = await runPix(['status']).then(
      () => 'running',
      () => 'stopped'
    );
    assert.equal(statusAfterStop, 'stopped');

    console.log('10. Testing pix setup & pix uninstall against isolated HOME...');
    const fakeHome = path.join(tmpBase, 'fake-home');
    fs.mkdirSync(path.join(fakeHome, '.claude', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, '.gemini', 'config', 'skills'), { recursive: true });
    await runPix(['setup', '--no-systemd'], { HOME: fakeHome });
    const claudeSkill = path.join(fakeHome, '.claude', 'skills', 'pix', 'SKILL.md');
    const geminiSkill = path.join(fakeHome, '.gemini', 'config', 'skills', 'pix', 'SKILL.md');
    assert.ok(fs.existsSync(claudeSkill), 'claude skill linked by pix setup');
    assert.ok(fs.existsSync(geminiSkill), 'gemini skill linked by pix setup');
    await runPix(['uninstall'], { HOME: fakeHome });
    assert.ok(!fs.existsSync(path.join(fakeHome, '.claude', 'skills', 'pix')), 'claude skill removed');
    assert.ok(
      !fs.existsSync(path.join(fakeHome, '.gemini', 'config', 'skills', 'pix')),
      'gemini skill removed'
    );

    console.log('ALL INTEGRATION TESTS PASSED!');
  } finally {
    await runPix(['stop']).catch(() => {});
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
