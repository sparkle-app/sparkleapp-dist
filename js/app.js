/**
 * Sparkle — Editorial Zero-Server Analytics Application (v3.50.0)
 * Powered by Rust WebAssembly (SparkleEngine), Interactive BI Charts, Level 2 WebGPU LLM & Multi-Provider AI.
 */

import {
  initWasmEngine,
  isWasmReady,
  getWasmEngine,
  runWasmRiskMatrix
} from './wasm_loader.js?v=3.58.28';

import {
  getCurrentDataset,
  getCurrentFileName,
  fetchSampleAsUint8Array
} from './excel_handler.js?v=3.58.28';

import {
  datasetStore,
  formatBytes,
  formatDefaultDatasetName
} from './dataset_store.js?v=3.58.28';

import {
  esc,
  setSafeHtml,
  closePopupMenu,
  setupPopupMenu
} from './ui_helpers.js?v=3.58.28';

import {
  getBundleCategories,
  getBundleYears
} from './bi_utils.js?v=3.58.28';

import { initFrameworkView } from './framework_view.js?v=3.58.28';

'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let riskStore = null;

/* ==========================================================================
   Navigation Definition
   ========================================================================== */
const NAV = [
  ['', [['home', 'Главная', 'M2 7.5 8 2l6 5.5V14H2z']]],
  ['Стратегическая сессия', [
    ['framework', 'Фреймворк', 'M2 2h12v12H2zM2 6h12M6 6v8'],
    ['analytics', 'Аналитика компании', 'M3 13V8M8 13V3M13 13V6'],
    ['dashboard', 'Дашборд', 'M2 2h5v5H2zM9 2h5v3H9zM9 7h5v7H9zM2 9h5v5H2z', 'sub'],
    ['rice', 'Приоритизация (RICE)', 'M2 4h12M2 8h8M2 12h5M12 10l2 2-2 2']
  ]],
  ['Риск-менеджмент', [
    ['risk-framework', 'Фреймворк и аналитика', 'M2 2h12v12H2zM2 6h12M6 6v8'],
    ['risk-map', 'Карта рисков', 'M2 2h12v12H2zM6 2v12M10 2v12M2 6h12M2 10h12']
  ]],
  ['Управление ростом выручки', [
    ['market-prep', 'Аналитика рынка', 'M3 13V8M8 13V3M13 13V6'],
    ['market', 'Дашборд', 'M2 2h5v5H2zM9 2h5v3H9zM9 7h5v7H9zM2 9h5v5H2z', 'sub'],
    ['attributes', 'Выделение атрибутов', 'M2 8.5V2h6.5L14 7.5 8.5 13zM5.5 5.5h.01']
  ]]
];

const ALL = {};
NAV.forEach((g) => g[1].forEach((i) => { ALL[i[0]] = [i[1], g[0]]; }));

const ic = (d) => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const subArrowIc = `<svg class="it-sub-arrow" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5v6a2 2 0 0 0 2 2h6.5m-3-3 3 3-3 3"/></svg>`;

setSafeHtml($('#nav'), NAV.map((g, idx) =>
  `<div class="nav-group${idx > 0 ? ' nav-group-sec' : ''}">${g[0] ? `<div class="gl">${g[0]}</div>` : ''}<div class="nav-items">${g[1].map((i) => {
    const isSub = i[3] === 'sub';
    const ttl = isSub ? `${i[1]} (${i[0] === 'market' ? 'зависит от «Аналитика рынка»' : 'зависит от «Аналитика компании»'})` : i[1];
    return `<a class="it${isSub ? ' it-sub' : ''}" href="#${i[0]}" data-id="${i[0]}" title="${ttl}">${isSub ? subArrowIc : ''}${ic(i[2])}<span>${i[1]}</span></a>`;
  }).join('')}</div></div>`
).join(''));

/* ==========================================================================
   Theme Toggle & Live Storage Sync (Light Default + Meta Color-Scheme)
   ========================================================================== */
const themeMeta = $('meta[name="color-scheme"]');
const themeBtn = $('#theme-btn');

function isDarkMode() {
  if (themeMeta && (themeMeta.content === 'dark' || themeMeta.content === 'light')) {
    return themeMeta.content === 'dark';
  }
  return document.documentElement.getAttribute('data-theme') === 'dark';
}

function syncThemeButtonUi() {
  if (!themeBtn) return;
  const dark = isDarkMode();
  themeBtn.setAttribute('aria-pressed', String(dark));
  themeBtn.setAttribute('aria-label', dark ? 'Включить светлую тему' : 'Включить тёмную тему');
  themeBtn.title = dark ? 'Переключить на светлую тему' : 'Переключить на тёмную тему';
}

const UI_PERSIST_KEY = 'sparkle_ui_persist';
let uiPrefsPersist = false;
try {
  uiPrefsPersist = localStorage.getItem(UI_PERSIST_KEY) === '1';
} catch {
  uiPrefsPersist = false;
}

function setUiPrefsPersistence(enabled) {
  uiPrefsPersist = Boolean(enabled);
  try {
    if (uiPrefsPersist) {
      localStorage.setItem(UI_PERSIST_KEY, '1');
      localStorage.setItem('color-scheme', isDarkMode() ? 'dark' : 'light');
      localStorage.setItem('col', app?.classList.contains('col') ? '1' : '');
    } else {
      localStorage.removeItem(UI_PERSIST_KEY);
      localStorage.removeItem('color-scheme');
      localStorage.removeItem('col');
      localStorage.removeItem('sparkle_local_mirror_url');
    }
  } catch { /* ignore */ }
}

