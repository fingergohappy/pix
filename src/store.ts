import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CACHE_DIR, MAX_TABS, TAB_TTL_MS, TABS_FILE } from './config.js';
import type {
  CloseRequest,
  ImageEntry,
  OpenRequest,
  PublicTab,
  PublishRequest,
  StateSnapshot,
  TabRecord,
} from './protocol.js';

interface PersistedState {
  seq: number;
  tabs: TabRecord[];
}

function fileSig(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${filePath}:${Math.trunc(st.mtimeMs)}`;
  } catch {
    return `${filePath}:0`;
  }
}

function computeTabVersion(images: ImageEntry[]): string {
  const input = images.map((img) => `${img.name}|${fileSig(img.path)}`).join('\n');
  return crypto.createHash('sha1').update(input).digest('hex').slice(0, 10);
}

function slugifyAscii(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

function buildImageEntries(resolvedPaths: string[]): ImageEntry[] {
  const counts = new Map<string, number>();
  return resolvedPaths.map((filePath) => {
    const base = path.basename(filePath);
    const seen = (counts.get(base) || 0) + 1;
    counts.set(base, seen);
    if (seen === 1) {
      return { path: filePath, name: base };
    }
    const ext = path.extname(base);
    const stem = ext ? base.slice(0, -ext.length) : base;
    return { path: filePath, name: `${stem} (${seen})${ext}` };
  });
}

export class TabStore {
  private tabs: TabRecord[] = [];
  private seq = 1;

  constructor(private readonly persistPath: string = TABS_FILE) {
    this.load();
  }

  private load(): void {
    if (!fs.existsSync(this.persistPath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.persistPath, 'utf8')) as Partial<PersistedState>;
      if (typeof raw.seq === 'number' && Number.isFinite(raw.seq) && raw.seq >= 1) {
        this.seq = Math.trunc(raw.seq);
      }
      if (Array.isArray(raw.tabs)) {
        const loaded: TabRecord[] = [];
        for (const t of raw.tabs) {
          if (!t || typeof t.id !== 'string' || typeof t.title !== 'string') continue;
          const validPaths = Array.isArray(t.images)
            ? t.images
                .map((img) => (typeof img?.path === 'string' ? img.path : ''))
                .filter((p) => p && fs.existsSync(p))
            : [];
          const images = buildImageEntries(validPaths);
          loaded.push({
            id: t.id,
            title: t.title,
            baseTitle: typeof t.baseTitle === 'string' && t.baseTitle ? t.baseTitle : t.title,
            ownerKey: typeof t.ownerKey === 'string' ? t.ownerKey : null,
            explicit: Boolean(t.explicit),
            images,
            version: computeTabVersion(images),
            createdAt: typeof t.createdAt === 'number' ? t.createdAt : Date.now(),
            updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : Date.now(),
          });
        }
        this.tabs = loaded;
        this.pruneExpired();
      }
    } catch {
      this.tabs = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.persistPath) || CACHE_DIR, { recursive: true, mode: 0o700 });
      const tmp = `${this.persistPath}.tmp.${process.pid}`;
      const data: PersistedState = { seq: this.seq, tabs: this.tabs };
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // best effort persistence
    }
  }

  private hasId(id: string): boolean {
    return this.tabs.some((t) => t.id === id);
  }

  private allocateId(hint?: string): string {
    const slug = hint ? slugifyAscii(hint) : '';
    if (slug && !this.hasId(slug)) {
      return slug;
    }
    if (slug) {
      let n = 2;
      while (this.hasId(`${slug}-${n}`)) n++;
      return `${slug}-${n}`;
    }
    while (this.hasId(`t${this.seq}`)) {
      this.seq++;
    }
    return `t${this.seq++}`;
  }

  private deterministicExplicitId(raw: string): string {
    const slug = slugifyAscii(raw);
    if (slug) return slug;
    const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 6);
    return `tab-${hash}`;
  }

  private disambiguateTitle(baseTitle: string, excludeId?: string): string {
    const existing = new Set(
      this.tabs.filter((t) => t.id !== excludeId).map((t) => t.title)
    );
    if (!existing.has(baseTitle)) return baseTitle;
    let n = 2;
    while (existing.has(`${baseTitle} #${n}`)) n++;
    return `${baseTitle} #${n}`;
  }

  private enforceCapacity(): void {
    while (this.tabs.length > MAX_TABS) {
      // Evict oldest updated tab
      let oldestIdx = 0;
      for (let idx = 1; idx < this.tabs.length; idx++) {
        if (this.tabs[idx].updatedAt < this.tabs[oldestIdx].updatedAt) {
          oldestIdx = idx;
        }
      }
      this.tabs.splice(oldestIdx, 1);
    }
  }

  pruneExpired(now: number = Date.now()): boolean {
    if (TAB_TTL_MS <= 0) return false;
    const before = this.tabs.length;
    this.tabs = this.tabs.filter((t) => now - t.updatedAt <= TAB_TTL_MS);
    if (this.tabs.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  private resolveOrCreateTab(opts: {
    ownerKey: string;
    explicitTab?: string;
    createNew?: boolean;
    title?: string;
    defaultTitle: string;
  }): TabRecord {
    const now = Date.now();
    const explicitRaw = opts.explicitTab?.trim();
    const explicitTitle = opts.title?.trim();

    if (explicitRaw) {
      const id = this.deterministicExplicitId(explicitRaw);
      const existing = this.tabs.find((t) => t.id === id);
      if (existing) {
        if (explicitTitle) {
          existing.baseTitle = explicitTitle;
          existing.title = explicitTitle;
        }
        existing.updatedAt = now;
        return existing;
      }
      const baseTitle = explicitTitle || explicitRaw;
      const tab: TabRecord = {
        id,
        title: baseTitle,
        baseTitle,
        ownerKey: null,
        explicit: true,
        images: [],
        version: 'empty',
        createdAt: now,
        updatedAt: now,
      };
      this.tabs.push(tab);
      this.enforceCapacity();
      return tab;
    }

    if (!opts.createNew) {
      const owned = this.tabs.find((t) => !t.explicit && t.ownerKey === opts.ownerKey);
      if (owned) {
        if (explicitTitle) {
          owned.baseTitle = explicitTitle;
          owned.title = this.disambiguateTitle(explicitTitle, owned.id);
        }
        owned.updatedAt = now;
        return owned;
      }
    }

    const baseTitle = explicitTitle || opts.defaultTitle || 'gallery';
    const id = this.allocateId(baseTitle);
    const title = this.disambiguateTitle(baseTitle);
    const tab: TabRecord = {
      id,
      title,
      baseTitle,
      ownerKey: opts.createNew ? null : opts.ownerKey,
      explicit: Boolean(opts.createNew),
      images: [],
      version: 'empty',
      createdAt: now,
      updatedAt: now,
    };
    this.tabs.push(tab);
    this.enforceCapacity();
    return tab;
  }

  open(req: OpenRequest): { id: string; title: string } {
    this.pruneExpired();
    const tab = this.resolveOrCreateTab(req);
    this.save();
    return { id: tab.id, title: tab.title };
  }

  publish(req: PublishRequest): PublicTab {
    this.pruneExpired();
    const tab = this.resolveOrCreateTab(req);
    const resolved = req.files.map((f) => {
      try {
        return fs.realpathSync(f);
      } catch {
        return path.resolve(f);
      }
    });

    let nextPaths: string[];
    if (req.mode === 'append' && tab.images.length > 0) {
      const seen = new Set(tab.images.map((img) => img.path));
      nextPaths = tab.images.map((img) => img.path);
      for (const p of resolved) {
        if (!seen.has(p)) {
          seen.add(p);
          nextPaths.push(p);
        }
      }
    } else {
      const seen = new Set<string>();
      nextPaths = [];
      for (const p of resolved) {
        if (!seen.has(p)) {
          seen.add(p);
          nextPaths.push(p);
        }
      }
    }

    tab.images = buildImageEntries(nextPaths);
    tab.version = computeTabVersion(tab.images);
    tab.updatedAt = Date.now();
    this.save();
    return this.toPublic(tab);
  }

  close(req: CloseRequest): { id: string; title: string } | null {
    let idx = -1;
    if (req.tabId?.trim()) {
      const raw = req.tabId.trim();
      idx = this.tabs.findIndex((t) => t.id === raw);
      if (idx < 0) {
        const det = this.deterministicExplicitId(raw);
        idx = this.tabs.findIndex((t) => t.id === det);
      }
    } else if (req.ownerKey?.trim()) {
      idx = this.tabs.findIndex((t) => !t.explicit && t.ownerKey === req.ownerKey);
    }

    if (idx < 0) return null;
    const [removed] = this.tabs.splice(idx, 1);
    this.save();
    return { id: removed.id, title: removed.title };
  }

  clear(): number {
    const count = this.tabs.length;
    this.tabs = [];
    this.save();
    return count;
  }

  private toPublic(tab: TabRecord): PublicTab {
    return {
      id: tab.id,
      title: tab.title,
      version: tab.version,
      updatedAt: tab.updatedAt,
      items: tab.images.map((img) => ({ name: img.name })),
    };
  }

  getPublicSnapshot(): StateSnapshot {
    const visible = this.tabs.filter((t) => t.images.length > 0).map((t) => this.toPublic(t));
    const sig = visible.map((t) => `${t.id}:${t.title}:${t.version}`).join('\n');
    const version = crypto.createHash('sha1').update(sig).digest('hex').slice(0, 10);
    return { version, tabs: visible };
  }

  getReservedCount(): number {
    return this.tabs.filter((t) => t.images.length === 0).length;
  }

  getImageCount(): number {
    return this.tabs.reduce((acc, t) => acc + t.images.length, 0);
  }

  getImageFile(tabId: string, index: number): ImageEntry | null {
    if (!Number.isInteger(index) || index < 0) return null;
    const tab = this.tabs.find((t) => t.id === tabId);
    if (!tab || index >= tab.images.length) return null;
    return tab.images[index];
  }
}
