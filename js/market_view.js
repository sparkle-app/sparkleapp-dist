/**
 * Sparkle Market Analytics & Price-Pack Architecture Module (#market)
 * Lazy-loaded ES module powered by Rust Wasm (market.rs + rgm.rs).
 * Supports progressive data modes (FullCube / SalesOnly / ShelfOnly),
 * seamless handoff from #attributes (datasetStore), and background #whatif contract generation.
 */

import { runWasmMarketAnalysis } from './wasm_loader.js?v=3.58.28';
import {
  parseXlsxBuffer,
  decodeTextWithFallback,
  detectDelimiter,
  parseDelimitedRows,
  IMPORT_LIMITS
} from './file_import.js?v=3.58.28';
import { buildXlsxBytes } from './xlsx_export.js?v=3.58.28';
import { datasetStore } from './dataset_store.js?v=3.58.28';
import {
  readMarketPersistFlag,
  writeMarketPersistFlag,
  saveMarketRecordToDisk,
  loadMarketRecordFromDisk,
  clearMarketDiskCache
} from './analytics_storage.js?v=3.58.28';
import { csvEscape } from './bi_utils.js?v=3.58.28';
import { esc, setSafeHtml } from './ui_helpers.js?v=3.58.28';
import {
  renderPriceTiersChart,
  renderChannelByTierChart,
  renderPromoTrendChart,
  renderUnitPriceCurveChart,
  renderPriceDynamicsChart,
  getChannelColor,
  showMarketTip,
  hideMarketTip
} from './market_charts.js?v=3.58.28';

const MARKET_SAMPLES = [
  {
    id: 'demo_dunnhumby',
    url: './assets/samples/dunnhumby_breakfast_market.csv',
    ext: 'csv',
    title: 'Пример 1 · Ритейл-куб (Dunnhumby, 4 кат.)',
    shortName: 'Ритейл (Dunnhumby)',
    meta: '24 798 стр. · 37 мес. · 3 кан. · По умолчанию'
  },
  {
    id: 'demo_fmcg',
    url: './assets/samples/market_demo_fmcg.xlsx',
    ext: 'xlsx',
    title: 'Пример 2 · Демо FMCG-куб (ПММ и Уборка)',
    shortName: 'Демо FMCG-куб',
    meta: '2 кат. · 24 мес. · 5 кан.'
  }
];