function applyTheme(next, { persist = true, notify = false } = {}) {
  const normalized = next === 'dark' ? 'dark' : 'light';
  if (themeMeta) themeMeta.content = normalized;
  document.documentElement.setAttribute('data-theme', normalized);
  if (persist && uiPrefsPersist) {
    try { localStorage.setItem('color-scheme', normalized); } catch { /* ignore */ }
  }
  syncThemeButtonUi();
  if ($('[data-v="dashboard"]')?.classList.contains('on')) {
    dashboardApi?.renderDashboardAll?.(true);
  }
  if ($('[data-v="rice"]')?.classList.contains('on') && riceMod) {
    riceMod.rerenderRiceChart();
  }
  if ($('[data-v="market"]')?.classList.contains('on')) {
    marketApi?.rerender?.();
  }
  if (notify) {
    toast(normalized === 'dark' ? 'Включена тёмная тема' : 'Включена светлая тема');
  }
}

function toggleTheme() {
  applyTheme(isDarkMode() ? 'light' : 'dark', { persist: true, notify: true });
}

if (themeBtn) {
  syncThemeButtonUi();
  themeBtn.addEventListener('click', toggleTheme);
}

window.addEventListener('storage', (e) => {
  if (e.key === 'color-scheme') {
    const val = e.newValue === 'dark' ? 'dark' : 'light';
    applyTheme(val, { persist: false, notify: false });
  }
});

/* ==========================================================================
   Status Toast & Live Region
   ========================================================================== */
let tt;
function toast(m) {
  const t = $('#ts');
  if (!t) return;
  t.textContent = m;
  if (typeof t.showPopover === 'function') {
    try {
      if (t.matches(':popover-open')) t.hidePopover();
      t.showPopover();
    } catch {
      t.hidden = false;
    }
  } else {
    t.hidden = false;
  }
  clearTimeout(tt);
  tt = setTimeout(() => {
    if (typeof t.hidePopover === 'function') {
      try {
        if (t.matches(':popover-open')) t.hidePopover();
      } catch {
        t.hidden = true;
      }
    } else {
      t.hidden = true;
    }
  }, 3200);
}

function announce(m) {
  const l = $('#live');
  if (!l) return;
  l.textContent = '';
  setTimeout(() => { l.textContent = m; }, 50);
}

/* ==========================================================================
   Router & Sidebar
   ========================================================================== */
const app = $('#app');

function hideAllFloatingTooltips() {
  hideWfTooltip();
  riskStore?.hideRiskHoverPop?.();
  $$('.mkt-chart-tip, #rice-hover-tip, #rice-chart-tip, #rf-curve-tip').forEach((tip) => {
    tip.hidden = true;
    try {
      if (typeof tip.hidePopover === 'function' && tip.matches(':popover-open')) {
        tip.hidePopover();
      }
    } catch { /* ignore */ }
  });
}

function route() {
  const id = location.hash.slice(1);
  const cur = ALL[id] ? id : 'home';
  const v = $(`[data-v="${cur}"]`) ? cur : 'home';

  $$('[data-v]').forEach((e) => e.classList.toggle('on', e.dataset.v === v));
  $$('.it').forEach((a) => (a.dataset.id === cur ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));

  const [t, g] = ALL[cur];
  setSafeHtml($('#bc'), g ? `${g} / <b>${t}</b>` : `<b>${t}</b>`);
  document.title = `${t} | Sparkle App`;

  app.classList.remove('open');
  if (window.matchMedia('(max-width: 860px)').matches) {
    $('#tg')?.setAttribute('aria-expanded', 'false');
  }
  hideAllFloatingTooltips();
  window.scrollTo(0, 0);

  const h = $(`[data-v="${v}"] h1`);
  if (h) h.focus({ preventScroll: true });

  if (v === 'analytics') {
    ensureWasmLazy();
    ensureDashboardReady().then((d) => d.syncAnalyticsView());
  }
  if (v === 'dashboard') {
    ensureWasmLazy();
    ensureDashboardReady().then((d) => d.ensureDashboardDataAndRender());
  }
  if (v === 'attributes') {
    ensureWasmLazy();
    ensureRgmReady();
  }
  if (v === 'market-prep') {
    ensureWasmLazy();
    ensureMarketReady().then((m) => m?.syncPrepView?.());
  }
  if (v === 'market') {
    ensureWasmLazy();
    const pendingId = pendingMarketDatasetId;
    pendingMarketDatasetId = null;
    ensureMarketReady().then((m) => m?.ensureMarketDataAndRender?.({ datasetId: pendingId }));
  }
  if (v === 'rice') {
    ensureWasmLazy();
    ensureRiceReady().then((rm) => rm?.rerenderRiceChart?.());
  }
  if (v === 'risk-framework' || v === 'risk-map') {
    ensureRiskReady();
  }
}

window.addEventListener('hashchange', route);

function closeMobileSidebar(restoreFocus = false) {
  if (!app.classList.contains('open')) return;
  app.classList.remove('open');
  $('#tg')?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) $('#tg')?.focus();
}

try {
  if (uiPrefsPersist && localStorage.getItem('col') === '1') {
    app.classList.add('col');
    $('#tg')?.setAttribute('aria-expanded', 'false');
  }
} catch { /* ignore storage errors */ }

$('#tg').addEventListener('click', () => {
  if (window.matchMedia('(max-width: 860px)').matches) {
    const isOpen = app.classList.toggle('open');
    $('#tg').setAttribute('aria-expanded', String(isOpen));
  } else {
    const isCol = app.classList.toggle('col');
    $('#tg').setAttribute('aria-expanded', String(!isCol));
    dashboardApi?.syncDrillOverlayLeft?.();
    if (uiPrefsPersist) {
      try {
        localStorage.setItem('col', isCol ? '1' : '');
      } catch { /* ignore */ }
    }
  }
});

$('#nav')?.addEventListener('click', (e) => {
  if (e.target.closest('a') && window.matchMedia('(max-width: 860px)').matches) {
    closeMobileSidebar(false);
  }
});

$('.mn').addEventListener('click', () => closeMobileSidebar(false));

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && app.classList.contains('open')) {
    closeMobileSidebar(true);
  }
});

/* ==========================================================================
   Native Modal Dialog Light-Dismiss Fallback & Command Palette
   ========================================================================== */
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  }
}

