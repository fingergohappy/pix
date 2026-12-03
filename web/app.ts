interface PublicImageItem {
  name: string;
}

interface PublicTab {
  id: string;
  title: string;
  version: string;
  updatedAt: number;
  items: PublicImageItem[];
}

interface StateSnapshot {
  version: string;
  tabs: PublicTab[];
}

type ViewMode = 'fit' | 'auto-tall' | 'auto-wide' | 'actual' | 'custom';
type LongKind = '' | 'tall' | 'wide';

const BGS = [
  { cls: 'bg-auto', label: '自动' },
  { cls: 'bg-checker', label: '棋盘' },
  { cls: 'bg-dark', label: '深底' },
  { cls: 'bg-light', label: '浅底' },
] as const;

const SUN_SVG =
  '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>';
const MOON_SVG = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
const COPY_SVG =
  '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>';
const CHECK_SVG = '<polyline points="20 6 9 17 4 12"/>';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

let tabs: PublicTab[] = [];
let stateVer: string | null = null;
let activeTabId: string | null = null;
let items: PublicImageItem[] = [];
let activeVer: string | null = null;
let idx = 0;

const tabPos: Record<string, number> = {};
const tabVers: Record<string, string> = {};
const unread = new Set<string>();

let natW = 0;
let natH = 0;
let scale = 1;
let curW = 0;
let curH = 0;
let viewMode: ViewMode = 'fit';
let longKind: LongKind = '';

let dragging = false;
let dsx = 0;
let dsy = 0;
let sLeft = 0;
let sTop = 0;

let bgIdx = 0;
let theme: 'light' | 'dark' = 'dark';
let toastTimer: number | null = null;
let toastAction: (() => void) | null = null;
let copyTimer: number | null = null;
let sseConnected = false;

function activeTab(): PublicTab | null {
  return tabs.find((t) => t.id === activeTabId) || null;
}

function showToast(msg: string, onClick: (() => void) | null = null, ms = 1700): void {
  const t = el('toast');
  t.textContent = msg;
  toastAction = onClick;
  t.classList.toggle('clickable', Boolean(onClick));
  t.classList.add('show');
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    t.classList.remove('show', 'clickable');
    toastAction = null;
  }, ms);
}

el('toast').addEventListener('click', () => {
  if (!toastAction) return;
  const fn = toastAction;
  toastAction = null;
  el('toast').classList.remove('show', 'clickable');
  fn();
});

function applyTheme(next: 'light' | 'dark', announce = false): void {
  theme = next;
  document.documentElement.dataset.theme = theme;
  el('theme-ico').innerHTML = theme === 'light' ? SUN_SVG : MOON_SVG;
  el('themelbl').textContent = theme === 'light' ? '浅色' : '深色';
  try {
    localStorage.setItem('pix-theme', theme);
  } catch {
    // ignore storage failures
  }
  if (announce) {
    showToast(theme === 'light' ? '已切换浅色模式' : '已切换深色模式');
  }
}

function initTheme(): void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem('pix-theme') || localStorage.getItem('ig-theme');
  } catch {
    // ignore
  }
  const initial: 'light' | 'dark' =
    saved === 'light' || saved === 'dark'
      ? saved
      : window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
  applyTheme(initial, false);
}

function getViewportBox(): { vw: number; vh: number } {
  const vp = el('viewport');
  const cs = getComputedStyle(vp);
  const vw = Math.max(
    120,
    vp.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 4
  );
  const vh = Math.max(
    120,
    vp.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - 4
  );
  return { vw, vh };
}

function overflowState(): { ox: boolean; oy: boolean; any: boolean } {
  const vp = el('viewport');
  const ox = vp.scrollWidth > vp.clientWidth + 2;
  const oy = vp.scrollHeight > vp.clientHeight + 2;
  return { ox, oy, any: ox || oy };
}