const MARKET_FIELDS = [
  { key: 'sku', label: 'Товар / SKU *', req: true, desc: 'Обязательное поле: полное наименование товара (SKU). Из него также может автоматически извлекаться фасовка (г / мл / шт).', re: /^(товар|название(\s+товара)?|наименование|sku|позиция|номенклатура|product|исходн)/i },
  { key: 'category', label: 'Категория', desc: 'Товарная категория или сегмент (например, «Таблетки для ПММ»). Используется для фильтрации и расчёта границ рынка.', re: /^(категор|подкатегор|сегмент|category|subcat)/i },
  { key: 'brand', label: 'Бренд', desc: 'Торговая марка товара. Нужна для выделения ваших брендов, анализа конкурентов и расчёта прайс-индекса (PI).', re: /^(бренд|марк|производит|brand)/i },
  { key: 'channel', label: 'Канал / Формат ТТ', desc: 'Канал продаж или формат торговой точки (например, HM, DRG, MD, ECOM, SM). Используется для таблицы каналов и разбивки тиров.', re: /^(канал|формат(\s+тт)?|сеть|channel|banner)/i },
  { key: 'period', label: 'Период / Дата', desc: 'Месяц или дата продаж (например, 2025-01 или Янв 2025). Нужна для динамики цен, промо-тренда и сравнения периодов.', re: /^(период|дата|месяц|недел|period|date|month)/i },
  { key: 'year', label: 'Год (если отдельно)', desc: 'Отдельная колонка с годом, если в колонке «Период» указан только номер или название месяца без года.', re: /^(год|year)$/i },
  { key: 'pack_value', label: 'Фасовка / Вес / Объём', desc: 'Числовой размер упаковки (например, 500 г, 1000 мл, 30 шт). Нужен для матрицы PPA и расчёта удельной цены.', re: /^(фасов|вес|масс|об[ъь]?[её]м|вложим|размер|pack|weight|volume)/i },
  { key: 'unit_hint', label: 'Единица (г/мл/шт)', desc: 'Единица измерения фасовки (г, кг, мл, л, шт). Если не указана, определяется автоматически из названия SKU.', re: /^(ед\.?$|единиц|тип\s+ед|uom|unit_?(measure|hint|type)|measure$)/i },
  { key: 'sales_rub', label: 'Продажи (руб)', desc: 'Общая выручка по SKU в рублях за период. Используется для взвешивания ценовых тиров, долей рынка и средней цены.', re: /^(продажи\s*\(?\s*руб|выручк|сумма|оборот|sales(\s*_?rub)?|revenue)/i },
  { key: 'units', label: 'Продажи (уп / шт)', desc: 'Количество проданных упаковок/штук за период. Используется для расчёта средней цены и объёмов в натуральном выражении.', re: /^(продажи\s*\(?\s*шт|кол-?во\s*уп|упаков|количеств|units|qty|quantity)/i },
  { key: 'price', label: 'Средняя / Полочная цена *', desc: 'Фактическая средняя или полочная цена за упаковку в рублях (с учётом акций). Обязательна для режима полки (или пара «Базовая + Промо-цена»).', re: /^(средн.*цен|цена(\s*\(?руб|\s*\/?\s*шт)?$|price|avg_?price)/i },
  { key: 'base_price', label: 'Базовая (регулярная) цена', desc: 'Регулярная цена на полке без скидок и промо-акций (РРЦ / Regular Price). Нужна для расчёта глубины скидки и коридора цен.', re: /^(базов.*цен|регуляр.*цен|база|ррц|base_?price|reg_?price|rrp)/i },
  { key: 'promo_price', label: 'Промо-цена', desc: 'Цена товара во время промо-акции (в рублях). Используется вместе с базовой ценой для расчёта глубины скидки.', re: /^(промо[\s_-]*цен|акцион.*цен|promo_?price)/i },
  { key: 'promo_sales_rub', label: 'Промо-продажи (руб)', desc: 'Выручка от продаж по акции в рублях. Используется для расчёта доли промо (в %) и промо-зависимости каналов.', re: /^(промо[\s_-]*продаж|продаж.*промо|promo_?(sales|rev|revenue|rub))/i },
  { key: 'promo_units', label: 'Промо-объём (шт)', desc: 'Количество проданных упаковок/штук по акции (Promo Units). Используется для расчёта доли промо в штуках и промо-выручки, если нет колонки «Промо-продажи (руб)».', re: /^(кол-?во.*промо|промо.*шт|promo_?units)/i },
  { key: 'properties', label: 'Свойства / Вкус', desc: 'Ключевые свойства, вкус или аромат товара (например, «Эко», «Лимон»). Используется для группировки аналогов в What-If.', re: /^(свойств|вкус|аромат|особен|properties|flavor)/i },
  { key: 'packaging', label: 'Упаковка / Тара', desc: 'Тип упаковки (например, «Дой-пак», «Коробка», «Флакон»). Используется в матрице PPA и для расчёта близости SKU.', re: /^(упаков|тар|packaging)/i },
  { key: 'cogs', label: 'Себестоимость (для What-If)', desc: 'Себестоимость единицы товара (COGS) в рублях. Необязательна для рынка; передаётся в фоновый контракт модуля What-If.', re: /^(себестоим|cogs|затрат.*шт)/i },
  { key: 'inflation_rate', label: 'Инфляция (для What-If)', desc: 'Годовая инфляция затрат/категории (в %). Необязательна для рынка; используется в сценарном моделировании What-If.', re: /^(инфляц|cpi|inflation)/i }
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
    const rawPack = String(get(row, 'pack_value') ?? '').trim();
    const parsedPackNum = parseNum(rawPack);
    let unitHint = String(get(row, 'unit_hint') ?? '').trim();
    if (!unitHint && rawPack && parsedPackNum === null) {
      // Preserve textual pack specs like "18 OZ", "500 ML", "24/12O" for Rust rgm::parse_pack_info
      unitHint = rawPack;
    }
    out.push({
      sku,
      category: String(get(row, 'category') ?? '').trim(),
      brand: String(get(row, 'brand') ?? '').trim(),
      channel: String(get(row, 'channel') ?? '').trim(),
      period,
      pack_value: parsedPackNum,
      unit_hint: unitHint,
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
  if (v < 20 && Math.abs(v - Math.round(v)) > 0.005) {
    return v.toFixed(2).replace('.', ',');
  }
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
  if (v < 20 && Math.abs(v - Math.round(v)) > 0.005) {
    return `${v.toFixed(2).replace('.', ',')} ₽`;
  }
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
  const { $, $$, toast, confirmDataAction, isDarkMode, refreshSavedDatasetsUi } = deps;

  const section = $('[data-v="market"]');
  if (!section) return null;
  let marketPersistDisk = readMarketPersistFlag();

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
      categories: [],
      period_mode: 'latest_12',
      channel: 'all',
      channels: [],
      our_brand: 'EcoSpark',
      our_brands: ['EcoSpark'],
      excluded_brands: [],
      unit_filter: 'all',
      price_step: null,
      compare_prev: true
    }
  };

  let initialized = false;
  let marketExplicitlyCleared = false;
  let resizeTimer = null;
  let periodDraftEmpty = false;

  // DOM references
  const els = {
    tierBadge: $('#mkt-tier-badge'),
    dsLabel: $('#mkt-ds-label'),
    dsList: $('#mkt-ds-list'),
    dsPop: $('#mkt-ds-pop'),
    fileInput: $('#mkt-file-input'),
    catSel: $('#mkt-cat-sel'),
    catGroup: $('#mkt-cat-group'),
    catWrap: $('#mkt-cat-wrap'),
    catBtn: $('#mkt-cat-btn'),
    catCnt: $('#mkt-cat-cnt'),
    catClear: $('#mkt-cat-clear'),
    catPop: $('#mkt-cat-pop'),
    catSearch: $('#mkt-cat-search'),
    catList: $('#mkt-cat-list'),
    catAll: $('#mkt-cat-all'),
    catNone: $('#mkt-cat-none'),
    catReset: $('#mkt-cat-reset'),
    catApply: $('#mkt-cat-apply'),
    perSel: $('#mkt-per-sel'),
    perGroup: $('#mkt-per-group'),
    perWrap: $('#mkt-per-wrap'),
    perBtn: $('#mkt-per-btn'),
    perCnt: $('#mkt-per-cnt'),
    perClear: $('#mkt-per-clear'),
    perPop: $('#mkt-per-pop'),
    perPresets: $('#mkt-per-presets'),
    perFrom: $('#mkt-per-from'),
    perTo: $('#mkt-per-to'),
    perMonths: $('#mkt-per-months'),
    perAll: $('#mkt-per-all'),
    perNone: $('#mkt-per-none'),
    perReset: $('#mkt-per-reset'),
    chSel: $('#mkt-ch-sel'),
    chGroup: $('#mkt-ch-group'),
    chWrap: $('#mkt-ch-wrap'),
    chBtn: $('#mkt-ch-btn'),
    chCnt: $('#mkt-ch-cnt'),
    chClear: $('#mkt-ch-clear'),
    chPop: $('#mkt-ch-pop'),
    chSearch: $('#mkt-ch-search'),
    chList: $('#mkt-ch-list'),
    chAll: $('#mkt-ch-all'),
    chNone: $('#mkt-ch-none'),
    chReset: $('#mkt-ch-reset'),
    chApply: $('#mkt-ch-apply'),
    brandSel: $('#mkt-brand-sel'),
    brandGroup: $('#mkt-brand-group'),
    brandWrap: $('#mkt-brand-wrap'),
    brandBtn: $('#mkt-brand-btn'),
    brandCnt: $('#mkt-brand-cnt'),
    brandClear: $('#mkt-brand-clear'),
    brandPop: $('#mkt-brand-pop'),
    brandSearch: $('#mkt-brand-search'),
    brandList: $('#mkt-brand-list'),
    brandAll: $('#mkt-brand-all'),
    brandNone: $('#mkt-brand-none'),
    brandReset: $('#mkt-brand-reset'),
    brandApply: $('#mkt-brand-apply'),
    stressBtn: $('#mkt-stress-btn'),
    stressCnt: $('#mkt-stress-cnt'),
    stressClear: $('#mkt-stress-clear'),
    stressPop: $('#mkt-stress-pop'),
    stepSel: $('#mkt-step-sel'),
    unitSel: $('#mkt-unit-sel'),
    exclSearch: $('#mkt-excl-search'),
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
    marketExplicitlyCleared = false;
    state.rawHeaders = headers;
    state.rawMatrix = matrix;
    state.colMap = colMap;
    state.parsedRows = rows;

    // Reset scoped filters cleanly for new dataset
    const hasEcoSpark = rows.some((r) => r.brand === 'EcoSpark');
    const cats = [...new Set(rows.map((r) => r.category).filter(Boolean))];
    state.filters = {
      category: cats.length > 1 ? cats[0] : 'all',
      categories: cats.length > 1 ? [cats[0]] : [],
      period_mode: rows.some((r) => r.period && r.period.includes('-')) ? 'latest_12' : 'all',
      channel: 'all',
      channels: [],
      our_brand: hasEcoSpark ? 'EcoSpark' : 'none',
      our_brands: hasEcoSpark ? ['EcoSpark'] : [],
      excluded_brands: [],
      unit_filter: 'all',
      price_step: null,
      compare_prev: true
    };
    periodDraftEmpty = false;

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
    if (marketPersistDisk && sourceType !== 'demo') {
      await persistMarketIfDisk();
    }
    syncPrepView();
    return true;
  }

  async function persistMarketIfDisk() {
    if (!marketPersistDisk || !state.rawMatrix.length || state.sourceType === 'demo') return;
    await saveMarketRecordToDisk({
      sourceType: state.sourceType,
      sourceId: state.sourceId,
      sourceName: state.sourceName,
      matrix: state.rawMatrix,
      colMap: state.colMap,
      filters: state.filters,
      savedAt: Date.now()
    });
  }

  function syncMarketStorageUi() {
    $$('[data-mkt-storage]').forEach((btn) => {
      const isDisk = btn.dataset.mktStorage === 'disk';
      btn.setAttribute('aria-pressed', String(isDisk === marketPersistDisk));
    });
  }

  async function setMarketStorageMode(toDisk, { confirm = true, silent = false } = {}) {
    if (toDisk && typeof indexedDB === 'undefined') {
      if (!silent) toast('IndexedDB недоступен — используется режим «Сессия».');
      marketPersistDisk = false;
      syncMarketStorageUi();
      return false;
    }
    if (Boolean(toDisk) === marketPersistDisk) {
      syncMarketStorageUi();
      return true;
    }
    if (confirm && typeof confirmDataAction === 'function') {
      const ok = await confirmDataAction({
        title: toDisk ? 'Сохранять данные аналитики рынка на диск (IndexedDB)?' : 'Перевести аналитику рынка в режим «Сессия»?',
        description: toDisk
          ? 'Загруженный файл рынка и настройки колонок будут сохраняться на диске (IndexedDB браузера) и переживут перезагрузку (F5).'
          : 'Сохранённые данные рынка будут немедленно удалены с диска (IndexedDB) и останутся только в памяти текущей сессии.',
        confirmLabel: toDisk ? 'Включить Диск' : 'Перевести в Сессию',
        danger: !toDisk
      });
      if (!ok) return false;
    }
    marketPersistDisk = Boolean(toDisk);
    writeMarketPersistFlag(marketPersistDisk);
    syncMarketStorageUi();
    if (marketPersistDisk) {
      await persistMarketIfDisk();
      if (!silent) toast('Аналитика рынка: Диск (IndexedDB)');
    } else {
      await clearMarketDiskCache();
      if (!silent) toast('Аналитика рынка: Сессия (RAM)');
    }
    return true;
  }

  function setMarketEmptyChrome(isEmpty) {
    const emptyEl = $('#mkt-empty-state');
    if (emptyEl) emptyEl.hidden = !isEmpty;
    if (els.kpiStrip) els.kpiStrip.hidden = isEmpty;
    if (els.tabList) els.tabList.hidden = isEmpty;
    if (isEmpty) {
      els.tabPanels.forEach((p) => { p.hidden = true; });
    } else {
      els.tabPanels.forEach((p) => {
        if (p.dataset.mktPanel === state.activeTab) p.removeAttribute('hidden');
        else p.setAttribute('hidden', 'until-found');
      });
    }
  }

  function renderMarketEmptyState() {
    if (els.dsLabel) {
      els.dsLabel.textContent = 'Не выбран';
      els.dsLabel.title = 'Данные рынка не загружены';
    }
    if (els.dsBtn) els.dsBtn.title = 'Данные рынка не загружены';
    if (els.warnBar) els.warnBar.hidden = true;
    if (els.kpiStrip) els.kpiStrip.replaceChildren();
    [els.chTiers, els.chChannels, els.ppaWrap, els.chUnitCurve, els.recWrap, els.chPriceDyn, els.idxWrap, els.topSkuWrap].forEach((el) => {
      if (el) el.replaceChildren();
    });
    if (els.catCnt) els.catCnt.textContent = '—';
    if (els.perCnt) els.perCnt.textContent = '—';
    if (els.chCnt) els.chCnt.textContent = '—';
    if (els.brandCnt) els.brandCnt.textContent = 'Нет';
    if (els.stressCnt) els.stressCnt.textContent = 'Авто';
    [els.catClear, els.perClear, els.chClear, els.brandClear, els.stressClear].forEach((b) => {
      if (b) b.hidden = true;
    });
    if (els.resetBtn) els.resetBtn.hidden = true;
    $$('.bi-filter-wrap.is-active', section).forEach((w) => w.classList.remove('is-active'));
    setMarketEmptyChrome(true);
  }

  async function clearMarketDataset({ confirm = true, silent = false } = {}) {
    if (confirm && typeof confirmDataAction === 'function') {
      const ok = await confirmDataAction({
        title: 'Удалить данные аналитики рынка?',
        description: marketPersistDisk
          ? 'Загруженный набор рынка будет удалён из памяти сессии и из IndexedDB браузера.'
          : 'Активный набор рынка будет удалён из памяти текущей сессии.',
        confirmLabel: 'Удалить данные',
        danger: true
      });
      if (!ok) return false;
    }
    marketExplicitlyCleared = true;
    initialized = true;
    state.sourceType = 'empty';
    state.sourceId = '';
    state.sourceName = '';
    state.rawHeaders = [];
    state.rawMatrix = [];
    state.colMap = {};
    state.parsedRows = [];
    state.result = null;
    await clearMarketDiskCache();
    renderMarketEmptyState();
    await renderDatasetPopover();
    await syncPrepView();
    if (!silent) toast('Данные аналитики рынка удалены');
    return true;
  }

  async function syncPrepView() {
    syncMarketStorageUi();
    const hasRows = state.parsedRows.length > 0;
    const pickBtn = $('#mkt-prep-pick');
    const openDashBtn = $('#mkt-prep-open-dash');
    const mapBtn = $('#mkt-prep-map-btn');
    if (pickBtn) pickBtn.classList.toggle('p', !hasRows);
    if (openDashBtn) openDashBtn.classList.toggle('p', hasRows);
    if (mapBtn) mapBtn.disabled = !hasRows;
    const nameEl = $('#mkt-prep-src-name');
    const metaEl = $('#mkt-prep-src-meta');
    const pillEl = $('#mkt-active-pill');
    const pillTxtEl = $('#mkt-active-pill-text');
    const srcLabel = hasRows ? (state.sourceName || 'Загруженный набор') : 'Набор ещё не загружен';
    if (nameEl) {
      nameEl.textContent = srcLabel;
      nameEl.title = srcLabel;
    }
    const prof = state.result?.profile;
    if (metaEl) {
      if (prof && hasRows) {
        const cats = prof.categories?.length || 0;
        const pers = prof.periods?.length || 0;
        const chs = prof.channels?.length || 0;
        metaEl.textContent = `${cats} кат. · ${pers} мес. · ${chs} кан. · ${state.parsedRows.length} строк`;
      } else {
        metaEl.textContent = 'Выберите файл (.xlsx / .csv) или готовый пример слева';
      }
    }
    if (pillEl) pillEl.classList.toggle('is-ready', hasRows);
    if (pillTxtEl) {
      pillTxtEl.textContent = hasRows ? 'В дашборде' : 'Нет данных';
      pillTxtEl.title = srcLabel;
    }
    const modChecks = hasRows && prof ? {
      tiers: Boolean(state.result?.price_tiers?.length),
      ppa: Boolean(state.result?.ppa_cells?.length || state.result?.unit_price_curve?.length),
      promo: Boolean(prof.has_promo && (prof.periods?.length || 0) >= 2),
      brands: Boolean((prof.brands?.length || 0) >= 2)
    } : null;
    $$('#mkt-mod-list li').forEach((li) => {
      const mod = li.dataset.mod;
      const ic = li.querySelector('.an-mod-ic');
      if (!modChecks) {
        li.classList.remove('is-ok', 'is-miss');
        if (ic) ic.textContent = '○';
      } else {
        const ok = Boolean(modChecks[mod]);
        li.classList.toggle('is-ok', ok);
        li.classList.toggle('is-miss', !ok);
        if (ic) ic.textContent = ok ? '✓' : '✕';
      }
    });
    const savedList = $('#mkt-prep-saved-list');
    if (savedList) {
      const saved = (await datasetStore.listDatasets()).filter((ds) => ds.source !== 'market_whatif');
      const items = MARKET_SAMPLES.map((smp) => {
        const isActive = hasRows && state.sourceType === 'demo' && state.sourceId === smp.id;
        return `<button type="button" class="an-sample-card" data-prep-src="demo" data-demo-id="${esc(smp.id)}" aria-pressed="${isActive}" title="${esc(smp.title)}">
          <div class="an-sample-top">
            <b>${esc(smp.title)}</b>
            <span class="an-sample-badge"${isActive ? '' : ' hidden'}>В дашборде</span>
          </div>
          <span class="an-sample-meta">${esc(smp.meta)}</span>
        </button>`;
      });
      saved.forEach((ds) => {
        const isActive = hasRows && state.sourceId === ds.id;
        const badge = ds.storage === 'indexeddb' ? 'Диск' : 'Сессия';
        items.push(`<button type="button" class="an-sample-card" data-prep-src="saved" data-ds-id="${esc(ds.id)}" aria-pressed="${isActive}" title="${esc(ds.name)}">
          <div class="an-sample-top">
            <b>${esc(ds.name)}</b>
            <span class="an-sample-badge"${isActive ? '' : ' hidden'}>В дашборде</span>
          </div>
          <span class="an-sample-meta">${ds.rowCount} стр. · ${badge}</span>
        </button>`);
      });
      setSafeHtml(savedList, items.join(''));
      $$('[data-prep-src]', savedList).forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (btn.dataset.prepSrc === 'demo') {
            const smpId = btn.dataset.demoId || MARKET_SAMPLES[0].id;
            const smp = MARKET_SAMPLES.find((s) => s.id === smpId) || MARKET_SAMPLES[0];
            await loadDemoCube(smp.id);
            toast(`Выбран «${smp.shortName}» — данные готовы в дашборде рынка`);
          } else if (btn.dataset.dsId) {
            await loadSavedDatasetById(btn.dataset.dsId);
            toast('Набор выбран — данные готовы в дашборде рынка');
          }
          await syncPrepView();
        });
      });
    }
  }

  async function loadDemoCube(sampleId = MARKET_SAMPLES[0].id) {
    const smp = MARKET_SAMPLES.find((s) => s.id === sampleId) || MARKET_SAMPLES[0];
    state.loading = true;
    try {
      const resp = await fetch(smp.url, { cache: 'no-cache' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = await resp.arrayBuffer();
      let matrix;
      if (smp.ext === 'xlsx') {
        matrix = await parseXlsxBuffer(buf);
      } else {
        const text = decodeTextWithFallback(buf);
        const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || '';
        const delim = detectDelimiter(firstLine);
        matrix = parseDelimitedRows(text, delim);
      }
      await loadMatrixSource(matrix, {
        sourceType: 'demo',
        sourceId: smp.id,
        sourceName: smp.shortName
      });
    } catch (err) {
      console.error('[Sparkle Market] Demo load failed:', err);
      toast(`Не удалось загрузить пример «${smp.shortName}»: ${err?.message || err}`);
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
    parts.push(`
      <a class="bi-ds-item bi-ds-import-link" href="#market-prep" data-mkt-import-link="1" title="Перейти на страницу загрузки файла рынка">
        <span class="bi-ds-name">↑ Импорт данных</span>
        <span class="bi-ds-meta">Аналитика рынка →</span>
      </a>
      <div class="bi-ds-group-lbl">Встроенные примеры</div>
      ${MARKET_SAMPLES.map((smp) => {
        const active = state.sourceType === 'demo' && state.sourceId === smp.id;
        return `<button type="button" class="bi-ds-item${active ? ' is-active' : ''}" data-mkt-src="demo" data-demo-id="${esc(smp.id)}" title="${esc(smp.title)}">
          <span class="bi-ds-name" title="${esc(smp.title)}">${esc(smp.title)}</span>
          <span class="bi-ds-meta">Демо</span>
        </button>`;
      }).join('')}
    `);
    const marketCompatibleSaved = saved.filter((ds) => ds.source !== 'market_whatif');
    if (marketCompatibleSaved.length > 0) {
      parts.push('<div class="bi-ds-group-lbl">Сохранённые наборы</div>');
      marketCompatibleSaved.forEach((ds) => {
        const active = state.sourceId === ds.id;
        const badge = ds.storage === 'indexeddb' ? 'Диск' : 'Сессия';
        parts.push(`
          <button type="button" class="bi-ds-item${active ? ' is-active' : ''}" data-mkt-src="saved" data-ds-id="${esc(ds.id)}" title="${esc(ds.name)}">
            <span class="bi-ds-name" title="${esc(ds.name)}">${esc(ds.name)}</span>
            <span class="bi-ds-meta">${ds.rowCount} стр. · ${badge}</span>
          </button>
        `);
      });
    }
    setSafeHtml(els.dsList, parts.join(''));

    $$('[data-mkt-import-link]', els.dsList).forEach((lnk) => {
      lnk.addEventListener('click', () => {
        try { els.dsPop?.hidePopover?.(); } catch { /* ignore */ }
      });
    });

    $$('[data-mkt-src]', els.dsList).forEach((btn) => {
      btn.addEventListener('click', async () => {
        try { els.dsPop?.hidePopover?.(); } catch { /* ignore */ }
        const kind = btn.dataset.mktSrc;
        if (kind === 'demo') {
          await loadDemoCube(btn.dataset.demoId || MARKET_SAMPLES[0].id);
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
          category: state.filters.categories.length === 1 ? state.filters.categories[0] : (state.filters.category === 'all' ? null : state.filters.category),
          categories: state.filters.categories,
          period_mode: state.filters.period_mode,
          channel: state.filters.channels.length === 1 ? state.filters.channels[0] : (state.filters.channel === 'all' ? null : state.filters.channel),
          channels: state.filters.channels,
          our_brand: state.filters.our_brands.length === 1 ? state.filters.our_brands[0] : (state.filters.our_brand === 'none' ? null : state.filters.our_brand),
          our_brands: state.filters.our_brands,
          excluded_brands: state.filters.excluded_brands,
          unit_filter: state.filters.unit_filter === 'all' ? null : state.filters.unit_filter,
          price_step: state.filters.price_step,
          compare_prev: state.filters.compare_prev
        }
      });
      state.result = res;
      setMarketEmptyChrome(false);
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

  const MONTH_SHORT_RU = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];

  function formatShortYm(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
    if (!m) return String(ym || '');
    const idx = Number(m[2]) - 1;
    return `${MONTH_SHORT_RU[idx]?.toLowerCase() || m[2]} ${m[1]}`;
  }

  function resolvePeriodWindow(periods, mode) {
    const n = periods.length;
    if (!n) return { from: '', to: '', activeSet: new Set(), matchedPreset: 'all', shortLabel: 'Весь период' };
    let cur = periods;
    let matchedPreset = null;
    const m = String(mode || 'all').trim();
    if (m === 'latest_12' && n >= 12) {
      cur = periods.slice(n - 12);
      matchedPreset = 'latest_12';
    } else if (m === 'latest_6' && n >= 6) {
      cur = periods.slice(n - 6);
      matchedPreset = 'latest_6';
    } else if (m === 'latest_3' && n >= 3) {
      cur = periods.slice(n - 3);
      matchedPreset = 'latest_3';
    } else if (/^\d{4}$/.test(m)) {
      const yr = periods.filter((p) => p.startsWith(m));
      if (yr.length) {
        cur = yr;
        matchedPreset = m;
      }
    } else if (m.startsWith('months:')) {
      const wanted = new Set(m.slice(7).split(',').map((s) => s.trim()).filter(Boolean));
      const filtered = periods.filter((p) => wanted.has(p));
      if (filtered.length) cur = filtered;
    } else if (m.startsWith('range:')) {
      const parts = m.slice(6).split('..');
      let a = (parts[0] || '').trim();
      let b = (parts[1] || a).trim();
      if (a && b && a > b) [a, b] = [b, a];
      const filtered = periods.filter((p) => (!a || p >= a) && (!b || p <= b));
      if (filtered.length) cur = filtered;
    } else {
      matchedPreset = 'all';
    }
    const from = cur[0];
    const to = cur[cur.length - 1];
    const isContiguous = (() => {
      const i0 = periods.indexOf(from);
      const i1 = periods.indexOf(to);
      return i0 >= 0 && i1 >= i0 && (i1 - i0 + 1) === cur.length;
    })();
    // Sync matchedPreset when custom range/month selection equals a standard preset
    if (!matchedPreset && isContiguous) {
      if (from === periods[0] && to === periods[n - 1]) {
        matchedPreset = 'all';
      } else if (n >= 12 && from === periods[n - 12] && to === periods[n - 1]) {
        matchedPreset = 'latest_12';
      } else if (n >= 6 && from === periods[n - 6] && to === periods[n - 1]) {
        matchedPreset = 'latest_6';
      } else if (n >= 3 && from === periods[n - 3] && to === periods[n - 1]) {
        matchedPreset = 'latest_3';
      } else if (from.slice(0, 4) === to.slice(0, 4)) {
        const y = from.slice(0, 4);
        const yrAll = periods.filter((p) => p.startsWith(y));
        if (yrAll.length && from === yrAll[0] && to === yrAll[yrAll.length - 1]) {
          matchedPreset = y;
        }
      }
    }
    let shortLabel = 'Весь период';
    if (matchedPreset === 'latest_12') shortLabel = '12 мес.';
    else if (matchedPreset === 'latest_6') shortLabel = '6 мес.';
    else if (matchedPreset === 'latest_3') shortLabel = '3 мес.';
    else if (matchedPreset && /^\d{4}$/.test(matchedPreset)) shortLabel = `${matchedPreset} г.`;
    else if (matchedPreset !== 'all') {
      if (cur.length === 1) shortLabel = formatShortYm(cur[0]);
      else if (isContiguous) shortLabel = `${formatShortYm(from)} — ${formatShortYm(to)}`;
      else shortLabel = `${cur.length} мес.`;
    }
    return { from, to, activeSet: new Set(cur), matchedPreset, shortLabel };
  }

  function syncPeriodPopoverUi(periods, years, perOpts, defaultPeriodMode) {
    const win = resolvePeriodWindow(periods, state.filters.period_mode);
    const activeSet = periodDraftEmpty ? new Set() : win.activeSet;
    const isFiltered = (win.matchedPreset || state.filters.period_mode) !== defaultPeriodMode;
    if (els.perCnt) els.perCnt.textContent = win.shortLabel;
    if (els.perWrap) els.perWrap.classList.toggle('is-filtered', isFiltered);
    if (els.perClear) els.perClear.hidden = !isFiltered;
    if (els.perAll) {
      els.perAll.checked = !periodDraftEmpty && activeSet.size === periods.length && periods.length > 0;
      els.perAll.indeterminate = !periodDraftEmpty && activeSet.size > 0 && activeSet.size < periods.length;
    }

    if (els.perFrom && periods.length) {
      els.perFrom.min = periods[0];
      els.perFrom.max = periods[periods.length - 1];
      els.perFrom.value = periodDraftEmpty ? '' : win.from;
    }
    if (els.perTo && periods.length) {
      els.perTo.min = periods[0];
      els.perTo.max = periods[periods.length - 1];
      els.perTo.value = periodDraftEmpty ? '' : win.to;
    }

    if (els.perPresets) {
      setSafeHtml(els.perPresets, perOpts.map((o) => `
        <button type="button" class="mkt-per-preset-btn" data-per-preset="${esc(o.value)}" aria-pressed="${!periodDraftEmpty && win.matchedPreset === o.value}">${esc(o.label)}</button>
      `).join(''));
      $$('[data-per-preset]', els.perPresets).forEach((btn) => {
        btn.addEventListener('click', () => {
          periodDraftEmpty = false;
          state.filters.period_mode = btn.dataset.perPreset;
          recomputeAndRender();
        });
      });
    }

    if (els.perMonths) {
      const availSet = new Set(periods);
      setSafeHtml(els.perMonths, years.map((yr) => {
        const yrActive = !periodDraftEmpty && win.matchedPreset === yr;
        const cells = MONTH_SHORT_RU.map((lbl, idx) => {
          const ym = `${yr}-${String(idx + 1).padStart(2, '0')}`;
          const exists = availSet.has(ym);
          const inRange = exists && activeSet.has(ym);
          const isEdge = inRange && (!periodDraftEmpty && (ym === win.from || ym === win.to));
          const cls = `mkt-per-mbtn${inRange ? ' is-in-range' : ''}${isEdge ? ' is-edge' : ''}`;
          return `<button type="button" class="${cls}" data-per-ym="${ym}"${exists ? '' : ' disabled'} aria-pressed="${inRange}" title="${lbl} ${yr} — клик добавляет или снимает месяц">${lbl}</button>`;
        }).join('');
        return `
          <div class="mkt-per-yr-row">
            <button type="button" class="mkt-per-yr-btn" data-per-yr="${yr}" aria-pressed="${yrActive}" title="Выбрать весь ${yr} год">${yr}</button>
            ${cells}
          </div>
        `;
      }).join(''));

      $$('[data-per-yr]', els.perMonths).forEach((btn) => {
        btn.addEventListener('click', () => {
          periodDraftEmpty = false;
          state.filters.period_mode = btn.dataset.perYr;
          recomputeAndRender();
        });
      });

      $$('[data-per-ym]', els.perMonths).forEach((btn) => {
        btn.addEventListener('click', () => {
          const ym = btn.dataset.perYm;
          if (!ym) return;
          const nextSet = new Set(periodDraftEmpty ? [] : win.activeSet);
          if (nextSet.has(ym)) {
            nextSet.delete(ym);
          } else {
            nextSet.add(ym);
          }
          if (nextSet.size === 0) {
            periodDraftEmpty = true;
            syncPeriodPopoverUi(periods, years, perOpts, defaultPeriodMode);
            return;
          }
          periodDraftEmpty = false;
          const sorted = [...nextSet].sort();
          state.filters.period_mode = `months:${sorted.join(',')}`;
          recomputeAndRender();
        });
      });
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

    // Categories (Excel-style multi-select popover)
    const allCats = profile.categories || [];
    const catOpts = [{ value: 'all', label: 'Все категории' }].concat(allCats.map((c) => ({ value: c, label: c })));
    fillSelect(els.catSel, catOpts, state.filters.categories.length === 1 ? state.filters.categories[0] : 'all');
    if (els.catGroup) {
      els.catGroup.hidden = allCats.length <= 1;
    }
    const activeCats = state.filters.categories.length ? state.filters.categories : allCats;
    const isCatFiltered = state.filters.categories.length > 0 && state.filters.categories.length < allCats.length;
    if (els.catCnt) {
      els.catCnt.textContent = !isCatFiltered
        ? `Все (${allCats.length})`
        : (state.filters.categories.length === 1 ? state.filters.categories[0] : `${state.filters.categories.length} из ${allCats.length}`);
    }
    if (els.catWrap) els.catWrap.classList.toggle('is-filtered', isCatFiltered);
    if (els.catClear) els.catClear.hidden = !isCatFiltered;
    if (els.catList) {
      const catSet = new Set(activeCats);
      const q = (els.catSearch?.value || '').trim().toLowerCase();
      setSafeHtml(els.catList, allCats.map((c) => `
        <label class="bi-pop-item" data-flt-label="${esc(c.toLowerCase())}"${q && !c.toLowerCase().includes(q) ? ' hidden' : ''}>
          <input type="checkbox" value="${esc(c)}"${catSet.has(c) ? ' checked' : ''}>
          <span>${esc(c)}</span>
        </label>
      `).join(''));
    }

    // Periods (Excel-style popover: presets + month inputs + 1-click month bar)
    const periods = [...(profile.periods || [])].filter((p) => /^\d{4}-\d{2}$/.test(p)).sort();
    const years = [...new Set(periods.map((p) => p.slice(0, 4)))].sort().reverse();
    const defaultPeriodMode = periods.length >= 12 ? 'latest_12' : 'all';
    const perOpts = [{ value: 'all', label: 'Весь период' }];
    if (periods.length >= 12) perOpts.push({ value: 'latest_12', label: '12 мес.' });
    if (periods.length >= 6) perOpts.push({ value: 'latest_6', label: '6 мес.' });
    if (periods.length >= 3) perOpts.push({ value: 'latest_3', label: '3 мес.' });
    years.forEach((y) => perOpts.push({ value: y, label: `${y} г.` }));
    fillSelect(els.perSel, perOpts, state.filters.period_mode);
    if (els.perGroup) {
      els.perGroup.hidden = periods.length <= 1;
    }
    syncPeriodPopoverUi(periods, years, perOpts, defaultPeriodMode);

    // Channels (Excel-style multi-select popover)
    const allChs = profile.channels || [];
    const chOpts = [{ value: 'all', label: 'Все' }].concat(allChs.map((c) => ({ value: c, label: c })));
    fillSelect(els.chSel, chOpts, state.filters.channels.length === 1 ? state.filters.channels[0] : 'all');
    if (els.chGroup) {
      els.chGroup.hidden = !profile.has_channels || allChs.length <= 1;
    }
    const activeChs = state.filters.channels.length ? state.filters.channels : allChs;
    const isChFiltered = state.filters.channels.length > 0 && state.filters.channels.length < allChs.length;
    if (els.chCnt) {
      els.chCnt.textContent = !isChFiltered
        ? `Все (${allChs.length})`
        : (state.filters.channels.length === 1 ? state.filters.channels[0] : `${state.filters.channels.length} из ${allChs.length}`);
    }
    if (els.chWrap) els.chWrap.classList.toggle('is-filtered', isChFiltered);
    if (els.chClear) els.chClear.hidden = !isChFiltered;
    if (els.chList) {
      const chSet = new Set(activeChs);
      const q = (els.chSearch?.value || '').trim().toLowerCase();
      setSafeHtml(els.chList, allChs.map((c) => `
        <label class="bi-pop-item" data-flt-label="${esc(c.toLowerCase())}"${q && !c.toLowerCase().includes(q) ? ' hidden' : ''}>
          <input type="checkbox" value="${esc(c)}"${chSet.has(c) ? ' checked' : ''}>
          <span>${esc(c)}</span>
        </label>
      `).join(''));
    }

    // Our Brand(s) (Excel-style multi-select popover, scoped to active categories)
    const selectedBrands = state.filters.our_brands || [];
    const excludedBrands = state.filters.excluded_brands || [];
    let allBrands = profile.brands || [];
    const activeCatsForBrands = state.filters.categories.length
      ? state.filters.categories
      : (state.filters.category && state.filters.category !== 'all' ? [state.filters.category] : []);
    if (activeCatsForBrands.length > 0 && activeCatsForBrands.length < allCats.length && Array.isArray(state.parsedRows) && state.parsedRows.length) {
      const activeCatSet = new Set(activeCatsForBrands);
      let hasParsedBrandInActiveCat = false;
      const scopedSet = new Set([...selectedBrands, ...excludedBrands]);
      for (const r of state.parsedRows) {
        if (r.brand && activeCatSet.has(r.category)) {
          hasParsedBrandInActiveCat = true;
          scopedSet.add(r.brand);
        }
      }
      if (hasParsedBrandInActiveCat) {
        allBrands = allBrands.filter((b) => scopedSet.has(b));
      }
    }
    const brandOpts = [{ value: 'none', label: 'Не выбран' }].concat(allBrands.map((b) => ({ value: b, label: b })));
    fillSelect(els.brandSel, brandOpts, state.filters.our_brands.length === 1 ? state.filters.our_brands[0] : 'none');
    const hasOurBrand = selectedBrands.length > 0;
    if (els.brandCnt) {
      els.brandCnt.textContent = !hasOurBrand
        ? 'Нет'
        : (selectedBrands.length === 1 ? selectedBrands[0] : `${selectedBrands.length} шт.`);
    }
    if (els.brandWrap) els.brandWrap.classList.toggle('is-filtered', hasOurBrand);
    if (els.brandClear) els.brandClear.hidden = !hasOurBrand;
    if (els.brandList) {
      const selSet = new Set(selectedBrands);
      const q = (els.brandSearch?.value || '').trim().toLowerCase();
      setSafeHtml(els.brandList, allBrands.map((b) => `
        <label class="bi-pop-item" data-flt-label="${esc(b.toLowerCase())}"${q && !b.toLowerCase().includes(q) ? ' hidden' : ''}>
          <input type="checkbox" value="${esc(b)}"${selSet.has(b) ? ' checked' : ''}>
          <span>${esc(b)}</span>
        </label>
      `).join(''));
    }

    // Stress popover controls (preset select + custom stepper with -/+)
    const stepCustomEl = $('#mkt-step-custom');
    const curStep = state.filters.price_step;
    if (els.stepSel) {
      if (!curStep) {
        els.stepSel.value = 'auto';
      } else {
        const presetOpt = [...els.stepSel.options].find((o) => o.value !== 'auto' && o.value !== 'custom' && Math.abs(Number(o.value) - curStep) < 1e-6);
        els.stepSel.value = presetOpt ? presetOpt.value : 'custom';
      }
    }
    const fmtStepVal = (v) => {
      if (!Number.isFinite(v)) return '';
      if (Math.abs(v - Math.round(v)) < 1e-6) return String(Math.round(v));
      return Math.abs(v * 10 - Math.round(v * 10)) > 1e-4 ? fmtDec(v, 2) : fmtDec(v, 1);
    };
    if (stepCustomEl && document.activeElement !== stepCustomEl) {
      stepCustomEl.value = curStep ? String(curStep) : '';
      const autoStep = profile.price_step_used;
      stepCustomEl.placeholder = autoStep ? `Авто (${autoStep < 10 ? fmtStepVal(autoStep) : Math.round(autoStep)})` : 'Авто';
    }
    if (els.unitSel) {
      els.unitSel.value = state.filters.unit_filter || 'all';
    }
    if (els.excludeList) {
      const exclSet = new Set(state.filters.excluded_brands);
      const q = (els.exclSearch?.value || '').trim().toLowerCase();
      setSafeHtml(els.excludeList, allBrands.map((b) => `
        <label class="mkt-excl-item" data-flt-label="${esc(b.toLowerCase())}"${q && !b.toLowerCase().includes(q) ? ' hidden' : ''}>
          <input type="checkbox" value="${esc(b)}"${exclSet.has(b) ? ' checked' : ''}>
          <span>${esc(b)}</span>
        </label>
      `).join(''));
      $$('input[type="checkbox"]', els.excludeList).forEach((cb) => {
        cb.addEventListener('change', () => {
          const nextSet = new Set(state.filters.excluded_brands || []);
          if (cb.checked) nextSet.add(cb.value);
          else nextSet.delete(cb.value);
          state.filters.excluded_brands = [...nextSet];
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
    // Sync "Выделить всё" checkboxes across all Market filter popovers
    [
      [els.catAll, els.catList],
      [els.chAll, els.chList],
      [els.brandAll, els.brandList],
      [$('#mkt-stress-all'), els.excludeList]
    ].forEach(([allCb, listEl]) => {
      if (!allCb || !listEl) return;
      const boxes = $$('input[type="checkbox"]', listEl);
      const cnt = boxes.filter((b) => b.checked).length;
      allCb.checked = boxes.length > 0 && cnt === boxes.length;
      allCb.indeterminate = cnt > 0 && cnt < boxes.length;
    });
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
      const tail = fallback ? `<span class="mkt-kpi-sfx"> · ${esc(fallback)}</span>` : '';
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
            ? deltaEl(kpis.promo_share_delta_pp, ' п.п.', { riskOnRise: true, fallback: Math.round(kpis.avg_discount_pct) > 0 ? `скидка −${Math.round(kpis.avg_discount_pct)}%` : 'без скидки' })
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
    const ourBrands = Array.isArray(state.filters.our_brands) && state.filters.our_brands.length
      ? state.filters.our_brands
      : (state.filters.our_brand && state.filters.our_brand !== 'none' ? [state.filters.our_brand] : []);
    const ourBrand = ourBrands.length === 1
      ? ourBrands[0]
      : (ourBrands.length > 1 ? `Наши (${ourBrands.length})` : '');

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
            `Ценовой тир ${String(tier.label).replace(/\./g, ',')} ₽`,
            `${fmtPct(tier.share_pct)} рынка · ${formatHumanPeriod(res.profile.active_period_label)}`,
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
          const usedStep = res.profile.price_step_used;
          const stepStr = usedStep < 10 && Math.abs(usedStep - Math.round(usedStep)) > 1e-6
            ? (Math.abs(usedStep * 10 - Math.round(usedStep * 10)) > 1e-4 ? fmtDec(usedStep, 2) : fmtDec(usedStep, 1))
            : String(Math.round(usedStep));
          els.tierPeriodLbl.textContent = `${formatHumanPeriod(res.profile.active_period_label)} · шаг ${stepStr} ₽ · Клик по столбцу раскрывает SKU`;
        }
        renderPriceTiersChart(els.chTiers, res.price_tiers, {
          isDark,
          mode: state.tierChartMode,
          hasSales: res.profile.has_sales,
          hasPrev: Boolean(res.profile.prev_period_label),
          ourBrand,
          ourBrands,
          periodLabel: res.profile.active_period_label,
          prevPeriodLabel: res.profile.prev_period_label,
          onTierClick: (tier) => openDrillDialog(
            `Ценовой тир ${String(tier.label).replace(/\./g, ',')} ₽`,
            `${fmtPct(tier.share_pct)} рынка · Промо ${fmtPct(tier.promo_share_pct)} · ${formatHumanPeriod(res.profile.active_period_label)}`,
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
    const PROMO_WARN_SVG = '<span class="mkt-promo-mark" title="Промо-зависимость &gt;50%" aria-hidden="true"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.8v3.6"/><circle cx="8" cy="11.1" r="0.7" fill="currentColor" stroke="none"/></svg></span>';
    const maxShare = Math.max(1, ...channels.map((c) => c.share_pct));
    const rows = channels.map((c, idx) => {
      const barPct = Math.round((c.share_pct / maxShare) * 100);
      const col = getChannelColor(c.channel, idx);
      const isHigh = profile.has_promo && c.promo_share_pct >= 50;
      const promoVal = profile.has_promo
        ? `${isHigh ? PROMO_WARN_SVG : ''}${fmtDec(c.promo_share_pct, 1)}`
        : '—';
      return `
        <div class="mkt-ch-row">
          <div class="mkt-ch-name">
            <strong title="${esc(c.channel)}">${esc(c.channel)}</strong>
          </div>
          <div class="mkt-ch-bar-cell">
            <div class="mkt-ch-track"><span class="mkt-ch-fill" style="width:${barPct}%"></span></div>
            <span class="mkt-mono">${fmtDec(c.share_pct, 1)}</span>
          </div>
          <div class="mkt-ch-stat${isHigh ? ' is-high' : ''}">${promoVal}</div>
          <div class="mkt-ch-stat">${esc(fmtPriceBare(c.avg_price))}</div>
          <div class="mkt-ch-stat">${Math.round(c.avg_discount_pct) > 0 ? `−${Math.round(c.avg_discount_pct)}` : '—'}</div>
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
          ${profile.has_promo ? `<span>${PROMO_WARN_SVG} Промо-зависимость &gt;50%</span>` : ''}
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
          : `${fmtPct(cell.share_pct)} рынка · ${cell.sku_count} SKU`;
        openDrillDialog(`Ячейка ${String(cell.price_label).replace(/\./g, ',')} ₽ × ${String(cell.pack_label).replace(/\./g, ',')}`, sub, cell.top_skus, profile);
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
        const totalVal = skus.reduce((acc, s) => acc + (Number(s.sales) || 0), 0);
        const ourCnt = skus.filter((s) => s.is_our_brand).length;
        const basePrices = skus.map((s) => Number(s.base_price)).filter((v) => Number.isFinite(v) && v > 0);
        const promoPrices = skus.map((s) => Number(s.promo_price)).filter((v) => Number.isFinite(v) && v > 0);
        const avgBase = basePrices.length ? basePrices.reduce((a, b) => a + b, 0) / basePrices.length : NaN;
        const avgPromo = promoPrices.length ? promoPrices.reduce((a, b) => a + b, 0) / promoPrices.length : NaN;
        const avgDiscPct = Number.isFinite(avgBase) && Number.isFinite(avgPromo) && avgBase > 0 && avgPromo < avgBase
          ? ((avgPromo - avgBase) / avgBase) * 100
          : NaN;
        const normLbl = profile.norm_price_label || '₽/ед';
        const fmtPurePrice = (v) => {
          if (!Number.isFinite(v) || v <= 0) return '—';
          return v < 20 && Math.abs(v - Math.round(v)) > 0.005 ? fmtDec(v, 2) : fmtInt(v);
        };
        const fmtCleanPack = (raw) => {
          const s = String(raw || '').trim();
          const m = /^(\d+(?:[.,]\d+)?)\s*(.*)$/.exec(s);
          if (!m) return s || '—';
          const n = Number(m[1].replace(',', '.'));
          const unit = m[2] ? ` ${m[2]}` : '';
          if (!Number.isFinite(n)) return s;
          if (n >= 10) return `${Math.round(n).toLocaleString('ru-RU')}${unit}`;
          return `${n.toLocaleString('ru-RU', { maximumFractionDigits: 1 })}${unit}`;
        };
        const rows = skus.map((s) => {
          const bp = Number(s.base_price);
          const pp = Number(s.promo_price);
          const discPct = Number.isFinite(bp) && Number.isFinite(pp) && bp > 0 && pp > 0 && pp < bp - 0.005
            ? Math.round(((pp - bp) / bp) * 100)
            : 0;
          const priceCell = discPct < 0
            ? `<span class="drill-val-num">${esc(fmtPurePrice(bp))}</span><sup class="drill-sup drill-sup-promo">${discPct}%</sup>`
            : `<span class="drill-val-num">${esc(fmtPurePrice(bp || pp))}</span>`;
          return `
            <tr class="${s.is_our_brand ? 'is-our-row' : ''}">
              <td class="drill-sku-col">${esc(s.sku)}${s.is_our_brand ? ' <span class="mkt-our-chip">Наш</span>' : ''}</td>
              <td class="drill-cat-cell">${esc(s.brand)}</td>
              <td class="num">${esc(fmtCleanPack(s.pack_label))}</td>
              <td class="num">${esc(fmtMoney(s.sales, profile.has_sales))}</td>
              <td class="num">${fmtPct(s.share_pct).replace('%', '')}</td>
              <td class="num" title="База: ${esc(fmtPrice(s.base_price))} · Промо: ${esc(fmtPrice(s.promo_price))}">${priceCell}</td>
              <td class="num">${esc(fmtPurePrice(s.unit_price))}</td>
              <td class="drill-cat-cell">${esc(s.top_channel)}</td>
            </tr>`;
        }).join('');
        setSafeHtml(els.drillBody, `
          <div class="drill-kpi-row">
            <div class="drill-kpi drill-kpi--primary">
              <span class="drill-kpi-lbl">${profile.has_sales ? 'Суммарные продажи' : 'Позиций на полке'}</span>
              <div class="drill-kpi-val">${esc(fmtMoney(totalVal, profile.has_sales))}</div>
              <span class="drill-kpi-sub">топ-${skus.length} SKU сегмента</span>
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">SKU в выборке</span>
              <div class="drill-kpi-val">${skus.length}</div>
              <span class="drill-kpi-sub">${ourCnt > 0 ? `Наших брендов: ${ourCnt}` : 'Наших брендов нет'}</span>
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Ср. базовая цена</span>
              <div class="drill-kpi-val">${Number.isFinite(avgBase) ? esc(fmtPrice(avgBase)) : '—'}</div>
              <span class="drill-kpi-sub">${Number.isFinite(avgDiscPct) ? `Промо ${esc(fmtPrice(avgPromo))} <span class="drill-sup-promo">(${Math.round(avgDiscPct)}%)</span>` : 'без промо-разрыва'}</span>
            </div>
          </div>
          <section class="drill-section">
            <div class="drill-section-hd">
              <span class="drill-section-title">Детализация SKU</span>
              <span class="drill-section-meta">${skus.length} поз.</span>
            </div>
            <div class="drill-tbl-scroll drill-tbl-scroll--tall" tabindex="0" role="region" aria-label="Детализация SKU">
              <table class="tbl drill-tbl">
                <thead>
                  <tr>
                    <th scope="col">SKU</th>
                    <th scope="col">Бренд</th>
                    <th scope="col" class="num">Фасовка</th>
                    <th scope="col" class="num">${profile.has_sales ? 'Продажи' : 'Позиций, шт'}</th>
                    <th scope="col" class="num">Доля, %</th>
                    <th scope="col" class="num">Цена (промо), ₽</th>
                    <th scope="col" class="num">${esc(normLbl)}</th>
                    <th scope="col">Канал</th>
                  </tr>
                </thead>
                <tbody>${rows}</tbody>
              </table>
            </div>
          </section>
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

    const SHELF_KEYS = new Set(['sku', 'price', 'base_price']);
    const EXTRA_KEYS = new Set(['year', 'unit_hint', 'promo_units', 'properties', 'packaging', 'cogs', 'inflation_rate']);
    const renderField = (f) => {
      const curVal = String(state.colMap[f.key] ?? -1);
      const isEmpty = curVal === '-1';
      return `
        <label class="mkt-map-field" title="${esc(f.desc || f.label)}">
          <span title="${esc(f.desc || f.label)}">${esc(f.label)}</span>
          <select class="st-input${isEmpty ? ' is-empty' : ''}" data-map-key="${esc(f.key)}" title="${esc(f.desc || f.label)}">
            ${opts.map((o) => `<option value="${o.value}"${curVal === o.value ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
        </label>
      `;
    };
    const shelfFields = MARKET_FIELDS.filter((f) => SHELF_KEYS.has(f.key));
    const cubeFields = MARKET_FIELDS.filter((f) => !SHELF_KEYS.has(f.key) && !EXTRA_KEYS.has(f.key));
    const extraFields = MARKET_FIELDS.filter((f) => EXTRA_KEYS.has(f.key));
    const mappedExtraCount = extraFields.filter((f) => String(state.colMap[f.key] ?? -1) !== '-1').length;

    const errEl = $('#mkt-map-err');
    if (errEl) { errEl.textContent = ''; errEl.hidden = true; }

    setSafeHtml(els.mapGrid, `
      <div class="mkt-map-group">
        <div class="mkt-map-group-hd">Минимум для режима полки (тиры цен и реестр SKU)</div>
        <div class="mkt-map-grid">${shelfFields.map(renderField).join('')}</div>
      </div>
      <div class="mkt-map-group">
        <div class="mkt-map-group-hd">Для полного куба (продажи, каналы, промо и матрица PPA)</div>
        <div class="mkt-map-grid">${cubeFields.map(renderField).join('')}</div>
      </div>
      <details class="mkt-map-extra">
        <summary><span>Дополнительные и What-If колонки (${mappedExtraCount} из ${extraFields.length} привязано)</span></summary>
        <div class="mkt-map-grid">${extraFields.map(renderField).join('')}</div>
      </details>
    `);
    $$('select[data-map-key]', els.mapGrid).forEach((sel) => {
      sel.addEventListener('change', () => sel.classList.toggle('is-empty', sel.value === '-1'));
    });

    // 3-row preview of ALL columns with horizontal scroll & right-aligned tabular numbers
    const previewRows = state.rawMatrix.slice(0, 4);
    if (els.mapPreview && previewRows.length) {
      const colsCount = previewRows[0].length;
      const previewTitleEl = $('#mkt-map-preview-title');
      if (previewTitleEl) {
        previewTitleEl.textContent = `Предпросмотр первых строк (всего ${colsCount} кол. · прокрутка ↔)`;
      }
      const dataRows = previewRows.slice(1);
      const isNumCol = Array.from({ length: colsCount }, (_, ci) => {
        const vals = dataRows.map((r) => r[ci]).filter((v) => v !== null && v !== undefined && String(v).trim() !== '');
        if (!vals.length) return false;
        return vals.every((v) => {
          const s = String(v).trim();
          return /^-?\d+(?:[.,]\d+)?$/.test(s);
        });
      });
      const ths = previewRows[0].slice(0, colsCount)
        .map((c, ci) => `<th${isNumCol[ci] ? ' class="mkt-num"' : ''}>${esc(c)}</th>`)
        .join('');
      const trs = dataRows.map((r) =>
        `<tr>${r.slice(0, colsCount).map((c, ci) => {
          if (isNumCol[ci]) {
            const n = Number(String(c ?? '').replace(',', '.'));
            const txt = Number.isFinite(n)
              ? n.toLocaleString('ru-RU', { minimumFractionDigits: String(c).includes('.') || String(c).includes(',') ? 2 : 0, maximumFractionDigits: 2 })
              : String(c ?? '');
            return `<td class="mkt-num">${esc(txt)}</td>`;
          }
          return `<td>${esc(c)}</td>`;
        }).join('')}</tr>`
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

    // Search filter helper for Excel-style popovers
    const bindSearchFilter = (inp, listEl) => {
      inp?.addEventListener('input', () => {
        const q = inp.value.trim().toLowerCase();
        $$('[data-flt-label]', listEl).forEach((row) => {
          const lbl = row.dataset.fltLabel || '';
          row.hidden = Boolean(q) && !lbl.includes(q);
        });
      });
    };
    bindSearchFilter(els.catSearch, els.catList);
    bindSearchFilter(els.chSearch, els.chList);
    bindSearchFilter(els.brandSearch, els.brandList);
    bindSearchFilter(els.exclSearch, els.excludeList);

    const syncAllCheckbox = (cb, listEl) => {
      if (!cb || !listEl) return;
      const boxes = $$('input[type="checkbox"]', listEl);
      const checkedCnt = boxes.filter((b) => b.checked).length;
      cb.checked = boxes.length > 0 && checkedCnt === boxes.length;
      cb.indeterminate = checkedCnt > 0 && checkedCnt < boxes.length;
    };

    // Sync "Выделить всё" checkboxes on change inside lists
    [
      [els.catAll, els.catList],
      [els.chAll, els.chList],
      [els.brandAll, els.brandList],
      [$('#mkt-stress-all'), els.excludeList]
    ].forEach(([allCb, listEl]) => {
      if (!allCb || !listEl) return;
      listEl.addEventListener('change', () => syncAllCheckbox(allCb, listEl));
      allCb.addEventListener('change', () => {
        const want = allCb.checked;
        $$('input[type="checkbox"]', listEl).forEach((cb) => {
          if (!cb.closest('[hidden]')) cb.checked = want;
        });
        syncAllCheckbox(allCb, listEl);
        if (listEl === els.excludeList) {
          const checked = $$('input[type="checkbox"]:checked', listEl).map((cb) => cb.value);
          const allB = state.result?.profile?.brands || [];
          state.filters.excluded_brands = checked.length >= allB.length ? allB.slice(0, -1) : checked;
          recomputeAndRender();
        }
      });
    });

    // Categories popover actions
    els.catApply?.addEventListener('click', () => {
      const checked = $$('input[type="checkbox"]:checked', els.catList).map((cb) => cb.value);
      const allCats = state.result?.profile?.categories || [];
      if (checked.length === 0) {
        toast('Выберите хотя бы одну категорию.');
        return;
      }
      state.filters.categories = checked.length >= allCats.length ? [] : checked;
      state.filters.category = state.filters.categories.length === 1 ? state.filters.categories[0] : 'all';
      state.filters.excluded_brands = [];
      state.filters.unit_filter = 'all';
      state.filters.price_step = null;
      try { els.catPop?.hidePopover?.(); } catch { /* ignore */ }
      recomputeAndRender();
    });
    const resetCats = (e) => {
      e?.stopPropagation?.();
      state.filters.categories = [];
      state.filters.category = 'all';
      try { els.catPop?.hidePopover?.(); } catch { /* ignore */ }
      recomputeAndRender();
    };
    els.catReset?.addEventListener('click', resetCats);
    els.catClear?.addEventListener('click', resetCats);

    // Channels popover actions
    els.chApply?.addEventListener('click', () => {
      const checked = $$('input[type="checkbox"]:checked', els.chList).map((cb) => cb.value);
      const allChs = state.result?.profile?.channels || [];
      if (checked.length === 0) {
        toast('Выберите хотя бы один канал.');
        return;
      }
      state.filters.channels = checked.length >= allChs.length ? [] : checked;
      state.filters.channel = state.filters.channels.length === 1 ? state.filters.channels[0] : 'all';
      try { els.chPop?.hidePopover?.(); } catch { /* ignore */ }
      recomputeAndRender();
    });
    const resetChs = (e) => {
      e?.stopPropagation?.();
      state.filters.channels = [];
      state.filters.channel = 'all';
      try { els.chPop?.hidePopover?.(); } catch { /* ignore */ }
      recomputeAndRender();
    };
    els.chReset?.addEventListener('click', resetChs);
    els.chClear?.addEventListener('click', resetChs);

    // Our Brand(s) popover actions
    els.brandApply?.addEventListener('click', () => {
      const checked = $$('input[type="checkbox"]:checked', els.brandList).map((cb) => cb.value);
      state.filters.our_brands = checked;
      state.filters.our_brand = checked.length === 1 ? checked[0] : 'none';
      try { els.brandPop?.hidePopover?.(); } catch { /* ignore */ }
      recomputeAndRender();
    });
    const resetBrand = (e) => {
      e?.stopPropagation?.();
      state.filters.our_brands = [];
      state.filters.our_brand = 'none';
      try { els.brandPop?.hidePopover?.(); } catch { /* ignore */ }
      recomputeAndRender();
    };
    els.brandReset?.addEventListener('click', resetBrand);
    els.brandClear?.addEventListener('click', resetBrand);

    // Period universal "Выделить всё" checkbox
    els.perAll?.addEventListener('change', () => {
      if (els.perAll.checked) {
        periodDraftEmpty = false;
        state.filters.period_mode = 'all';
        recomputeAndRender();
      } else {
        periodDraftEmpty = true;
        const profile = state.result?.profile;
        if (profile) syncFilterControls(profile);
      }
    });

    // Market storage mode & header clear buttons (#market-prep & #market)
    $$('[data-mkt-storage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.getAttribute('aria-pressed') === 'true') return;
        setMarketStorageMode(btn.dataset.mktStorage === 'disk', { confirm: true });
      });
    });
    $$('[data-mkt-clear]').forEach((btn) => {
      btn.addEventListener('click', () => clearMarketDataset({ confirm: true }));
    });

    // Market Prep page (#market-prep) dropzone & buttons
    $('#mkt-prep-pick')?.addEventListener('click', () => els.fileInput?.click());
    $('#mkt-prep-map-btn')?.addEventListener('click', () => openColumnMappingDialog());
    const prepDz = $('#mkt-prep-dz');
    if (prepDz) {
      ['dragenter', 'dragover'].forEach((ev) => prepDz.addEventListener(ev, (e) => {
        e.preventDefault();
        prepDz.classList.add('drag');
      }));
      ['dragleave', 'drop'].forEach((ev) => prepDz.addEventListener(ev, (e) => {
        e.preventDefault();
        prepDz.classList.remove('drag');
      }));
      prepDz.addEventListener('drop', (e) => {
        const f = e.dataTransfer?.files?.[0];
        if (f) handleUploadedFile(f);
      });
    }

    const applyCustomMonthRange = () => {
      const fromVal = (els.perFrom?.value || '').trim();
      const toVal = (els.perTo?.value || '').trim();
      if (!fromVal && !toVal) return;
      periodDraftEmpty = false;
      const a = fromVal || toVal;
      const b = toVal || fromVal;
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      state.filters.period_mode = `range:${lo}..${hi}`;
      recomputeAndRender();
    };
    els.perFrom?.addEventListener('change', applyCustomMonthRange);
    els.perTo?.addEventListener('change', applyCustomMonthRange);

    const resetPeriodFilter = (e) => {
      e?.stopPropagation?.();
      periodDraftEmpty = false;
      const perLen = state.result?.profile?.periods?.length || 0;
      state.filters.period_mode = perLen >= 12 ? 'latest_12' : 'all';
      recomputeAndRender();
    };
    els.perClear?.addEventListener('click', resetPeriodFilter);
    els.perReset?.addEventListener('click', resetPeriodFilter);

    els.chSel?.addEventListener('change', () => {
      state.filters.channel = els.chSel.value;
      recomputeAndRender();
    });

    els.brandSel?.addEventListener('change', () => {
      state.filters.our_brand = els.brandSel.value;
      recomputeAndRender();
    });

    const applyCustomStep = (rawVal) => {
      if (rawVal === '' || rawVal === null || rawVal === undefined) {
        state.filters.price_step = null;
        recomputeAndRender();
        return;
      }
      const num = Number(String(rawVal).replace(',', '.'));
      if (!Number.isFinite(num) || num < 0.1 || num > 100000) {
        toast('Шаг ценового тира должен быть от 0,1 до 100 000');
        return;
      }
      state.filters.price_step = Math.round(num * 100) / 100;
      recomputeAndRender();
    };

    const getStepDelta = (cur, dir) => {
      if (cur < 2 || (cur === 2 && dir < 0)) return 0.5;
      if (cur < 10 || (cur === 10 && dir < 0)) return 1;
      if (cur < 50 || (cur === 50 && dir < 0)) return 5;
      if (cur < 200 || (cur === 200 && dir < 0)) return 10;
      if (cur < 500 || (cur === 500 && dir < 0)) return 25;
      return 50;
    };

    els.stepSel?.addEventListener('change', () => {
      if (els.stepSel.value === 'auto') {
        state.filters.price_step = null;
        recomputeAndRender();
      } else if (els.stepSel.value === 'custom') {
        const inp = $('#mkt-step-custom');
        if (inp) {
          if (!inp.value && state.result?.profile?.price_step_used) {
            inp.value = String(state.result.profile.price_step_used);
          }
          inp.focus();
          inp.select();
        }
      } else {
        state.filters.price_step = Number(els.stepSel.value);
        recomputeAndRender();
      }
    });

    const stepCustomInp = $('#mkt-step-custom');
    stepCustomInp?.addEventListener('change', () => applyCustomStep(stepCustomInp.value.trim()));
    stepCustomInp?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        applyCustomStep(stepCustomInp.value.trim());
      }
    });
    $('#mkt-step-dec')?.addEventListener('click', () => {
      const base = state.filters.price_step ?? state.result?.profile?.price_step_used ?? 10;
      const next = Math.max(0.1, Math.round((base - getStepDelta(base, -1)) * 100) / 100);
      if (stepCustomInp) stepCustomInp.value = String(next);
      applyCustomStep(next);
    });
    $('#mkt-step-inc')?.addEventListener('click', () => {
      const base = state.filters.price_step ?? state.result?.profile?.price_step_used ?? 10;
      const next = Math.min(100000, Math.round((base + getStepDelta(base, 1)) * 100) / 100);
      if (stepCustomInp) stepCustomInp.value = String(next);
      applyCustomStep(next);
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
    $('#mkt-stress-checkall')?.addEventListener('click', () => {
      const allB = state.result?.profile?.brands || [];
      if (allB.length <= 1) return;
      // Leave at least 1 brand so dataset is not completely emptied
      state.filters.excluded_brands = allB.slice(0, -1);
      recomputeAndRender();
    });
    $('#mkt-stress-uncheck')?.addEventListener('click', () => {
      if (!state.filters.excluded_brands.length) return;
      state.filters.excluded_brands = [];
      recomputeAndRender();
    });

    // Fallback popover positioning when CSS Anchor Positioning is unsupported (modern-web-guidance)
    if (typeof CSS === 'undefined' || !CSS.supports('position-area: block-end')) {
      [
        ['#mkt-ds-pop', '#mkt-ds-btn', 'start'],
        ['#mkt-act-pop', '#mkt-act-btn', 'start'],
        ['#mkt-cat-pop', '#mkt-cat-btn', 'start'],
        ['#mkt-per-pop', '#mkt-per-btn', 'start'],
        ['#mkt-ch-pop', '#mkt-ch-btn', 'start'],
        ['#mkt-brand-pop', '#mkt-brand-btn', 'start'],
        ['#mkt-stress-pop', '#mkt-stress-btn', 'start']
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
      periodDraftEmpty = false;
      state.filters = {
        category: cats.length > 1 ? cats[0] : 'all',
        categories: cats.length > 1 ? [cats[0]] : [],
        period_mode: state.result?.profile?.periods?.length >= 12 ? 'latest_12' : 'all',
        channel: 'all',
        channels: [],
        our_brand: hasEco ? 'EcoSpark' : 'none',
        our_brands: hasEco ? ['EcoSpark'] : [],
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
    // Reset dialog returnValue on close & hide What-If triggers when #whatif module is not mounted
    [els.drillDlg, els.mapDlg, els.whatifDlg].forEach((d) => {
      d?.addEventListener('close', () => { d.returnValue = ''; });
    });
    if (!document.querySelector('section[data-v="whatif"]')) {
      if (els.btnOpenWhatif) els.btnOpenWhatif.hidden = true;
      if (els.btnSaveWhatif) els.btnSaveWhatif.hidden = true;
      const actPop = document.getElementById('mkt-act-pop');
      const wiHeading = actPop?.querySelector('.mkt-pop-subhd');
      if (wiHeading && /what-if/i.test(wiHeading.textContent || '')) wiHeading.hidden = true;
    }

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
      const errEl = $('#mkt-map-err');
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
      const nextMap = {};
      $$('[data-map-key]', els.mapGrid).forEach((sel) => {
        nextMap[sel.dataset.mapKey] = Number(sel.value);
      });
      if (nextMap.sku == null || nextMap.sku < 0) {
        const msg = 'Укажите обязательную колонку «Товар / SKU».';
        if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
        toast(msg);
        return;
      }
      const rows = buildRowsFromMatrix(state.rawMatrix, nextMap);
      if (!rows.length) {
        const msg = 'По выбранным колонкам не найдено валидных строк.';
        if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
        toast(msg);
        return;
      }
      state.colMap = nextMap;
      state.parsedRows = rows;
      // Re-scope filters against newly parsed rows so disabling category/channel/period/brand never triggers empty-filter errors
      const nextCats = [...new Set(rows.map((r) => r.category).filter(Boolean))];
      const nextCatSet = new Set(nextCats);
      const keptCats = state.filters.categories.filter((c) => nextCatSet.has(c));
      const nextChSet = new Set(rows.map((r) => r.channel).filter(Boolean));
      const keptChs = state.filters.channels.filter((c) => nextChSet.has(c));
      const nextBrandSet = new Set(rows.map((r) => r.brand).filter(Boolean));
      const keptOur = state.filters.our_brands.filter((b) => nextBrandSet.has(b));
      const keptExcl = state.filters.excluded_brands.filter((b) => nextBrandSet.has(b));
      const hasMonthlyPeriods = rows.some((r) => r.period && r.period.includes('-'));
      state.filters = {
        ...state.filters,
        category: keptCats.length === 1 ? keptCats[0] : (nextCats.length > 1 ? nextCats[0] : 'all'),
        categories: keptCats.length ? keptCats : (nextCats.length > 1 ? [nextCats[0]] : []),
        period_mode: hasMonthlyPeriods ? (state.filters.period_mode || 'latest_12') : 'all',
        channel: keptChs.length === 1 ? keptChs[0] : 'all',
        channels: keptChs,
        our_brand: keptOur.length === 1 ? keptOur[0] : 'none',
        our_brands: keptOur,
        excluded_brands: keptExcl,
        unit_filter: 'all',
        price_step: null,
      };
      periodDraftEmpty = false;
      els.mapDlg?.close();
      await recomputeAndRender();
      if (marketPersistDisk && state.sourceType !== 'demo') {
        await persistMarketIfDisk();
      }
      syncPrepView();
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
  syncMarketStorageUi();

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
        if (marketExplicitlyCleared) {
          renderMarketEmptyState();
          return;
        }
        if (marketPersistDisk) {
          const savedRec = await loadMarketRecordFromDisk();
          if (savedRec?.matrix?.length >= 2) {
            await loadMatrixSource(savedRec.matrix, {
              sourceType: savedRec.sourceType || 'file',
              sourceId: savedRec.sourceId || 'disk',
              sourceName: savedRec.sourceName || 'Сохранённый куб'
            });
            return;
          }
        }
        await loadDemoCube();
      } else if (!state.parsedRows.length) {
        renderMarketEmptyState();
      } else {
        renderActiveTabCharts();
      }
    },
    syncPrepView,
    setMarketStorageMode,
    clearMarketDataset,
    getMarketState() {
      return {
        persistDisk: marketPersistDisk,
        hasDataset: Boolean(state.parsedRows.length),
        isDemo: state.sourceType === 'demo',
        sourceName: state.sourceName || ''
      };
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