const P = $('#pal');
const PI = $('#pi');
const PL = $('#pl');
let items = [];
let sel = 0;

const ALLI = [
  ...Object.entries(ALL).map(([id, [t, g]]) => ({
    t, m: g || 'Страница', f: () => { location.hash = id; }
  })),
  {
    t: 'Попробовать пример 1: подготовка аналитики',
    m: 'Действие',
    f: async () => {
      location.hash = 'analytics';
      const dash = await ensureDashboardReady();
      const ds = dash.getDashboardState();
      if (ds.datasetKey === 'user' && ds.customDatasetCache) {
        const ok = await confirmDataAction({
          title: 'Перезаписать импортированный файл?',
          description: `Сейчас загружен ваш файл «${ds.customDatasetCache.name}». При загрузке примера 1 текущие данные будут заменены.`,
          confirmLabel: 'Перезаписать'
        });
        if (!ok) return;
      }
      dash.runSample(0);
    }
  },
  {
    t: 'Попробовать пример: выделение атрибутов',
    m: 'Действие',
    f: async () => {
      location.hash = 'attributes';
      const rgm = await ensureRgmReady();
      const wasmRadio = $('input[name="rgm-mode"][value="wasm"]');
      if (wasmRadio) {
        wasmRadio.checked = true;
        rgm.syncRgmModeUi();
      }
      rgm.fillB();
      rgm.runB();
    }
  },
  { t: 'Открыть дашборд', m: 'Действие', f: () => { location.hash = 'dashboard'; } },
  { t: 'Настройка API-подключения (ProxyAPI / OpenAI / Anthropic / Google)', m: 'AI', f: () => openApiDialog() },
  { t: 'Переключить тему (Светлая / Тёмная)', m: 'Оформление', f: toggleTheme }
];

function drawPalette() {
  const q = PI.value.toLowerCase();
  items = ALLI.filter((i) => i.t.toLowerCase().includes(q));
  sel = Math.max(0, Math.min(sel, items.length - 1));
  setSafeHtml(PL, items.map((i, k) =>
    `<li role="option" id="po${k}" aria-selected="${k === sel}" data-k="${k}"><span>${esc(i.t)}</span><em>${esc(i.m)}</em></li>`
  ).join('') || '<li style="cursor:default">Ничего не найдено</li>');
  PI.setAttribute('aria-activedescendant', items.length ? `po${sel}` : '');
}

function openPalette() {
  if (!P) return;
  PI.value = '';
  sel = 0;
  drawPalette();
  if (!P.open) P.showModal();
  PI.focus();
}

function pickPalette(k) {
  const item = items[k];
  if (item) {
    P.close();
    item.f();
  }
}

$('#so').addEventListener('click', openPalette);
$('#pal-close').addEventListener('click', () => P.close());
P?.addEventListener('close', () => { P.returnValue = ''; });
PI.addEventListener('input', () => { sel = 0; drawPalette(); });
PL.addEventListener('click', (e) => {
  const li = e.target.closest('[data-k]');
  if (li) pickPalette(+li.dataset.k);
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    openPalette();
  } else if (P.open) {
    if (e.key === 'ArrowDown' && items.length) {
      e.preventDefault();
      sel = (sel + 1) % items.length;
      drawPalette();
    } else if (e.key === 'ArrowUp' && items.length) {
      e.preventDefault();
      sel = (sel - 1 + items.length) % items.length;
      drawPalette();
    } else if (e.key === 'Enter' && !e.isComposing && items.length) {
      e.preventDefault();
      pickPalette(sel);
    }
  } else if (e.key === 'Escape') {
    hideAllFloatingTooltips();
    $$('#rk-help-types-pop, #rk-help-map-pop').forEach((pop) => {
      try {
        if (pop.matches(':popover-open')) pop.hidePopover();
      } catch { /* ignore */ }
    });
  }
});

/* ==========================================================================
   Legal Dialog (Terms & Privacy from Sidebar Footer)
   ========================================================================== */
const APP_VERSION = document.querySelector('meta[name="version"]')?.content?.trim() || '3.58.28';
const appVerEl = $('#app-version');
if (appVerEl) appVerEl.textContent = `v${APP_VERSION}`;

let legalTextsCache = null;
async function getLegalTexts() {
  if (!legalTextsCache) {
    const { buildLegalTexts } = await import('./legal_texts.js?v=3.58.28');
    legalTextsCache = buildLegalTexts(APP_VERSION, esc);
  }
  return legalTextsCache;
}

const legalDlg = $('#legal-dlg');
$('#legal-close').addEventListener('click', () => legalDlg.close());
legalDlg?.addEventListener('close', () => { legalDlg.returnValue = ''; });
$$('[data-legal]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const texts = await getLegalTexts();
    const info = texts[btn.dataset.legal];
    if (!info) return;
    $('#legal-title').textContent = info.title;
    setSafeHtml($('#legal-content'), info.html);
    legalDlg.showModal();
  });
});

/* ==========================================================================
   Lazy Feature Module Loaders (Zero-Overhead Startup on #home)
   ========================================================================== */
let chartsMod = null;
let chartsLoadPromise = null;
function loadChartsMod() {
  if (chartsMod) return Promise.resolve(chartsMod);
  if (!chartsLoadPromise) {
    chartsLoadPromise = import('./charts.js?v=3.58.28').then((m) => {
      chartsMod = m;
      return m;
    });
  }
  return chartsLoadPromise;
}

let wasmWarmupPromise = null;
function ensureWasmLazy() {
  if (wasmWarmupPromise) return wasmWarmupPromise;
  wasmWarmupPromise = (async () => {
    try {
      await initWasmEngine();
      if (isWasmReady()) {
        updateCoreBadge('wasm', ' · Rust');
        riskStore?.notifyExternalSync?.();
      } else {
        updateCoreBadge('demo');
      }
    } catch (err) {
      console.warn('[Sparkle] Wasm initialization warning:', err);
      updateCoreBadge('demo');
    }
    return getWasmEngine();
  })();
  return wasmWarmupPromise;
}

