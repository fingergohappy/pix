import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const IS_WIN = process.platform === 'win32';
export const HOME = os.homedir();
export const UID = typeof process.getuid === 'function' ? process.getuid() : 1000;

function resolveStateDir(): string {
  if (process.env.PIX_STATE_DIR && process.env.PIX_STATE_DIR.trim()) {
    return path.resolve(process.env.PIX_STATE_DIR.trim());
  }
  if (IS_WIN) {
    return path.join(os.tmpdir(), 'pix');
  }
  const xdg = process.env.XDG_RUNTIME_DIR?.trim();
  if (xdg) {
    return path.join(xdg, 'pix');
  }
  // Keep path short (< 104 bytes) for macOS Unix domain sockets
  return path.join('/tmp', `pix-${UID}`);
}

function resolveCacheDir(): string {
  if (process.env.PIX_CACHE_DIR && process.env.PIX_CACHE_DIR.trim()) {
    return path.resolve(process.env.PIX_CACHE_DIR.trim());
  }
  const xdgCache = process.env.XDG_CACHE_HOME?.trim();
  if (xdgCache) {
    return path.join(xdgCache, 'pix');
  }
  return path.join(HOME, '.cache', 'pix');
}

export const STATE_DIR = resolveStateDir();
export const CACHE_DIR = resolveCacheDir();

export const CONTROL_ENDPOINT = process.env.PIX_SOCKET?.trim()
  ? process.env.PIX_SOCKET.trim()
  : IS_WIN
    ? `\\\\.\\pipe\\pix-daemon-${os.userInfo().username || 'user'}`
    : path.join(STATE_DIR, 'daemon.sock');

export const LOCK_PATH = path.join(STATE_DIR, 'start.lock');
export const PID_PATH = path.join(STATE_DIR, 'daemon.pid');
export const TABS_FILE = path.join(CACHE_DIR, 'tabs.json');
export const LOG_FILE = path.join(CACHE_DIR, 'daemon.log');

export const DEFAULT_PORT = Number(process.env.PIX_PORT || 8765);
export const BIND_HOST = process.env.PIX_HOST || '0.0.0.0';
export const TAB_TTL_MS = (() => {
  const raw = process.env.PIX_TTL_HOURS;
  const hours = raw === undefined || raw === '' ? 24 : Number(raw);
  return Number.isFinite(hours) && hours > 0 ? hours * 3600_000 : 0;
})();
export const MAX_TABS = Math.max(1, Number(process.env.PIX_MAX_TABS || 30));

export const SYSTEMD_UNIT = 'pix.service';

export const IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.bmp',
  '.avif',
  '.ico',
  '.tif',
  '.tiff',
]);

export const MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
};

export function mimeForFilename(name: string): string {
  const ext = path.extname(name).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

export function ensureRuntimeDirs(): void {
  if (!fs.existsSync(STATE_DIR)) {
    fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  }
  if (!IS_WIN) {
    try {
      fs.chmodSync(STATE_DIR, 0o700);
    } catch {
      // ignore if owned/restricted
    }
  }
  if (!fs.existsSync(CACHE_DIR)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
  }
}

export function getSystemdEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (!IS_WIN) {
    if (!env.XDG_RUNTIME_DIR) {
      env.XDG_RUNTIME_DIR = `/run/user/${UID}`;
    }
    if (!env.DBUS_SESSION_BUS_ADDRESS) {
      env.DBUS_SESSION_BUS_ADDRESS = `unix:path=/run/user/${UID}/bus`;
    }
  }
  return env;
}

/**
 * Resolve a stable owner identity for the calling agent/terminal so repeated
 * `pix show` invocations reuse the same tab without needing to remember an ID.
 */
export function resolveOwnerKey(cwd: string): string {
  const env = process.env;
  if (env.ANTIGRAVITY_CONVERSATION_ID?.trim()) {
    return `agy:${env.ANTIGRAVITY_CONVERSATION_ID.trim()}`;
  }
  if (env.CLAUDE_SESSION_ID?.trim()) {
    return `claude:${env.CLAUDE_SESSION_ID.trim()}`;
  }
  if (env.CODEX_THREAD_ID?.trim()) {
    return `codex:${env.CODEX_THREAD_ID.trim()}`;
  }
  if (env.TMUX_PANE?.trim()) {
    return `tmux:${env.TMUX_PANE.trim().replace(/^%/, '')}`;
  }
  if (env.KITTY_WINDOW_ID?.trim()) {
    return `kitty:${env.KITTY_WINDOW_ID.trim()}`;
  }
  if (env.WEZTERM_PANE?.trim()) {
    return `wezterm:${env.WEZTERM_PANE.trim()}`;
  }
  if (env.ITERM_SESSION_ID?.trim()) {
    return `iterm:${env.ITERM_SESSION_ID.trim()}`;
  }
  if (env.SSH_TTY?.trim()) {
    return `tty:${path.basename(env.SSH_TTY.trim())}`;
  }
  return `cwd:${path.resolve(cwd)}`;
}