function computeFitScale(): number {
  if (!natW || !natH) return 1;
  const { vw, vh } = getViewportBox();
  const isSvg = (items[idx]?.name || '').toLowerCase().endsWith('.svg');
  const cap = isSvg && Math.max(natW, natH) < 256 ? 4 : 1;
  return Math.min(vw / natW, vh / natH, cap);
}

function updateMeta(): void {
  const meta = el('meta');
  if (!natW || !natH) {
    meta.hidden = true;
    return;
  }
  let text = `${natW} × ${natH}`;
  if (longKind === 'tall') text += ' · 竖长图';
  else if (longKind === 'wide') text += ' · 横长图';
  meta.textContent = text;
  meta.hidden = false;
}

function applyLayout(): void {
  if (!natW || !natH) return;
  const img = el<HTMLImageElement>('img');
  curW = Math.max(1, Math.round(natW * scale));
  curH = Math.max(1, Math.round(natH * scale));
  img.style.width = `${curW}px`;
  img.style.height = `${curH}px`;

  const ov = overflowState();
  el('frame').classList.toggle('pannable', ov.any);
  el('zone-prev').classList.toggle('off', ov.any || items.length <= 1);
  el('zone-next').classList.toggle('off', ov.any || items.length <= 1);

  const isActual = Math.abs(scale - 1) < 0.015;
  el('zfit').classList.toggle('active', viewMode === 'fit');
  el('z100').classList.toggle('active', viewMode === 'actual' || (viewMode === 'custom' && isActual));
  el('zfit').textContent = viewMode === 'fit' ? '适配' : `${Math.round(scale * 100)}%`;
}

function setScale(
  next: number,
  modeName: ViewMode = 'custom',
  anchor: { x: number; y: number } | null = null
): void {
  if (!natW || !natH) return;
  const vp = el('viewport');
  const frame = el('frame');
  const prevW = curW || natW * scale;
  const prevH = curH || natH * scale;
  const ax = anchor ? anchor.x : vp.clientWidth / 2;
  const ay = anchor ? anchor.y : vp.clientHeight / 2;
  const rx = prevW > 0 ? (vp.scrollLeft + ax - frame.offsetLeft) / prevW : 0.5;
  const ry = prevH > 0 ? (vp.scrollTop + ay - frame.offsetTop) / prevH : 0.5;

  scale = Math.min(6, Math.max(0.1, Math.round(next * 1000) / 1000));
  viewMode = modeName;
  applyLayout();

  if (modeName === 'custom' || modeName === 'actual') {
    const nf = el('frame');
    vp.scrollLeft = Math.max(0, nf.offsetLeft + rx * curW - ax);
    vp.scrollTop = Math.max(0, nf.offsetTop + ry * curH - ay);
  } else {
    vp.scrollLeft = 0;
    vp.scrollTop = 0;
  }
}

function setFit(): void {
  if (!natW || !natH) return;
  setScale(computeFitScale(), 'fit');
}

function toggleActual(anchor: { x: number; y: number } | null = null): void {
  if (!natW || !natH) return;
  if (viewMode === 'actual' || Math.abs(scale - 1) < 0.015) {
    setFit();
  } else {
    setScale(1, 'actual', anchor);
  }
}

function initImageLayout(): void {
  const img = el<HTMLImageElement>('img');
  natW = img.naturalWidth || 0;
  natH = img.naturalHeight || 0;
  if (!natW || !natH) {
    img.style.width = '';
    img.style.height = '';
    el('meta').hidden = true;
    return;
  }
  const { vw, vh } = getViewportBox();
  longKind = '';
  if (natH / natW >= 1.65 && natH > vh * 1.15) {
    longKind = 'tall';
    setScale(Math.min(vw / natW, 1), 'auto-tall');
  } else if (natW / natH >= 2.2 && natW > vw * 1.15) {
    longKind = 'wide';
    setScale(Math.min(vh / natH, 1), 'auto-wide');
  } else {
    setScale(computeFitScale(), 'fit');
  }
  updateMeta();
}