function canBackgroundPrefetch() {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (conn?.saveData) return false;
  const eff = conn?.effectiveType;
  if (eff === 'slow-2g' || eff === '2g') return false;
  return true;
}

const DEFAULT_DASH_SAMPLE_URL = 'assets/samples/test_data_fixed.xlsx';

let dashSamplePrefetched = false;
function prefetchDashboardSample() {
  if (dashSamplePrefetched || getCurrentDataset() || !canBackgroundPrefetch()) return;
  dashSamplePrefetched = true;
  ensureWasmLazy().catch(() => {});
  ensureDashboardReady().catch(() => {});
  fetchSampleAsUint8Array(DEFAULT_DASH_SAMPLE_URL).catch(() => {
    dashSamplePrefetched = false;
  });
}

function initSmartPrefetch() {
  if (!canBackgroundPrefetch()) return;

  // 1. Quietly warm up Wasm engine during browser idle time after initial #home render
  const scheduleIdle = typeof window.requestIdleCallback === 'function'
    ? (fn) => window.requestIdleCallback(fn, { timeout: 3000 })
    : (fn) => setTimeout(fn, 1500);
  scheduleIdle(() => {
    if (!canBackgroundPrefetch()) return;
    ensureWasmLazy().catch(() => {});
  });

  // 2. Hover/focus intent prefetch for heavy lazy views (zero wasted traffic on #home)
  const bindHoverPrefetch = (selector, fn) => {
    let timer = null;
    document.querySelectorAll(selector).forEach((el) => {
      el.addEventListener('pointerenter', () => {
        if (!canBackgroundPrefetch()) return;
        clearTimeout(timer);
        timer = setTimeout(fn, 80);
      }, { passive: true });
      el.addEventListener('pointerleave', () => {
        clearTimeout(timer);
      }, { passive: true });
      el.addEventListener('focusin', () => {
        if (canBackgroundPrefetch()) fn();
      }, { passive: true });
    });
  };

  bindHoverPrefetch('a[href="#dashboard"], [data-ds-nav="#dashboard"]', prefetchDashboardSample);
  bindHoverPrefetch('a[href="#analytics"]', () => {
    ensureWasmLazy().catch(() => {});
    ensureDashboardReady().catch(() => {});
  });
  bindHoverPrefetch('a[href="#attributes"]', () => {
    ensureWasmLazy().catch(() => {});
    ensureRgmReady().catch(() => {});
  });
  bindHoverPrefetch('a[href="#market"], [data-ds-nav="#market"]', () => {
    ensureWasmLazy().catch(() => {});
    ensureMarketReady().catch(() => {});
  });
  bindHoverPrefetch('#btn-open-settings, [data-open-api]', () => {
    ensureSettingsReady().catch(() => {});
  });
}

let dashboardApi = null;
let dashboardInitPromise = null;
function ensureDashboardReady() {
  if (dashboardInitPromise) return dashboardInitPromise;
  dashboardInitPromise = (async () => {
    const mod = await import('./dashboard_view.js?v=3.58.28');
    dashboardApi = mod.initDashboardView({
      $,
      $$,
      toast,
      confirmDataAction,
      openApiDialog,
      setStepState,
      setupTabs,
      ensureWasmLazy,
      loadChartsMod,
      getChartsMod: () => chartsMod,
      isDarkMode,
      getCachedSavedDatasets: () => cachedSavedDatasets,
      wfTip,
      positionTooltip,
      hideWfTooltip,
      syncLocalAiControlsUi,
      refreshLocalCacheStatus,
      confirmLocalDownload
    });
    return dashboardApi;
  })();
  return dashboardInitPromise;
}

let rgmApi = null;
let rgmInitPromise = null;
function ensureRgmReady() {
  if (rgmInitPromise) return rgmInitPromise;
  rgmInitPromise = (async () => {
    const mod = await import('./rgm_attributes_view.js?v=3.58.28');
    rgmApi = mod.initRgmAttributesView({
      $,
      $$,
      toast,
      openApiDialog,
      setStepState,
      bindFullTooltips,
      syncLocalAiControlsUi,
      refreshLocalCacheStatus,
      confirmLocalDownload
    });
    return rgmApi;
  })();
  return rgmInitPromise;
}

let marketApi = null;
let marketInitPromise = null;
let lastSavedDatasetId = null;
let pendingMarketDatasetId = null;
function ensureMarketReady() {
  if (marketInitPromise) return marketInitPromise;
  marketInitPromise = (async () => {
    const mod = await import('./market_view.js?v=3.58.28');
    marketApi = mod.initMarketView({
      $,
      $$,
      toast,
      confirmDataAction,
      isDarkMode,
      refreshSavedDatasetsUi
    });
    return marketApi;
  })();
  return marketInitPromise;
}

let settingsApi = null;
let settingsInitPromise = null;
function ensureSettingsReady() {
  if (settingsInitPromise) return settingsInitPromise;
  settingsInitPromise = (async () => {
    const mod = await import('./settings_dialog.js?v=3.58.28');
    settingsApi = mod.initSettingsDialog({
      $,
      $$,
      app,
      toast,
      confirmDataAction,
      isDarkMode,
      applyTheme,
      getUiPrefsPersist: () => uiPrefsPersist,
      setUiPrefsPersistence,
      getDashboardApi: () => dashboardApi,
      getMarketApi: () => marketApi,
      getRgmApi: () => rgmApi,
      getRiskStore: () => riskStore,
      ensureDashboardReady,
      ensureMarketReady,
      ensureRiceReady,
      ensureRiskReady,
      refreshSavedDatasetsUi
    });
    return settingsApi;
  })();
  return settingsInitPromise;
}

const openSettingsDialog = (tab = 'api', statusMessage = '') =>
  ensureSettingsReady().then((s) => s.openSettingsDialog(tab, statusMessage));
