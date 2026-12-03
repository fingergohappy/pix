import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTROL_ENDPOINT,
  IS_WIN,
  LOCK_PATH,
  LOG_FILE,
  PID_PATH,
  SYSTEMD_UNIT,
  ensureRuntimeDirs,
  getSystemdEnv,
} from './config.js';
import type { HealthResponse } from './protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DAEMON_ENTRY = path.join(__dirname, 'daemon.js');

export function requestControl<T = unknown>(
  method: string,
  reqPath: string,
  body: unknown = null,
  timeoutMs = 10_000
): Promise<T> {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const headers: Record<string, string | number> = {};
    if (payload !== null) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request(
      {
        socketPath: CONTROL_ENDPOINT,
        path: reqPath,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            const parsed = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
            if ((res.statusCode ?? 500) >= 400 || parsed.ok === false) {
              const msg =
                typeof parsed.error === 'string'
                  ? parsed.error
                  : `HTTP ${res.statusCode}: ${text}`;
              reject(new Error(msg));
              return;
            }
            resolve(parsed as T);
          } catch {
            reject(
              new Error(`Invalid daemon response (${res.statusCode}): ${text.slice(0, 200)}`)
            );
          }
        });
      }
    );

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error(`Daemon request timed out after ${timeoutMs}ms`));
    });
    if (payload !== null) req.write(payload);
    req.end();
  });
}

export async function getHealth(timeoutMs = 800): Promise<HealthResponse | null> {
  try {
    const res = await requestControl<HealthResponse>('GET', '/health', null, timeoutMs);
    return res && res.ok ? res : null;
  } catch {
    return null;
  }
}

export function systemctlUser(
  args: string[],
  opts: { inherit?: boolean } = {}
): ReturnType<typeof spawnSync> {
  return spawnSync('systemctl', ['--user', ...args], {
    env: getSystemdEnv(),
    encoding: 'utf8',
    stdio: opts.inherit ? 'inherit' : 'pipe',
  });
}

export function hasSystemdService(): boolean {
  if (process.platform !== 'linux') return false;
  if (process.env.PIX_NO_SYSTEMD === '1') return false;
  // When using custom state/cache dirs (e.g. tests), bypass systemd unit
  if (process.env.PIX_STATE_DIR || process.env.PIX_SOCKET) return false;
  const envCheck = systemctlUser(['show-environment']);
  if (envCheck.status !== 0) return false;
  const unitCheck = systemctlUser(['cat', SYSTEMD_UNIT]);
  return unitCheck.status === 0;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireStartLock(timeoutMs = 15_000): Promise<number> {
  ensureRuntimeDirs();
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx', 0o600);
      fs.writeSync(fd, `${process.pid}\n${Date.now()}\n`);
      return fd;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw err;
      // Check for stale lock (> 20s old or dead owner PID)
      try {
        const st = fs.statSync(LOCK_PATH);
        const content = fs.readFileSync(LOCK_PATH, 'utf8').split('\n');
        const ownerPid = Number(content[0]);
        const staleByAge = Date.now() - st.mtimeMs > 20_000;
        const staleByPid = ownerPid > 0 && !isPidAlive(ownerPid);
        if (staleByAge || staleByPid) {
          fs.unlinkSync(LOCK_PATH);
          continue;
        }
      } catch {
        // lock may have just been released
      }
      await sleep(80);
    }
  }
  throw new Error(`Timed out waiting for startup lock: ${LOCK_PATH}`);
}

function releaseStartLock(fd: number): void {
  try {
    fs.closeSync(fd);
  } catch {
    // ignore
  }
  try {
    fs.unlinkSync(LOCK_PATH);
  } catch {
    // ignore
  }
}

async function waitForHealth(maxMs = 10_000): Promise<HealthResponse | null> {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    const h = await getHealth(600);
    if (h) return h;
    await sleep(120);
  }
  return null;
}