function toggleDoubleClickZoom(e: MouseEvent): void {
  if (!natW || !natH) return;
  const vp = el('viewport');
  const rect = vp.getBoundingClientRect();
  const anchor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
  if (viewMode === 'fit') {
    const fit = computeFitScale();
    const target = fit >= 0.95 ? 2 : 1;
    setScale(target, target === 1 ? 'actual' : 'custom', anchor);
  } else {
    setFit();
  }
}

function cycleBg(): void {
  bgIdx = (bgIdx + 1) % BGS.length;
  const f = el('frame');
  BGS.forEach((b) => f.classList.remove(b.cls));
  f.classList.add(BGS[bgIdx].cls);
  el('bglbl').textContent = BGS[bgIdx].label;
  showToast(`图片底色：${BGS[bgIdx].label}`);
}

function syncUrl(): void {
  if (!activeTabId) {
    history.replaceState(null, '', '/');
    return;
  }
  const q = `?tab=${encodeURIComponent(activeTabId)}`;
  const h = items.length ? `#${idx + 1}` : '';
  history.replaceState(null, '', q + h);
}

function imgSrcFor(tab: PublicTab, index: number): string {
  return `/img/${encodeURIComponent(tab.id)}/${index}?v=${encodeURIComponent(tab.version)}`;
}

function show(n: number): void {
  const tab = activeTab();
  const has = Boolean(tab) && items.length > 0;
  el('frame').hidden = !has;
  el('img').hidden = !has;
  el('empty').hidden = has;
  el('empty').textContent = tabs.length
    ? '当前标签页没有图片'
    : '暂无打开的画廊，等待 agent 推送图片…';
  el('dock').hidden = !has;
  el('prev').hidden = items.length <= 1;
  el('next').hidden = items.length <= 1;

  if (!has || !tab) {
    natW = 0;
    natH = 0;
    curW = 0;
    curH = 0;
    longKind = '';
    el('name').textContent = '';
    el('count').textContent = '0 / 0';
    el('meta').hidden = true;
    el('zone-prev').classList.add('off');
    el('zone-next').classList.add('off');
    document.title = tab ? `${tab.title} · pix` : 'pix · Image Gallery';
    syncUrl();
    return;
  }

  idx = (n + items.length) % items.length;
  tabPos[tab.id] = idx;
  natW = 0;
  natH = 0;
  curW = 0;
  curH = 0;
  longKind = '';

  const img = el<HTMLImageElement>('img');
  img.classList.add('loading');
  el('meta').hidden = true;
  el('viewport').scrollLeft = 0;
  el('viewport').scrollTop = 0;
  img.src = imgSrcFor(tab, idx);
  el('name').textContent = items[idx].name;
  el('count').textContent = `${idx + 1} / ${items.length}`;
  document.title = `${items[idx].name} · ${tab.title} · pix`;

  document.querySelectorAll('#thumbs .thumb').forEach((t, k) => {
    t.classList.toggle('on', k === idx);
  });
  const thumb = el('thumbs').children[idx] as HTMLElement | undefined;
  if (thumb) {
    thumb.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }
  syncUrl();
}

function updateLiveBadge(): void {
  el('live-dot').classList.toggle('reconnecting', !sseConnected);
  el('tab-total').textContent = sseConnected ? `${tabs.length} 个画廊` : '重连中…';
}