const openApiDialog = (statusMessage = '') =>
  ensureSettingsReady().then((s) => s.openApiDialog(statusMessage));
const syncApiBadges = () => settingsApi?.syncApiBadges?.();
const syncLocalAiControlsUi = () =>
  ensureSettingsReady().then((s) => s.syncLocalAiControlsUi());
const refreshLocalCacheStatus = () =>
  ensureSettingsReady().then((s) => s.refreshLocalCacheStatus());
const confirmLocalDownload = () =>
  ensureSettingsReady().then((s) => s.confirmLocalDownload());
const renderSettingsDataPanel = () => settingsApi?.renderSettingsDataPanel?.();

let riceMod = null;
let riceInitPromise = null;
function ensureRiceReady() {
  if (riceInitPromise) return riceInitPromise;
  riceInitPromise = (async () => {
    riceMod = await import('./rice_tool.js?v=3.58.28');
    riceMod.initRiceTool({
      onStateChange: () => {
        riskStore?.notifyExternalSync?.();
        if ($('#api-dlg')?.open) renderSettingsDataPanel();
      },
      onRiskInitiativeEdited: (it) => {
        riskStore?.syncFromRiceItem?.(it);
      },
      onScaleModeConverted: (from, to) => {
        riskStore?.convertRiskRiceScale?.(from, to);
      },
      confirmAction: confirmDataAction,
      toast,
      isDarkMode
    });
    riskStore?.notifyExternalSync?.();
    return riceMod;
  })();
  return riceInitPromise;
}

/* ==========================================================================
   WASM Core Status & Badge Synchronization
   ========================================================================== */
function updateCoreBadge(mode, workerText = '') {
  const label = mode === 'wasm'
    ? `Ядро: WebAssembly${workerText}`
    : 'Ядро: Демо-режим';
  ['core', 'core2'].forEach((id) => {
    const el = $(`#${id}`);
    if (el) {
      el.textContent = label;
      el.classList.toggle('w', mode === 'wasm');
    }
  });
}


function setStepState(sec, s) {
  sec.dataset.s = s;
  if (s === 'd') announce('Готово: расчёт завершён, данные доступны в дашборде');
  $$('[data-for]', sec).forEach((e) => {
    const allowed = String(e.dataset.for || '').split(/\s+/).filter(Boolean);
    e.hidden = !allowed.includes(s);
  });
  const st = { i: ['on', ''], r: ['dn', 'on'], d: ['dn', 'dn'], e: ['on', ''] }[s] || ['on', ''];
  $$('.s', sec).forEach((e, k) => { e.className = `s ${st[k]}`; });
}

/* ==========================================================================
   Accessible Tabs System (with beforematch for hidden="until-found")
   ========================================================================== */
function setupTabs(list, onShow) {
  const bs = $$('[role="tab"]', list);
  const show = (j, shouldFocus = false) => {
    bs.forEach((b, k) => {
      const sel = k === j;
      b.setAttribute('aria-selected', String(sel));
      b.tabIndex = sel ? 0 : -1;
      b.toggleAttribute('focusgroupstart', sel);
    });
    onShow(j);
    if (shouldFocus) {
      bs[j].focus();
      bs[j].scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
    }
  };

  bs.forEach((b, k) => b.addEventListener('click', () => {
    show(k, false);
    b.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
  }));

  list.addEventListener('keydown', (e) => {
    const i = bs.indexOf(document.activeElement);
    const nextMap = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: bs.length - 1 };
    const n = nextMap[e.key];
    if (i < 0 || n === undefined) return;
    e.preventDefault();
    show((n + bs.length) % bs.length, true);
  });

  return show;
}

/* ==========================================================================
   Interactive SVG Waterfall Renderer, Hover Tooltip & Drill-Down Cards
   ========================================================================== */
const wfTip = $('#wf-tip');

function positionTooltip(clientX, clientY) {
  if (!wfTip || wfTip.hidden) return;
  const pad = 12;
  const w = wfTip.offsetWidth || 220;
  const h = wfTip.offsetHeight || 80;
  let left = clientX + 14;
  let top = clientY - h - 10;
  if (left + w + pad > window.innerWidth) left = Math.max(pad, clientX - w - 14);
  if (top < pad) top = clientY + 18;
  if (top + h + pad > window.innerHeight) top = Math.max(pad, window.innerHeight - h - pad);
  wfTip.style.left = `${left}px`;
  wfTip.style.top = `${top}px`;
}


function hideWfTooltip() {
  if (wfTip) wfTip.hidden = true;
}

function bindFullTooltips(root) {
  if (!root) return;
  $$('[data-full]', root).forEach((el) => {
    if (el.dataset.tipBound) return;
    el.dataset.tipBound = '1';
    const full = el.dataset.full || el.textContent || '';
    el.addEventListener('pointerenter', (e) => showTextTooltip(full, e));
    el.addEventListener('pointermove', (e) => positionTooltip(e.clientX, e.clientY));
    el.addEventListener('pointerleave', hideWfTooltip);
    el.addEventListener('focus', () => showTextTooltip(full, el));
    el.addEventListener('blur', hideWfTooltip);
  });
}

function initPopoverFallback() {
  if (Object.hasOwn(HTMLElement.prototype, 'popover')) return;
  const pop = $('#rgm-help-pop');
  if (!pop) return;
  $$('[popovertarget="rgm-help-pop"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.getAttribute('popovertargetaction');
      const open = action === 'hide' ? false : !pop.classList.contains(':popover-open');
      pop.classList.toggle(':popover-open', open);
    });
  });
}

function showTextTooltip(text, eventOrEl) {
  if (!wfTip || !text) return;
  wfTip.textContent = text;
  wfTip.hidden = false;
  if (eventOrEl && 'clientX' in eventOrEl && eventOrEl.clientX > 0) {
    positionTooltip(eventOrEl.clientX, eventOrEl.clientY);
  } else if (eventOrEl && typeof eventOrEl.getBoundingClientRect === 'function') {
    const r = eventOrEl.getBoundingClientRect();
    positionTooltip(r.left + Math.min(40, r.width / 2), r.top);
  }
}

