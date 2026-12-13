/**
 * Sparkle Market Analytics & Price-Pack Architecture Module (#market)
 * Lazy-loaded ES module powered by Rust Wasm (market.rs + rgm.rs).
 * Supports progressive data modes (FullCube / SalesOnly / ShelfOnly),
 * seamless handoff from #attributes (datasetStore), and background #whatif contract generation.
 */

import { runWasmMarketAnalysis } from './wasm_loader.js?v=3.57.3';
import {
  parseXlsxBuffer,
  decodeTextWithFallback,
  detectDelimiter,
  parseDelimitedRows,
  IMPORT_LIMITS
} from './file_import.js?v=3.57.3';
import { buildXlsxBytes } from './xlsx_export.js?v=3.57.3';
import { datasetStore } from './dataset_store.js?v=3.57.3';
import { csvEscape } from './bi_utils.js?v=3.57.3';
import { esc, setSafeHtml } from './ui_helpers.js?v=3.57.3';
import {
  renderPriceTiersChart,
  renderChannelByTierChart,
  renderPromoTrendChart,
  renderUnitPriceCurveChart,
  renderPriceDynamicsChart,
  getChannelColor,
  showMarketTip,
  hideMarketTip
} from './market_charts.js?v=3.57.3';

const DEMO_SAMPLE_URL = './assets/samples/market_demo_fmcg.xlsx';

const MARKET_FIELDS = [
  { key: 'sku', label: 'Товар / SKU *', req: true, re: /^(товар|название(\s+товара)?|наименование|sku|позиция|номенклатура|product|исходн)/i },
  { key: 'category', label: 'Категория', re: /^(категор|подкатегор|сегмент|category|subcat)/i },
  { key: 'brand', label: 'Бренд', re: /^(бренд|марк|производит|brand)/i },
  { key: 'channel', label: 'Канал / Формат ТТ', re: /^(канал|формат(\s+тт)?|сеть|channel|banner)/i },
  { key: 'period', label: 'Период / Дата', re: /^(период|дата|месяц|недел|period|date|month)/i },
  { key: 'year', label: 'Год (если отдельно)', re: /^(год|year)$/i },
  { key: 'pack_value', label: 'Фасовка / Вес / Объём', re: /^(фасов|вес|масс|об[ъь]?[её]м|вложим|размер|pack|weight|volume)/i },
  { key: 'unit_hint', label: 'Единица (г/мл/шт)', re: /^(ед\.?$|единиц|тип\s+ед|unit)/i },
  { key: 'sales_rub', label: 'Продажи (руб)', re: /^(продажи\s*\(?\s*руб|выручк|сумма|оборот|sales(\s*_?rub)?|revenue)/i },
  { key: 'units', label: 'Продажи (уп / шт)', re: /^(продажи\s*\(?\s*шт|кол-?во\s*уп|упаков|количеств|units|qty)/i },
  { key: 'price', label: 'Средняя / Полочная цена', re: /^(средн.*цен|цена(\s*\(?руб|\s*\/?\s*шт)?$|price|avg_?price)/i },
  { key: 'base_price', label: 'Базовая (регулярная) цена', re: /^(базов.*цен|регуляр.*цен|база|ррц|base_?price|reg_?price|rrp)/i },
  { key: 'promo_price', label: 'Промо-цена', re: /^(промо[\s_-]*цен|акцион.*цен|promo_?price)/i },
  { key: 'promo_sales_rub', label: 'Промо-продажи (руб)', re: /^(промо[\s_-]*продаж|продаж.*промо|promo_?sales)/i },
  { key: 'promo_units', label: 'Промо (уп / шт)', re: /^(кол-?во.*промо|промо.*шт|promo_?units)/i },
  { key: 'properties', label: 'Свойства / Вкус', re: /^(свойств|вкус|аромат|особен|properties|flavor)/i },
  { key: 'packaging', label: 'Упаковка / Тара', re: /^(упаков|тар|packaging)/i },
  { key: 'cogs', label: 'Себестоимость (для What-If)', re: /^(себестоим|cogs|затрат.*шт)/i },
  { key: 'inflation_rate', label: 'Инфляция (для What-If)', re: /^(инфляц|cpi|inflation)/i }
];

const RU_MONTH_MAP = {
  янв: '01', фев: '02', мар: '03', апр: '04', май: '05', мая: '05',
  июн: '06', июл: '07', авг: '08', сен: '09', окт: '10', ноя: '11', дек: '12'
};

function parseNum(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const s = String(raw)
    .replace(/\u00A0/g, ' ')
    .replace(/\s+/g, '')
    .replace(/₽|руб\.?|р\.?|%/gi, '')
    .replace(',', '.');
  if (!s) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : null;
}

function combineYearMonth(periodRaw, yearRaw) {
  const p = String(periodRaw ?? '').trim();
  const y = String(yearRaw ?? '').trim();
  if (p && /^\d{4}[-./_]\d{1,2}/.test(p)) return p;
  if (p && /^\d{1,2}[./-]\d{4}$/.test(p)) return p;
  if (y && /^\d{4}$/.test(y)) {
    if (!p) return y;
    const pNum = Number(p);
    if (Number.isInteger(pNum) && pNum >= 1 && pNum <= 12) {
      return `${y}-${String(pNum).padStart(2, '0')}`;
    }
    const low = p.toLowerCase().slice(0, 3);
    if (RU_MONTH_MAP[low]) return `${y}-${RU_MONTH_MAP[low]}`;
  }
  return p || y;
}

export function autoMapMarketColumns(headers) {
  const map = {};
  const used = new Set();
  const clean = (headers || []).map((h) => String(h ?? '').trim());

  // Pass 1: exact / strong regex match
  for (const field of MARKET_FIELDS) {
    const idx = clean.findIndex((h, i) => !used.has(i) && h && field.re.test(h));
    if (idx !== -1) {
      map[field.key] = idx;
      used.add(idx);
    } else {
      map[field.key] = -1;
    }
  }

  // Fallback: if sku not found, pick first non-numeric-looking column
  if (map.sku === -1 && clean.length > 0) {
    map.sku = 0;
  }
  return map;
}

function buildRowsFromMatrix(matrix, colMap) {
  if (!Array.isArray(matrix) || matrix.length < 2) return [];
  const get = (row, key) => {
    const i = colMap[key];
    return i >= 0 && i < row.length ? row[i] : '';
  };
  const out = [];
  for (let r = 1; r < matrix.length; r++) {
    const row = matrix[r];
    if (!Array.isArray(row) || row.every((c) => !String(c ?? '').trim())) continue;
    const sku = String(get(row, 'sku') ?? '').trim();
    if (!sku) continue;
    const period = combineYearMonth(get(row, 'period'), get(row, 'year'));
    out.push({
      sku,
      category: String(get(row, 'category') ?? '').trim(),
      brand: String(get(row, 'brand') ?? '').trim(),
      channel: String(get(row, 'channel') ?? '').trim(),
      period,
      pack_value: parseNum(get(row, 'pack_value')),
      unit_hint: String(get(row, 'unit_hint') ?? '').trim(),
      sales_rub: parseNum(get(row, 'sales_rub')),
      units: parseNum(get(row, 'units')),
      price: parseNum(get(row, 'price')),
      base_price: parseNum(get(row, 'base_price')),
      promo_price: parseNum(get(row, 'promo_price')),
      promo_sales_rub: parseNum(get(row, 'promo_sales_rub')),
      promo_units: parseNum(get(row, 'promo_units')),
      is_promo: null,
      properties: String(get(row, 'properties') ?? '').trim(),
      packaging: String(get(row, 'packaging') ?? '').trim(),
      cogs: parseNum(get(row, 'cogs')),
      inflation_rate: parseNum(get(row, 'inflation_rate')),
      owner_hint: ''
    });
  }
  return out;
}

const RU_MONTH_SHORT = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

function formatHumanPeriod(raw) {
  const s = String(raw || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})\s*[—–-]\s*(\d{4})-(\d{2})$/);
  if (m) {
    const [, y1, m1, y2, m2] = m;
    const mn1 = RU_MONTH_SHORT[Number(m1) - 1] || m1;
    const mn2 = RU_MONTH_SHORT[Number(m2) - 1] || m2;
    if (y1 === y2) {
      return (m1 === '01' && m2 === '12') ? `${y1} г.` : `${mn1}–${mn2} ${y1}`;
    }
    return `${mn1} ${y1} — ${mn2} ${y2}`;
  }
  return s;
}

function fmtDec(v, digits = 1) {
  if (!Number.isFinite(v)) return '—';
  return v.toFixed(digits).replace('.', ',');
}

function fmtPriceBare(v) {
  if (!Number.isFinite(v) || v <= 0) return '—';
  return Math.round(v).toLocaleString('ru-RU');
}

function fmtMoney(v, hasSales = true) {
  if (!Number.isFinite(v)) return '—';
  if (!hasSales) return `${Math.round(v).toLocaleString('ru-RU')} SKU`;
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(2).replace('.', ',')} млрд ₽`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1).replace('.', ',')} млн ₽`;
  if (a >= 1e3) return `${Math.round(v / 1e3).toLocaleString('ru-RU')} тыс ₽`;
  return `${Math.round(v).toLocaleString('ru-RU')} ₽`;
}

function fmtPrice(v) {
  if (!Number.isFinite(v) || v <= 0) return '—';
  return `${Math.round(v).toLocaleString('ru-RU')} ₽`;
}

function fmtPct(v) {
  if (!Number.isFinite(v)) return '—';
  return `${v.toFixed(1).replace('.', ',')}%`;
}