function renderTabs(): void {
  const wrap = el('tabs');
  wrap.innerHTML = '';
  updateLiveBadge();

  tabs.forEach((tab) => {
    const node = document.createElement('div');
    node.className = `tab${tab.id === activeTabId ? ' on' : ''}`;
    node.setAttribute('role', 'tab');
    node.setAttribute('aria-selected', tab.id === activeTabId ? 'true' : 'false');
    node.title = `${tab.title} (${tab.items.length} 张)`;

    const dot = document.createElement('span');
    dot.className = `t-dot${unread.has(tab.id) ? ' unread' : ''}`;
    node.appendChild(dot);

    const title = document.createElement('span');
    title.className = 't-title';
    title.textContent = tab.title;
    node.appendChild(title);

    const cnt = document.createElement('span');
    cnt.className = 't-cnt';
    cnt.textContent = String(tab.items.length);
    node.appendChild(cnt);

    const cls = document.createElement('button');
    cls.type = 'button';
    cls.className = 't-close';
    cls.title = '关闭标签页';
    cls.setAttribute('aria-label', `关闭 ${tab.title}`);
    cls.innerHTML =
      '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
    cls.onclick = (e) => {
      e.stopPropagation();
      void closeTab(tab.id);
    };
    node.appendChild(cls);

    node.onclick = () => selectTab(tab.id);
    wrap.appendChild(node);
    if (tab.id === activeTabId) {
      node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  });
}

function rebuildThumbs(tab: PublicTab | null): void {
  const thumbs = el('thumbs');
  thumbs.innerHTML = '';
  if (!tab) return;
  tab.items.forEach((it, k) => {
    const btn = document.createElement('button');
    btn.className = 'thumb';
    btn.type = 'button';
    btn.title = `${k + 1}. ${it.name}`;
    const t = document.createElement('img');
    t.loading = 'lazy';
    t.src = imgSrcFor(tab, k);
    t.alt = it.name;
    btn.appendChild(t);
    btn.onclick = () => show(k);
    thumbs.appendChild(btn);
  });
}

function selectTab(id: string | null, initialIdx: number | null = null): void {
  const tab = id ? tabs.find((t) => t.id === id) || null : null;
  if (activeTabId && activeTabId !== id && items.length) {
    tabPos[activeTabId] = idx;
  }
  activeTabId = tab ? tab.id : null;
  if (tab) unread.delete(tab.id);
  items = tab ? tab.items : [];
  activeVer = tab ? tab.version : null;
  renderTabs();
  rebuildThumbs(tab);
  if (!tab) {
    show(0);
    return;
  }
  const saved = initialIdx !== null ? initialIdx : tabPos[tab.id] || 0;
  const clamped = items.length ? Math.min(Math.max(0, saved), items.length - 1) : 0;
  show(clamped);
}

function stepTab(delta: number): void {
  if (tabs.length <= 1) return;
  const currentIdx = tabs.findIndex((t) => t.id === activeTabId);
  const next = (currentIdx + delta + tabs.length) % tabs.length;
  selectTab(tabs[next].id);
}

async function closeTab(id: string): Promise<void> {
  const currentIdx = tabs.findIndex((t) => t.id === id);
  if (currentIdx < 0) return;
  const closedTitle = tabs[currentIdx].title;
  try {
    const r = await fetch(`/api/tabs/${encodeURIComponent(id)}/close`, { method: 'POST' });
    if (!r.ok) return;
    const d = (await r.json()) as StateSnapshot;
    stateVer = d.version;
    tabs = d.tabs;
    unread.delete(id);
    delete tabVers[id];
    delete tabPos[id];
    if (activeTabId === id) {
      const fallback = tabs[Math.min(currentIdx, tabs.length - 1)] || null;
      selectTab(fallback ? fallback.id : null);
    } else {
      renderTabs();
    }
    showToast(`已关闭 ${closedTitle}`);
  } catch {
    showToast('关闭失败');
  }
}

function applyStateSnapshot(d: StateSnapshot): void {
  if (d.version === stateVer) return;
  const first = stateVer === null;
  stateVer = d.version;
  const nextTabs = d.tabs || [];
  let notifyTab: PublicTab | null = null;

  if (!first) {
    for (const t of nextTabs) {
      const prevV = tabVers[t.id];
      if (t.id !== activeTabId && (prevV === undefined || prevV !== t.version)) {
        unread.add(t.id);
        notifyTab = t;
      }
    }
  }

  const aliveIds = new Set(nextTabs.map((t) => t.id));
  for (const k of Object.keys(tabVers)) {
    if (!aliveIds.has(k)) {
      delete tabVers[k];
      unread.delete(k);
    }
  }
  for (const t of nextTabs) {
    tabVers[t.id] = t.version;
  }
  tabs = nextTabs;

  if (first) {
    const qp = new URLSearchParams(location.search).get('tab');
    const chosen = (qp && tabs.find((t) => t.id === qp)) || tabs[0] || null;
    const h = parseInt(location.hash.slice(1), 10);
    selectTab(chosen ? chosen.id : null, h > 0 ? h - 1 : 0);
    return;
  }

  const cur = activeTab();
  if (!cur) {
    selectTab(tabs[0] ? tabs[0].id : null);
    return;
  }
  if (cur.version !== activeVer) {
    selectTab(cur.id, idx);
  } else {
    renderTabs();
  }
  if (notifyTab) {
    const targetId = notifyTab.id;
    showToast(
      `${notifyTab.title} 更新了 ${notifyTab.items.length} 张图 · 点击查看`,
      () => selectTab(targetId),
      3500
    );
  }
}

async function fetchSnapshot(): Promise<void> {
  try {
    const r = await fetch('/api/tabs', { cache: 'no-store' });
    if (!r.ok) return;
    const d = (await r.json()) as StateSnapshot;
    applyStateSnapshot(d);
  } catch {
    // ignore transient network error
  }
}

function connectEvents(): void {
  if (typeof EventSource === 'undefined') {
    void fetchSnapshot();
    window.setInterval(() => void fetchSnapshot(), 3000);
    return;
  }
  const es = new EventSource('/api/events');
  es.addEventListener('open', () => {
    sseConnected = true;
    updateLiveBadge();
  });
  es.addEventListener('state', (e) => {
    sseConnected = true;
    try {
      const data = JSON.parse((e as MessageEvent<string>).data) as StateSnapshot;
      applyStateSnapshot(data);
    } catch {
      // ignore malformed event
    }
  });
  es.addEventListener('error', () => {
    sseConnected = false;
    updateLiveBadge();
  });
  // Lightweight fallback sync when SSE is temporarily disconnected
  window.setInterval(() => {
    if (!sseConnected) void fetchSnapshot();
  }, 15_000);
}

function copyText(s: string): Promise<void> {
  if (navigator.clipboard && window.isSecureContext) {
    return navigator.clipboard.writeText(s);
  }
  return new Promise((resolve, reject) => {
    const ta = document.createElement('textarea');
    ta.value = s;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, s.length);
    const ok = document.execCommand('copy');
    ta.remove();
    if (ok) resolve();
    else reject(new Error('copy failed'));
  });
}