const dataConfirmDlg = $('#data-confirm-dlg');
const dataConfirmTitle = $('#data-confirm-title');
const dataConfirmDesc = $('#data-confirm-desc');
const dataConfirmOk = $('#data-confirm-ok');

function confirmDataAction({ title, description, confirmLabel = 'Подтвердить', danger = false }) {
  if (!dataConfirmDlg) return Promise.resolve(true);
  return new Promise((resolve) => {
    if (dataConfirmTitle) dataConfirmTitle.textContent = title;
    if (dataConfirmDesc) dataConfirmDesc.textContent = description;
    if (dataConfirmOk) {
      dataConfirmOk.textContent = confirmLabel;
      dataConfirmOk.classList.toggle('dm-danger-btn', danger);
    }
    dataConfirmDlg.returnValue = '';
    dataConfirmDlg.addEventListener('close', () => {
      const accepted = dataConfirmDlg.returnValue === 'confirm';
      dataConfirmDlg.returnValue = '';
      resolve(accepted);
    }, { once: true });
    dataConfirmDlg.showModal();
  });
}

$('#btn-open-settings')?.addEventListener('click', () => {
  closeMobileSidebar(false);
  openSettingsDialog('data');
});

$$('[data-open-api]').forEach((btn) => {
  btn.addEventListener('click', () => openSettingsDialog('api'));
});

/* ==========================================================================
   Framework Phases Focus Stepper (Accessible Tabs + Full Diagram View)
   ========================================================================== */
const { openFwSlideDialog } = initFrameworkView({ setupTabs });

/* ==========================================================================
   Unified Risk Workspace: PESTEL Framework & 3x3 Risk Map + RICE Bridge
   ========================================================================== */
let riskMapCtrl = null;
let riskFrameworkCtrl = null;

function getCompanyContext() {
  // (a) Dashboard / Analytics
  const bundle = getCurrentDataset();
  let dashboard = { available: false, label: 'Нет данных', summary: 'Данные дашборда не загружены.' };
  if (bundle) {
    const fileName = getCurrentFileName() || 'Набор данных';
    const vmpc = bundle.vmpc || bundle.fig_vmpc;
    const margItems = bundle.marg_map?.items || [];
    const cats = getBundleCategories(bundle);
    const years = getBundleYears(bundle);
    const parts = [`Источник: ${fileName}${years.length ? ` (${years.join('–')} гг.)` : ''}`];
    if (vmpc && Number.isFinite(vmpc.prev_profit) && Number.isFinite(vmpc.curr_profit)) {
      const diff = vmpc.curr_profit - vmpc.prev_profit;
      const pct = vmpc.prev_profit ? ((diff / Math.abs(vmpc.prev_profit)) * 100).toFixed(1) : '0';
      parts.push(`Прибыль VMPC (${vmpc.prev_year}→${vmpc.curr_year}): ${Math.round(vmpc.prev_profit).toLocaleString('ru-RU')} → ${Math.round(vmpc.curr_profit).toLocaleString('ru-RU')} ₽ (${diff >= 0 ? '+' : ''}${pct}%)`);
    }
    if (cats.length) {
      parts.push(`Категории (${cats.length}): ${cats.slice(0, 8).join(', ')}`);
    }
    if (margItems.length) {
      const sortedByRev = [...margItems].sort((a, b) => (b.sales_rub || 0) - (a.sales_rub || 0));
      const topSku = sortedByRev.slice(0, 5).map((x) => `${x.product} (${x.category}, маржа ${(x.margin_pct || 0).toFixed(1)}%)`);
      const problemSku = margItems
        .filter((x) => (x.margin_pct || 0) < 15 || x.quadrant === 'bottom_left' || /отстающ|проблем/i.test(x.quadrant_ru || ''))
        .slice(0, 5)
        .map((x) => `${x.product} (маржа ${(x.margin_pct || 0).toFixed(1)}%)`);
      if (topSku.length) parts.push(`Топ SKU по выручке: ${topSku.join('; ')}`);
      if (problemSku.length) parts.push(`Проблемные / низкомаржинальные SKU: ${problemSku.join('; ')}`);
    }
    dashboard = {
      available: true,
      label: `${fileName} (${margItems.length} SKU)`,
      summary: parts.join('\n')
    };
  }

  // (b) RICE initiatives
  const rice = riceMod ? riceMod.getRiceContextSummary() : { available: false, count: 0, summary: 'Список инициатив RICE не открывался.' };

  // (c) Current risks
  const allRisks = riskStore?.getRisks?.() || [];
  const risks = allRisks.length
    ? {
        available: true,
        count: allRisks.length,
        summary: `Текущий реестр рисков (${allRisks.length} шт.):\n` + allRisks.slice(0, 15).map((r, i) =>
          `${i + 1}. [${r.pestel || '—'} | ${r.curve || '—'}] ${r.title || 'Без названия'}${r.action ? ` → мера: ${r.action}` : ''}`
        ).join('\n')
      }
    : { available: false, count: 0, summary: 'Реестр рисков пуст.' };

  return { dashboard, rice, risks };
}

