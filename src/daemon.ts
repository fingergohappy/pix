#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BIND_HOST,
  CONTROL_ENDPOINT,
  DEFAULT_PORT,
  IS_WIN,
  PID_PATH,
  buildTabUrls,
  ensureRuntimeDirs,
  mimeForFilename,
} from './config.js';
import type {
  CloseRequest,
  CloseResponse,
  ControlTabsResponse,
  HealthResponse,
  OpenRequest,
  OpenResponse,
  PublishRequest,
  PublishResponse,
} from './protocol.js';
import { TabStore } from './store.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, 'web');

const startedAt = Date.now();
const managedBy: 'systemd' | 'self' = process.env.INVOCATION_ID ? 'systemd' : 'self';
const store = new TabStore();
const sseClients = new Set<http.ServerResponse>();

let boundPort = DEFAULT_PORT;
let viewerServer: http.Server | null = null;
let controlServer: http.Server | null = null;
let shuttingDown = false;

function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({} as T);
        return;
      }
      try {
        resolve(JSON.parse(text) as T);
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  });
  if (res.req.method !== 'HEAD') {
    res.end(body);
  } else {
    res.end();
  }
}

function sendText(res: http.ServerResponse, code: number, text: string): void {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(code, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(body.length),
    'Cache-Control': 'no-store',
  });
  if (res.req.method !== 'HEAD') {
    res.end(body);
  } else {
    res.end();
  }
}