function copyName(): void {
  if (!items.length) return;
  const name = items[idx].name;
  const b = el('copy');
  const lbl = el('copy-lbl');
  const ico = el('copy-ico');

  const setDone = () => {
    b.classList.add('ok');
    lbl.textContent = '已复制';
    ico.innerHTML = CHECK_SVG;
    showToast(`已复制 ${name}`);
    if (copyTimer !== null) window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      b.classList.remove('ok');
      lbl.textContent = '复制名称';
      ico.innerHTML = COPY_SVG;
    }, 1300);
  };

  copyText(name).then(setDone, () => showToast('复制失败，请手动复制'));
}

// Event wiring
el<HTMLImageElement>('img').addEventListener('load', () => {
  el('img').classList.remove('loading');
  initImageLayout();
});
el<HTMLImageElement>('img').addEventListener('error', () => {
  el('img').classList.remove('loading');
});

window.addEventListener('resize', () => {
  if (!natW || !natH) return;
  const { vw, vh } = getViewportBox();
  if (viewMode === 'fit') setScale(computeFitScale(), 'fit');
  else if (viewMode === 'auto-tall') setScale(Math.min(vw / natW, 1), 'auto-tall');
  else if (viewMode === 'auto-wide') setScale(Math.min(vh / natH, 1), 'auto-wide');
  else applyLayout();
});