function ipToInt(ip: string): number {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return -1;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr(ipInt: number, base: string, bits: number): boolean {
  const baseInt = ipToInt(base);
  if (ipInt < 0 || baseInt < 0) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

function ipPriority(ip: string): number {
  const n = ipToInt(ip);
  // RFC1918 LAN first
  if (inCidr(n, '192.168.0.0', 16) || inCidr(n, '10.0.0.0', 8) || inCidr(n, '172.16.0.0', 12)) {
    return 0;
  }
  // Tailscale / CGNAT next
  if (inCidr(n, '100.64.0.0', 10)) {
    return 1;
  }
  return 2;
}

const SKIP_IFACE_PREFIXES = ['lo', 'docker', 'br-', 'veth', 'virbr', 'cni', 'flannel', 'kube'];

/**
 * Pure cross-platform LAN & Tailscale IPv4 discovery via os.networkInterfaces().
 */
export function getLanIps(): string[] {
  const ifaces = os.networkInterfaces();
  const seen = new Set<string>();
  const out: string[] = [];

  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    const lower = name.toLowerCase();
    if (SKIP_IFACE_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(prefix))) {
      continue;
    }
    for (const info of list) {
      const fam = String(info.family);
      if (fam !== 'IPv4' && fam !== '4') continue;
      if (info.internal) continue;
      const ip = info.address;
      const n = ipToInt(ip);
      if (n < 0) continue;
      // Exclude loopback, link-local, and fake-ip TUN ranges (198.18.0.0/15)
      if (
        inCidr(n, '127.0.0.0', 8) ||
        inCidr(n, '169.254.0.0', 16) ||
        inCidr(n, '198.18.0.0', 15)
      ) {
        continue;
      }
      if (!seen.has(ip)) {
        seen.add(ip);
        out.push(ip);
      }
    }
  }

  out.sort((a, b) => ipPriority(a) - ipPriority(b));
  return out;
}

export function buildTabUrls(port: number, tabId?: string): string[] {
  const suffix = tabId ? `/?tab=${encodeURIComponent(tabId)}` : '/';
  const urls = getLanIps().map((ip) => `http://${ip}:${port}${suffix}`);
  urls.push(`http://localhost:${port}${suffix}`);
  return urls;
}

function expandHome(raw: string): string {
  if (raw === '~') return HOME;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) {
    return path.join(HOME, raw.slice(2));
  }
  return raw;
}

export function collectImages(rawPaths: string[]): { files: string[]; missing: string[] } {
  const collected: string[] = [];
  const missing: string[] = [];

  for (const raw of rawPaths) {
    const expanded = expandHome(raw);
    let stat: fs.Stats | null = null;
    try {
      stat = fs.statSync(expanded);
    } catch {
      missing.push(path.basename(raw) || raw);
      continue;
    }

    if (stat.isDirectory()) {
      const entries = fs
        .readdirSync(expanded, { withFileTypes: true })
        .filter((d) => {
          if (d.isFile()) return IMAGE_EXTS.has(path.extname(d.name).toLowerCase());
          if (d.isSymbolicLink()) {
            try {
              const target = fs.statSync(path.join(expanded, d.name));
              return target.isFile() && IMAGE_EXTS.has(path.extname(d.name).toLowerCase());
            } catch {
              return false;
            }
          }
          return false;
        })
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
      for (const entry of entries) {
        collected.push(path.join(expanded, entry.name));
      }
    } else if (stat.isFile()) {
      collected.push(expanded);
    } else {
      missing.push(path.basename(raw) || raw);
    }
  }

  const seen = new Set<string>();
  const files: string[] = [];
  for (const f of collected) {
    let resolved: string;
    try {
      resolved = fs.realpathSync(f);
    } catch {
      resolved = path.resolve(f);
    }
    if (!seen.has(resolved)) {
      seen.add(resolved);
      files.push(resolved);
    }
  }

  return { files, missing };
}