function spawnDetachedDaemon(): void {
  ensureRuntimeDirs();
  const logFd = fs.openSync(LOG_FILE, 'a', 0o600);
  const child = spawn(process.execPath, [DAEMON_ENTRY], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: process.env,
    windowsHide: true,
  });
  child.unref();
  try {
    fs.closeSync(logFd);
  } catch {
    // ignore
  }
}

export async function ensureRunning(
  opts: { autoStart?: boolean } = {}
): Promise<HealthResponse> {
  const autoStart = opts.autoStart ?? true;
  const existing = await getHealth(800);
  if (existing) return existing;

  if (!autoStart) {
    throw new Error('pix server is not running. Run "pix start" first.');
  }

  const lockFd = await acquireStartLock();
  try {
    const again = await getHealth(800);
    if (again) return again;

    if (hasSystemdService()) {
      const res = systemctlUser(['start', SYSTEMD_UNIT]);
      if (res.status !== 0) {
        const detail = String(res.stderr || res.stdout || '').trim();
        throw new Error(
          `Failed to start ${SYSTEMD_UNIT} via systemd --user.${detail ? `\n${detail}` : ''}`
        );
      }
    } else {
      spawnDetachedDaemon();
    }

    const health = await waitForHealth(10_000);
    if (!health) {
      throw new Error(
        `pix daemon did not become healthy in time.\nCheck logs with: pix logs`
      );
    }
    return health;
  } finally {
    releaseStartLock(lockFd);
  }
}

export async function stopDaemon(): Promise<{ stopped: boolean; port?: number }> {
  const health = await getHealth(800);
  const useSystemd = hasSystemdService();

  if (useSystemd) {
    const active = systemctlUser(['is-active', '--quiet', SYSTEMD_UNIT]);
    if (active.status === 0) {
      systemctlUser(['stop', SYSTEMD_UNIT]);
      return { stopped: true, port: health?.port };
    }
  }

  if (health) {
    try {
      await requestControl('POST', '/shutdown', {}, 3000);
    } catch {
      // daemon may close socket mid-response
    }
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if (!(await getHealth(300))) break;
      await sleep(100);
    }
    return { stopped: true, port: health.port };
  }

  // Fallback: check PID file
  if (fs.existsSync(PID_PATH)) {
    const pid = Number(fs.readFileSync(PID_PATH, 'utf8').trim());
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // ignore
      }
      return { stopped: true };
    }
    try {
      fs.unlinkSync(PID_PATH);
    } catch {
      // ignore
    }
  }

  return { stopped: false };
}

export async function restartDaemon(): Promise<HealthResponse> {
  if (hasSystemdService()) {
    const res = systemctlUser(['restart', SYSTEMD_UNIT]);
    if (res.status !== 0) {
      const detail = String(res.stderr || res.stdout || '').trim();
      throw new Error(`Failed to restart ${SYSTEMD_UNIT}.${detail ? `\n${detail}` : ''}`);
    }
    const health = await waitForHealth(10_000);
    if (!health) {
      throw new Error('pix daemon restarted, but did not become healthy in time.');
    }
    return health;
  }

  await stopDaemon();
  if (!IS_WIN && fs.existsSync(CONTROL_ENDPOINT)) {
    try {
      fs.unlinkSync(CONTROL_ENDPOINT);
    } catch {
      // ignore
    }
  }
  return ensureRunning({ autoStart: true });
}

export function showLogs(lines = 50): void {
  if (hasSystemdService()) {
    const res = spawnSync(
      'journalctl',
      ['--user', '-u', SYSTEMD_UNIT, '-n', String(lines), '--no-pager'],
      { env: getSystemdEnv(), stdio: 'inherit' }
    );
    if (res.status === 0) return;
  }

  if (!fs.existsSync(LOG_FILE)) {
    console.log('No logs yet.');
    return;
  }
  const content = fs.readFileSync(LOG_FILE, 'utf8');
  const all = content.split('\n');
  const slice = all.slice(-Math.max(1, lines)).join('\n');
  console.log(slice);
}