el('prev').onclick = () => show(idx - 1);
el('zone-prev').onclick = () => show(idx - 1);
el('next').onclick = () => show(idx + 1);
el('zone-next').onclick = () => show(idx + 1);
el('copy').onclick = copyName;
el('name-btn').onclick = copyName;
el('zout').onclick = () => setScale(scale / 1.25, 'custom');
el('zin').onclick = () => setScale(scale * 1.25, 'custom');
el('zfit').onclick = setFit;
el('z100').onclick = () => toggleActual();
el('bgbtn').onclick = cycleBg;
el('themebtn').onclick = () => applyTheme(theme === 'light' ? 'dark' : 'light', true);
el('frame').addEventListener('dblclick', toggleDoubleClickZoom);

el('viewport').addEventListener(
  'wheel',
  (e) => {
    if (!items.length || !natW) return;
    const vp = el('viewport');
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setScale(scale * factor, 'custom', {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
      });
      return;
    }
    const ov = overflowState();
    if (ov.ox && !ov.oy && Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.deltaY !== 0) {
      e.preventDefault();
      vp.scrollLeft += e.deltaY;
      return;
    }
    if (e.shiftKey && ov.ox && e.deltaY !== 0 && e.deltaX === 0) {
      e.preventDefault();
      vp.scrollLeft += e.deltaY;
    }
  },
  { passive: false }
);

el('frame').addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !overflowState().any) return;
  const vp = el('viewport');
  dragging = true;
  dsx = e.clientX;
  dsy = e.clientY;
  sLeft = vp.scrollLeft;
  sTop = vp.scrollTop;
  el('frame').classList.add('dragging');
  e.preventDefault();
});

window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  const vp = el('viewport');
  vp.scrollLeft = sLeft - (e.clientX - dsx);
  vp.scrollTop = sTop - (e.clientY - dsy);
});

window.addEventListener('mouseup', () => {
  if (!dragging) return;
  dragging = false;
  el('frame').classList.remove('dragging');
});

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'h') show(idx - 1);
  else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'l') show(idx + 1);
  else if (e.key === ' ') {
    if (!overflowState().oy) {
      e.preventDefault();
      show(idx + 1);
    }
  } else if (e.key === 'c' || e.key === 'y') copyName();
  else if (e.key === '+' || e.key === '=') setScale(scale * 1.25, 'custom');
  else if (e.key === '-') setScale(scale / 1.25, 'custom');
  else if (e.key === '0') setFit();
  else if (e.key === '1') toggleActual();
  else if (e.key === 'b' || e.key === 'B') cycleBg();
  else if (e.key === 't' || e.key === 'T') applyTheme(theme === 'light' ? 'dark' : 'light', true);
  else if (e.key === '[') stepTab(-1);
  else if (e.key === ']') stepTab(1);
  else if (e.key === 'Home') show(0);
  else if (e.key === 'End') show(items.length - 1);
});

let sx: number | null = null;
let sy: number | null = null;
el('stage').addEventListener(
  'touchstart',
  (e) => {
    if (!overflowState().ox && e.touches.length === 1) {
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
    } else {
      sx = null;
      sy = null;
    }
  },
  { passive: true }
);
el('stage').addEventListener('touchend', (e) => {
  if (sx === null || sy === null) return;
  const dx = e.changedTouches[0].clientX - sx;
  const dy = e.changedTouches[0].clientY - sy;
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.4) {
    show(dx < 0 ? idx + 1 : idx - 1);
  }
  sx = null;
  sy = null;
});

initTheme();
void fetchSnapshot();
connectEvents();