function fmtUnitPrice(v, unitLbl) {
  if (!Number.isFinite(v) || v <= 0) return '—';
  const num = v >= 100 ? Math.round(v).toLocaleString('ru-RU') : v.toFixed(1).replace('.', ',');
  return unitLbl ? `${num} ${unitLbl}` : num;
}

export function initMarketView(deps) {
  const { $, $$, toast, isDarkMode, refreshSavedDatasetsUi } = deps;

  const section = $('[data-v="market"]');
  if (!section) return null;

  const state = {
    sourceType: 'demo', // 'demo' | 'file' | 'saved'
    sourceId: 'demo',
    sourceName: 'Демо FMCG-куб (2 категории, 24 мес.)',
    rawHeaders: [],
    rawMatrix: [],
    colMap: {},
    parsedRows: [],
    result: null,
    activeTab: 'structure', // 'structure' | 'ppa' | 'prices'
    tierChartMode: 'promo', // 'promo' | 'compare' | 'channels'
    dynChartMode: 'prices', // 'prices' | 'promo'
    topSkuSearch: '',
    topSkuSortKey: 'sales',
    topSkuSortDir: 'desc',
    loading: false,
    filters: {
      category: 'all',
      period_mode: 'latest_12',
      channel: 'all',
      our_brand: 'EcoSpark',
      excluded_brands: [],
      unit_filter: 'all',
      price_step: null,
      compare_prev: true
    }
  };

  let initialized = false;
  let resizeTimer = null;

  // DOM references
  const els = {
    tierBadge: $('#mkt-tier-badge'),
    dsLabel: $('#mkt-ds-label'),
    dsList: $('#mkt-ds-list'),
    dsPop: $('#mkt-ds-pop'),
    fileInput: $('#mkt-file-input'),
    catSel: $('#mkt-cat-sel'),
    perSel: $('#mkt-per-sel'),
    chSel: $('#mkt-ch-sel'),
    brandSel: $('#mkt-brand-sel'),
    stressBtn: $('#mkt-stress-btn'),
    stressCnt: $('#mkt-stress-cnt'),
    stressClear: $('#mkt-stress-clear'),
    stressPop: $('#mkt-stress-pop'),
    stepSel: $('#mkt-step-sel'),
    unitSel: $('#mkt-unit-sel'),
    excludeList: $('#mkt-exclude-list'),
    resetBtn: $('#mkt-reset-btn'),
    warnBar: $('#mkt-warn-bar'),
    kpiStrip: $('#mkt-kpi-strip'),
    statusLive: $('#mkt-status-live'),
    // Tabs
    tabList: $('#mkt-tabs'),
    tabBtns: $$('[data-mkt-tab]', section),
    tabPanels: $$('[data-mkt-panel]', section),
    // Tab 1
    chTiers: $('#mkt-ch-tiers'),
    tierTitle: $('#mkt-tier-title'),
    tierPeriodLbl: $('#mkt-tier-period'),
    tierModeBtns: $$('[data-mkt-tier-mode]', section),
    chChannels: $('#mkt-ch-channels'),
    chPeriodLbl: $('#mkt-ch-period'),
    // Tab 2
    ppaWrap: $('#mkt-ppa-wrap'),
    ppaUnitSwitch: $('#mkt-ppa-unit-switch'),
    ppaMeta: $('#mkt-ppa-meta'),
    chUnitCurve: $('#mkt-ch-unit-curve'),
    unitCurveMeta: $('#mkt-unit-curve-meta'),
    recWrap: $('#mkt-rec-wrap'),
    recCnt: $('#mkt-rec-cnt'),
    // Tab 3
    chPriceDyn: $('#mkt-ch-price-dyn'),
    dynTitle: $('#mkt-dyn-title'),
    dynModeBtns: $$('[data-mkt-dyn-mode]', section),
    dynSignal: $('#mkt-dyn-signal'),
    idxWrap: $('#mkt-idx-wrap'),
    topSkuSearch: $('#mkt-sku-search'),
    topSkuWrap: $('#mkt-top-sku-wrap'),
    topSkuCount: $('#mkt-top-sku-count'),
    // Dialogs (top-level outside section)
    drillDlg: $('#mkt-drill-dlg'),
    drillTitle: $('#mkt-drill-title'),
    drillSub: $('#mkt-drill-sub'),
    drillBody: $('#mkt-drill-body'),
    mapDlg: $('#mkt-map-dlg'),
    mapGrid: $('#mkt-map-grid'),
    mapPreview: $('#mkt-map-preview'),
    whatifDlg: $('#mkt-whatif-dlg'),
    whatifBody: $('#mkt-whatif-body'),
    // Actions
    btnCsv: $('#mkt-exp-csv'),
    btnXlsx: $('#mkt-exp-xlsx'),
    btnOpenMap: $('#mkt-open-map'),
    btnOpenWhatif: $('#mkt-open-whatif'),
    btnSaveWhatif: $('#mkt-save-whatif'),
    btnSaveWhatifDlg: $('#mkt-save-whatif-dlg')
  };

  function announce(msg) {
    if (els.statusLive) els.statusLive.textContent = msg;
  }

  /* -------------------- Tabs (modern-web-guidance: tabs) -------------------- */
  function selectTab(tabId, { focusTab = false } = {}) {
    state.activeTab = tabId;
    els.tabBtns.forEach((btn) => {
      const on = btn.dataset.mktTab === tabId;
      btn.setAttribute('aria-selected', String(on));
      btn.toggleAttribute('focusgroupstart', on);
      btn.tabIndex = on ? 0 : -1;
      if (on) {
        if (focusTab) btn.focus();
        btn.scrollIntoView?.({ block: 'nearest', inline: 'nearest', container: 'nearest' });
      }
    });
    els.tabPanels.forEach((panel) => {
      const on = panel.dataset.mktPanel === tabId;
      if (on) {
        panel.removeAttribute('hidden');
      } else {
        panel.hidden = 'until-found';
      }
    });
    hideMarketTip();
    renderActiveTabCharts();
  }

  function bindTabs() {
    els.tabBtns.forEach((btn, idx) => {
      btn.addEventListener('click', () => selectTab(btn.dataset.mktTab));
      btn.addEventListener('keydown', (e) => {
        let next = -1;
        if (e.key === 'ArrowRight') next = (idx + 1) % els.tabBtns.length;
        else if (e.key === 'ArrowLeft') next = (idx - 1 + els.tabBtns.length) % els.tabBtns.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = els.tabBtns.length - 1;
        if (next !== -1) {
          e.preventDefault();
          selectTab(els.tabBtns[next].dataset.mktTab, { focusTab: true });
        }
      });
    });

    els.tabPanels.forEach((panel) => {
      panel.addEventListener('beforematch', () => {
        selectTab(panel.dataset.mktPanel);
      });
    });
  }

  /* -------------------- Data Loading (Demo / File / datasetStore) -------------------- */
  async function loadMatrixSource(matrix, { sourceType, sourceId, sourceName, openMapIfWeak = false }) {
    if (!Array.isArray(matrix) || matrix.length < 2) {
      toast('Файл не содержит данных (нужен заголовок и хотя бы 1 строка).');
      return false;
    }
    const headers = matrix[0].map((c, i) => String(c ?? '').trim() || `Колонка ${i + 1}`);
    const colMap = autoMapMarketColumns(headers);
    const rows = buildRowsFromMatrix(matrix, colMap);

    state.sourceType = sourceType;
    state.sourceId = sourceId;
    state.sourceName = sourceName;
    state.rawHeaders = headers;
    state.rawMatrix = matrix;
    state.colMap = colMap;
    state.parsedRows = rows;

    // Reset scoped filters cleanly for new dataset
    const hasEcoSpark = rows.some((r) => r.brand === 'EcoSpark');
    const cats = [...new Set(rows.map((r) => r.category).filter(Boolean))];
    state.filters = {
      category: cats.length > 1 ? cats[0] : 'all',
      period_mode: rows.some((r) => r.period && r.period.includes('-')) ? 'latest_12' : 'all',
      channel: 'all',
      our_brand: hasEcoSpark ? 'EcoSpark' : 'none',
      excluded_brands: [],
      unit_filter: 'all',
      price_step: null,
      compare_prev: true
    };

    if (els.dsLabel) {
      const short = sourceName.length > 22 ? `${sourceName.slice(0, 20)}…` : sourceName;
      els.dsLabel.textContent = short;
      els.dsLabel.title = sourceName;
    }

    const hasAnyPriceOrSales = colMap.price >= 0 || colMap.base_price >= 0 || colMap.promo_price >= 0 || colMap.sales_rub >= 0;
    if (openMapIfWeak && (!hasAnyPriceOrSales || rows.length === 0)) {
      openColumnMappingDialog();
      return true;
    }

    await recomputeAndRender();
    return true;
  }

  async function loadDemoCube() {
    state.loading = true;
    try {
      const resp = await fetch(DEMO_SAMPLE_URL, { cache: 'no-cache' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      const matrix = await parseXlsxBuffer(buf);
      await loadMatrixSource(matrix, {
        sourceType: 'demo',
        sourceId: 'demo',
        sourceName: 'Демо-куб'
      });
    } catch (err) {
      console.error('[Sparkle Market] Demo load failed:', err);
      toast(`Не удалось загрузить демо-куб: ${err?.message || err}`);
    } finally {
      state.loading = false;
    }
  }

  async function loadUserFile(file) {
    if (!file) return;
    if (file.size > IMPORT_LIMITS.MAX_FILE_BYTES) {
      toast('Файл превышает лимит 15 МБ.');
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      const ext = file.name.toLowerCase().split('.').pop();
      let matrix;
      if (ext === 'xlsx') {
        matrix = await parseXlsxBuffer(buf);
      } else {
        const text = decodeTextWithFallback(buf);
        const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || '';
        const delim = detectDelimiter(firstLine);
        matrix = parseDelimitedRows(text, delim);
      }
      await loadMatrixSource(matrix, {
        sourceType: 'file',
        sourceId: `file_${Date.now()}`,
        sourceName: file.name,
        openMapIfWeak: true
      });
      toast(`Загружен файл «${file.name}» (${Math.max(0, matrix.length - 1)} строк)`);
    } catch (err) {
      console.error('[Sparkle Market] File import error:', err);
      toast(`Ошибка импорта: ${err?.message || err}`);
    }
  }

  async function loadSavedDatasetById(dsId) {
    const list = await datasetStore.listDatasets();
    const ds = list.find((it) => it.id === dsId);
    if (!ds || !Array.isArray(ds.matrix) || ds.matrix.length < 2) {
      toast('Выбранный набор не содержит табличных строк.');
      return false;
    }
    await loadMatrixSource(ds.matrix, {
      sourceType: 'saved',
      sourceId: ds.id,
      sourceName: ds.name,
      openMapIfWeak: true
    });
    toast(`Открыт набор «${ds.name}»`);
    return true;
  }

  /* -------------------- Dataset Selector Popover -------------------- */
  async function renderDatasetPopover() {
    if (!els.dsList) return;
    const saved = await datasetStore.listDatasets();
    const parts = [];
    const demoActive = state.sourceType === 'demo';
    parts.push(`
      <button type="button" class="bi-ds-item${demoActive ? ' is-active' : ''}" data-mkt-src="demo">
        <span class="bi-ds-name">Демо FMCG-куб (ПММ и Уборка)</span>
        <span class="bi-ds-meta">2 категории · 24 мес. · 5 каналов · .xlsx</span>
      </button>
      <button type="button" class="bi-ds-item" data-mkt-src="upload">
        <span class="bi-ds-name">Загрузить файл (.xlsx / .csv)</span>
        <span class="bi-ds-meta">Локальный разбор в RAM (до 15 МБ)</span>
      </button>
    `);
    if (saved.length > 0) {
      parts.push('<div class="mkt-ds-sep">Сохранённые наборы (из «Атрибутов» / рынка)</div>');
      saved.forEach((ds) => {
        const active = state.sourceId === ds.id;
        const badge = ds.source === 'market_whatif' ? 'What-If' : (ds.storage === 'indexeddb' ? 'Disk' : 'RAM');
        parts.push(`
          <button type="button" class="bi-ds-item${active ? ' is-active' : ''}" data-mkt-src="saved" data-ds-id="${esc(ds.id)}">
            <span class="bi-ds-name">${esc(ds.name)}</span>
            <span class="bi-ds-meta">${ds.rowCount} строк · ${badge}</span>
          </button>
        `);
      });
    }
    setSafeHtml(els.dsList, parts.join(''));

    $$('[data-mkt-src]', els.dsList).forEach((btn) => {
      btn.addEventListener('click', async () => {
        try { els.dsPop?.hidePopover?.(); } catch { /* ignore */ }
        const kind = btn.dataset.mktSrc;
        if (kind === 'demo') {
          await loadDemoCube();
        } else if (kind === 'upload') {
          els.fileInput?.click();
        } else if (kind === 'saved') {
          await loadSavedDatasetById(btn.dataset.dsId);
        }
        renderDatasetPopover();
      });
    });
  }

  /* -------------------- Wasm Analysis & UI Sync -------------------- */
  async function recomputeAndRender() {
    if (!state.parsedRows.length) return;
    try {
      const res = await runWasmMarketAnalysis({
        rows: state.parsedRows,
        filters: {
          category: state.filters.category === 'all' ? null : state.filters.category,
          period_mode: state.filters.period_mode,
          channel: state.filters.channel === 'all' ? null : state.filters.channel,
          our_brand: state.filters.our_brand === 'none' ? null : state.filters.our_brand,
          excluded_brands: state.filters.excluded_brands,
          unit_filter: state.filters.unit_filter === 'all' ? null : state.filters.unit_filter,
          price_step: state.filters.price_step,
          compare_prev: state.filters.compare_prev
        }
      });
      state.result = res;
      syncFilterControls(res.profile);
      renderWarnings(res.profile);
      renderKpis(res.kpis, res.profile);
      renderActiveTabCharts();
      announce(`Аналитика рынка обновлена: ${res.kpis.sku_count} SKU, период ${res.profile.active_period_label}`);
    } catch (err) {
      console.error('[Sparkle Market] Wasm error:', err);
      toast(typeof err === 'string' ? err : (err?.message || 'Ошибка расчёта аналитики рынка'));
    }
  }

  function fillSelect(sel, options, currentVal) {
    if (!sel) return;
    setSafeHtml(sel, options.map((o) =>
      `<option value="${esc(o.value)}">${esc(o.label)}</option>`
    ).join(''));
    const exists = options.some((o) => o.value === currentVal);
    sel.value = exists ? currentVal : (options[0]?.value ?? '');
  }

  function syncFilterControls(profile) {
    if (!profile) return;

    // Header status badge (clean human-readable, no technical codes like What-If D4)
    if (els.tierBadge) {
      const modeText = profile.data_mode === 'full_cube'
        ? 'Куб продаж и промо'
        : (profile.data_mode === 'sales_only' ? 'Данные продаж' : 'Анализ полки');
      const perCnt = profile.periods?.length || 0;
      els.tierBadge.textContent = perCnt > 1 ? `${modeText} · ${perCnt} мес.` : modeText;
      els.tierBadge.hidden = false;
    }

    // Categories
    const catOpts = [{ value: 'all', label: 'Все категории' }]
      .concat(profile.categories.map((c) => ({ value: c, label: c })));
    fillSelect(els.catSel, catOpts, state.filters.category);
    // Hide category select if <= 1 category (anti-noise rule!)
    if (els.catSel?.parentElement) {
      els.catSel.parentElement.hidden = profile.categories.length <= 1;
    }

    // Periods
    const perOpts = [{ value: 'all', label: 'Весь период' }];
    const years = [...new Set(profile.periods.map((p) => p.slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort().reverse();
    if (profile.periods.length >= 12) perOpts.push({ value: 'latest_12', label: '12 мес.' });
    if (profile.periods.length >= 6) perOpts.push({ value: 'latest_6', label: '6 мес.' });
    if (profile.periods.length >= 3) perOpts.push({ value: 'latest_3', label: '3 мес.' });
    years.forEach((y) => perOpts.push({ value: y, label: `${y} г.` }));
    fillSelect(els.perSel, perOpts, state.filters.period_mode);
    if (els.perSel?.parentElement) {
      els.perSel.parentElement.hidden = profile.periods.length <= 1;
    }

    // Channels
    const chOpts = [{ value: 'all', label: 'Все' }]
      .concat(profile.channels.map((c) => ({ value: c, label: c })));
    fillSelect(els.chSel, chOpts, state.filters.channel);
    if (els.chSel?.parentElement) {
      els.chSel.parentElement.hidden = !profile.has_channels || profile.channels.length <= 1;
    }

    // Our Brand
    const brandOpts = [{ value: 'none', label: 'Не выбран' }]
      .concat(profile.brands.map((b) => ({ value: b, label: b })));
    fillSelect(els.brandSel, brandOpts, state.filters.our_brand);

    // Stress popover controls
    if (els.stepSel) {
      els.stepSel.value = state.filters.price_step ? String(state.filters.price_step) : 'auto';
    }
    if (els.unitSel) {
      els.unitSel.value = state.filters.unit_filter || 'all';
    }
    if (els.excludeList) {
      const exclSet = new Set(state.filters.excluded_brands);
      setSafeHtml(els.excludeList, profile.brands.map((b) => `
        <label class="mkt-excl-item">
          <input type="checkbox" value="${esc(b)}"${exclSet.has(b) ? ' checked' : ''}>
          <span>${esc(b)}</span>
        </label>
      `).join(''));
      $$('input[type="checkbox"]', els.excludeList).forEach((cb) => {
        cb.addEventListener('change', () => {
          const next = $$('input[type="checkbox"]:checked', els.excludeList).map((el) => el.value);
          state.filters.excluded_brands = next;
          recomputeAndRender();
        });
      });
    }

    // Active stress badge + integrated clear × inside capsule (matches #dashboard .bi-filter-wrap)
    const stressCount = state.filters.excluded_brands.length
      + (state.filters.price_step ? 1 : 0)
      + (state.filters.unit_filter && state.filters.unit_filter !== 'all' ? 1 : 0);
    if (els.stressCnt) {
      els.stressCnt.textContent = stressCount > 0 ? String(stressCount) : 'Авто';
      els.stressCnt.hidden = false;
    }
    if (els.stressClear) {
      els.stressClear.hidden = stressCount === 0;
    }
    if (els.stressBtn?.parentElement) {
      els.stressBtn.parentElement.classList.toggle('is-filtered', stressCount > 0);
    }
    if (els.stressBtn) {
      els.stressBtn.classList.toggle('is-filtered', stressCount > 0);
    }
  }

  function renderWarnings(profile) {
    if (!els.warnBar) return;
    const warns = profile?.warnings || [];
    if (!warns.length) {
      els.warnBar.hidden = true;
      els.warnBar.textContent = '';
      return;
    }
    els.warnBar.hidden = false;
    setSafeHtml(els.warnBar, warns.map((w) => `
      <div class="mkt-warn-item is-${esc(w.severity)}">
        <span class="mkt-warn-ic" aria-hidden="true">${w.severity === 'warn' ? '!' : 'i'}</span>
        <div class="mkt-warn-txt">
          <strong>${esc(w.title)}:</strong> ${esc(w.detail)}
        </div>
      </div>
    `).join(''));
  }

  function renderKpis(kpis, profile) {
    if (!els.kpiStrip || !kpis) return;
    const hasSales = profile.has_sales;
    const periodHuman = formatHumanPeriod(profile.active_period_label);
    const deltaEl = (val, suffix = '%', { riskOnRise = false, fallback = '' } = {}) => {
      if (val === null || val === undefined || !Number.isFinite(val)) {
        return `<dd class="dash-kpi-delta">${esc(fallback)}</dd>`;
      }
      const cls = riskOnRise
        ? (val > 0 ? 'is-warn-d' : (val < 0 ? 'is-pos' : ''))
        : (val > 0 ? 'is-pos' : (val < 0 ? 'is-neg' : ''));
      const arrow = val > 0 ? '▲' : (val < 0 ? '▼' : '•');
      const tail = fallback ? ` · ${esc(fallback)}` : '';
      return `<dd class="dash-kpi-delta ${cls}">${arrow} ${val > 0 ? '+' : ''}${fmtDec(val, 1)}${suffix}${tail}</dd>`;
    };

    const ourShort = kpis.our_brand_share_pct !== null && kpis.our_brand_share_pct !== undefined
      ? `Наш ${fmtPct(kpis.our_brand_share_pct)}`
      : `${kpis.sku_count} SKU`;

    setSafeHtml(els.kpiStrip, `
      <div class="dash-kpi-card">
        <dt>${hasSales ? 'Объём рынка' : 'Полка'} <span class="dash-kpi-yr">${esc(periodHuman)}</span></dt>
        <div class="dash-kpi-row">
          <dd class="dash-kpi-val">${esc(fmtMoney(kpis.total_sales, hasSales))}</dd>
          ${deltaEl(kpis.sales_delta_pct, '%', { fallback: ourShort })}
        </div>
      </div>
      <div class="dash-kpi-card">
        <dt>Средняя цена <span class="dash-kpi-yr">${esc(periodHuman)}</span></dt>
        <div class="dash-kpi-row">
          <dd class="dash-kpi-val">${esc(fmtPrice(kpis.avg_price))}</dd>
          <dd class="dash-kpi-delta">База ${esc(fmtPriceBare(kpis.avg_base_price))} ₽ · Промо ${esc(fmtPriceBare(kpis.avg_promo_price))} ₽</dd>
        </div>
      </div>
      <div class="dash-kpi-card">
        <dt>Доля промо <span class="dash-kpi-yr">${esc(periodHuman)}</span></dt>
        <div class="dash-kpi-row">
          <dd class="dash-kpi-val">${profile.has_promo ? esc(fmtPct(kpis.promo_share_pct)) : '—'}</dd>
          ${profile.has_promo
            ? deltaEl(kpis.promo_share_delta_pp, ' п.п.', { riskOnRise: true, fallback: `скидка −${Math.round(kpis.avg_discount_pct)}%` })
            : '<dd class="dash-kpi-delta">Нет данных промо</dd>'}
        </div>
      </div>
      <div class="dash-kpi-card">
        <dt>Медиана удельной цены <span class="dash-kpi-yr">${esc(periodHuman)}</span></dt>
        <div class="dash-kpi-row">
          <dd class="dash-kpi-val">${esc(fmtUnitPrice(kpis.median_unit_price, profile.norm_price_label))}</dd>
          <dd class="dash-kpi-delta">CR3 ${fmtPct(kpis.cr3_pct)} · ${kpis.brand_count} брендов</dd>
        </div>
      </div>
    `);
  }

  /* -------------------- Render Active Tab -------------------- */
  function renderActiveTabCharts() {
    const res = state.result;
    if (!res) return;
    const isDark = isDarkMode();
    const ourBrand = state.filters.our_brand === 'none' ? '' : state.filters.our_brand;

    if (state.activeTab === 'structure') {
      const orderedChannels = (res.channels || []).map((c) => c.channel);
      if (state.tierChartMode === 'channels') {
        if (els.tierTitle) els.tierTitle.textContent = 'Структура каналов по ценовым тирам';
        if (els.tierPeriodLbl) {
          els.tierPeriodLbl.textContent = `${formatHumanPeriod(res.profile.active_period_label)} · 100% разбивка по каналам · Клик раскрывает SKU`;
        }
        renderChannelByTierChart(els.chTiers, res.price_tiers, orderedChannels.length ? orderedChannels : res.profile.channels, {
          isDark,
          periodLabel: formatHumanPeriod(res.profile.active_period_label),
          onTierClick: (tier) => openDrillDialog(
            `Ценовой тир ${tier.label} ₽ — товары`,
            `${fmtMoney(tier.total_sales, res.profile.has_sales)} · ${formatHumanPeriod(res.profile.active_period_label)}`,
            tier.top_skus,
            res.profile
          )
        });
      } else {
        if (els.tierTitle) {
          els.tierTitle.textContent = state.tierChartMode === 'compare'
            ? 'Ценовые тиры: сравнение периодов'
            : 'Ценовые тиры: База и Промо';
        }
        if (els.tierPeriodLbl) {
          els.tierPeriodLbl.textContent = `${formatHumanPeriod(res.profile.active_period_label)} · шаг ${Math.round(res.profile.price_step_used)} ₽ · Клик по столбцу раскрывает SKU`;
        }
        renderPriceTiersChart(els.chTiers, res.price_tiers, {
          isDark,
          mode: state.tierChartMode,
          hasSales: res.profile.has_sales,
          hasPrev: Boolean(res.profile.prev_period_label),
          ourBrand,
          periodLabel: res.profile.active_period_label,
          prevPeriodLabel: res.profile.prev_period_label,
          onTierClick: (tier) => openDrillDialog(
            `Ценовой тир ${tier.label} ₽`,
            `${fmtMoney(tier.total_sales, res.profile.has_sales)} (${fmtPct(tier.share_pct)} рынка) · Промо ${fmtPct(tier.promo_share_pct)} · ${res.profile.active_period_label}`,
            tier.top_skus,
            res.profile
          )
        });
      }

      if (els.chPeriodLbl) {
        els.chPeriodLbl.textContent = `${formatHumanPeriod(res.profile.active_period_label)} · доли форматов ТТ и промо-зависимость`;
      }
      renderChannelsCard(res.channels, res.profile);
    } else if (state.activeTab === 'ppa') {
      renderPpaMatrix(res.ppa_matrix, res.profile);
      if (els.unitCurveMeta) {
        els.unitCurveMeta.textContent = `${res.profile.norm_price_label} · ${formatHumanPeriod(res.profile.active_period_label)}`;
      }
      renderUnitPriceCurveChart(els.chUnitCurve, res.unit_price_curve, {
        isDark,
        normPriceLabel: res.profile.norm_price_label,
        ourBrand
      });
      if (els.recCnt) {
        const n = res.recommendations?.length || 0;
        els.recCnt.textContent = n ? `${n} фасовок` : '';
      }
      renderRecommendations(res.recommendations, res.profile);
    } else if (state.activeTab === 'prices') {
      const dynPer = $('#mkt-dyn-period');
      if (dynPer && res.price_dynamics?.length) {
        const firstP = res.price_dynamics[0].period;
        const lastP = res.price_dynamics[res.price_dynamics.length - 1].period;
        dynPer.textContent = `Весь горизонт: ${formatHumanPeriod(`${firstP} — ${lastP}`)} (${res.price_dynamics.length} мес.)`;
      }
      const idxPer = $('#mkt-idx-period');
      if (idxPer) {
        idxPer.textContent = `${formatHumanPeriod(res.profile.active_period_label)} · взвеш. по продажам`;
      }
      if (state.dynChartMode === 'promo') {
        if (els.dynTitle) els.dynTitle.textContent = 'Динамика доли промо по месяцам';
        renderPromoTrendChart(els.chPriceDyn, res.promo_trend, { isDark, ourBrand });
        if (els.dynSignal) els.dynSignal.hidden = true;
      } else {
        if (els.dynTitle) els.dynTitle.textContent = 'Динамика базовой и промо-цены';
        renderPriceDynamicsChart(els.chPriceDyn, res.price_dynamics, { isDark, ourBrand });
        renderDynamicsSignal(res.dynamics_signal);
      }
      renderBrandIndices(res.price_indices, res.profile);
      renderTopSkusTable(res.top_skus, res.profile);
    }
  }

  /* -------------------- Tab 1: Channels Compact Summary -------------------- */
  function renderChannelsCard(channels, profile) {
    if (!els.chChannels) return;
    if (!channels || !channels.length || !profile.has_channels) {
      setSafeHtml(els.chChannels, '<p class="mkt-empty-note">В наборе нет колонки канала (HM / DRG / MD / SM / ECOM).</p>');
      return;
    }
    const maxShare = Math.max(1, ...channels.map((c) => c.share_pct));
    const rows = channels.map((c, idx) => {
      const barPct = Math.round((c.share_pct / maxShare) * 100);
      const col = getChannelColor(c.channel, idx);
      const isHigh = profile.has_promo && c.promo_share_pct >= 50;
      const promoVal = profile.has_promo
        ? `${isHigh ? '<span class="mkt-promo-mark" title="Промо-зависимость >50%" aria-hidden="true">!</span>' : ''}${fmtDec(c.promo_share_pct, 1)}`
        : '—';
      return `
        <div class="mkt-ch-row">
          <div class="mkt-ch-name">
            <span class="mkt-ch-dot" style="background:${col}" aria-hidden="true"></span>
            <strong>${esc(c.channel)}</strong>
          </div>
          <div class="mkt-ch-bar-cell">
            <div class="mkt-ch-track"><span class="mkt-ch-fill" style="width:${barPct}%;background:${col}"></span></div>
            <span class="mkt-mono">${fmtDec(c.share_pct, 1)}</span>
          </div>
          <div class="mkt-ch-stat${isHigh ? ' is-high' : ''}">${promoVal}</div>
          <div class="mkt-ch-stat">${esc(fmtPriceBare(c.avg_price))}</div>
          <div class="mkt-ch-stat">${c.avg_discount_pct > 0 ? `−${Math.round(c.avg_discount_pct)}` : '—'}</div>
        </div>
      `;
    }).join('');

    setSafeHtml(els.chChannels, `
      <div class="mkt-ch-table">
        <div class="mkt-ch-hd">
          <span>Канал</span>
          <span class="mkt-num-hd">Доля, %</span>
          <span class="mkt-num-hd">Промо, %</span>
          <span class="mkt-num-hd">Цена, ₽</span>
          <span class="mkt-num-hd">Скидка, %</span>
        </div>
        ${rows}
        <div class="mkt-ch-foot">
          <span>Итого: 100%</span>
          ${profile.has_promo ? '<span><span class="mkt-promo-mark" aria-hidden="true">!</span> Промо-зависимость &gt;50%</span>' : ''}
        </div>
      </div>
    `);
  }

  /* -------------------- Tab 2: PPA Matrix (Price × Pack Size) -------------------- */
  function renderPpaMatrix(matrix, profile) {
    if (!els.ppaWrap) return;

    // Unit switcher pills when multiple units exist
    if (els.ppaUnitSwitch) {
      if (profile.unit_mix && profile.unit_mix.length >= 2) {
        els.ppaUnitSwitch.hidden = false;
        setSafeHtml(els.ppaUnitSwitch, profile.unit_mix.map((u) => {
          const active = profile.active_unit_kind === u.unit_kind;
          return `<button type="button" class="bt sm mkt-unit-pill${active ? ' is-on' : ''}" data-mkt-unit="${esc(u.unit_kind)}" aria-pressed="${active}">${esc(u.unit_label)} (${u.sku_count})</button>`;
        }).join(''));
        $$('[data-mkt-unit]', els.ppaUnitSwitch).forEach((b) => {
          b.addEventListener('click', () => {
            state.filters.unit_filter = b.dataset.mktUnit;
            recomputeAndRender();
          });
        });
      } else {
        els.ppaUnitSwitch.hidden = true;
        els.ppaUnitSwitch.textContent = '';
      }
    }

    if (els.ppaMeta) {
      const exclNote = state.filters.excluded_brands.length
        ? ` · Исключены: ${state.filters.excluded_brands.join(', ')}`
        : '';
      els.ppaMeta.textContent = `${formatHumanPeriod(profile.active_period_label)} · Ед.: ${profile.active_unit_label || 'уп'} · Белых пятен: ${matrix.white_spot_count}${exclNote}`;
    }

    if (!matrix || !matrix.row_labels.length || !matrix.col_labels.length) {
      setSafeHtml(els.ppaWrap, '<p class="mkt-empty-note">Нет распознанных значений фасовки (г / мл / шт) для матрицы PPA.</p>');
      return;
    }

    const cellByRC = new Map();
    matrix.cells.forEach((c) => cellByRC.set(`${c.row_idx}_${c.col_idx}`, c));
    const maxPct = Math.max(1, matrix.max_cell_pct || 1);

    const headCols = matrix.col_labels.map((lbl, ci) =>
      `<th scope="col">${esc(lbl)}<span class="mkt-th-sub">${fmtPct(matrix.col_totals_pct[ci])}</span></th>`
    ).join('');

    const bodyRows = matrix.row_labels.map((rlbl, ri) => {
      const tds = matrix.col_labels.map((_, ci) => {
        const cell = cellByRC.get(`${ri}_${ci}`);
        if (!cell) return '<td>—</td>';
        const intensity = Math.min(1, Math.pow(cell.share_pct / maxPct, 0.72));
        const lvl = cell.share_pct <= 0 ? 0 : Math.min(5, Math.max(1, Math.ceil(intensity * 5)));
        const cls = [
          'mkt-ppa-cell',
          `lvl-${lvl}`,
          cell.is_white_spot ? 'is-ws' : '',
          cell.our_sku_count > 0 ? 'is-our' : ''
        ].filter(Boolean).join(' ');
        const valText = cell.share_pct > 0 ? `${cell.share_pct.toFixed(1).replace('.', ',')}%` : (cell.is_white_spot ? 'Ниша' : '—');
        const ourDot = cell.our_sku_count > 0 ? '<span class="mkt-our-dot" title="Присутствие нашего бренда" aria-label="Наш бренд">★</span>' : '';
        const wsMark = cell.is_white_spot ? '<span class="mkt-ws-mark" title="Белое пятно" aria-label="Белое пятно">◇</span>' : '';
        const title = cell.is_white_spot
          ? cell.white_spot_reason
          : `${cell.price_label} ₽ × ${cell.pack_label}: ${fmtPct(cell.share_pct)} (${cell.sku_count} SKU)`;
        return `
          <td class="${cls}">
            <button type="button" class="mkt-ppa-btn" data-rc="${ri}_${ci}" title="${esc(title)}">
              <span class="mkt-ppa-v">${valText}</span>
              ${ourDot}${wsMark}
            </button>
          </td>
        `;
      }).join('');
      return `
        <tr>
          <th scope="row">${esc(rlbl)}</th>
          ${tds}
          <td class="mkt-ppa-tot">${fmtPct(matrix.row_totals_pct[ri])}</td>
        </tr>
      `;
    }).join('');

    setSafeHtml(els.ppaWrap, `
      <div class="mkt-ppa-legend">
        <span><i class="mkt-lg-scale" aria-hidden="true"></i>Доля спроса (выше — насыщеннее)</span>
        <span><i class="mkt-lg-ws" aria-hidden="true">◇</i>Белое пятно (свободная ниша)</span>
        <span><i class="mkt-lg-our" aria-hidden="true">★</i>Присутствие нашего бренда</span>
        <span class="mkt-lg-hint">Клик по ячейке — список SKU</span>
      </div>
      <div class="table-wrapper mkt-tbl-wrap" tabindex="0" role="region" aria-label="Матрица Цена на Фасовку">
        <table class="mkt-ppa-tbl">
          <thead>
            <tr>
              <th scope="col">Тир, ₽ \\ Фасовка</th>
              ${headCols}
              <th scope="col">Итого</th>
            </tr>
          </thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
    `);

    $$('.mkt-ppa-btn', els.ppaWrap).forEach((btn) => {
      const cell = cellByRC.get(btn.dataset.rc);
      if (!cell) return;
      btn.removeAttribute('title');
      const buildTip = () => {
        if (cell.is_white_spot) {
          return `
            <div class="mkt-tip-hd"><b>${esc(cell.price_label)} ₽ × ${esc(cell.pack_label)}</b><span class="mkt-tip-tag">Белое пятно</span></div>
            <div class="mkt-tip-rows">
              <div><span>Потенциал:</span><b>Свободная ниша</b></div>
            </div>
            <div class="mkt-tip-foot">${esc(cell.white_spot_reason || 'Соседние ячейки с высоким спросом')}</div>
          `;
        }
        const ourLine = cell.our_sku_count > 0
          ? `<div><span>Наш бренд:</span><b>${cell.our_sku_count} SKU ★</b></div>`
          : '';
        return `
          <div class="mkt-tip-hd"><b>${esc(cell.price_label)} ₽ × ${esc(cell.pack_label)}</b></div>
          <div class="mkt-tip-rows">
            <div><span>Доля рынка:</span><b>${fmtPct(cell.share_pct)}</b></div>
            <div><span>Объём:</span><b>${esc(fmtMoney(cell.sales, profile.has_sales))}</b></div>
            <div><span>SKU в ячейке:</span><b>${cell.sku_count}</b></div>
            ${ourLine}
          </div>
          <div class="mkt-tip-foot">Клик — раскрыть список SKU</div>
        `;
      };
      btn.addEventListener('pointerenter', (e) => showMarketTip(e, buildTip()));
      btn.addEventListener('pointermove', (e) => showMarketTip(e, buildTip()));
      btn.addEventListener('pointerleave', hideMarketTip);
      btn.addEventListener('click', () => {
        hideMarketTip();
        const sub = cell.is_white_spot
          ? cell.white_spot_reason
          : `${fmtMoney(cell.sales, profile.has_sales)} (${fmtPct(cell.share_pct)} рынка) · ${cell.sku_count} SKU`;
        openDrillDialog(`Ячейка ${cell.price_label} ₽ × ${cell.pack_label}`, sub, cell.top_skus, profile);
      });
    });
  }

  /* -------------------- Tab 2: Auto PPA Recommendations Table -------------------- */
  function renderRecommendations(recs, profile) {
    if (!els.recWrap) return;
    if (!recs || !recs.length) {
      setSafeHtml(els.recWrap, '<p class="mkt-empty-note">Недостаточно данных по фасовкам для расчёта ориентиров.</p>');
      return;
    }
    const statusBadge = (s) => {
      if (s === 'white_spot') return '<span class="mkt-st-pill is-ws">◇ Ниша</span>';
      if (s === 'our_present') return '<span class="mkt-st-pill is-our">● Наш бренд</span>';
      return '<span class="mkt-st-pill">Ядро рынка</span>';
    };

    const rows = recs.map((r) => `
      <tr>
        <th scope="row">
          <div class="mkt-rec-pack">${esc(r.pack_label)}</div>
          <div class="mkt-rec-occ">${esc(r.occasion)} · ${fmtPct(r.sales_share_pct)}</div>
        </th>
        <td class="mkt-mono">
          <strong>${Math.round(r.rec_base_price)} / ${Math.round(r.rec_promo_price)} ₽</strong>
          <div class="mkt-rec-sub">-${r.rec_discount_pct.toFixed(0)}% · ${fmtUnitPrice(r.unit_price_promo, profile.norm_price_label)}</div>
        </td>
        <td class="mkt-mono">${profile.has_promo ? fmtPct(r.rec_promo_share_pct) : '—'}</td>
        <td>
          <div>${esc(r.top_channels)}</div>
          ${r.anchor_competitors ? `<div class="mkt-rec-sub" title="${esc(r.anchor_competitors)}">Якори: ${esc(r.anchor_competitors.slice(0, 44))}${r.anchor_competitors.length > 44 ? '…' : ''}</div>` : ''}
        </td>
        <td>${statusBadge(r.status)}</td>
      </tr>
    `).join('');

    setSafeHtml(els.recWrap, `
      <div class="table-wrapper mkt-tbl-wrap" tabindex="0" role="region" aria-label="Ориентиры позиционирования PPA">
        <table class="mkt-data-tbl">
          <thead>
            <tr>
              <th scope="col">Фасовка</th>
              <th scope="col">База / Промо</th>
              <th scope="col">Промо %</th>
              <th scope="col">Каналы и якори</th>
              <th scope="col">Статус</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `);
  }

  /* -------------------- Tab 3: Dynamics Signal + Brand Price Indices -------------------- */
  function renderDynamicsSignal(sig) {
    if (!els.dynSignal) return;
    if (!sig) {
      els.dynSignal.hidden = true;
      return;
    }
    els.dynSignal.hidden = false;
    const sev = (sig.code === 'catching_up_promo' || sig.code === 'promo_erosion') ? 'warn' : 'info';
    setSafeHtml(els.dynSignal, `
      <div class="mkt-sig-box is-${sev}">
        <strong>${esc(sig.title)}:</strong> ${esc(sig.detail)}
      </div>
    `);
  }

  function renderBrandIndices(indices, profile) {
    if (!els.idxWrap) return;
    if (!indices || !indices.length) {
      setSafeHtml(els.idxWrap, '<p class="mkt-empty-note">Нет брендов для расчёта прайс-индексов.</p>');
      return;
    }
    const rows = indices.slice(0, 12).map((b) => {
      const piDir = b.index_vs_direct_comp;
      const piCls = piDir > 1.08 ? 'is-prem' : (piDir < 0.92 ? 'is-low' : 'is-par');
      const piTag = piDir > 1.08 ? '↑' : (piDir < 0.92 ? '↓' : '=');
      const rowCls = b.is_our_brand ? 'is-our-row' : '';
      const stmAlreadyNamed = /стм/i.test(b.brand);
      return `
        <tr class="${rowCls}">
          <th scope="row">
            <span>${esc(b.brand)}</span>
            ${b.is_our_brand ? '<span class="mkt-our-chip">Наш</span>' : ''}
            ${b.is_stm && !stmAlreadyNamed ? '<span class="mkt-stm-chip">СТМ</span>' : ''}
          </th>
          <td class="mkt-mono mkt-num">${fmtDec(b.sales_share_pct, 1)}</td>
          <td class="mkt-mono mkt-num">${esc(fmtPriceBare(b.weighted_avg_price))}</td>
          <td class="mkt-mono mkt-num">${fmtDec(b.index_vs_market, 2)}</td>
          <td class="mkt-mono mkt-num">
            <span class="mkt-pi-txt ${piCls}" title="Индекс удельной цены к Top-5 прямым конкурентам в сопоставимом формате S(i←j)">${piTag} ${fmtDec(piDir, 2)}</span>
          </td>
          <td class="mkt-mono mkt-num">${profile.has_promo ? fmtDec(b.promo_share_pct, 1) : '—'}</td>
        </tr>
      `;
    }).join('');

    setSafeHtml(els.idxWrap, `
      <div class="table-wrapper mkt-tbl-wrap" tabindex="0" role="region" aria-label="Взвешенные прайс-индексы брендов">
        <table class="mkt-data-tbl">
          <thead>
            <tr>
              <th scope="col">Бренд</th>
              <th scope="col" class="mkt-num">Доля, %</th>
              <th scope="col" class="mkt-num">Цена, ₽</th>
              <th scope="col" class="mkt-num" title="Отношение взвешенной по продажам цены бренда к средневзвешенной цене рынка">PI рынок</th>
              <th scope="col" class="mkt-num" title="Индекс к Top-5 прямым конкурентам в сопоставимом формате по матрице S(i←j)">PI конк.</th>
              <th scope="col" class="mkt-num">Промо, %</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <div class="mkt-idx-foot">PI рынок — индекс к средней цене категории · PI конк. — к Топ-5 прямым конкурентам в сопоставимой фасовке.</div>
    `);
  }

  /* -------------------- Tab 3: Top-SKU Pareto Table (Sortable + Searchable) -------------------- */
  function renderTopSkusTable(skus, profile) {
    if (!els.topSkuWrap) return;
    const q = state.topSkuSearch.trim().toLowerCase();
    let list = (skus || []).filter((s) =>
      !q || s.sku.toLowerCase().includes(q) || s.brand.toLowerCase().includes(q) || s.pack_label.toLowerCase().includes(q)
    );

    const k = state.topSkuSortKey;
    const dir = state.topSkuSortDir === 'asc' ? 1 : -1;
    list = list.slice().sort((a, b) => {
      const av = a[k];
      const bv = b[k];
      if (typeof av === 'string') return av.localeCompare(bv, 'ru') * dir;
      return ((av || 0) - (bv || 0)) * dir;
    });

    if (els.topSkuCount) {
      els.topSkuCount.textContent = `${list.length} из ${skus?.length || 0} SKU · ${formatHumanPeriod(profile.active_period_label)}`;
    }

    const thBtn = (key, label) => {
      const active = state.topSkuSortKey === key;
      const ariaSort = active ? (state.topSkuSortDir === 'asc' ? 'ascending' : 'descending') : 'none';
      const arrow = active ? (state.topSkuSortDir === 'asc' ? ' ▲' : ' ▼') : '';
      return `<th scope="col" aria-sort="${ariaSort}"><button type="button" class="mkt-sort-btn" data-mkt-sort="${key}">${label}${arrow}</button></th>`;
    };

    const bodyRows = list.map((s) => `
      <tr class="${s.is_our_brand ? 'is-our-row' : ''}">
        <td class="mkt-mono">${s.rank}</td>
        <th scope="row">
          <span class="mkt-sku-name" title="${esc(s.sku)}">${esc(s.sku)}</span>
          ${s.is_our_brand ? '<span class="mkt-our-chip">Наш</span>' : ''}
        </th>
        <td>${esc(s.brand)}</td>
        <td class="mkt-mono">${esc(s.pack_label || '—')}</td>
        <td class="mkt-mono">${esc(fmtMoney(s.sales, profile.has_sales))}</td>
        <td class="mkt-mono">${fmtPct(s.share_pct)}</td>
        <td class="mkt-mono">
          <span class="mkt-abc-pill is-${esc(s.abc_class.toLowerCase())}">${esc(s.abc_class)}</span>
          <span>${fmtPct(s.cum_share_pct)}</span>
        </td>
        <td class="mkt-mono">${esc(fmtPrice(s.avg_price))}</td>
        <td class="mkt-mono">${esc(fmtUnitPrice(s.unit_price, ''))}</td>
        <td class="mkt-mono">${profile.has_promo ? fmtPct(s.promo_share_pct) : '—'}</td>
        <td>${esc(s.top_channel || '—')}</td>
      </tr>
    `).join('');

    setSafeHtml(els.topSkuWrap, `
      <div class="table-wrapper mkt-tbl-wrap mkt-top-tbl-scroll" tabindex="0" role="region" aria-label="Топ SKU рынка по продажам">
        <table class="mkt-data-tbl">
          <thead>
            <tr>
              ${thBtn('rank', '#')}
              ${thBtn('sku', 'Товар (SKU)')}
              ${thBtn('brand', 'Бренд')}
              ${thBtn('pack_label', 'Фасовка')}
              ${thBtn('sales', profile.has_sales ? 'Продажи' : 'Строк')}
              ${thBtn('share_pct', 'Доля')}
              ${thBtn('cum_share_pct', 'ABC / Накоп.')}
              ${thBtn('avg_price', 'Ср. цена')}
              ${thBtn('unit_price', profile.norm_price_label)}
              ${thBtn('promo_share_pct', 'Промо %')}
              ${thBtn('top_channel', 'Топ канал')}
            </tr>
          </thead>
          <tbody>${bodyRows || '<tr><td colspan="11" class="mkt-empty-note">Ничего не найдено.</td></tr>'}</tbody>
        </table>
      </div>
    `);

    $$('[data-mkt-sort]', els.topSkuWrap).forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.mktSort;
        if (state.topSkuSortKey === key) {
          state.topSkuSortDir = state.topSkuSortDir === 'desc' ? 'asc' : 'desc';
        } else {
          state.topSkuSortKey = key;
          state.topSkuSortDir = key === 'sku' || key === 'brand' || key === 'rank' ? 'asc' : 'desc';
        }
        renderTopSkusTable(state.result?.top_skus, state.result?.profile);
        announce(`Таблица отсортирована по «${btn.textContent.replace(/[▲▼]/g, '').trim()}»`);
      });
    });
  }

  /* -------------------- Drill-Down Dialog -------------------- */
  function openDrillDialog(title, sub, skus, profile) {
    if (!els.drillDlg) return;
    if (els.drillTitle) els.drillTitle.textContent = title;
    if (els.drillSub) els.drillSub.textContent = sub;
    if (els.drillBody) {
      if (!skus || !skus.length) {
        setSafeHtml(els.drillBody, '<p class="mkt-empty-note">В этой ячейке нет SKU — это потенциальное «белое пятно» полки.</p>');
      } else {
        const rows = skus.map((s) => `
          <tr class="${s.is_our_brand ? 'is-our-row' : ''}">
            <th scope="row">${esc(s.sku)}${s.is_our_brand ? ' <span class="mkt-our-chip">Наш</span>' : ''}</th>
            <td>${esc(s.brand)}</td>
            <td class="mkt-mono">${esc(s.pack_label)}</td>
            <td class="mkt-mono">${esc(fmtMoney(s.sales, profile.has_sales))}</td>
            <td class="mkt-mono">${fmtPct(s.share_pct)}</td>
            <td class="mkt-mono">${esc(fmtPrice(s.base_price))} / ${esc(fmtPrice(s.promo_price))}</td>
            <td class="mkt-mono">${esc(fmtUnitPrice(s.unit_price, profile.norm_price_label))}</td>
            <td>${esc(s.top_channel)}</td>
          </tr>
        `).join('');
        setSafeHtml(els.drillBody, `
          <div class="table-wrapper mkt-tbl-wrap" tabindex="0" role="region" aria-label="Детализация SKU">
            <table class="mkt-data-tbl">
              <thead>
                <tr>
                  <th scope="col">SKU</th>
                  <th scope="col">Бренд</th>
                  <th scope="col">Фасовка</th>
                  <th scope="col">${profile.has_sales ? 'Продажи' : 'Позиций'}</th>
                  <th scope="col">Доля здесь</th>
                  <th scope="col">База / Промо</th>
                  <th scope="col">Удельная</th>
                  <th scope="col">Канал</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        `);
      }
    }
    els.drillDlg.returnValue = '';
    els.drillDlg.showModal();
  }

  /* -------------------- Column Mapping Dialog -------------------- */
  function openColumnMappingDialog() {
    if (!els.mapDlg || !state.rawHeaders.length) {
      toast('Сначала загрузите файл или набор данных.');
      return;
    }
    const opts = [{ value: '-1', label: '— Не использовать —' }]
      .concat(state.rawHeaders.map((h, i) => ({ value: String(i), label: `${h} (кол. ${i + 1})` })));

    setSafeHtml(els.mapGrid, MARKET_FIELDS.map((f) => `
      <label class="mkt-map-field">
        <span>${esc(f.label)}</span>
        <select class="st-input" data-map-key="${esc(f.key)}">
          ${opts.map((o) => `<option value="${o.value}"${String(state.colMap[f.key] ?? -1) === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}
        </select>
      </label>
    `).join(''));

    // 3-row preview
    const previewRows = state.rawMatrix.slice(0, 4);
    if (els.mapPreview && previewRows.length) {
      const ths = previewRows[0].slice(0, 8).map((c) => `<th>${esc(c)}</th>`).join('');
      const trs = previewRows.slice(1).map((r) =>
        `<tr>${r.slice(0, 8).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`
      ).join('');
      setSafeHtml(els.mapPreview, `<table class="mkt-data-tbl"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`);
    }

    els.mapDlg.returnValue = '';
    els.mapDlg.showModal();
  }

  /* -------------------- What-If Background Handoff Inspector & Save -------------------- */
  function openWhatIfDialog() {
    const h = state.result?.whatif_handoff;
    if (!els.whatifDlg || !h) {
      toast('Нет рассчитанного контракта What-If.');
      return;
    }
    const sample = h.sku_catalog.slice(0, 12);
    const rows = sample.map((s) => {
      const comps = (s.top_competitors || []).slice(0, 3)
        .map((c) => {
          const shortSku = c.sku.length > 26 ? `${c.sku.slice(0, 24)}…` : c.sku;
          return `${esc(shortSku)} (${c.similarity.toFixed(2)})`;
        })
        .join(' · ') || '—';
      return `
        <tr>
          <th scope="row">${esc(s.sku)}</th>
          <td>${esc(s.owner_role === 'own' ? 'Наш' : (s.owner_role === 'stm' ? 'СТМ' : 'Конкурент'))}</td>
          <td class="mkt-mono">${esc(s.occasion_bucket)} · ${s.pack_value} ${esc(s.unit_kind)}</td>
          <td class="mkt-mono">${fmtUnitPrice(s.base_norm_unit_price, state.result.profile.norm_price_label)}</td>
          <td class="mkt-mono">${esc(s.price_tier)} ₽</td>
          <td>${comps}</td>
        </tr>
      `;
    }).join('');

    setSafeHtml(els.whatifBody, `
      <div class="mkt-wi-summary">
        <div class="spec-tile"><span class="spec-k">Data Tier</span><span class="spec-v">${esc(h.ready_tier)}</span></div>
        <div class="spec-tile"><span class="spec-k">Гранулярность</span><span class="spec-v">${esc(h.granularity)} (${h.periods_count})</span></div>
        <div class="spec-tile"><span class="spec-k">SKU в графе S(i←j)</span><span class="spec-v">${h.sku_count}</span></div>
        <div class="spec-tile"><span class="spec-k">Параметры S(i←j)</span><span class="spec-v">τ=${h.tau_w} · σ=${h.sigma_p} · γ=${h.gamma_up}</span></div>
      </div>
      <p class="mkt-wi-note">
        Эти параметры рассчитываются в фоновом режиме поверх ваших данных (экзогенная базовая удельная цена p̄<sup>norm</sup>, гнёзда Occasion, асимметричные веса прямых конкурентов S(i←j) и индекс цен конкурентов) и сохраняются в <code>datasetStore</code> для следующего модуля <b>What-If</b> без загромождения графиков.
      </p>
      <div class="table-wrapper mkt-tbl-wrap" tabindex="0" role="region" aria-label="Предпросмотр контракта What-If">
        <table class="mkt-data-tbl">
          <thead>
            <tr>
              <th scope="col">SKU</th>
              <th scope="col">Роль</th>
              <th scope="col">Гнездо PPA</th>
              <th scope="col">База p̄<sup>norm</sup></th>
              <th scope="col">Тир</th>
              <th scope="col">Top-3 конкурента S(i←j)</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `);

    els.whatifDlg.returnValue = '';
    els.whatifDlg.showModal();
  }

  async function saveWhatIfHandoffToStore() {
    const h = state.result?.whatif_handoff;
    if (!h || !h.sku_catalog.length) {
      toast('Нет данных для сохранения контракта What-If.');
      return;
    }
    const headers = [
      'SKU', 'Категория', 'Бренд', 'Роль', 'Фасовка', 'Ед.', 'Гнездо_Occasion',
      'Ценовой_тир', 'Базовая_цена', 'Базовая_удельная_цена', 'Ср_скидка_%',
      'Доля_промо_%', 'Доля_рынка_%', 'Индекс_конкурентов_lnP', 'Top3_конкуренты_S'
    ];
    const matrix = [headers];
    h.sku_catalog.forEach((s) => {
      const comps = (s.top_competitors || []).slice(0, 3)
        .map((c) => `${c.sku} [${c.similarity.toFixed(2)}]`)
        .join(' | ');
      matrix.push([
        s.sku, s.category, s.brand, s.owner_role, String(s.pack_value), s.unit_kind,
        s.occasion_bucket, s.price_tier, String(s.base_regular_price), String(s.base_norm_unit_price),
        String(s.avg_promo_discount_pct), String(s.promo_share_pct), String(s.sales_share_pct),
        s.comp_price_index !== null && s.comp_price_index !== undefined ? String(s.comp_price_index) : '',
        comps
      ]);
    });
    const catLabel = state.filters.category === 'all' ? 'Рынок' : state.filters.category;
    const saved = await datasetStore.saveDataset({
      name: `What-If контракт · ${catLabel} (${h.ready_tier})`,
      headers,
      matrix,
      storage: 'session',
      source: 'market_whatif'
    });
    await refreshSavedDatasetsUi?.();
    await renderDatasetPopover();
    toast(`Сохранён обогащённый справочник «${saved.name}» (${h.sku_count} SKU) в RAM.`);
  }

  /* -------------------- Exports (CSV UTF-8 BOM + XLSX) -------------------- */
  function exportMarketCsv() {
    const res = state.result;
    if (!res || !res.top_skus.length) {
      toast('Нет данных для экспорта.');
      return;
    }
    const headers = [
      'Ранг', 'Товар (SKU)', 'Бренд', 'Категория', 'Фасовка', 'Гнездо',
      res.profile.has_sales ? 'Продажи (руб)' : 'Позиций',
      'Доля (%)', 'Накопленная доля (%)', 'ABC',
      'Средняя цена (руб)', 'Базовая цена (руб)', 'Промо цена (руб)',
      'Скидка (%)', 'Доля промо (%)', `Удельная цена (${res.profile.norm_price_label})`,
      'Топ канал', 'Период'
    ];
    const fmtDec = (v) => Number.isFinite(v) ? String(v).replace('.', ',') : '';
    const lines = [headers.map(csvEscape).join(';')];
    res.top_skus.forEach((s) => {
      lines.push([
        s.rank, s.sku, s.brand, s.category, s.pack_label, s.occasion,
        fmtDec(s.sales), fmtDec(s.share_pct), fmtDec(s.cum_share_pct), s.abc_class,
        fmtDec(s.avg_price), fmtDec(s.base_price), fmtDec(s.promo_price),
        fmtDec(s.discount_pct), fmtDec(s.promo_share_pct), fmtDec(s.unit_price),
        s.top_channel, res.profile.active_period_label
      ].map(csvEscape).join(';'));
    });

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sparkle_market_${res.profile.active_period_label.replace(/[^a-zA-Z0-9а-яА-Я_-]+/g, '_')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Экспорт CSV выполнен (UTF-8 BOM, разделитель ;).');
  }

  function exportMarketXlsx() {
    const res = state.result;
    if (!res || !res.top_skus.length) {
      toast('Нет данных для экспорта.');
      return;
    }
    const matrix = [
      [
        'Ранг', 'SKU', 'Бренд', 'Категория', 'Фасовка', 'Гнездо',
        res.profile.has_sales ? 'Продажи (руб)' : 'Позиций',
        'Доля %', 'Накоп. %', 'ABC', 'Ср. цена', 'База', 'Промо',
        'Скидка %', 'Доля промо %', res.profile.norm_price_label, 'Канал'
      ],
      ...res.top_skus.map((s) => [
        s.rank, s.sku, s.brand, s.category, s.pack_label, s.occasion,
        s.sales, s.share_pct, s.cum_share_pct, s.abc_class,
        s.avg_price, s.base_price, s.promo_price, s.discount_pct,
        s.promo_share_pct, s.unit_price, s.top_channel
      ])
    ];
    const bytes = buildXlsxBytes(matrix, 'Аналитика рынка');
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sparkle_market_analytics.xlsx';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Экспорт Excel (.xlsx) выполнен.');
  }

  /* -------------------- Event Binding -------------------- */
  function bindEvents() {
    bindTabs();

    els.fileInput?.addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (f) await loadUserFile(f);
    });

    els.catSel?.addEventListener('change', () => {
      state.filters.category = els.catSel.value;
      state.filters.excluded_brands = [];
      state.filters.unit_filter = 'all';
      state.filters.price_step = null;
      recomputeAndRender();
    });

    els.perSel?.addEventListener('change', () => {
      state.filters.period_mode = els.perSel.value;
      recomputeAndRender();
    });

    els.chSel?.addEventListener('change', () => {
      state.filters.channel = els.chSel.value;
      recomputeAndRender();
    });

    els.brandSel?.addEventListener('change', () => {
      state.filters.our_brand = els.brandSel.value;
      recomputeAndRender();
    });

    els.stepSel?.addEventListener('change', () => {
      state.filters.price_step = els.stepSel.value === 'auto' ? null : Number(els.stepSel.value);
      recomputeAndRender();
    });

    els.unitSel?.addEventListener('change', () => {
      state.filters.unit_filter = els.unitSel.value;
      recomputeAndRender();
    });

    const resetStress = (e) => {
      e?.stopPropagation?.();
      state.filters.excluded_brands = [];
      state.filters.price_step = null;
      state.filters.unit_filter = 'all';
      recomputeAndRender();
      toast('Stress-фильтры и параметры тиров сброшены');
    };
    els.stressClear?.addEventListener('click', resetStress);
    $('#mkt-stress-reset-pop')?.addEventListener('click', resetStress);
    $('#mkt-stress-uncheck')?.addEventListener('click', () => {
      if (!state.filters.excluded_brands.length) return;
      state.filters.excluded_brands = [];
      recomputeAndRender();
    });

    // Fallback popover positioning when CSS Anchor Positioning is unsupported (modern-web-guidance)
    if (typeof CSS === 'undefined' || !CSS.supports('position-area: block-end')) {
      [
        ['#mkt-ds-pop', '#mkt-ds-btn', 'start'],
        ['#mkt-stress-pop', '#mkt-stress-btn', 'start'],
        ['#mkt-act-pop', '#mkt-act-btn', 'end']
      ].forEach(([popSel, btnSel, align]) => {
        const pop = $(popSel);
        const btn = $(btnSel);
        if (!pop || !btn) return;
        pop.addEventListener('beforetoggle', (e) => {
          if (e.newState !== 'open') return;
          const r = btn.getBoundingClientRect();
          pop.style.position = 'fixed';
          pop.style.inset = 'auto';
          pop.style.margin = '0';
          pop.style.top = `${Math.round(r.bottom + 6)}px`;
          if (align === 'end') {
            pop.style.right = `${Math.max(12, Math.round(window.innerWidth - r.right))}px`;
            pop.style.left = 'auto';
          } else {
            pop.style.left = `${Math.max(12, Math.round(r.left))}px`;
            pop.style.right = 'auto';
          }
        });
      });
    }

    els.resetBtn?.addEventListener('click', () => {
      const cats = state.result?.profile?.categories || [];
      const hasEco = state.result?.profile?.brands?.includes('EcoSpark');
      state.filters = {
        category: cats.length > 1 ? cats[0] : 'all',
        period_mode: state.result?.profile?.periods?.length >= 12 ? 'latest_12' : 'all',
        channel: 'all',
        our_brand: hasEco ? 'EcoSpark' : 'none',
        excluded_brands: [],
        unit_filter: 'all',
        price_step: null,
        compare_prev: true
      };
      state.topSkuSearch = '';
      if (els.topSkuSearch) els.topSkuSearch.value = '';
      recomputeAndRender();
      toast('Фильтры аналитики рынка сброшены');
    });

    els.tierModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tierChartMode = btn.dataset.mktTierMode;
        els.tierModeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        renderActiveTabCharts();
      });
    });

    els.dynModeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        state.dynChartMode = btn.dataset.mktDynMode;
        els.dynModeBtns.forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
        renderActiveTabCharts();
      });
    });

    els.topSkuSearch?.addEventListener('input', () => {
      state.topSkuSearch = els.topSkuSearch.value;
      renderTopSkusTable(state.result?.top_skus, state.result?.profile);
    });

    // Export & dialogs
    els.btnCsv?.addEventListener('click', () => {
      try { $('#mkt-act-pop')?.hidePopover?.(); } catch { /* ignore */ }
      exportMarketCsv();
    });
    els.btnXlsx?.addEventListener('click', () => {
      try { $('#mkt-act-pop')?.hidePopover?.(); } catch { /* ignore */ }
      exportMarketXlsx();
    });
    els.btnOpenMap?.addEventListener('click', () => {
      try { $('#mkt-act-pop')?.hidePopover?.(); } catch { /* ignore */ }
      openColumnMappingDialog();
    });
    els.btnOpenWhatif?.addEventListener('click', () => {
      try { $('#mkt-act-pop')?.hidePopover?.(); } catch { /* ignore */ }
      openWhatIfDialog();
    });
    els.btnSaveWhatif?.addEventListener('click', () => {
      try { $('#mkt-act-pop')?.hidePopover?.(); } catch { /* ignore */ }
      saveWhatIfHandoffToStore();
    });
    els.btnSaveWhatifDlg?.addEventListener('click', async () => {
      await saveWhatIfHandoffToStore();
      els.whatifDlg?.close();
    });

    $('#mkt-drill-close')?.addEventListener('click', () => els.drillDlg?.close());
    $('#mkt-map-close')?.addEventListener('click', () => els.mapDlg?.close());
    $('#mkt-whatif-close')?.addEventListener('click', () => els.whatifDlg?.close());
    $('#mkt-map-apply')?.addEventListener('click', async () => {
      const nextMap = {};
      $$('[data-map-key]', els.mapGrid).forEach((sel) => {
        nextMap[sel.dataset.mapKey] = Number(sel.value);
      });
      state.colMap = nextMap;
      state.parsedRows = buildRowsFromMatrix(state.rawMatrix, nextMap);
      els.mapDlg?.close();
      if (!state.parsedRows.length) {
        toast('По выбранным колонкам не найдено валидных строк.');
        return;
      }
      await recomputeAndRender();
      toast('Маппинг колонок применён');
    });

    // ResizeObserver for crisp responsive SVG charts
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (!section.classList.contains('on')) return;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => renderActiveTabCharts(), 90);
      });
      ro.observe(section);
    }
  }

  bindEvents();

  return {
    async ensureMarketDataAndRender({ datasetId = null } = {}) {
      await renderDatasetPopover();
      if (datasetId) {
        await loadSavedDatasetById(datasetId);
        initialized = true;
        return;
      }
      if (!initialized && !state.parsedRows.length) {
        initialized = true;
        await loadDemoCube();
      } else {
        renderActiveTabCharts();
      }
    },
    rerender() {
      if (state.result && section.classList.contains('on')) {
        renderActiveTabCharts();
      }
    },
    refreshSavedDatasets() {
      return renderDatasetPopover();
    },
    openSavedDataset: loadSavedDatasetById
  };
}
