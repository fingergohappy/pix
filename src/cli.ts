import path from 'node:path';
import {
  ensureRunning,
  getHealth,
  requestControl,
  restartDaemon,
  showLogs,
  stopDaemon,
} from './client.js';
import {
  buildTabUrls,
  collectImages,
  resolveOwnerKey,
} from './config.js';
import type {
  CloseResponse,
  ControlTabsResponse,
  OpenResponse,
  PublishResponse,
} from './protocol.js';
import { runSetup, runUninstall } from './setup.js';

interface ParsedArgs {
  flags: Record<string, string | boolean>;
  positional: string[];
}

const VALUE_FLAGS = new Set(['--tab', '-t', '--id', '--title', '--lines', '-n', '--target']);
const BOOL_FLAGS = new Set([
  '--new',
  '--append',
  '--json',
  '--help',
  '-h',
  '--no-systemd',
  '--no-skills',
  '--all',
]);

function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  let i = 0;

  while (i < argv.length) {
    const tok = argv[i];
    if (tok === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (VALUE_FLAGS.has(tok)) {
      const next = argv[i + 1];
      if (next === undefined) {
        throw new Error(`Flag ${tok} requires a value.`);
      }
      const key =
        tok === '-t' || tok === '--id'
          ? 'tab'
          : tok === '-n'
            ? 'lines'
            : tok.replace(/^--/, '');
      flags[key] = next;
      i += 2;
      continue;
    }
    if (BOOL_FLAGS.has(tok)) {
      const key = tok === '-h' ? 'help' : tok.replace(/^--/, '');
      flags[key] = true;
      i += 1;
      continue;
    }
    if (tok.startsWith('-')) {
      throw new Error(`Unknown flag: ${tok}`);
    }
    positional.push(tok);
    i += 1;
  }

  return { flags, positional };
}

function strFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function boolFlag(flags: Record<string, string | boolean>, key: string): boolean {
  return flags[key] === true;
}

function printHelp(): void {
  console.log(`pix — shared multi-agent image gallery server

Usage:
  pix show [options] <image-or-dir...>   Publish/update images in your tab (auto-starts server)
  pix add  [options] <image-or-dir...>   Append images to your tab without replacing
  pix open [options]                     Pre-allocate a tab ID (hidden until images arrive)
  pix tabs [--json]                      List active tabs on the shared server
  pix rm   [tab-id]                      Close a tab (defaults to your own tab; server keeps running)
  pix clear                              Close all tabs (server keeps running)
  pix status [--json]                    Show server status, port, URLs, and tab count
  pix start | stop | restart             Manage the shared background server
  pix logs [-n N]                        Show recent daemon logs
  pix setup [--all] [--no-systemd]       Link agent skills & optional Linux systemd service
  pix uninstall                          Stop daemon and remove linked skills / systemd unit

Options for show / add / open:
  --tab, -t <id>    Explicit tab ID (overrides automatic session/pane binding)
  --new             Always allocate a new tab instead of reusing your default tab
  --title <text>    Human-readable tab title (defaults to current folder name)
  --append          Append images instead of replacing (same as 'pix add')
  --json            Output structured JSON
`);
}

function formatAgo(ts: number): string {
  const diff = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

async function cmdPublish(argv: string[], forceAppend: boolean): Promise<void> {
  const { flags, positional } = parseArgs(argv);
  if (boolFlag(flags, 'help') || positional.length === 0) {
    if (positional.length === 0 && !boolFlag(flags, 'help')) {
      console.error('error: provide at least one image file or directory');
      process.exitCode = 1;
    }
    printHelp();
    return;
  }

  const { files, missing } = collectImages(positional);
  if (missing.length > 0) {
    console.error(`not found: ${missing.join(', ')}`);
  }
  if (files.length === 0) {
    console.error('error: no images found');
    process.exitCode = 1;
    return;
  }

  await ensureRunning({ autoStart: true });
  const cwd = process.cwd();
  const explicitTab = strFlag(flags, 'tab') || process.env.PIX_TAB?.trim() || undefined;
  const res = await requestControl<PublishResponse>('POST', '/publish', {
    ownerKey: resolveOwnerKey(cwd),
    explicitTab,
    createNew: boolFlag(flags, 'new'),
    title: strFlag(flags, 'title'),
    defaultTitle: path.basename(cwd) || 'gallery',
    mode: forceAppend || boolFlag(flags, 'append') ? 'append' : 'replace',
    files,
  });

  if (boolFlag(flags, 'json')) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  // Strictly path-free output for agents to relay to users
  console.log(`tab: ${res.tab.id}`);
  console.log(`title: ${res.tab.title}`);
  for (const url of res.urls) {
    console.log(`url: ${url}`);
  }
  console.log(`images (${res.tab.items.length}):`);
  for (const item of res.tab.items) {
    console.log(`  ${item.name}`);
  }
}

async function cmdOpen(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv);
  await ensureRunning({ autoStart: true });
  const cwd = process.cwd();
  const explicitTab = strFlag(flags, 'tab') || process.env.PIX_TAB?.trim() || undefined;
  const res = await requestControl<OpenResponse>('POST', '/open', {
    ownerKey: resolveOwnerKey(cwd),
    explicitTab,
    createNew: boolFlag(flags, 'new'),
    title: strFlag(flags, 'title'),
    defaultTitle: path.basename(cwd) || 'gallery',
  });

  if (boolFlag(flags, 'json')) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(`tab: ${res.id}`);
  console.log(`title: ${res.title}`);
  for (const url of res.urls) {
    console.log(`url: ${url}`);
  }
}