function broadcastState(): void {
  if (sseClients.size === 0) return;
  const data = JSON.stringify(store.getPublicSnapshot());
  const frame = `event: state\ndata: ${data}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function serveStatic(
  res: http.ServerResponse,
  fileName: string,
  contentType: string
): Promise<void> {
  const full = path.join(WEB_DIR, fileName);
  try {
    const data = await fs.promises.readFile(full);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': String(data.length),
      'Cache-Control': 'no-store',
    });
    if (res.req.method !== 'HEAD') {
      res.end(data);
    } else {
      res.end();
    }
  } catch {
    sendText(res, 404, 'not found');
  }
}

async function handleViewerRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> {
  const method = req.method || 'GET';
  const rawPath = (req.url || '/').split('?', 1)[0];

  if (method === 'GET' || method === 'HEAD') {
    if (rawPath === '/' || rawPath === '/index.html') {
      return serveStatic(res, 'index.html', 'text/html; charset=utf-8');
    }
    if (rawPath === '/assets/style.css') {
      return serveStatic(res, 'style.css', 'text/css; charset=utf-8');
    }
    if (rawPath === '/assets/app.js') {
      return serveStatic(res, 'app.js', 'application/javascript; charset=utf-8');
    }
    if (rawPath === '/api/tabs') {
      return sendJson(res, 200, store.getPublicSnapshot());
    }
    if (rawPath === '/api/events' && method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      sseClients.add(res);
      const data = JSON.stringify(store.getPublicSnapshot());
      res.write(`event: state\ndata: ${data}\n\n`);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }
    if (rawPath.startsWith('/img/')) {
      const parts = rawPath
        .slice(5)
        .split('/')
        .filter((p) => p !== '')
        .map((p) => {
          try {
            return decodeURIComponent(p);
          } catch {
            return p;
          }
        });
      if (parts.length !== 2) {
        return sendText(res, 404, 'not found');
      }
      const [tabId, idxStr] = parts;
      const idx = Number(idxStr);
      const entry = store.getImageFile(tabId, idx);
      if (!entry) {
        return sendText(res, 404, 'not found');
      }
      try {
        const st = await fs.promises.stat(entry.path);
        if (!st.isFile()) {
          return sendText(res, 404, 'not found');
        }
        res.writeHead(200, {
          'Content-Type': mimeForFilename(entry.name),
          'Content-Length': String(st.size),
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "script-src 'none'",
          'X-Content-Type-Options': 'nosniff',
        });
        if (method === 'HEAD') {
          res.end();
          return;
        }
        const stream = fs.createReadStream(entry.path);
        stream.on('error', () => {
          if (!res.headersSent) {
            sendText(res, 404, 'not found');
          } else {
            res.destroy();
          }
        });
        stream.pipe(res);
        return;
      } catch {
        return sendText(res, 404, 'not found');
      }
    }
    return sendText(res, 404, 'not found');
  }

  if (method === 'POST' && rawPath.startsWith('/api/tabs/') && rawPath.endsWith('/close')) {
    req.resume();
    const encodedId = rawPath.slice('/api/tabs/'.length, -'/close'.length);
    let tabId = encodedId;
    try {
      tabId = decodeURIComponent(encodedId);
    } catch {
      // keep raw
    }
    const closed = store.close({ tabId });
    if (!closed) {
      return sendJson(res, 404, { error: 'tab not found' });
    }
    broadcastState();
    return sendJson(res, 200, store.getPublicSnapshot());
  }

  return sendText(res, 405, 'method not allowed');
}

async function handleControlRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> {
  const method = req.method || 'GET';
  const rawPath = (req.url || '/').split('?', 1)[0];

  try {
    if (method === 'GET' && rawPath === '/health') {
      const snap = store.getPublicSnapshot();
      const payload: HealthResponse = {
        ok: true,
        pid: process.pid,
        port: boundPort,
        host: BIND_HOST,
        startedAt,
        tabCount: snap.tabs.length,
        imageCount: store.getImageCount(),
        clients: sseClients.size,
        managedBy,
      };
      return sendJson(res, 200, payload);
    }

    if (method === 'GET' && rawPath === '/tabs') {
      const snap = store.getPublicSnapshot();
      const payload: ControlTabsResponse = {
        ok: true,
        port: boundPort,
        tabs: snap.tabs,
        reservedCount: store.getReservedCount(),
      };
      return sendJson(res, 200, payload);
    }

    if (method === 'POST' && rawPath === '/publish') {
      const body = await readJsonBody<PublishRequest>(req);
      if (!Array.isArray(body.files) || body.files.length === 0) {
        return sendJson(res, 400, { ok: false, error: 'No image files provided' });
      }
      const tab = store.publish(body);
      broadcastState();
      const payload: PublishResponse = {
        ok: true,
        tab,
        port: boundPort,
        urls: buildTabUrls(boundPort, tab.id),
      };
      return sendJson(res, 200, payload);
    }

    if (method === 'POST' && rawPath === '/open') {
      const body = await readJsonBody<OpenRequest>(req);
      const opened = store.open(body);
      const payload: OpenResponse = {
        ok: true,
        id: opened.id,
        title: opened.title,
        port: boundPort,
        urls: buildTabUrls(boundPort, opened.id),
      };
      return sendJson(res, 200, payload);
    }

    if (method === 'POST' && rawPath === '/close') {
      const body = await readJsonBody<CloseRequest>(req);
      const closed = store.close(body);
      if (closed) broadcastState();
      const payload: CloseResponse = { ok: true, closed };
      return sendJson(res, 200, payload);
    }

    if (method === 'POST' && rawPath === '/clear') {
      await readJsonBody(req);
      const cleared = store.clear();
      if (cleared > 0) broadcastState();
      return sendJson(res, 200, { ok: true, cleared });
    }

    if (method === 'POST' && rawPath === '/shutdown') {
      await readJsonBody(req);
      sendJson(res, 200, { ok: true });
      setImmediate(() => void shutdown('control-shutdown'));
      return;
    }

    return sendJson(res, 404, { ok: false, error: 'unknown control endpoint' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return sendJson(res, 500, { ok: false, error: msg });
  }
}

function listenOnPort(server: http.Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

async function bindViewerServer(): Promise<http.Server> {
  const srv = http.createServer((req, res) => {
    void handleViewerRequest(req, res);
  });
  for (let p = DEFAULT_PORT; p < DEFAULT_PORT + 50; p++) {
    try {
      boundPort = await listenOnPort(srv, BIND_HOST, p);
      return srv;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' || code === 'EACCES') {
        continue;
      }
      throw err;
    }
  }
  throw new Error(`Could not bind any port in ${DEFAULT_PORT}..${DEFAULT_PORT + 49}`);
}

async function bindControlServer(): Promise<http.Server> {
  if (!IS_WIN && fs.existsSync(CONTROL_ENDPOINT)) {
    try {
      fs.unlinkSync(CONTROL_ENDPOINT);
    } catch {
      // ignore
    }
  }
  const srv = http.createServer((req, res) => {
    void handleControlRequest(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(CONTROL_ENDPOINT, () => {
      srv.off('error', reject);
      resolve();
    });
  });
  if (!IS_WIN) {
    try {
      fs.chmodSync(CONTROL_ENDPOINT, 0o600);
    } catch {
      // ignore
    }
  }
  return srv;
}

const pingInterval = setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': ping\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 25_000);
pingInterval.unref();

const pruneInterval = setInterval(() => {
  if (store.pruneExpired()) {
    broadcastState();
  }
}, 5 * 60_000);
pruneInterval.unref();

async function shutdown(reason: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(pingInterval);
  clearInterval(pruneInterval);

  for (const res of sseClients) {
    try {
      res.end();
    } catch {
      // ignore
    }
  }
  sseClients.clear();

  const closeSrv = (srv: http.Server | null) =>
    new Promise<void>((resolve) => {
      if (!srv) return resolve();
      srv.close(() => resolve());
    });

  await Promise.all([closeSrv(viewerServer), closeSrv(controlServer)]);

  if (!IS_WIN) {
    try {
      fs.unlinkSync(CONTROL_ENDPOINT);
    } catch {
      // ignore
    }
  }
  try {
    fs.unlinkSync(PID_PATH);
  } catch {
    // ignore
  }
  console.log(`[pix] stopped (${reason})`);
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

async function start(): Promise<void> {
  ensureRuntimeDirs();
  viewerServer = await bindViewerServer();
  controlServer = await bindControlServer();
  try {
    fs.writeFileSync(PID_PATH, `${process.pid}\n`, 'utf8');
  } catch {
    // ignore
  }
  console.log(
    `[pix] listening on http://${BIND_HOST}:${boundPort}/ (control: ${CONTROL_ENDPOINT}, managedBy: ${managedBy})`
  );
}

start().catch((err) => {
  console.error('[pix] fatal:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