let riskInitPromise = null;
function ensureRiskReady() {
  if (riskInitPromise) return riskInitPromise;
  riskInitPromise = (async () => {
    const [rm, shared, fwMod, mapMod, aiMod, localMod] = await Promise.all([
      ensureRiceReady(),
      import('./risk_shared.js?v=3.58.28'),
      import('./risk_framework.js?v=3.58.28'),
      import('./risk_map_view.js?v=3.58.28'),
      import('./ai_service.js?v=3.58.28'),
      import('./local_llm_service.js?v=3.58.28')
    ]);
    riskStore = shared.createRiskWorkspaceStore({
      runWasmRiskMatrix,
      toast,
      confirmDataAction,
      riceBridge: {
        upsertRisk: rm.upsertRiskInitiative,
        removeRisk: rm.removeRiskInitiativeByRiskId,
        removeFromRice: rm.removeRiskInitiativeByRiskId,
        removeRiskInitiativeByRiskId: rm.removeRiskInitiativeByRiskId,
        hasRisk: rm.hasRiskInitiative,
        focusRisk: rm.focusRiceInitiativeByRiskId,
        getScaleMode: rm.getRiceScaleMode,
        openDatepicker: rm.openExternalDatepicker
      },
      onAnyChange: () => {
        if ($('#api-dlg')?.open) renderSettingsDataPanel();
      }
    });

    riskMapCtrl = mapMod.initRiskMap({
      riskStore,
      toast,
      confirmDataAction,
      setupPopupMenu,
      closePopupMenu
    });

    riskFrameworkCtrl = fwMod.initRiskFramework({
      riskStore,
      toast,
      confirmDataAction,
      aiService: aiMod.aiService,
      localLlmService: localMod.localLlmService,
      confirmLocalDownload,
      openApiDialog,
      refreshLocalCacheStatus,
      getCompanyContext,
      openSlideZoom: (src, title) => openFwSlideDialog(src, title),
      setupPopupMenu,
      closePopupMenu
    });
    ensureWasmLazy();
    return riskStore;
  })();
  return riskInitPromise;
}

/* ==========================================================================
   Internal Workspace Dataset Store (Session RAM / IndexedDB) & Cross-Tab Sync
   ========================================================================== */
const dsDlg = $('#dataset-save-dlg');
const dsNameInp = $('#ds-name-inp');
const dsCurrMeta = $('#ds-current-meta');
const dsRamUsage = $('#ds-ram-usage');
const dsIdbUsage = $('#ds-idb-usage');
const dsIdbQuota = $('#ds-idb-quota');
const dsSavedCount = $('#ds-saved-count');
const dsSavedList = $('#ds-saved-list');
const dsSaveConfirm = $('#ds-save-confirm');

let cachedSavedDatasets = [];

function getSelectedDsStorage() {
  return $('input[name="ds-storage"]:checked')?.value === 'indexeddb' ? 'indexeddb' : 'session';
}

async function refreshSavedDatasetsUi() {
  const [items, stats] = await Promise.all([
    datasetStore.listDatasets(),
    datasetStore.getStats()
  ]);
  cachedSavedDatasets = items;

  if (dsRamUsage) dsRamUsage.textContent = `${formatBytes(stats.ramBytes)} (${stats.ramCount} шт.)`;
  if (dsIdbUsage) dsIdbUsage.textContent = `${formatBytes(stats.idbBytes)} (${stats.idbCount} шт.)`;
  if (dsIdbQuota) {
    if (!datasetStore.isIndexedDbSupported()) {
      dsIdbQuota.textContent = 'не поддерживается';
    } else if (stats.quotaBytes) {
      const freeEst = Math.max(0, stats.quotaBytes - (stats.originUsageBytes || 0));
      dsIdbQuota.textContent = `до ${formatBytes(freeEst)} (квота ${formatBytes(stats.quotaBytes)})`;
    } else {
      dsIdbQuota.textContent = 'зависит от свободного места';
    }
  }
  if (dsSavedCount) dsSavedCount.textContent = String(items.length);

  if (dsSavedList) {
    if (!items.length) {
      setSafeHtml(dsSavedList, '<div style="font-size:0.78125rem;color:var(--mu);padding:6px 2px">Пока нет сохранённых наборов. Нажмите «Сохранить внутри приложения», чтобы передать таблицу на другие вкладки.</div>');
    } else {
      setSafeHtml(dsSavedList, items.map((it) => `
        <div class="ds-saved-item">
          <div class="ds-saved-item-main">
            <b>${esc(it.name)}</b>
            <span class="help-chip">${it.storage === 'indexeddb' ? 'IndexedDB' : 'RAM'}</span>
            <span style="color:var(--mu)">${it.rowCount} стр. · ${formatBytes(it.bytes)}</span>
          </div>
          <button type="button" class="lk" data-del-ds="${esc(it.id)}" data-del-st="${esc(it.storage)}" style="font-size:0.75rem;color:var(--mu)">Удалить</button>
        </div>
      `).join(''));
      $$('[data-del-ds]', dsSavedList).forEach((btn) => {
        btn.addEventListener('click', async () => {
          const target = items.find((x) => String(x.id) === String(btn.dataset.delDs));
          const ok = await confirmDataAction({
            title: 'Удалить сохранённый датасет?',
            description: `Набор «${target?.name || 'датасет'}» будет удалён из ${btn.dataset.delSt === 'indexeddb' ? 'IndexedDB браузера' : 'памяти сессии (RAM)'}.`,
            confirmLabel: 'Удалить',
            danger: true
          });
          if (!ok) return;
          await datasetStore.removeDataset(btn.dataset.delDs, btn.dataset.delSt);
          await refreshSavedDatasetsUi();
          toast('Датасет удалён');
        });
      });
    }
  }

  // Sync #dashboard and #market «Данные» popovers with saved attribute datasets
  dashboardApi?.renderBiDatasetPopover?.();
  marketApi?.refreshSavedDatasets?.();
}

async function openDatasetSaveDialog({ allowSave = true } = {}) {
  if (!dsDlg) return;
  const rgmState = rgmApi?.getRgmState?.() || { matrix: [], rows: [], headers: [] };
  const hasCurrent = allowSave && rgmState.matrix.length > 1;
  if (dsNameInp) dsNameInp.value = formatDefaultDatasetName();
  if (dsCurrMeta) {
    dsCurrMeta.textContent = hasCurrent
      ? `${rgmState.rows.length} строк · ${formatBytes(datasetStore.estimateMatrixBytes(rgmState.matrix))}`
      : 'Нет активного результата';
  }
  if (dsSaveConfirm) dsSaveConfirm.disabled = !hasCurrent;
  const idbRadio = $('input[name="ds-storage"][value="indexeddb"]');
  if (idbRadio) {
    idbRadio.disabled = !datasetStore.isIndexedDbSupported();
  }
  await refreshSavedDatasetsUi();
  dsDlg.showModal();
}