async function cmdTabs(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv);
  const health = await getHealth();
  if (!health) {
    if (boolFlag(flags, 'json')) {
      console.log(JSON.stringify({ ok: false, running: false, tabs: [] }));
    } else {
      console.log('pix server is not running.');
    }
    return;
  }
  const res = await requestControl<ControlTabsResponse>('GET', '/tabs');
  if (boolFlag(flags, 'json')) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (res.tabs.length === 0) {
    console.log('No active tabs.');
    return;
  }
  console.log(`tabs (${res.tabs.length}) on port ${res.port}:`);
  for (const t of res.tabs) {
    console.log(`  [${t.id}] ${t.title} — ${t.items.length} images (${formatAgo(t.updatedAt)})`);
  }
}

async function cmdRm(argv: string[]): Promise<void> {
  const { flags, positional } = parseArgs(argv);
  const health = await getHealth();
  if (!health) {
    console.log('pix server is not running.');
    return;
  }
  const tabId = positional[0] || strFlag(flags, 'tab');
  const res = await requestControl<CloseResponse>('POST', '/close', {
    tabId,
    ownerKey: tabId ? undefined : resolveOwnerKey(process.cwd()),
  });
  if (boolFlag(flags, 'json')) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (!res.closed) {
    console.log('No matching tab found.');
    return;
  }
  console.log(`closed tab [${res.closed.id}] ${res.closed.title}`);
}

async function cmdClear(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv);
  const health = await getHealth();
  if (!health) {
    console.log('pix server is not running.');
    return;
  }
  const res = await requestControl<{ ok: true; cleared: number }>('POST', '/clear', {});
  if (boolFlag(flags, 'json')) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  console.log(`cleared ${res.cleared} tab(s)`);
}

async function cmdStatus(argv: string[]): Promise<void> {
  const { flags } = parseArgs(argv);
  const health = await getHealth();
  if (!health) {
    if (boolFlag(flags, 'json')) {
      console.log(JSON.stringify({ ok: false, running: false }));
    } else {
      console.log('pix server is not running');
    }
    process.exitCode = 1;
    return;
  }
  const urls = buildTabUrls(health.port);
  if (boolFlag(flags, 'json')) {
    console.log(JSON.stringify({ ...health, urls }, null, 2));
    return;
  }
  console.log(`status: running (pid ${health.pid}, ${health.managedBy})`);
  console.log(`port: ${health.port}`);
  console.log(`tabs: ${health.tabCount} (${health.imageCount} images, ${health.clients} browser(s) connected)`);
  for (const url of urls) {
    console.log(`url: ${url}`);
  }
}

export async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp();
    return;
  }

  switch (cmd) {
    case 'show':
      await cmdPublish(rest, false);
      return;
    case 'add':
      await cmdPublish(rest, true);
      return;
    case 'open':
      await cmdOpen(rest);
      return;
    case 'tabs':
    case 'list':
    case 'ls':
      await cmdTabs(rest);
      return;
    case 'rm':
    case 'close':
      await cmdRm(rest);
      return;
    case 'clear':
      await cmdClear(rest);
      return;
    case 'status':
      await cmdStatus(rest);
      return;
    case 'start': {
      const h = await ensureRunning({ autoStart: true });
      console.log(`pix started (pid ${h.pid}, port ${h.port}, ${h.managedBy})`);
      for (const u of buildTabUrls(h.port)) {
        console.log(`url: ${u}`);
      }
      return;
    }
    case 'stop': {
      const res = await stopDaemon();
      console.log(
        res.stopped
          ? `pix stopped${res.port ? ` (port ${res.port})` : ''}`
          : 'pix server is not running'
      );
      return;
    }
    case 'restart': {
      const h = await restartDaemon();
      console.log(`pix restarted (pid ${h.pid}, port ${h.port}, ${h.managedBy})`);
      return;
    }
    case 'logs': {
      const { flags } = parseArgs(rest);
      const lines = Number(strFlag(flags, 'lines') || 50);
      showLogs(Number.isFinite(lines) && lines > 0 ? lines : 50);
      return;
    }
    case 'setup': {
      const { flags } = parseArgs(rest);
      if (boolFlag(flags, 'help')) {
        printHelp();
        return;
      }
      await runSetup({
        noSystemd: boolFlag(flags, 'no-systemd'),
        noSkills: boolFlag(flags, 'no-skills'),
        allSkills: boolFlag(flags, 'all'),
        targetDir: strFlag(flags, 'target'),
      });
      return;
    }
    case 'uninstall': {
      await runUninstall();
      return;
    }
    default:
      console.error(`Unknown command: ${cmd}`);
      printHelp();
      process.exitCode = 1;
  }
}
