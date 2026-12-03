export interface ImageEntry {
  /** Absolute resolved path on disk (never exposed to browser or stdout). */
  path: string;
  /** Path-free display filename shown in browser and CLI output. */
  name: string;
}

export interface TabRecord {
  id: string;
  title: string;
  /** Explicit base title before disambiguation (#2, #3...). */
  baseTitle: string;
  ownerKey: string | null;
  explicit: boolean;
  images: ImageEntry[];
  version: string;
  createdAt: number;
  updatedAt: number;
}

export interface PublicImageItem {
  name: string;
}

export interface PublicTab {
  id: string;
  title: string;
  version: string;
  updatedAt: number;
  items: PublicImageItem[];
}

export interface StateSnapshot {
  version: string;
  tabs: PublicTab[];
}

export interface HealthResponse {
  ok: true;
  pid: number;
  port: number;
  host: string;
  startedAt: number;
  tabCount: number;
  imageCount: number;
  clients: number;
  managedBy: 'systemd' | 'self';
}

export interface PublishRequest {
  ownerKey: string;
  explicitTab?: string;
  createNew?: boolean;
  title?: string;
  defaultTitle: string;
  mode: 'replace' | 'append';
  files: string[];
}

export interface PublishResponse {
  ok: true;
  tab: PublicTab;
  port: number;
  urls: string[];
}

export interface OpenRequest {
  ownerKey: string;
  explicitTab?: string;
  createNew?: boolean;
  title?: string;
  defaultTitle: string;
}

export interface OpenResponse {
  ok: true;
  id: string;
  title: string;
  port: number;
  urls: string[];
}

export interface CloseRequest {
  tabId?: string;
  ownerKey?: string;
}

export interface CloseResponse {
  ok: true;
  closed: { id: string; title: string } | null;
}

export interface ControlTabsResponse {
  ok: true;
  port: number;
  tabs: PublicTab[];
  reservedCount: number;
}