$('#btn-rgm-save-dataset')?.addEventListener('click', () => openDatasetSaveDialog({ allowSave: true }));
$('#ds-dlg-close')?.addEventListener('click', () => dsDlg?.close());
dsDlg?.addEventListener('close', () => { dsDlg.returnValue = ''; });
$('#import-dlg')?.addEventListener('close', (e) => { e.currentTarget.returnValue = ''; });

$$('[data-ds-nav]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const targetHash = btn.dataset.dsNav;
    rgmApi?.closeDsOpenMenu?.();
    dsDlg?.close();
    if (targetHash === '#market' && lastSavedDatasetId) {
      pendingMarketDatasetId = lastSavedDatasetId;
    }
    if (targetHash) window.location.hash = targetHash;
  });
});

dsSaveConfirm?.addEventListener('click', async () => {
  const rgmState = rgmApi?.getRgmState?.() || { matrix: [], rows: [], headers: [] };
  if (rgmState.matrix.length <= 1) {
    toast('Сначала выполните разбор товаров');
    return;
  }
  const storage = getSelectedDsStorage();
  const name = dsNameInp?.value.trim() || formatDefaultDatasetName();
  try {
    const saved = await datasetStore.saveDataset({
      name,
      headers: rgmState.headers,
      rows: rgmState.rows,
      matrix: rgmState.matrix,
      storage
    });
    lastSavedDatasetId = saved.id;
    if (dsNameInp) dsNameInp.value = formatDefaultDatasetName();
    await refreshSavedDatasetsUi();
    toast(`Сохранено (${saved.storage === 'indexeddb' ? 'IndexedDB' : 'память сессии'}): ${saved.name}`);
  } catch (err) {
    console.error('[DatasetStore] Save failed:', err);
    toast(`Ошибка сохранения: ${err.message}`);
  }
});

$('#ds-clear-idb')?.addEventListener('click', async () => {
  const ok = await confirmDataAction({
    title: 'Очистить сохранённые датасеты в IndexedDB?',
    description: 'Все датасеты, сохранённые в локальной базе IndexedDB этого браузера, будут безвозвратно удалены.',
    confirmLabel: 'Очистить IndexedDB',
    danger: true
  });
  if (!ok) return;
  await datasetStore.clearIndexedDb();
  await refreshSavedDatasetsUi();
  toast('Хранилище IndexedDB очищено');
});

function syncInitialApiBadgesLite() {
  try {
    const persistFlag = localStorage.getItem('sparkle_ai_key_persist');
    const storedKey = (localStorage.getItem('sparkle_ai_api_key') || '').trim();
    if (!(persistFlag === '1' || (persistFlag === null && storedKey)) || !storedKey) return;
    const provider = localStorage.getItem('sparkle_ai_provider') || 'proxyapi';
    const providerNames = {
      proxyapi: 'ProxyAPI',
      openai: 'OpenAI',
      anthropic: 'Anthropic',
      google: 'Google',
      local_api: 'Local API',
      custom: 'Custom API'
    };
    let profiles = null;
    const rawProfiles = localStorage.getItem('sparkle_ai_profiles');
    if (rawProfiles) {
      try { profiles = JSON.parse(rawProfiles); } catch { profiles = null; }
    }
    const fallbackModel = localStorage.getItem('sparkle_ai_model') || 'deepseek-v4.1-flash';
    $$('[data-api-badge]').forEach((el) => {
      const task = el.dataset.apiTask || 'attributes';
      const rawModel = profiles?.[task]?.model || fallbackModel;
      const shortModel = String(rawModel).split('/').pop() || rawModel;
      el.textContent = `${providerNames[provider] || provider} · ${shortModel}`;
      el.classList.remove('is-no-key');
      el.classList.add('is-ready');
    });
    $$('[data-open-api="attributes"]').forEach((btn) => {
      btn.classList.remove('is-key-cta');
    });
  } catch { /* ignore storage errors */ }
}

/* ==========================================================================
   Bootstrap Application & Initialize Rust Wasm Core
   ========================================================================== */
async function initApp() {
  syncThemeButtonUi();
  syncInitialApiBadgesLite();
  initPopoverFallback();
  refreshSavedDatasetsUi();

  // Safety sweep: only load local_llm_service.js if Cache API actually holds leftover WebLLM caches or dirty flag is set
  let needCacheSweep = false;
  try {
    const cacheEnabled = localStorage.getItem('sparkle_local_cache_enabled') === '1';
    const isDirty = localStorage.getItem('sparkle_local_cache_dirty') === '1';
    if (isDirty) {
      needCacheSweep = true;
    } else if (!cacheEnabled && typeof caches !== 'undefined') {
      const names = await caches.keys().catch(() => []);
      needCacheSweep = names.some((n) => /webllm|mlc|tvmjs/i.test(n));
    }
  } catch { /* ignore storage errors */ }
  if (needCacheSweep) {
    import('./local_llm_service.js?v=3.58.28')
      .then(({ localLlmService }) => localLlmService.purgeAllLocalCaches())
      .then(() => settingsApi?.refreshLocalCacheStatus?.())
      .catch(() => {});
  }

  route();
  initSmartPrefetch();

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      chartsMod?.resizeAllCharts?.();
      dashboardApi?.syncDrillOverlayLeft?.();
      if ($('[data-v="rice"]')?.classList.contains('on') && riceMod) riceMod.rerenderRiceChart();
      if ($('[data-v="market"]')?.classList.contains('on')) marketApi?.rerender?.();
    }, 100);
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
