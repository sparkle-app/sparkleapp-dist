/**
 * Sparkle — Analytics Stepper (#analytics) & BI Dashboard View (#dashboard)
 * Lazy-loaded on first visit to #analytics or #dashboard.
 */

import { initWasmEngine, runWasmVmpcFiltered, clearWasmEngineCache, inspectWasmExcel, runWasmAnalyticsWithMap } from './wasm_loader.js?v=3.58.28';
import {
  getCurrentDataset,
  setCurrentDataset,
  getCurrentFileName,
  fetchSampleAsUint8Array,
  fetchPrecomputedDemo,
  readFileAsUint8Array,
  processExcelData
} from './excel_handler.js?v=3.58.28';
import { aiService } from './ai_service.js?v=3.58.28';
import { localLlmService } from './local_llm_service.js?v=3.58.28';
import { formatBytes } from './dataset_store.js?v=3.58.28';
import { esc, setSafeHtml, downloadBlob } from './ui_helpers.js?v=3.58.28';
import {
  readAnalyticsPersistFlag,
  writeAnalyticsPersistFlag,
  saveAnalyticsRecordToDisk,
  loadAnalyticsRecordFromDisk,
  clearAnalyticsDiskCache
} from './analytics_storage.js?v=3.58.28';
import {
  validateSavedDatasetForDashboard,
  fmtN,
  niceStep,
  formatCompactVal,
  buildWaterfallGeometry,
  getQuadrantMeta,
  getBundleYearRange,
  getBundleYears,
  getBundleCategories,
  csvEscape
} from './bi_utils.js?v=3.58.28';

'use strict';

let initializedApi = null;

export function initDashboardView(deps) {
  if (initializedApi) return initializedApi;
  const {
    $,
    $$,
    toast,
    confirmDataAction,
    openApiDialog,
    setStepState,
    setupTabs,
    ensureWasmLazy,
    loadChartsMod,
    getChartsMod,
    isDarkMode,
    getCachedSavedDatasets,
    wfTip,
    positionTooltip,
    hideWfTooltip,
    syncLocalAiControlsUi,
    refreshLocalCacheStatus,
    confirmLocalDownload
  } = deps;
  /* ==========================================================================
     Analytics Stepper (#analytics) + Real Excel Processing via Wasm
     ========================================================================== */
  const A = $('[data-v="analytics"]');
  const D = $('[data-v="dashboard"]');
  const SAMPLES = [
    { url: 'assets/samples/dominicks_retail_5cat.xlsx', name: 'dominicks_retail_5cat.xlsx', label: 'Пример 1 · Ритейл (Dominick’s)', reply: null },
    { url: 'assets/samples/test_data_fixed.xlsx', name: 'test_data_fixed.xlsx', label: 'Пример 2 · Обезличенный', reply: 'assets/samples/test_data_reply.txt' },
    { url: 'assets/samples/test_data_3.xlsx', name: 'test_data_3.xlsx', label: 'Пример 3 · Продукты', reply: 'assets/samples/test_data_3_reply.txt' }
  ];
  const MAX_XLSX_BYTES = 50 * 1024 * 1024;
  const MAX_AI_INSIGHT_CACHE = 30;

  let currentAiComment = '';
  let currentDatasetKey = '0';
  let customDatasetCache = null;
  let lastExcelContext = null;
  let analyticsExplicitlyCleared = false;
  let lastAnalyticsMeta = { bytes: 0, elapsedMs: 0 };
  let analyticsPersistDisk = readAnalyticsPersistFlag();
  const dashAiInsightCache = new Map();

  function setDashAiInsightBounded(key, val) {
    if (dashAiInsightCache.has(key)) dashAiInsightCache.delete(key);
    dashAiInsightCache.set(key, val);
    while (dashAiInsightCache.size > MAX_AI_INSIGHT_CACHE) {
      const oldest = dashAiInsightCache.keys().next().value;
      dashAiInsightCache.delete(oldest);
    }
  }

  async function saveAnalyticsToDisk(payload) {
    if (!analyticsPersistDisk || !payload?.bundle) return;
    await saveAnalyticsRecordToDisk({
      ...payload,
      aiInsights: Object.fromEntries(dashAiInsightCache)
    });
  }

  async function loadAnalyticsFromDisk() {
    if (!analyticsPersistDisk) return null;
    return loadAnalyticsRecordFromDisk();
  }

  function syncAnalyticsStorageToggle() {
    $$('[data-an-storage]').forEach((btn) => {
      const isDisk = btn.dataset.anStorage === 'disk';
      btn.setAttribute('aria-pressed', String(isDisk === analyticsPersistDisk));
    });
  }

  async function setAnalyticsStorageMode(toDisk, { confirm = true, silent = false } = {}) {
    if (toDisk && typeof indexedDB === 'undefined') {
      if (!silent) toast('IndexedDB недоступен в этом браузере — используется режим «Сессия».');
      analyticsPersistDisk = false;
      syncAnalyticsStorageToggle();
      return false;
    }
    if (confirm) {
      const ok = await confirmDataAction({
        title: toDisk ? 'Сохранять данные аналитики на диск (IndexedDB)?' : 'Перевести данные аналитики в режим «Сессия»?',
        description: toDisk
          ? 'Рассчитанный набор данных дашборда будет сохраняться локально на диске (IndexedDB браузера) и переживёт перезагрузку страницы (F5). На общих компьютерах рекомендуется оставлять режим «Сессия».'
          : 'Сохранённый набор будет немедленно удалён с диска (IndexedDB) и останется только в памяти текущей сессии до закрытия или обновления вкладки.',
        confirmLabel: toDisk ? 'Включить Диск' : 'Перевести в Сессию'
      });
      if (!ok) return false;
    }

    analyticsPersistDisk = Boolean(toDisk);
    writeAnalyticsPersistFlag(analyticsPersistDisk);
    syncAnalyticsStorageToggle();

    if (analyticsPersistDisk) {
      const bundle = getCurrentDataset();
      if (bundle) {
        await saveAnalyticsToDisk({
          bundle,
          fileName: getCurrentFileName(),
          datasetKey: currentDatasetKey,
          isCustom: currentDatasetKey === 'user',
          meta: lastAnalyticsMeta
        });
      }
      if (!silent) toast('Хранение аналитики: Диск (IndexedDB)');
    } else {
      await clearAnalyticsDiskCache();
      if (!silent) toast('Хранение аналитики: Сессия (RAM)');
    }
    return true;
  }

  function setAnalyticsError(msg = '') {
    const errBox = $('#an-err');
    const errTxt = $('#an-err-text');
    if (!errBox || !errTxt) return;
    if (msg) {
      errTxt.textContent = msg;
      errBox.hidden = false;
    } else {
      errTxt.textContent = '';
      errBox.hidden = true;
    }
  }

  function validateExcelFile(file) {
    if (!file) {
      return 'Перетащите файл .xlsx с компьютера — ссылки и фрагменты текста не поддерживаются.';
    }
    const lower = String(file.name || '').toLowerCase();
    if (!lower.endsWith('.xlsx')) {
      return `Неподдерживаемый формат («${file.name}»). Загрузите книгу Excel в формате .xlsx.`;
    }
    if (!file.size) {
      return `Файл «${file.name}» пуст (0 байт). Проверьте исходную таблицу.`;
    }
    if (file.size > MAX_XLSX_BYTES) {
      return `Файл «${file.name}» превышает лимит 50 МБ (${formatBytes(file.size)}).`;
    }
    return '';
  }

  function setAnalyticsProgress(pct, label) {
    const prog = $('#an-prog');
    const pctEl = $('#an-prog-pct');
    const lblEl = $('#an-prog-lbl');
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (prog) prog.value = clamped;
    if (pctEl) pctEl.textContent = `${clamped}%`;
    if (label && lblEl) lblEl.textContent = label;
  }

  function formatDeltaMetric(prev, curr, invertColor = false) {
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) return { text: '—', cls: '' };
    const diff = curr - prev;
    const pct = prev !== 0 ? (diff / Math.abs(prev)) * 100 : null;
    const arrow = diff > 0 ? '▲' : diff < 0 ? '▼' : '•';
    const sign = diff > 0 ? '+' : '';
    const absVal = Math.abs(diff);
    const valStr = absVal >= 1e6
      ? `${sign}${(diff / 1e6).toFixed(1)} млн`
      : absVal >= 1e3
        ? `${sign}${Math.round(diff / 1e3)} тыс`
        : `${sign}${Math.round(diff)}`;
    const pctStr = pct !== null && Number.isFinite(pct) ? ` (${sign}${pct.toFixed(1)}%)` : '';
    let cls = '';
    if (diff > 0) cls = invertColor ? 'is-neg' : 'is-pos';
    else if (diff < 0) cls = invertColor ? 'is-pos' : 'is-neg';
    return { text: `${arrow} ${valStr}${pctStr}`, cls };
  }

  function computeYoYFinancialDeltas(bundle) {
    const vmpc = bundle?.vmpc || bundle?.fig_vmpc;
    const items = vmpc?.waterfall_items;
    let prevProfit = Number.isFinite(vmpc?.prev_profit)
      ? vmpc.prev_profit
      : (Array.isArray(items) && items.length >= 2 ? Number(items[0]?.value) : NaN);
    let currProfit = Number.isFinite(vmpc?.curr_profit)
      ? vmpc.curr_profit
      : (Array.isArray(items) && items.length >= 2 ? Number(items[items.length - 1]?.value) : NaN);

    const prevYear = Number(vmpc?.prev_year);
    const currYear = Number(vmpc?.curr_year);
    const tsSeries = bundle?.time_series?.series;
    let prevRev = NaN;
    let currRev = NaN;
    let tsPrevProf = NaN;
    let tsCurrProf = NaN;

    if (Array.isArray(tsSeries) && Number.isFinite(prevYear) && Number.isFinite(currYear)) {
      let pSum = 0;
      let cSum = 0;
      let pProfSum = 0;
      let cProfSum = 0;
      let hasP = false;
      let hasC = false;
      for (const s of tsSeries) {
        for (const pt of (s.points || [])) {
          if (!Number.isFinite(pt.sales_rub)) continue;
          const pVal = Number.isFinite(pt.margin_pct) ? pt.sales_rub * (pt.margin_pct / 100) : 0;
          if (pt.year === prevYear) { pSum += pt.sales_rub; pProfSum += pVal; hasP = true; }
          else if (pt.year === currYear) { cSum += pt.sales_rub; cProfSum += pVal; hasC = true; }
        }
      }
      if (hasP) { prevRev = pSum; tsPrevProf = pProfSum; }
      if (hasC) { currRev = cSum; tsCurrProf = cProfSum; }
    }

    // When volume (шт) is missing, Wasm VMPC profit can be 0 — fall back to time_series profit
    if ((!Number.isFinite(prevProfit) || !Number.isFinite(currProfit) || (prevProfit === 0 && currProfit === 0)) && (Number.isFinite(tsPrevProf) || Number.isFinite(tsCurrProf))) {
      prevProfit = tsPrevProf;
      currProfit = tsCurrProf;
    }

    const profitDelta = formatDeltaMetric(prevProfit, currProfit, false);
    const revDelta = formatDeltaMetric(prevRev, currRev, false);
    const prevCosts = Number.isFinite(prevRev) && Number.isFinite(prevProfit) ? prevRev - prevProfit : NaN;
    const currCosts = Number.isFinite(currRev) && Number.isFinite(currProfit) ? currRev - currProfit : NaN;
    const costDelta = formatDeltaMetric(prevCosts, currCosts, true);

    return { profitDelta, revDelta, costDelta };
  }

  function syncAnalyticsView() {
    syncAnalyticsStorageToggle();
    const bundle = getCurrentDataset();
    const fileName = getCurrentFileName();
    const pill = $('#an-active-pill');
    const pillTxt = $('#an-active-pill-text');
    const sumTitle = $('#an-sum-title');
    const kpiPeriod = $('#an-kpi-period');
    const kpiScope = $('#an-kpi-scope');
    const kpiDelta = $('#an-kpi-delta');
    const kpiRevDelta = $('#an-kpi-rev-delta');
    const kpiCostDelta = $('#an-kpi-cost-delta');

    const sampleMeta = currentDatasetKey === 'user'
      ? null
      : SAMPLES[Number(currentDatasetKey)] || null;
    const displayName = currentDatasetKey === 'user'
      ? (customDatasetCache?.name || fileName || 'Пользовательский файл')
      : (sampleMeta?.label || fileName || 'Пример 1 · Обезличенный');

    $$('.an-sample-card[data-ex]').forEach((card) => {
      const idx = card.dataset.ex;
      const isActive = Boolean(bundle) && currentDatasetKey === idx;
      card.setAttribute('aria-pressed', String(isActive));
      const badge = card.querySelector(`[data-an-badge="${idx}"]`);
      if (badge) badge.hidden = !isActive;
    });

    const pickBtn = $('#pick');
    const goDashBtn = $('#an-go-dash');
    const mapBtn = $('#an-map-btn');
    const hasData = Boolean(bundle);
    if (pickBtn) pickBtn.classList.toggle('p', !hasData);
    if (goDashBtn) goDashBtn.classList.toggle('p', hasData);
    if (mapBtn) mapBtn.hidden = !lastExcelContext?.bytes;
    $$('[data-an-clear]').forEach((btn) => { btn.disabled = !hasData; });

    if (!bundle) {
      if (pill) pill.classList.remove('is-ready');
      if (pillTxt) pillTxt.textContent = 'Нет данных';
      if (sumTitle) sumTitle.textContent = 'Набор ещё не рассчитан';
      if (kpiPeriod) kpiPeriod.textContent = '—';
      if (kpiScope) kpiScope.textContent = '—';
      if (kpiDelta) { kpiDelta.textContent = '—'; kpiDelta.className = ''; }
      if (kpiRevDelta) { kpiRevDelta.textContent = '—'; kpiRevDelta.className = ''; }
      if (kpiCostDelta) { kpiCostDelta.textContent = '—'; kpiCostDelta.className = ''; }
      $$('#an-mod-list li').forEach((li) => {
        li.classList.remove('is-ok', 'is-miss');
        const ic = li.querySelector('.an-mod-ic');
        if (ic) ic.textContent = '○';
      });
      return;
    }

    if (pill) pill.classList.add('is-ready');
    if (pillTxt) {
      pillTxt.textContent = 'В дашборде';
      pillTxt.title = displayName;
    }
    if (sumTitle) {
      sumTitle.textContent = displayName;
      sumTitle.title = displayName;
    }

    const vmpc = bundle.vmpc || bundle.fig_vmpc;
    const periodStr = (vmpc?.prev_year && vmpc?.curr_year)
      ? `${vmpc.prev_year} → ${vmpc.curr_year}`
      : '—';
    const catsCount = getBundleCategories(bundle).length;
    const skuCount = (bundle.marg_map?.items || []).length;
    const { profitDelta, revDelta, costDelta } = computeYoYFinancialDeltas(bundle);

    if (kpiPeriod) kpiPeriod.textContent = periodStr;
    if (kpiScope) {
      kpiScope.textContent = (catsCount || skuCount)
        ? `${catsCount || '—'} кат. · ${skuCount || '—'} SKU`
        : '—';
    }
    if (kpiDelta) {
      kpiDelta.textContent = profitDelta.text;
      kpiDelta.className = profitDelta.cls;
    }
    if (kpiRevDelta) {
      kpiRevDelta.textContent = revDelta.text;
      kpiRevDelta.className = revDelta.cls;
    }
    if (kpiCostDelta) {
      kpiCostDelta.textContent = costDelta.text;
      kpiCostDelta.className = costDelta.cls;
    }

    const matrixHasFinite = (m) => Array.isArray(m) && m.some((row) => Array.isArray(row) && row.some((v) => v != null && Number.isFinite(Number(v))));
    const hasSeasMatrix = Boolean(
      matrixHasFinite(bundle.seasonality?.sales_seasonality?.matrix) ||
      matrixHasFinite(bundle.seasonality?.prices_seasonality?.matrix) ||
      bundle.fig_sales_heat?.data?.length ||
      (bundle.elasticity?.products?.length) ||
      bundle.fig_elasticity?.data?.length
    );
    const hasVmpcData = Boolean(
      (Array.isArray(vmpc?.waterfall_items) && vmpc.waterfall_items.some((it) => Number.isFinite(it?.value) && it.value !== 0)) ||
      vmpc?.data?.length
    );
    const hasBarsData = Boolean(
      (Array.isArray(bundle.profit_bars?.waterfall_totals) && bundle.profit_bars.waterfall_totals.some((v) => Math.abs(Number(v) || 0) > 1e-6)) ||
      bundle.fig_profit_bars?.data?.length
    );
    const modFlags = {
      vmpc: hasVmpcData,
      bars: hasBarsData,
      marg: Boolean(skuCount || bundle.fig_marg_map?.data?.length),
      seas: hasSeasMatrix
    };
    $$('#an-mod-list li[data-mod]').forEach((li) => {
      const ok = Boolean(modFlags[li.dataset.mod]);
      li.classList.toggle('is-ok', ok);
      li.classList.toggle('is-miss', !ok);
      const ic = li.querySelector('.an-mod-ic');
      if (ic) ic.textContent = ok ? '✓' : '✕';
    });
  }

  function setDashboardEmptyChrome(isEmpty) {
    const emptyEl = $('#dash-empty-state');
    const kpiStrip = $('.dash-kpi-strip', D);
    const tabsEl = $('#tabs');
    if (emptyEl) emptyEl.hidden = !isEmpty;
    if (kpiStrip) kpiStrip.hidden = isEmpty;
    if (tabsEl) tabsEl.hidden = isEmpty;
    if (isEmpty) {
      $$('[data-tp]', D).forEach((tp) => { tp.hidden = true; });
    } else {
      const activeBtn = $('#tabs [aria-selected="true"]');
      const activeIdx = activeBtn ? String(activeBtn.dataset.t || '0') : '0';
      $$('[data-tp]', D).forEach((tp) => {
        if (tp.dataset.tp === activeIdx) tp.removeAttribute('hidden');
        else tp.setAttribute('hidden', 'until-found');
      });
    }
  }

  function renderDashboardEmptyState() {
    if (biDatasetLabel) {
      biDatasetLabel.textContent = 'Не выбран';
      biDatasetLabel.title = 'Данные не загружены';
    }
    const dsTrigger = $('#bi-dataset-trigger');
    if (dsTrigger) dsTrigger.title = 'Данные не загружены';
    ['#bi-year-cnt', '#bi-cat-cnt', '#bi-sku-cnt'].forEach((sel) => {
      const el = $(sel);
      if (el) el.textContent = '—';
    });
    ['#bi-year-clear', '#bi-cat-clear', '#bi-sku-clear'].forEach((sel) => {
      const el = $(sel);
      if (el) el.hidden = true;
    });
    $$('.bi-filter-wrap.is-active', D).forEach((w) => w.classList.remove('is-active'));
    $$('.dash-kpi-val', D).forEach((el) => { el.textContent = '—'; });
    $$('.dash-kpi-delta', D).forEach((el) => {
      el.textContent = '—';
      el.className = 'dash-kpi-delta';
    });
    ['#ch1', '#ch2', '#chart-marg-map', '#chart-sales-change', '#chart-sales-heat', '#chart-prices-heat', '#chart-elasticity'].forEach((sel) => {
      const box = $(sel);
      if (box) box.replaceChildren();
    });
    setDashboardEmptyChrome(true);
    renderBiDatasetPopover();
  }

  async function clearAnalyticsDataset({ silent = false } = {}) {
    analyticsExplicitlyCleared = true;
    customDatasetCache = null;
    lastExcelContext = null;
    currentAiComment = '';
    dashAiInsightCache.clear();
    const aiCard = $('#ai-insight-card');
    if (aiCard) aiCard.hidden = true;
    currentDatasetKey = '';
    lastAnalyticsMeta = { bytes: 0, elapsedMs: 0 };
    setCurrentDataset(null, '');
    clearWasmEngineCache();
    if ($('#fl')) $('#fl').value = '';
    setAnalyticsError('');
    await clearAnalyticsDiskCache();
    setStepState(A, 'i');
    syncAnalyticsView();
    renderDashboardEmptyState();
    if (!silent) toast('Файл и рассчитанные данные удалены.');
  }

  async function runAnalyticsJob(name, bytesLoader, replyUrl = null, sampleKey = 'user') {
    if (A.dataset.s === 'r') return;
    analyticsExplicitlyCleared = false;
    lastExcelContext = null;
    setAnalyticsError('');
    setStepState(A, 'r');

    const t0 = performance.now();
    const stageItems = $$('.stg li', A);
    stageItems.forEach((l) => { l.className = ''; });
    setAnalyticsProgress(15, 'Инициализируем WebAssembly…');

    try {
      await initWasmEngine();
      stageItems[0]?.classList.add('dn');
      setAnalyticsProgress(40, `Читаем «${name}» в памяти…`);

      const bytes = await bytesLoader();
      const byteLen = bytes?.byteLength || 0;
      lastExcelContext = { bytes, name, sampleKey, replyUrl, colMap: null };
      stageItems[1]?.classList.add('dn');
      setAnalyticsProgress(72, 'Считаем VMPC-INO и метрики…');

      const bundle = await processExcelData(bytes, name);
      setAnalyticsProgress(90, 'Синхронизируем дашборд…');

      if (replyUrl) {
        try {
          const resp = await fetch(replyUrl);
          currentAiComment = resp.ok ? await resp.text() : '';
        } catch {
          currentAiComment = '';
        }
      } else {
        currentAiComment = buildQuickSummaryFromMarginMap(bundle);
      }

      const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
      lastAnalyticsMeta = { bytes: byteLen, elapsedMs };

      if (bundle) {
        bundle.ai_comment = currentAiComment;
        setCurrentDataset(bundle, name);
        currentDatasetKey = String(sampleKey);
        if (sampleKey === 'user') {
          customDatasetCache = { bundle, name, excelContext: lastExcelContext ? { ...lastExcelContext } : null };
        }
        syncDatasetSelectOptions(name, currentDatasetKey);
        populateCategoryFilter(bundle);
        if (analyticsPersistDisk) {
          await saveAnalyticsToDisk({
            bundle,
            fileName: name,
            datasetKey: currentDatasetKey,
            isCustom: sampleKey === 'user',
            meta: lastAnalyticsMeta
          });
        }
      }

      stageItems[2]?.classList.add('dn');
      setAnalyticsProgress(100, 'Готово');

      const infoEl = $('#loaded-file-info');
      if (infoEl) {
        const sizePart = byteLen ? ` · ${formatBytes(byteLen)}` : '';
        infoEl.textContent = `${name}${sizePart} · расчёт за ${elapsedMs} мс`;
      }

      syncAnalyticsView();
      setTimeout(() => setStepState(A, 'd'), 180);
    } catch (err) {
      console.error('[Analytics] Wasm processing failed:', err);
      const errText = err?.message || String(err);
      const errMsg = `Не удалось обработать «${name}»: ${errText}. Нажмите «Настроить колонки», чтобы указать соответствие вручную.`;
      setAnalyticsError(errMsg);
      toast(`Ошибка обработки: ${errText}`);
      setStepState(A, 'i');
      syncAnalyticsView();
    }
  }

  function buildQuickSummaryFromMarginMap(bundle) {
    const itemsList = bundle?.marg_map?.items || [];
    if (!itemsList.length) return '';
    const top = itemsList.toSorted((a, b) => (b.sales_rub || 0) - (a.sales_rub || 0)).slice(0, 3);
    return `Топ-3 товара по объёму продаж (${bundle.marg_map.year} г.):\n` +
      top.map((it, idx) => `${idx + 1}. **${it.category} ${it.product}** — продажи ${Math.round((it.sales_rub || 0) / 1e6)} млн ₽, маржинальность ${(it.margin_pct || 0).toFixed(1)}% (${getQuadrantMeta(it.quadrant).label}).`).join('\n');
  }

  function runSample(idx = 0) {
    const smp = SAMPLES[idx] || SAMPLES[0];
    return runAnalyticsJob(smp.name, () => fetchSampleAsUint8Array(smp.url), smp.reply, String(idx));
  }

  async function handleUserExcelFile(file) {
    const validationError = validateExcelFile(file);
    if (validationError) {
      setAnalyticsError(validationError);
      toast(validationError);
      return;
    }
    if (currentDatasetKey === 'user' && customDatasetCache) {
      const ok = await confirmDataAction({
        title: 'Заменить текущий загруженный файл?',
        description: `Сейчас загружен файл «${customDatasetCache.name}». Он будет заменён новым файлом «${file.name}».`,
        confirmLabel: 'Заменить'
      });
      if (!ok) {
        if ($('#fl')) $('#fl').value = '';
        return;
      }
    }
    runAnalyticsJob(file.name, () => readFileAsUint8Array(file), null, 'user');
  }

  const ANALYTICS_MAP_FIELDS = [
    { key: 'year', label: 'Год *', group: 'base', desc: 'Год продаж (4 цифры, например 2025). Обязателен, если нет колонки «Дата / Период».' },
    { key: 'date', label: 'Дата / Период', group: 'base', desc: 'Полная дата (YYYY-MM-DD или ДД.ММ.ГГГГ). Заменяет отдельные «Год» и «Месяц».' },
    { key: 'category', label: 'Категория *', group: 'base', desc: 'Товарная категория (для разбивки прибыли и фильтров).' },
    { key: 'product', label: 'Товар / SKU *', group: 'base', desc: 'Наименование товара или артикул (для карты маржинальности, сезонности и эластичности).' },
    { key: 'sales_rub', label: 'Выручка (руб.)', group: 'base', desc: 'Общая выручка по строке. Открывает KPI, динамику по категориям и карту маржинальности SKU.' },
    { key: 'costs_rub', label: 'Затраты (руб.)', group: 'base', desc: 'Общие затраты/себестоимость по строке. Открывает расчёт валовой прибыли и маржинальности.' },
    { key: 'month', label: 'Месяц', group: 'deep', desc: 'Номер месяца (1–12) или название («Январь»). Открывает помесячную динамику и карты сезонности.' },
    { key: 'sales_units', label: 'Продажи (шт. / объём)', group: 'deep', desc: 'Количество проданных единиц. Открывает факторный анализ прибыли, сезонность и эластичность спроса.' },
    { key: 'category_inflation', label: 'Инфляция категории', group: 'deep', desc: 'Колонка годовой инфляции из файла или официальный ИПЦ РФ (ЦБ / Росстат, 2015–2025) для выделения фактора инфляции.' },
    { key: 'price_per_unit', label: 'Цена за шт.', group: 'alt', desc: 'Средняя цена реализации за единицу (если нет «Выручка (руб.)» — выводится как Цена × Шт.).' },
    { key: 'cost_per_unit', label: 'Себестоимость за шт.', group: 'alt', desc: 'Себестоимость единицы товара (если нет «Затраты (руб.)» — выводится как Себестоимость × Шт.).' },
  ];

  async function openAnalyticsMapDialog() {
    if (!lastExcelContext?.bytes) {
      toast('Сначала загрузите файл или выберите пример.');
      return;
    }
    const dlg = $('#an-map-dlg');
    const grid = $('#an-map-grid');
    const preview = $('#an-map-preview');
    const previewTitle = $('#an-map-preview-title');
    if (!dlg || !grid || !preview) return;
    try {
      const info = await inspectWasmExcel(lastExcelContext.bytes);
      const headers = info.headers || [];
      const curMap = lastExcelContext.colMap || info.auto_map || {};
      const optsHtml = (selectedIdx, key) => {
        const useCbr = key === 'category_inflation' && Boolean(curMap.use_official_inflation) && selectedIdx == null;
        return [
          `<option value=""${selectedIdx == null && !useCbr ? ' selected' : ''}>— Не использовать —</option>`,
          ...(key === 'category_inflation'
            ? [`<option value="cbr_rf"${useCbr ? ' selected' : ''}>Официальная инфляция РФ (ЦБ / Росстат, 2015–2025)</option>`]
            : []),
          ...headers.map((h, i) => `<option value="${i}"${selectedIdx === i ? ' selected' : ''}>${esc(h || `Колонка ${i + 1}`)} (кол. ${i + 1})</option>`)
        ].join('');
      };

      const renderField = (f) => {
        const useCbr = f.key === 'category_inflation' && Boolean(curMap.use_official_inflation) && curMap[f.key] == null;
        const isEmpty = curMap[f.key] == null && !useCbr;
        return `
          <label class="mkt-map-field" title="${esc(f.desc)}">
            <span title="${esc(f.desc)}">${esc(f.label)}</span>
            <select class="st-input${isEmpty ? ' is-empty' : ''}" data-an-map-key="${f.key}" title="${esc(f.desc)}">
              ${optsHtml(curMap[f.key] ?? null, f.key)}
            </select>
          </label>`;
      };

      const baseFields = ANALYTICS_MAP_FIELDS.filter((f) => f.group === 'base');
      const deepFields = ANALYTICS_MAP_FIELDS.filter((f) => f.group === 'deep');
      const altFields = ANALYTICS_MAP_FIELDS.filter((f) => f.group === 'alt');
      const mappedAltCount = altFields.filter((f) => curMap[f.key] != null).length;

      setSafeHtml(grid, `
        <div class="mkt-map-group">
          <div class="mkt-map-group-hd">Минимум для базовых графиков (прибыль, динамика, карта SKU)</div>
          <div class="mkt-map-grid">${baseFields.map(renderField).join('')}</div>
        </div>
        <div class="mkt-map-group">
          <div class="mkt-map-group-hd">Для факторного анализа, сезонности и эластичности</div>
          <div class="mkt-map-grid">${deepFields.map(renderField).join('')}</div>
        </div>
        <details class="mkt-map-extra"${mappedAltCount > 0 ? ' open' : ''}>
          <summary><span>Альтернативный ввод через цену и себестоимость за шт. (${mappedAltCount} из ${altFields.length} привязано)</span></summary>
          <div class="mkt-map-grid">${altFields.map(renderField).join('')}</div>
        </details>
      `);
      $$('select[data-an-map-key]', grid).forEach((sel) => {
        sel.addEventListener('change', () => sel.classList.toggle('is-empty', sel.value === ''));
      });

      const ruRowsWord = (n) => {
        const m10 = n % 10;
        const m100 = n % 100;
        if (m10 === 1 && m100 !== 11) return 'строка';
        if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 'строки';
        return 'строк';
      };
      if (previewTitle) {
        const totalRows = info.total_rows || 0;
        const scrollHint = headers.length > 8 ? ' · прокрутка ↔' : '';
        previewTitle.textContent = `Предпросмотр первых строк (${totalRows.toLocaleString('ru-RU')} ${ruRowsWord(totalRows)} · ${headers.length} кол.${scrollHint})`;
      }
      const rows = (info.sample_rows || []).slice(0, 3);
      const colMeta = headers.map((h, ci) => {
        const vals = rows.map((r) => String(r[ci] ?? '').trim()).filter(Boolean);
        const isNum = vals.length > 0 && vals.every((v) => /^-?\d+([.,]\d+)?$/.test(v.replace(/\s+/g, '')));
        const hasFrac = isNum && vals.some((v) => /[.,]\d+/.test(v));
        const isYearCol = /^(год|year|yr)(?:$|\s)/i.test(String(h || '').trim());
        return { isNum, hasFrac, isYearCol };
      });
      const fmtPreviewCell = (raw, meta) => {
        const s = String(raw ?? '').trim();
        if (!meta.isNum || !s) return s;
        const n = Number(s.replace(/\s+/g, '').replace(',', '.'));
        if (!Number.isFinite(n)) return s;
        if (meta.hasFrac) {
          return n.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }
        return meta.isYearCol ? s : Math.round(n).toLocaleString('ru-RU');
      };
      setSafeHtml(preview, `
        <table class="tbl mkt-preview-tbl">
          <thead><tr>${headers.map((h, i) => `<th scope="col"${colMeta[i].isNum ? ' class="num"' : ''}>${esc(h || `Кол. ${i + 1}`)}</th>`).join('')}</tr></thead>
          <tbody>${rows.map((r) => `<tr>${headers.map((_, i) => `<td${colMeta[i].isNum ? ' class="num"' : ''}>${esc(fmtPreviewCell(r[i], colMeta[i]))}</td>`).join('')}</tr>`).join('')}</tbody>
        </table>`);

      const errEl = $('#an-map-err');
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
      if (!dlg.open) dlg.showModal();
    } catch (err) {
      toast(`Не удалось открыть настройку колонок: ${err?.message || String(err)}`);
    }
  }

  function showAnMapError(msg) {
    const errEl = $('#an-map-err');
    if (errEl) {
      errEl.textContent = msg;
      errEl.hidden = false;
    }
    toast(msg);
  }

  $('#an-map-btn')?.addEventListener('click', openAnalyticsMapDialog);
  $('#an-map-close')?.addEventListener('click', () => $('#an-map-dlg')?.close());
  $('#an-map-apply')?.addEventListener('click', async () => {
    const dlg = $('#an-map-dlg');
    const errEl = $('#an-map-err');
    if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
    if (!lastExcelContext?.bytes) return;
    const nextMap = {};
    $$('[data-an-map-key]', dlg).forEach((sel) => {
      const k = sel.dataset.anMapKey;
      if (k === 'category_inflation' && sel.value === 'cbr_rf') {
        nextMap.category_inflation = null;
        nextMap.use_official_inflation = true;
      } else {
        nextMap[k] = sel.value === '' ? null : Number(sel.value);
        if (k === 'category_inflation') nextMap.use_official_inflation = false;
      }
    });
    if (nextMap.year == null && nextMap.date == null) {
      showAnMapError('Укажите колонку «Год» или «Дата / Период».');
      return;
    }
    if (nextMap.category == null || nextMap.product == null) {
      showAnMapError('Укажите обязательные колонки «Категория» и «Товар / SKU».');
      return;
    }
    try {
      const t0 = performance.now();
      const bundle = await runWasmAnalyticsWithMap(lastExcelContext.bytes, 2, nextMap);
      lastExcelContext.colMap = nextMap;
      const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
      lastAnalyticsMeta = { bytes: lastExcelContext.bytes.byteLength, elapsedMs };
      analyticsExplicitlyCleared = false;
      currentDatasetKey = String(lastExcelContext.sampleKey || 'user');
      setAnalyticsError('');
      currentAiComment = buildQuickSummaryFromMarginMap(bundle);
      bundle.ai_comment = currentAiComment;
      setCurrentDataset(bundle, lastExcelContext.name);
      if (lastExcelContext.sampleKey === 'user') {
        customDatasetCache = { bundle, name: lastExcelContext.name, excelContext: { ...lastExcelContext } };
      }
      const infoEl = $('#loaded-file-info');
      if (infoEl) infoEl.textContent = `${lastExcelContext.name} · колонки настроены (${elapsedMs} мс)`;
      setStepState(A, 'd');
      syncDatasetSelectOptions(lastExcelContext.name, currentDatasetKey);
      populateCategoryFilter(bundle);
      if (analyticsPersistDisk) {
        await saveAnalyticsToDisk({
          bundle,
          fileName: lastExcelContext.name,
          datasetKey: currentDatasetKey,
          isCustom: lastExcelContext.sampleKey === 'user',
          meta: lastAnalyticsMeta
        });
      }
      syncAnalyticsView();
      if (dlg?.open) dlg.close();
      toast(`Колонки применены, расчёт обновлён за ${elapsedMs} мс`);
    } catch (err) {
      showAnMapError(`Ошибка пересчёта: ${err?.message || String(err)}`);
    }
  });

  $('#pick').addEventListener('click', () => $('#fl').click());
  $('#fl').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) handleUserExcelFile(file);
  });

  $$('[data-ex]').forEach((b) => {
    b.addEventListener('click', async () => {
      const idx = Number(b.dataset.ex) || 0;
      if (currentDatasetKey === 'user' && customDatasetCache) {
        const smpLabel = SAMPLES[idx]?.label || `Пример ${idx + 1}`;
        const ok = await confirmDataAction({
          title: 'Перезаписать импортированный файл?',
          description: `Сейчас загружен ваш файл «${customDatasetCache.name}». При загрузке «${smpLabel}» текущие данные будут заменены.`,
          confirmLabel: 'Перезаписать'
        });
        if (!ok) return;
      }
      runSample(idx);
    });
  });

  $$('[data-an-storage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.getAttribute('aria-pressed') === 'true') return;
      setAnalyticsStorageMode(btn.dataset.anStorage === 'disk');
    });
  });

  $('#again')?.addEventListener('click', async () => {
    if (getCurrentDataset()) {
      const ok = await confirmDataAction({
        title: 'Загрузить другой файл?',
        description: 'Откроется зона выбора нового Excel-файла. Текущие данные останутся в дашборде до загрузки нового набора.',
        confirmLabel: 'Продолжить'
      });
      if (!ok) return;
    }
    $('#fl').value = '';
    setAnalyticsError('');
    setStepState(A, 'i');
  });

  const handleClearAnalyticsClick = async () => {
    const ok = await confirmDataAction({
      title: 'Удалить файл и рассчитанные данные?',
      description: analyticsPersistDisk
        ? 'Загруженный набор будет удалён из памяти сессии и из IndexedDB браузера. Сводка и дашборд очистятся.'
        : 'Загруженный набор будет удалён из памяти сессии. Сводка и дашборд очистятся.',
      confirmLabel: 'Удалить',
      danger: true
    });
    if (!ok) return;
    await clearAnalyticsDataset();
  };
  $('#an-clear-data')?.addEventListener('click', handleClearAnalyticsClick);
  $$('[data-an-clear]').forEach((btn) => btn.addEventListener('click', handleClearAnalyticsClick));

  // Truncated status pill popover on hover/focus
  (() => {
    const pill = $('#an-active-pill');
    const pillTxt = $('#an-active-pill-text');
    const pop = $('#an-status-pop');
    if (!pill || !pillTxt || !pop) return;

    const hidePop = () => {
      try {
        if (pop.matches(':popover-open')) pop.hidePopover();
      } catch {
        pop.hidden = true;
      }
    };

    const showPop = () => {
      if (pillTxt.scrollWidth <= pillTxt.clientWidth + 1) return;
      pop.textContent = pillTxt.textContent || '';
      try {
        pop.showPopover();
      } catch {
        pop.hidden = false;
      }
      const rect = pill.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - popRect.width - 8, rect.right - popRect.width));
      const top = Math.max(8, rect.top - popRect.height - 8);
      pop.style.position = 'fixed';
      pop.style.left = `${left}px`;
      pop.style.top = `${top}px`;
    };

    pill.addEventListener('mouseenter', showPop);
    pill.addEventListener('mouseleave', hidePop);
    pill.addEventListener('focus', showPop);
    pill.addEventListener('blur', hidePop);
    window.addEventListener('scroll', hidePop, { passive: true });
  })();

  // Restore persisted analytics dataset from IndexedDB if Disk mode was enabled
  const analyticsDiskRestorePromise = analyticsPersistDisk
    ? loadAnalyticsFromDisk().then((saved) => {
        if (!saved?.bundle) {
          syncAnalyticsView();
          return;
        }
        setCurrentDataset(saved.bundle, saved.fileName || '');
        currentAiComment = saved.bundle.ai_comment || '';
        currentDatasetKey = String(saved.datasetKey || '0');
        if (saved.isCustom) {
          customDatasetCache = { bundle: saved.bundle, name: saved.fileName || 'Пользовательский файл' };
        }
        if (saved.meta) lastAnalyticsMeta = saved.meta;
        if (saved.aiInsights && typeof saved.aiInsights === 'object') {
          dashAiInsightCache.clear();
          Object.entries(saved.aiInsights).slice(-MAX_AI_INSIGHT_CACHE).forEach(([k, v]) => {
            if (typeof v === 'string' && v) setDashAiInsightBounded(k, v);
          });
        }
        syncDatasetSelectOptions(saved.fileName || '', currentDatasetKey);
        populateCategoryFilter(saved.bundle);
        const infoEl = $('#loaded-file-info');
        if (infoEl && saved.fileName) {
          const sizePart = saved.meta?.bytes ? ` · ${formatBytes(saved.meta.bytes)}` : '';
          infoEl.textContent = `${saved.fileName}${sizePart} · восстановлено из IndexedDB`;
        }
        setStepState(A, 'd');
        syncAnalyticsView();
        if (D?.classList.contains('on')) {
          renderDashboardAll(true);
        }
      }).catch((err) => {
        console.warn('[Analytics] IndexedDB restore failed:', err);
        syncAnalyticsView();
      })
    : (syncAnalyticsStorageToggle(), Promise.resolve());

  const dz = $('#dz');
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('over'); });
  dz.addEventListener('dragleave', (e) => {
    if (!dz.contains(e.relatedTarget)) dz.classList.remove('over');
  });
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('over');
    const file = e.dataTransfer?.files?.[0];
    handleUserExcelFile(file);
  });


  const dashPanels = $$('[data-tp]');
  const showDashTab = setupTabs($('#tabs'), (j) => {
    dashPanels.forEach((p) => {
      if (+p.dataset.tp === j) {
        p.removeAttribute('hidden');
        p.tabIndex = 0;
      } else {
        p.setAttribute('hidden', 'until-found');
        p.removeAttribute('tabindex');
      }
    });
    hideWfTooltip();
    renderDashboardTab(j);
  });

  dashPanels.forEach((p) => {
    p.addEventListener('beforematch', () => {
      showDashTab(+p.dataset.tp, false);
    });
  });

  /* ==========================================================================
     BI Toolbar State, Dataset Switcher, Filtering & Export
     ========================================================================== */
  const biDatasetTrigger = $('#bi-dataset-trigger');
  const biDatasetLabel = $('#bi-dataset-label');
  const biDatasetPop = $('#bi-dataset-pop');
  const biDatasetList = $('#bi-dataset-list');
  const biDatasetReasonTip = $('#bi-dataset-reason-tip');
  const biYearBtn = $('#bi-year-btn');
  const biYearCnt = $('#bi-year-cnt');
  const biYearPop = $('#bi-year-pop');
  const biYearList = $('#bi-year-list');
  const biYearAllCb = $('#bi-year-all');
  const biCatBtn = $('#bi-cat-btn');
  const biCatCnt = $('#bi-cat-cnt');
  const biCatPop = $('#bi-cat-pop');
  const biCatList = $('#bi-cat-list');
  const biCatSearch = $('#bi-cat-search');
  const biCatAllCb = $('#bi-cat-all');
  const biSkuBtn = $('#bi-sku-btn');
  const biSkuCnt = $('#bi-sku-cnt');
  const biSkuPop = $('#bi-sku-pop');
  const biSkuList = $('#bi-sku-list');
  const biSkuSearch = $('#bi-sku-search');
  const biSkuAllCb = $('#bi-sku-all');
  const biRevBgBtn = $('#bi-rev-bg');
  const biLabelsBtn = $('#bi-labels-toggle');
  const biQuadSel = $('#bi-quad-filter');
  const biResetBtn = $('#bi-reset');
  const biExportBtn = $('#bi-export-csv');

  let currentYearFilter = 'all'; // 'all' or Set<number>
  let currentCatFilter = 'all'; // 'all' or Set<string>
  let currentSkuFilter = 'all'; // 'all' or Set<string>
  let allAvailableYears = [];
  let allAvailableCats = [];
  let allAvailableSkus = [];
  let currentScaleMode = 'auto';
  let showRevenueBg = true;
  let showChartLabels = true;
  let showTab2Labels = false;
  let currentCh2Metric = 'profit';
  let currentCh2TopN = 2;
  let activeCh2ExplicitCats = new Set();
  let currentQuadFilter = 'all';
  let currentMargScale = 'auto'; // 'auto' | 'lin' | 'log'
  let currentTsAgg = 'cat';
  let currentTsView = 'sales';
  let currentSeasView = 'sales';
  let activeSavedDsName = '';

  function hideBiDatasetReasonTip() {
    if (!biDatasetReasonTip) return;
    try {
      if (biDatasetReasonTip.matches(':popover-open')) biDatasetReasonTip.hidePopover();
    } catch { /* ignore */ }
    biDatasetReasonTip.hidden = true;
  }

  function showBiDatasetReasonTip(anchorEl, reasonText) {
    if (!biDatasetReasonTip || !anchorEl || !reasonText) return;
    biDatasetReasonTip.textContent = reasonText;
    biDatasetReasonTip.hidden = false;
    try {
      if (!biDatasetReasonTip.matches(':popover-open')) biDatasetReasonTip.showPopover();
    } catch { /* ignore */ }
    const r = anchorEl.getBoundingClientRect();
    const tw = biDatasetReasonTip.offsetWidth || 280;
    const th = biDatasetReasonTip.offsetHeight || 72;
    const pad = 10;
    let left = r.right + 8;
    if (left + tw > window.innerWidth - pad) {
      left = Math.max(pad, r.left - tw - 8);
    }
    let top = r.top + (r.height - th) / 2;
    top = Math.max(pad, Math.min(top, window.innerHeight - th - pad));
    biDatasetReasonTip.style.left = `${Math.round(left)}px`;
    biDatasetReasonTip.style.top = `${Math.round(top)}px`;
  }

  function getActiveDatasetDisplayLabel(activeKey) {
    if (activeKey === 'user' && customDatasetCache) return `Файл: ${customDatasetCache.name}`;
    if (String(activeKey).startsWith('saved:')) {
      const id = String(activeKey).slice(6);
      const found = getCachedSavedDatasets().find((d) => d.id === id);
      return found ? found.name : (activeSavedDsName || 'Сохранённый набор');
    }
    const idx = Number(activeKey);
    if (Number.isFinite(idx) && SAMPLES[idx]) return SAMPLES[idx].label;
    return SAMPLES[0].label;
  }

  function renderBiDatasetPopover() {
    if (!biDatasetList) return;
    const frag = document.createDocumentFragment();

    const addGroupLabel = (txt) => {
      const lbl = document.createElement('div');
      lbl.className = 'bi-ds-group-lbl';
      lbl.textContent = txt;
      frag.append(lbl);
    };

    const addItem = ({ key, title, meta = '', active = false, compat = true, reason = '' }) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `bi-ds-item${active ? ' is-active' : ''}${!compat ? ' is-incompat' : ''}`;
      btn.dataset.dsKey = key;
      btn.title = meta ? `${title} (${meta})` : title;
      if (!compat) {
        btn.setAttribute('aria-disabled', 'true');
        btn.dataset.incompatReason = reason;
      }
      const nameSpan = document.createElement('span');
      nameSpan.className = 'bi-ds-name';
      nameSpan.textContent = title;
      nameSpan.title = title;
      btn.append(nameSpan);
      if (meta) {
        const metaSpan = document.createElement('span');
        metaSpan.className = 'bi-ds-meta';
        metaSpan.textContent = meta;
        btn.append(metaSpan);
      }
      frag.append(btn);
    };

    const impLink = document.createElement('a');
    impLink.className = 'bi-ds-item bi-ds-import-link';
    impLink.href = '#analytics';
    const impName = document.createElement('span');
    impName.className = 'bi-ds-name';
    impName.textContent = '↑ Импорт данных';
    const impMeta = document.createElement('span');
    impMeta.className = 'bi-ds-meta';
    impMeta.textContent = 'Аналитика компании →';
    impLink.append(impName, impMeta);
    frag.append(impLink);

    addGroupLabel('Встроенные примеры');
    SAMPLES.forEach((smp, i) => {
      addItem({
        key: String(i),
        title: smp.label,
        meta: 'Демо',
        active: currentDatasetKey === String(i)
      });
    });

    if (customDatasetCache) {
      addGroupLabel('Загруженный файл');
      addItem({
        key: 'user',
        title: customDatasetCache.name,
        meta: 'Excel',
        active: currentDatasetKey === 'user'
      });
    }

    if (Array.isArray(getCachedSavedDatasets()) && getCachedSavedDatasets().length > 0) {
      addGroupLabel('Сохранённые из «Атрибутов»');
      getCachedSavedDatasets().forEach((ds) => {
        const check = validateSavedDatasetForDashboard(ds);
        addItem({
          key: `saved:${ds.id}`,
          title: ds.name,
          meta: check.compatible ? `${ds.rowCount} стр.` : 'Несовместим',
          active: currentDatasetKey === `saved:${ds.id}`,
          compat: check.compatible,
          reason: check.reason
        });
      });
    }

    biDatasetList.replaceChildren(frag);
  }

  function syncDatasetSelectOptions(customName, activeKey) {
    if (biDatasetLabel) {
      biDatasetLabel.textContent = getActiveDatasetDisplayLabel(activeKey ?? currentDatasetKey);
    }
    renderBiDatasetPopover();
  }

  function matchesYearFilter(yr) {
    if (!currentYearFilter || currentYearFilter === 'all') return true;
    if (currentYearFilter instanceof Set) return currentYearFilter.has(Number(yr));
    return Number(yr) === Number(currentYearFilter);
  }

  function matchesCatFilter(cat) {
    if (!currentCatFilter || currentCatFilter === 'all') return true;
    if (currentCatFilter instanceof Set) return currentCatFilter.has(cat);
    return cat === currentCatFilter;
  }

  function matchesSkuFilter(skuKey) {
    if (!currentSkuFilter || currentSkuFilter === 'all') return true;
    if (currentSkuFilter instanceof Set) return currentSkuFilter.has(skuKey);
    return skuKey === currentSkuFilter;
  }

  function getBundleSkus(bundle) {
    const set = new Set();
    (bundle?.marg_map?.items || []).forEach((it) => {
      if (it.category && it.product) set.add(`${it.category}_${it.product}`);
    });
    (bundle?.time_series?.series || []).forEach((s) => {
      if (s.series_name) set.add(s.series_name);
    });
    return [...set].sort((a, b) => a.localeCompare(b, 'ru'));
  }

  function getScopedSkus() {
    if (currentCatFilter === 'all') return allAvailableSkus;
    return allAvailableSkus.filter((s) => {
      const cat = String(s).split('_')[0];
      return matchesCatFilter(cat);
    });
  }

  function hideBiPopover(popEl) {
    if (!popEl) return;
    try {
      if (popEl.matches(':popover-open')) popEl.hidePopover();
    } catch {
      popEl.classList.remove(':popover-open');
    }
  }

  function syncSelectAllCheckbox(allCb, listEl) {
    if (!allCb || !listEl) return;
    const cbs = $$('input[type="checkbox"]', listEl);
    const checkedCnt = cbs.filter((c) => c.checked).length;
    allCb.checked = cbs.length > 0 && checkedCnt === cbs.length;
    allCb.indeterminate = checkedCnt > 0 && checkedCnt < cbs.length;
  }

  let draftYearSet = new Set();
  let draftCatSet = new Set();
  let draftSkuSet = new Set();

  function updateBiFilterBadges() {
    const yearClear = $('#bi-year-clear');
    const catClear = $('#bi-cat-clear');
    const skuClear = $('#bi-sku-clear');
    const quadClear = $('#bi-quad-clear');
    if (biYearCnt && biYearBtn) {
      const isAll = currentYearFilter === 'all';
      const cnt = isAll ? allAvailableYears.length : currentYearFilter.size;
      biYearCnt.textContent = isAll ? `Все (${allAvailableYears.length})` : `${cnt}/${allAvailableYears.length}`;
      biYearBtn.classList.toggle('is-filtered', !isAll);
      biYearBtn.closest('.bi-filter-wrap')?.classList.toggle('is-filtered', !isAll);
      if (yearClear) yearClear.hidden = isAll;
    }
    if (biCatCnt && biCatBtn) {
      const isAll = currentCatFilter === 'all';
      const cnt = isAll ? allAvailableCats.length : currentCatFilter.size;
      biCatCnt.textContent = isAll ? `Все (${allAvailableCats.length})` : `${cnt}/${allAvailableCats.length}`;
      biCatBtn.classList.toggle('is-filtered', !isAll);
      biCatBtn.closest('.bi-filter-wrap')?.classList.toggle('is-filtered', !isAll);
      if (catClear) catClear.hidden = isAll;
    }
    if (biSkuCnt && biSkuBtn) {
      const scopedSkus = getScopedSkus();
      const isAll = currentSkuFilter === 'all';
      const cnt = isAll ? scopedSkus.length : [...currentSkuFilter].filter((s) => scopedSkus.includes(s)).length;
      biSkuCnt.textContent = isAll ? `Все (${scopedSkus.length})` : `${cnt}/${scopedSkus.length}`;
      biSkuBtn.classList.toggle('is-filtered', !isAll);
      biSkuBtn.closest('.bi-filter-wrap')?.classList.toggle('is-filtered', !isAll);
      if (skuClear) skuClear.hidden = isAll;
    }
    if (quadClear) {
      const isQuadFiltered = Boolean(currentQuadFilter && currentQuadFilter !== 'all');
      quadClear.hidden = !isQuadFiltered;
      quadClear.closest('.bi-filter-wrap')?.classList.toggle('is-filtered', isQuadFiltered);
    }
    if (biResetBtn) {
      const hasChartLegendFilter = Boolean(document.querySelector('[data-chart-filtered="1"]'));
      const hasAnyFilter = currentYearFilter !== 'all'
        || currentCatFilter !== 'all'
        || currentSkuFilter !== 'all'
        || Boolean(currentQuadFilter && currentQuadFilter !== 'all')
        || hasChartLegendFilter;
      biResetBtn.classList.toggle('is-active', hasAnyFilter);
    }
  }

  window.addEventListener('sparkle:chart-filter-change', () => updateBiFilterBadges());

  function renderBiYearPopover(useDraft = false) {
    if (!biYearList) return;
    if (!useDraft) {
      draftYearSet = currentYearFilter === 'all' ? new Set(allAvailableYears) : new Set(currentYearFilter);
    }
    setSafeHtml(biYearList, allAvailableYears.map((yr) => {
      const checked = draftYearSet.has(yr) ? 'checked' : '';
      return `<label class="bi-pop-item"><input type="checkbox" value="${yr}" ${checked}><span>${yr} г.</span></label>`;
    }).join(''));
    $$('input[type="checkbox"]', biYearList).forEach((cb) => {
      cb.addEventListener('change', () => {
        const num = Number(cb.value);
        if (cb.checked) draftYearSet.add(num);
        else draftYearSet.delete(num);
        syncSelectAllCheckbox(biYearAllCb, biYearList);
      });
    });
    syncSelectAllCheckbox(biYearAllCb, biYearList);
  }

  function renderBiCatPopover(query = '', useDraft = false) {
    if (!biCatList) return;
    if (!useDraft) {
      draftCatSet = currentCatFilter === 'all' ? new Set(allAvailableCats) : new Set(currentCatFilter);
    }
    const q = String(query || '').trim().toLowerCase();
    const visible = allAvailableCats.filter((c) => !q || c.toLowerCase().includes(q));
    if (!visible.length) {
      setSafeHtml(biCatList, '<div class="bi-pop-empty">Ничего не найдено</div>');
    } else {
      setSafeHtml(biCatList, visible.map((c) => {
        const checked = draftCatSet.has(c);
        return `<label class="bi-pop-item"><input type="checkbox" value="${esc(c)}"${checked ? ' checked' : ''}><span>${esc(c)}</span></label>`;
      }).join(''));
      $$('input[type="checkbox"]', biCatList).forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) draftCatSet.add(cb.value);
          else draftCatSet.delete(cb.value);
          syncSelectAllCheckbox(biCatAllCb, biCatList);
        });
      });
    }
    syncSelectAllCheckbox(biCatAllCb, biCatList);
  }

  function renderBiSkuPopover(query = '', useDraft = false) {
    if (!biSkuList) return;
    const scopedSkus = getScopedSkus();
    if (!useDraft) {
      draftSkuSet = currentSkuFilter === 'all'
        ? new Set(scopedSkus)
        : new Set([...currentSkuFilter].filter((s) => scopedSkus.includes(s)));
    }
    const q = String(query || '').trim().toLowerCase();
    const visible = scopedSkus.filter((s) => {
      if (!q) return true;
      const raw = s.toLowerCase();
      const spaced = raw.replace(/_/g, ' ');
      const dotted = raw.replace(/_/g, ' · ');
      return raw.includes(q) || spaced.includes(q) || dotted.includes(q);
    });
    if (!visible.length) {
      setSafeHtml(biSkuList, '<div class="bi-pop-empty">Ничего не найдено</div>');
    } else {
      setSafeHtml(biSkuList, visible.map((s) => {
        const checked = draftSkuSet.has(s);
        const label = s.replace('_', ' · ');
        return `<label class="bi-pop-item"><input type="checkbox" value="${esc(s)}"${checked ? ' checked' : ''}><span>${esc(label)}</span></label>`;
      }).join(''));
      $$('input[type="checkbox"]', biSkuList).forEach((cb) => {
        cb.addEventListener('change', () => {
          if (cb.checked) draftSkuSet.add(cb.value);
          else draftSkuSet.delete(cb.value);
          syncSelectAllCheckbox(biSkuAllCb, biSkuList);
        });
      });
    }
    syncSelectAllCheckbox(biSkuAllCb, biSkuList);
  }

  function populateCategoryFilter(bundle) {
    currentMargScale = 'auto';
    allAvailableYears = getBundleYears(bundle);
    allAvailableCats = getBundleCategories(bundle);
    allAvailableSkus = getBundleSkus(bundle);
    if (currentYearFilter instanceof Set) {
      const valid = new Set([...currentYearFilter].filter((y) => allAvailableYears.includes(y)));
      currentYearFilter = valid.size === allAvailableYears.length || valid.size === 0 ? 'all' : valid;
    }
    if (currentCatFilter instanceof Set) {
      const valid = new Set([...currentCatFilter].filter((c) => allAvailableCats.includes(c)));
      currentCatFilter = valid.size === allAvailableCats.length || valid.size === 0 ? 'all' : valid;
    }
    if (currentSkuFilter instanceof Set) {
      const scoped = getScopedSkus();
      const valid = new Set([...currentSkuFilter].filter((s) => scoped.includes(s)));
      currentSkuFilter = valid.size === scoped.length || valid.size === 0 ? 'all' : valid;
    }
    renderBiYearPopover(false);
    renderBiCatPopover('', false);
    renderBiSkuPopover('', false);
    updateBiFilterBadges();
  }

  let activeElastHelpTrigger = $('#elast-help-btn');
  document.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[popovertarget="elast-help-pop"]');
    if (btn) activeElastHelpTrigger = btn;
  }, true);

  function bindPopoverPosition(triggerOrGetter, popEl) {
    if (!triggerOrGetter || !popEl) return;
    if (popEl.classList.contains('bi-help-pop')) return;
    popEl.addEventListener('beforetoggle', (e) => {
      if (e.newState !== 'open') return;
      // Use native CSS Anchor Positioning when supported; JS positioning acts only as fallback
      if (CSS.supports('position-area', 'block-end')) return;
      const triggerBtn = typeof triggerOrGetter === 'function' ? triggerOrGetter() : triggerOrGetter;
      if (!triggerBtn) return;
      const r = triggerBtn.getBoundingClientRect();
      const popW = popEl.classList.contains('bi-help-pop-xl')
        ? Math.min(620, window.innerWidth - 16)
        : (popEl.classList.contains('bi-help-pop-wide') ? Math.min(460, window.innerWidth - 16) : 340);
      const left = Math.max(8, Math.min(window.innerWidth - popW - 8, r.left));
      const top = Math.min(window.innerHeight - 280, r.bottom + 6);
      popEl.style.position = 'fixed';
      popEl.style.left = `${left}px`;
      popEl.style.top = `${Math.max(8, top)}px`;
    });
  }

  bindPopoverPosition(biYearBtn, biYearPop);
  bindPopoverPosition(biCatBtn, biCatPop);
  bindPopoverPosition(biSkuBtn, biSkuPop);
  bindPopoverPosition($('#vmpc-help-btn'), $('#vmpc-help-pop'));
  bindPopoverPosition($('#marg-help-btn'), $('#marg-help-pop'));
  bindPopoverPosition($('#seas-help-btn'), $('#seas-help-pop'));
  bindPopoverPosition(() => activeElastHelpTrigger || $('#elast-help-btn'), $('#elast-help-pop'));

  // Sync draft state and clear search on popover open (Excel / RICE parity)
  biYearPop?.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'open') renderBiYearPopover(false);
  });
  biCatPop?.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'open') {
      if (biCatSearch) biCatSearch.value = '';
      renderBiCatPopover('', false);
    }
  });
  biSkuPop?.addEventListener('beforetoggle', (e) => {
    if (e.newState === 'open') {
      if (biSkuSearch) biSkuSearch.value = '';
      renderBiSkuPopover('', false);
    }
  });

  // Select-all checkboxes toggle all currently visible options
  biYearAllCb?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    $$('input[type="checkbox"]', biYearList).forEach((cb) => {
      cb.checked = checked;
      const num = Number(cb.value);
      if (checked) draftYearSet.add(num);
      else draftYearSet.delete(num);
    });
    syncSelectAllCheckbox(biYearAllCb, biYearList);
  });

  biCatAllCb?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    $$('input[type="checkbox"]', biCatList).forEach((cb) => {
      cb.checked = checked;
      if (checked) draftCatSet.add(cb.value);
      else draftCatSet.delete(cb.value);
    });
    syncSelectAllCheckbox(biCatAllCb, biCatList);
  });

  biSkuAllCb?.addEventListener('change', (e) => {
    const checked = e.target.checked;
    $$('input[type="checkbox"]', biSkuList).forEach((cb) => {
      cb.checked = checked;
      if (checked) draftSkuSet.add(cb.value);
      else draftSkuSet.delete(cb.value);
    });
    syncSelectAllCheckbox(biSkuAllCb, biSkuList);
  });

  function applyBiYearFilter() {
    const checked = $$('input[type="checkbox"]:checked', biYearList).map((c) => Number(c.value));
    if (checked.length === 0 || checked.length >= allAvailableYears.length) {
      currentYearFilter = 'all';
    } else {
      currentYearFilter = new Set(checked);
    }
    hideBiPopover(biYearPop);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  }

  function applyBiCatFilter() {
    const searchVal = biCatSearch?.value?.trim() || '';
    const visibleChecked = $$('input[type="checkbox"]:checked', biCatList).map((c) => c.value);
    const chosen = searchVal ? visibleChecked : [...draftCatSet];
    if (chosen.length === 0 || (!searchVal && chosen.length >= allAvailableCats.length)) {
      currentCatFilter = 'all';
    } else {
      currentCatFilter = new Set(chosen);
    }
    // Keep SKU filter consistent with selected categories
    if (currentSkuFilter instanceof Set) {
      const scoped = getScopedSkus();
      const valid = new Set([...currentSkuFilter].filter((s) => scoped.includes(s)));
      currentSkuFilter = valid.size === 0 || valid.size >= scoped.length ? 'all' : valid;
    }
    hideBiPopover(biCatPop);
    renderBiSkuPopover('', false);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  }

  function applyBiSkuFilter() {
    const scopedSkus = getScopedSkus();
    const searchVal = biSkuSearch?.value?.trim() || '';
    const visibleChecked = $$('input[type="checkbox"]:checked', biSkuList).map((c) => c.value);
    const chosen = searchVal ? visibleChecked : [...draftSkuSet];
    if (chosen.length === 0 || (!searchVal && chosen.length >= scopedSkus.length)) {
      currentSkuFilter = 'all';
    } else {
      currentSkuFilter = new Set(chosen);
    }
    hideBiPopover(biSkuPop);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  }

  $('#bi-year-apply')?.addEventListener('click', applyBiYearFilter);
  $('#bi-cat-apply')?.addEventListener('click', applyBiCatFilter);
  $('#bi-sku-apply')?.addEventListener('click', applyBiSkuFilter);

  $('#bi-year-reset')?.addEventListener('click', () => {
    currentYearFilter = 'all';
    hideBiPopover(biYearPop);
    renderBiYearPopover(false);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  });

  $('#bi-cat-reset')?.addEventListener('click', () => {
    currentCatFilter = 'all';
    if (biCatSearch) biCatSearch.value = '';
    hideBiPopover(biCatPop);
    renderBiCatPopover('', false);
    renderBiSkuPopover('', false);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  });

  $('#bi-sku-reset')?.addEventListener('click', () => {
    currentSkuFilter = 'all';
    if (biSkuSearch) biSkuSearch.value = '';
    hideBiPopover(biSkuPop);
    renderBiSkuPopover('', false);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  });

  $('#bi-year-clear')?.addEventListener('click', () => {
    currentYearFilter = 'all';
    renderBiYearPopover(false);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  });

  $('#bi-cat-clear')?.addEventListener('click', () => {
    currentCatFilter = 'all';
    if (biCatSearch) biCatSearch.value = '';
    renderBiCatPopover('', false);
    renderBiSkuPopover('', false);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  });

  $('#bi-sku-clear')?.addEventListener('click', () => {
    currentSkuFilter = 'all';
    if (biSkuSearch) biSkuSearch.value = '';
    renderBiSkuPopover('', false);
    updateBiFilterBadges();
    closeDrillCards();
    renderDashboardAll(true);
  });

  $('#bi-quad-clear')?.addEventListener('click', () => {
    currentQuadFilter = 'all';
    if (biQuadSel) biQuadSel.value = 'all';
    updateBiFilterBadges();
    renderDashboardTab(1);
  });

  biCatSearch?.addEventListener('input', () => renderBiCatPopover(biCatSearch.value, true));
  biCatSearch?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      applyBiCatFilter();
    }
  });

  biSkuSearch?.addEventListener('input', () => renderBiSkuPopover(biSkuSearch.value, true));
  biSkuSearch?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      applyBiSkuFilter();
    }
  });

  async function switchDashboardDataset(key) {
    hideWfTooltip();
    closeDrillCards();

    if (key === 'user' && customDatasetCache) {
      setCurrentDataset(customDatasetCache.bundle, customDatasetCache.name);
      currentAiComment = customDatasetCache.bundle.ai_comment || '';
      currentDatasetKey = 'user';
      lastExcelContext = customDatasetCache.excelContext ? { ...customDatasetCache.excelContext } : null;
      syncDatasetSelectOptions(customDatasetCache.name, currentDatasetKey);
      populateCategoryFilter(customDatasetCache.bundle);
      syncAnalyticsView();
      renderDashboardAll(true);
      toast(`Загружен файл: ${customDatasetCache.name}`);
      return;
    }

    if (String(key).startsWith('saved:')) {
      const dsId = String(key).slice(6);
      const ds = getCachedSavedDatasets().find((d) => d.id === dsId);
      if (!ds) {
        toast('Сохранённый датасет не найден');
        return;
      }
      const check = validateSavedDatasetForDashboard(ds);
      if (!check.compatible) {
        toast(check.reason);
        return;
      }
      if (biDatasetTrigger) biDatasetTrigger.disabled = true;
      try {
        await initWasmEngine();
        const { buildXlsxBytes } = await import('./xlsx_export.js?v=3.58.28');
        const bytes = buildXlsxBytes(ds.matrix, 'Данные');
        const bundle = await processExcelData(bytes, ds.name);
        currentAiComment = buildQuickSummaryFromMarginMap(bundle);
        bundle.ai_comment = currentAiComment;
        setCurrentDataset(bundle, ds.name);
        currentDatasetKey = `saved:${ds.id}`;
        activeSavedDsName = ds.name;
        lastExcelContext = { bytes, name: ds.name, sampleKey: currentDatasetKey, replyUrl: null, colMap: null };
        syncDatasetSelectOptions(ds.name, currentDatasetKey);
        populateCategoryFilter(bundle);
        if (analyticsPersistDisk) {
          await saveAnalyticsToDisk({
            bundle,
            fileName: ds.name,
            datasetKey: currentDatasetKey,
            isCustom: false,
            meta: lastAnalyticsMeta
          });
        }
        const infoEl = $('#loaded-file-info');
        if (infoEl) infoEl.textContent = `${ds.name} · загружено из «Атрибутов»`;
        syncAnalyticsView();
        renderDashboardAll(true);
        toast(`Загружен набор из «Атрибутов»: ${ds.name}`);
      } catch (err) {
        console.warn('[BI] Failed loading saved attribute dataset:', err);
        toast(`Не удалось построить дашборд из набора: ${err.message}`);
      } finally {
        if (biDatasetTrigger) biDatasetTrigger.disabled = false;
      }
      return;
    }

    const idx = Math.max(0, Math.min(SAMPLES.length - 1, Number(key) || 0));
    const smp = SAMPLES[idx];
    if (biDatasetTrigger) biDatasetTrigger.disabled = true;

    try {
      const [, bytes, reply] = await Promise.all([
        ensureWasmLazy(),
        fetchSampleAsUint8Array(smp.url),
        smp.reply ? fetch(smp.reply).then((r) => (r.ok ? r.text() : '')).catch(() => '') : Promise.resolve('')
      ]);
      const bundle = await processExcelData(bytes, smp.name);
      currentAiComment = reply || buildQuickSummaryFromMarginMap(bundle);
      bundle.ai_comment = reply;
      setCurrentDataset(bundle, smp.name);
      currentDatasetKey = String(idx);
      lastExcelContext = { bytes, name: smp.name, sampleKey: currentDatasetKey, replyUrl: smp.reply || null, colMap: null };
      syncDatasetSelectOptions(smp.name, currentDatasetKey);
      populateCategoryFilter(bundle);
      if (analyticsPersistDisk) {
        await saveAnalyticsToDisk({
          bundle,
          fileName: smp.name,
          datasetKey: currentDatasetKey,
          isCustom: false,
          meta: { bytes: bytes?.byteLength || 0, elapsedMs: 0 }
        });
      }
      const infoEl = $('#loaded-file-info');
      if (infoEl) infoEl.textContent = `${smp.name} · выбрано на дашборде`;
      syncAnalyticsView();
      renderDashboardAll(true);
      toast(`Набор переключён: ${smp.name}`);
    } catch (err) {
      console.warn('[BI] Failed switching dataset:', err);
      toast(`Ошибка переключения: ${err.message}`);
    } finally {
      if (biDatasetTrigger) biDatasetTrigger.disabled = false;
    }
  }

  if (biDatasetPop && biDatasetList) {
    biDatasetPop.addEventListener('toggle', (e) => {
      if (e.newState === 'open') {
        renderBiDatasetPopover();
      } else {
        hideBiDatasetReasonTip();
      }
    });
    biDatasetList.addEventListener('click', (e) => {
      const item = e.target.closest('.bi-ds-item');
      if (!item) return;
      if (item.getAttribute('aria-disabled') === 'true' || item.classList.contains('is-incompat')) {
        showBiDatasetReasonTip(item, item.dataset.incompatReason || '');
        return;
      }
      const key = item.dataset.dsKey;
      hideBiDatasetReasonTip();
      try {
        if (biDatasetPop.matches(':popover-open')) biDatasetPop.hidePopover();
      } catch {
        biDatasetPop.classList.remove(':popover-open');
      }
      if (item.tagName === 'A') return;
      if (key != null) {
        analyticsExplicitlyCleared = false;
        switchDashboardDataset(key);
      }
    });
    biDatasetList.addEventListener('pointerover', (e) => {
      const item = e.target.closest('.bi-ds-item.is-incompat');
      if (item && item.dataset.incompatReason) {
        showBiDatasetReasonTip(item, item.dataset.incompatReason);
      } else {
        hideBiDatasetReasonTip();
      }
    });
    biDatasetList.addEventListener('pointerleave', hideBiDatasetReasonTip);
    biDatasetList.addEventListener('focusin', (e) => {
      const item = e.target.closest('.bi-ds-item.is-incompat');
      if (item && item.dataset.incompatReason) {
        showBiDatasetReasonTip(item, item.dataset.incompatReason);
      } else {
        hideBiDatasetReasonTip();
      }
    });
    biDatasetList.addEventListener('focusout', hideBiDatasetReasonTip);
  }

  const biScaleSeg = $('[data-bi-scale]')?.closest('.seg, [role="group"]');
  if (biScaleSeg) {
    biScaleSeg.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-bi-scale]');
      if (!btn) return;
      const nextMode = btn.dataset.biScale;
      if (!nextMode || nextMode === currentScaleMode) return;
      currentScaleMode = nextMode;
      $$('[data-bi-scale]', biScaleSeg).forEach((b) => {
        b.setAttribute('aria-pressed', String(b.dataset.biScale === currentScaleMode));
      });
      renderDashboardAll(false);
    });
  }

  if (biRevBgBtn) {
    biRevBgBtn.addEventListener('click', () => {
      showRevenueBg = !showRevenueBg;
      biRevBgBtn.setAttribute('aria-pressed', String(showRevenueBg));
      renderDashboardAll(false);
    });
  }

  if (biLabelsBtn) {
    biLabelsBtn.addEventListener('click', () => {
      const activeTabBtn = $('#tabs [aria-selected="true"]');
      const activeIdx = activeTabBtn ? Number(activeTabBtn.dataset.t) : 0;
      if (activeIdx === 1) {
        showTab2Labels = !showTab2Labels;
        biLabelsBtn.setAttribute('aria-pressed', String(showTab2Labels));
        renderDashboardTab(1);
      } else {
        showChartLabels = !showChartLabels;
        biLabelsBtn.setAttribute('aria-pressed', String(showChartLabels));
        renderDashboardAll(false);
      }
    });
  }

  function syncCh2TopStepperUi() {
    const inp = $('#ch2-top-input');
    const dec = $('#ch2-top-dec');
    const inc = $('#ch2-top-inc');
    const maxCats = Math.max(1, Math.min(15, allAvailableCats.length || 15));
    if (currentCh2TopN > maxCats) currentCh2TopN = maxCats;
    if (currentCh2TopN < 1) currentCh2TopN = 1;
    if (inp) {
      inp.max = String(maxCats);
      inp.value = String(currentCh2TopN);
    }
    if (dec) dec.disabled = currentCh2TopN <= 1;
    if (inc) inc.disabled = currentCh2TopN >= maxCats;
  }

  function setCh2TopN(nextVal) {
    const maxCats = Math.max(1, Math.min(15, allAvailableCats.length || 15));
    const parsed = Math.max(1, Math.min(maxCats, Math.round(Number(nextVal) || 2)));
    currentCh2TopN = parsed;
    syncCh2TopStepperUi();
    renderDashboardTab(0);
  }

  $('#ch2-top-dec')?.addEventListener('click', () => setCh2TopN(currentCh2TopN - 1));
  $('#ch2-top-inc')?.addEventListener('click', () => setCh2TopN(currentCh2TopN + 1));
  $('#ch2-top-input')?.addEventListener('change', (e) => setCh2TopN(e.target.value));
  $('#ch2-top-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      setCh2TopN(e.target.value);
    }
  });

  $$('[data-ch2-metric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.ch2Metric;
      const next = raw === 'revenue' ? 'revenue' : (raw === 'units' ? 'units' : 'profit');
      if (next === currentCh2Metric) return;
      currentCh2Metric = next;
      $$('[data-ch2-metric]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ch2Metric === next)));
      renderDashboardTab(0);
    });
  });

  if (biQuadSel) {
    biQuadSel.addEventListener('change', (e) => {
      currentQuadFilter = e.target.value || 'all';
      updateBiFilterBadges();
      renderDashboardTab(1);
    });
  }

  $$('[data-marg-scale]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.margScale === 'log' ? 'log' : 'lin';
      if (next === currentMargScale) return;
      currentMargScale = next;
      $$('[data-marg-scale]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.margScale === next)));
      renderDashboardTab(1);
    });
  });

  $$('[data-ts-agg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.tsAgg === 'cat' ? 'cat' : 'sku';
      if (next === currentTsAgg) return;
      currentTsAgg = next;
      $$('[data-ts-agg]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tsAgg === next)));
      renderDashboardTab(1);
    });
  });

  $$('[data-ts-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.tsView;
      const next = raw === 'margin' ? 'margin' : (raw === 'units' ? 'units' : 'sales');
      if (next === currentTsView) return;
      currentTsView = next;
      $$('[data-ts-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tsView === next)));
      renderDashboardTab(1);
    });
  });

  $$('[data-seas-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.seasView === 'prices' ? 'prices' : 'sales';
      if (next === currentSeasView) return;
      currentSeasView = next;
      $$('[data-seas-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.seasView === next)));
      renderDashboardTab(2);
    });
  });

  if (biResetBtn) {
    biResetBtn.addEventListener('click', () => {
      currentYearFilter = 'all';
      currentCatFilter = 'all';
      currentSkuFilter = 'all';
      currentScaleMode = 'auto';
      showRevenueBg = true;
      showChartLabels = true;
      showTab2Labels = false;
      currentCh2Metric = 'profit';
      currentCh2TopN = 2;
      syncCh2TopStepperUi();
      currentQuadFilter = 'all';
      currentMargScale = 'auto';
      currentTsAgg = 'cat';
      currentTsView = 'sales';
      currentSeasView = 'sales';
      if (biCatSearch) biCatSearch.value = '';
      if (biSkuSearch) biSkuSearch.value = '';
      if (biRevBgBtn) biRevBgBtn.setAttribute('aria-pressed', 'true');
      if (biLabelsBtn) biLabelsBtn.setAttribute('aria-pressed', 'true');
      if (biQuadSel) biQuadSel.value = 'all';
      $$('[data-bi-scale]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.biScale === 'auto')));
      $$('[data-ch2-metric]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ch2Metric === 'profit')));
      $$('[data-ts-agg]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tsAgg === 'cat')));
      $$('[data-ts-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tsView === 'sales')));
      $$('[data-seas-view]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.seasView === 'sales')));
      $$('[data-chart-filtered="1"]').forEach((host) => { host.dataset.chartFiltered = ''; });
      renderBiYearPopover(false);
      renderBiCatPopover('', false);
      renderBiSkuPopover('', false);
      updateBiFilterBadges();
      closeDrillCards();
      hideWfTooltip();
      renderDashboardAll(true);
      toast('Фильтры BI сброшены');
    });
  }

  const csvCell = csvEscape;

  if (biExportBtn) {
    biExportBtn.addEventListener('click', () => {
      const bundle = getCurrentDataset();
      if (!bundle) {
        toast('Нет данных для экспорта');
        return;
      }
      // Optional quadrant filter match set (from marg_map)
      const quadAliases = {
        'Топ товары': new Set(['Топ товары', 'top_right']),
        'Рассмотреть пути повышения маржинальности': new Set(['Рассмотреть пути повышения маржинальности', 'top_left']),
        'Рассмотреть пути повышения продаж': new Set(['Рассмотреть пути повышения продаж', 'bottom_right']),
        'Отстающие товары': new Set(['Отстающие товары', 'bottom_left'])
      };
      const allowedByQuad = (currentQuadFilter && currentQuadFilter !== 'all')
        ? new Set(
            (bundle.marg_map?.items || [])
              .filter((it) => it.quadrant === currentQuadFilter || quadAliases[currentQuadFilter]?.has(it.quadrant))
              .map((it) => `${it.category}_${it.product}`)
          )
        : null;

      const tsSeries = bundle.time_series?.series || [];
      const rows = [];
      for (const s of tsSeries) {
        const cat = s.category || String(s.series_name || '').split('_')[0] || '';
        const prod = s.product || String(s.series_name || '').split('_').slice(1).join('_') || '';
        const skuKey = s.series_name || `${cat}_${prod}`;
        if (!matchesCatFilter(cat) || !matchesSkuFilter(skuKey)) continue;
        if (allowedByQuad && !allowedByQuad.has(`${cat}_${prod}`) && !allowedByQuad.has(skuKey)) continue;
        for (const pt of (s.points || [])) {
          if (!Number.isFinite(pt.sales_rub) || !matchesYearFilter(pt.year)) continue;
          const sales = Math.round(pt.sales_rub);
          const hasMarg = Number.isFinite(pt.margin_pct);
          const profit = hasMarg ? Math.round(pt.sales_rub * (pt.margin_pct / 100)) : '';
          const costs = hasMarg ? (sales - profit) : '';
          const margRu = hasMarg ? pt.margin_pct.toFixed(1).replace('.', ',') : '';
          rows.push({
            year: pt.year || 0,
            month: pt.month || 0,
            cells: [pt.year || '', pt.month || '', pt.date_text || '', cat, prod, sales, costs, profit, margRu]
          });
        }
      }

      rows.sort((a, b) => a.year - b.year || a.month - b.month || String(a.cells[3]).localeCompare(String(b.cells[3]), 'ru') || String(a.cells[4]).localeCompare(String(b.cells[4]), 'ru'));

      if (!rows.length) {
        toast('По выбранным фильтрам нет строк для выгрузки');
        return;
      }

      const header = ['Год', 'Месяц', 'Период', 'Категория', 'Товар (SKU)', 'Выручка (₽)', 'Затраты (₽)', 'Прибыль (₽)', 'Маржа (%)'].map(csvCell).join(';');
      const lines = [header, ...rows.map((r) => r.cells.map(csvCell).join(';'))];
      const baseName = String(getCurrentFileName() || 'sparkle_dataset').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9а-яА-ЯёЁ_-]+/g, '_');
      const outName = `${baseName}_filtered.csv`;
      downloadBlob('\uFEFF' + lines.join('\r\n'), outName, 'text/csv;charset=utf-8');
      toast(`Скачан датасет (${rows.length} строк): ${outName}`);
    });
  }


  const wfDrill = $('#wf-drill');
  const skuDrill = $('#sku-drill');
  let activeWfSelection = null;

  function formatKpiUnits(v) {
    if (!Number.isFinite(v)) return '—';
    if (currentScaleMode === 'rub') return `${fmtN(v)} шт`;
    return `${fmtCompactUnits(v)} шт`;
  }

  function showWfTooltip(step, baseProfit, eventOrEl) {
    if (!wfTip) return;
    const isUnits = Boolean(step.isUnits);
    const fmtVal = (v) => (isUnits ? formatKpiUnits(v) : formatKpiRub(v));
    const pct = baseProfit ? ((step.v / Math.abs(baseProfit)) * 100) : 0;
    const sign = step.t !== 'total' && step.v > 0 ? '+' : '';
    const typeLabel = step.t === 'total' ? (step.metricLabel || 'Итоговое значение') : 'Изменение';
    let extra = '';
    if (!isUnits && step.t === 'total' && Number.isFinite(step.revBg) && step.revBg > 0) {
      const marginPct = (step.v / step.revBg) * 100;
      const costsVal = step.revBg - step.v;
      extra += `<div class="wf-tip-row">Выручка: ${formatKpiRub(step.revBg)}</div>`;
      extra += `<div class="wf-tip-row">Затраты: ${formatKpiRub(costsVal)} · Маржа: ${marginPct.toFixed(1)}%</div>`;
    } else if (step.t !== 'total') {
      extra += `<div class="wf-tip-row">Вклад к прошлому году: ${sign}${pct.toFixed(1)}%</div>`;
    }
    if (Array.isArray(step.segments) && step.segments.length) {
      extra += step.segments.slice(0, 4).map((seg) =>
        `<div class="wf-tip-row">• ${esc(seg.category)}: ${fmtVal(seg.value)}</div>`
      ).join('');
    }
    setSafeHtml(wfTip, `<div class="wf-tip-title">${esc(step.label)}</div>` +
      `<div class="wf-tip-val">${esc(typeLabel)}: ${sign}${fmtVal(step.v)}</div>` +
      extra +
      `<div class="wf-tip-hint">Клик для детализации</div>`);
    wfTip.hidden = false;

    if (eventOrEl && 'clientX' in eventOrEl && eventOrEl.clientX > 0) {
      positionTooltip(eventOrEl.clientX, eventOrEl.clientY);
    } else if (eventOrEl && typeof eventOrEl.getBoundingClientRect === 'function') {
      const r = eventOrEl.getBoundingClientRect();
      positionTooltip(r.left + r.width / 2, r.top);
    }
  }

  function syncDrillOverlayLeft() {
    const sb = $('.sb');
    const rect = sb ? sb.getBoundingClientRect() : null;
    const leftPx = (rect && rect.width > 0 && rect.left >= -2 && window.innerWidth > 860)
      ? Math.max(0, Math.round(rect.right))
      : 0;
    [wfDrill, skuDrill].forEach((el) => {
      if (el) el.style.setProperty('--drill-left', `${leftPx}px`);
    });
  }

  function closeDrillCards() {
    if (wfDrill) wfDrill.hidden = true;
    if (skuDrill) skuDrill.hidden = true;
    $$('.wf-bar[aria-pressed="true"]').forEach((el) => el.setAttribute('aria-pressed', 'false'));
    activeWfSelection = null;
  }

  let suppressClickAfterHelpDismiss = false;

  document.addEventListener('pointerdown', (e) => {
    const openHelp = document.querySelector('.bi-help-pop:popover-open');
    if (!openHelp) return;
    // Click anywhere (inside or outside help popover) dismisses it and blocks click-through to charts/buttons
    e.preventDefault();
    e.stopPropagation();
    suppressClickAfterHelpDismiss = true;
    try { openHelp.hidePopover(); } catch { /* ignore */ }
    setTimeout(() => { suppressClickAfterHelpDismiss = false; }, 350);
  }, true);

  document.addEventListener('click', (e) => {
    if (!suppressClickAfterHelpDismiss) return;
    suppressClickAfterHelpDismiss = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  [wfDrill, skuDrill].forEach((overlay) => {
    overlay?.addEventListener('click', (e) => {
      // Allow opening nested help popovers (e.g. `?` for elasticity) or interacting with scrollbar without closing
      if (e.target?.closest?.('button[popovertarget], a[href]')) return;
      if (e.target?.classList?.contains?.('drill-tbl-scroll')) return;
      const sel = window.getSelection?.()?.toString?.();
      if (sel && sel.trim().length > 0) return;
      e.preventDefault();
      e.stopPropagation();
      closeDrillCards();
    });
  });

  window.addEventListener('resize', syncDrillOverlayLeft);
  window.addEventListener('hashchange', closeDrillCards);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && ((wfDrill && !wfDrill.hidden) || (skuDrill && !skuDrill.hidden))) {
      closeDrillCards();
    }
  });

  $('#wf-drill-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeDrillCards();
  });

  $('#sku-drill-close')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeDrillCards();
  });

  const RU_MONTH_SHORT = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
  const RU_MONTH_IN = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];
  const RU_MONTH_TO = ['январю', 'февралю', 'марту', 'апрелю', 'маю', 'июню', 'июлю', 'августу', 'сентябрю', 'октябрю', 'ноябрю', 'декабрю'];
  let activeVmpcSnapshot = null;

  function fmtRuMonth(m) {
    const n = Number(m);
    return Number.isInteger(n) && n >= 1 && n <= 12 ? RU_MONTH_SHORT[n - 1] : `Мес. ${m}`;
  }

  function fmtRuMonthIn(m) {
    const n = Number(m);
    return Number.isInteger(n) && n >= 1 && n <= 12 ? RU_MONTH_IN[n - 1] : `${m}-м месяце`;
  }

  function fmtRuMonthTo(m) {
    const n = Number(m);
    return Number.isInteger(n) && n >= 1 && n <= 12 ? RU_MONTH_TO[n - 1] : `${m}-му месяцу`;
  }

  function pickTableRubScale(values, isUnits = false) {
    const uBase = isUnits ? 'шт' : '₽';
    if (currentScaleMode === 'rub') return { div: 1, unit: uBase, decimals: 0 };
    const maxAbs = values.reduce((m, v) => (Number.isFinite(v) ? Math.max(m, Math.abs(v)) : m), 0);
    if (maxAbs >= 1e9) return { div: 1e9, unit: `млрд ${uBase}`, decimals: 2 };
    if (maxAbs >= 1e6) return { div: 1e6, unit: `млн ${uBase}`, decimals: 1 };
    if (maxAbs >= 1e3) return { div: 1e3, unit: `тыс. ${uBase}`, decimals: 0 };
    return { div: 1, unit: uBase, decimals: 0 };
  }

  function fmtTblRub(v, scale, signed = false) {
    if (!Number.isFinite(v)) return '—';
    const scaled = v / scale.div;
    const zeroThresh = scale.decimals === 0 ? 0.5 : (scale.decimals === 1 ? 0.05 : 0.005);
    if (Math.abs(scaled) < zeroThresh) return scale.decimals === 0 ? '0' : (0).toFixed(scale.decimals);
    const sign = signed ? (scaled > 0 ? '+' : '−') : (scaled < 0 ? '−' : '');
    const absVal = Math.abs(scaled);
    const numStr = scale.decimals === 0
      ? Math.round(absVal).toLocaleString('ru-RU')
      : absVal.toFixed(scale.decimals);
    return `${sign}${numStr}`;
  }

  function fmtSignedRub(v) {
    if (!Number.isFinite(v)) return '—';
    if (Math.abs(v) < 0.5) return '0 ₽';
    const sign = v > 0 ? '+' : '−';
    return `${sign}${formatKpiRub(Math.abs(v))}`;
  }

  function fmtSignedPp(v, withUnit = true) {
    if (!Number.isFinite(v)) return '—';
    if (Math.abs(v) < 0.05) return withUnit ? '0.0 п.п.' : '0.0';
    const sign = v > 0 ? '+' : '−';
    return `${sign}${Math.abs(v).toFixed(1)}${withUnit ? ' п.п.' : ''}`;
  }

  function deltaCls(v, invert = false, zeroThresh = 0.05) {
    if (!Number.isFinite(v) || Math.abs(v) < zeroThresh) return '';
    const good = invert ? v < 0 : v > 0;
    return good ? 'drill-pos' : 'drill-neg';
  }

  function fmtValWithSupDelta(valText, deltaVal, deltaText, invert = false, zeroThresh = 0.5) {
    const cleanDelta = String(deltaText || '').trim();
    if (!Number.isFinite(deltaVal)) {
      return `<span class="drill-val-num">${valText}</span><sup class="drill-sup drill-sup-empty" aria-hidden="true"></sup>`;
    }
    if (Math.abs(deltaVal) < zeroThresh || /^[+−-]?0(?:[.,]0+)?$/.test(cleanDelta)) {
      const zeroLbl = cleanDelta.replace(/^[+−-]/, '') || '0';
      return `<span class="drill-val-num">${valText}</span><sup class="drill-sup drill-sup-zero">${zeroLbl}</sup>`;
    }
    const cls = deltaCls(deltaVal, invert, zeroThresh);
    return `<span class="drill-val-num">${valText}</span><sup class="drill-sup ${cls}">${cleanDelta}</sup>`;
  }

  function renderDrillSection(title, meta, tableHtml, scrollable = false) {
    const inner = scrollable
      ? `<div class="drill-tbl-scroll" tabindex="0">${tableHtml}</div>`
      : `<div class="drill-tbl-flat">${tableHtml}</div>`;
    return `
      <section class="drill-section">
        <div class="drill-section-hd">
          <span class="drill-section-title">${esc(title)}</span>
          ${meta ? `<span class="drill-section-meta">${esc(meta)}</span>` : ''}
        </div>
        ${inner}
      </section>`;
  }

  function fmtCompactUnits(v, signed = false) {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    if (a < 0.5) return '0';
    const sign = signed ? (v > 0 ? '+' : '−') : (v < 0 ? '−' : '');
    if (a >= 1e6) return `${sign}${(a / 1e6).toFixed(1)} млн`;
    if (a >= 1e4) return `${sign}${Math.round(a / 1e3).toLocaleString('ru-RU')} тыс.`;
    return `${sign}${Math.round(a).toLocaleString('ru-RU')}`;
  }

  function fmtUnitRub(v, signed = false) {
    if (!Number.isFinite(v)) return '—';
    if (Math.abs(v) < 0.005) return '0';
    const sign = signed ? (v > 0 ? '+' : '−') : (v < 0 ? '−' : '');
    const a = Math.abs(v);
    if (a < 20) return `${sign}${a.toFixed(2)}`;
    if (a < 200) return `${sign}${a.toFixed(1)}`;
    return `${sign}${Math.round(a).toLocaleString('ru-RU')}`;
  }

  function aggregateSkuTimeSeries(bundle) {
    const skuMap = new Map();
    for (const s of (bundle?.time_series?.series || [])) {
      const cat = s.category || String(s.series_name || '').split('_')[0] || 'Другие';
      const prod = s.product || String(s.series_name || '').split('_').slice(1).join('_') || s.series_name || '';
      const key = s.series_name || `${cat}_${prod}`;
      if (!matchesCatFilter(cat) || !matchesSkuFilter(key)) continue;
      let rec = skuMap.get(key);
      if (!rec) {
        rec = { key, category: cat, product: prod, byYear: new Map(), points: [] };
        skuMap.set(key, rec);
      }
      for (const pt of (s.points || [])) {
        const hasSales = Number.isFinite(pt.sales_rub);
        const hasUnitsPt = Number.isFinite(pt.sales_units);
        if (!hasSales && !hasUnitsPt) continue;
        const yr = Number(pt.year);
        if (!Number.isFinite(yr)) continue;
        const rev = hasSales ? pt.sales_rub : 0;
        const prof = hasSales && Number.isFinite(pt.margin_pct) ? rev * (pt.margin_pct / 100) : 0;
        const cost = rev - prof;
        const units = hasUnitsPt ? pt.sales_units : 0;
        rec.points.push({ year: yr, month: Number(pt.month) || null, date_text: pt.date_text, rev, prof, cost, units, hasUnits: hasUnitsPt, margin_pct: pt.margin_pct });
        let yAgg = rec.byYear.get(yr);
        if (!yAgg) {
          yAgg = { rev: 0, prof: 0, cost: 0, units: 0, hasUnits: false, months: 0 };
          rec.byYear.set(yr, yAgg);
        }
        yAgg.rev += rev;
        yAgg.prof += prof;
        yAgg.cost += cost;
        if (hasUnitsPt) {
          yAgg.units += units;
          yAgg.hasUnits = true;
        }
        yAgg.months += 1;
      }
    }
    for (const rec of skuMap.values()) {
      for (const yAgg of rec.byYear.values()) {
        yAgg.margPct = yAgg.rev > 0 ? (yAgg.prof / yAgg.rev) * 100 : 0;
        yAgg.avgPrice = yAgg.hasUnits && yAgg.units > 0 ? yAgg.rev / yAgg.units : NaN;
        yAgg.unitCost = yAgg.hasUnits && yAgg.units > 0 ? yAgg.cost / yAgg.units : NaN;
      }
    }
    return [...skuMap.values()];
  }

  function getVmpcFactorHint(label, val) {
    const pos = val >= 0;
    if (/Объ[её]м/i.test(label)) return pos ? 'Рост числа проданных штук добавил прибыль.' : 'Сокращение продаж в штуках уменьшило прибыль.';
    if (/Микс/i.test(label)) return pos ? 'Сдвиг структуры продаж в сторону более дорогих SKU.' : 'Сдвиг структуры продаж в сторону более дешёвых SKU.';
    if (/Инфляц/i.test(label)) return pos ? 'Общий рост рыночных цен увеличил номинальную прибыль.' : 'Снижение рыночного уровня цен давило на прибыль.';
    if (/Цена/i.test(label)) return pos ? 'Собственное повышение цен опередило рыночную инфляцию.' : 'Скидки и промо либо рост цен медленнее инфляции снизили прибыль.';
    if (/Затрат/i.test(label)) return pos ? 'Снижение себестоимости на штуку дало дополнительную прибыль.' : 'Рост себестоимости на штуку съел часть прибыли.';
    if (/Новинк/i.test(label)) return pos ? 'Дополнительная прибыль от новых SKU, появившихся в этом году.' : 'Убыток по новым SKU, запущенным в этом году.';
    if (/Вывод/i.test(label)) return pos ? 'Вывод убыточных SKU улучшил итоговую прибыль.' : 'Упущенная прибыль от SKU, которые перестали продаваться.';
    return '';
  }

  function openWfDrillDown(chartId, stepIdx, step, baseProfit) {
    const bundle = getCurrentDataset();
    if (!bundle || !wfDrill) return;

    $$('.wf-bar[aria-pressed="true"]').forEach((el) => el.setAttribute('aria-pressed', 'false'));
    const clickedBar = $(`#${chartId} .wf-bar[data-idx="${stepIdx}"]`);
    if (clickedBar) clickedBar.setAttribute('aria-pressed', 'true');
    activeWfSelection = `${chartId}:${stepIdx}`;

    const titleEl = $('#wf-drill-title');
    const bodyEl = $('#wf-drill-body');
    const skusTs = aggregateSkuTimeSeries(bundle);

    if (chartId === 'ch1') {
      const vmpc = activeVmpcSnapshot || bundle.vmpc || {};
      const prevYr = vmpc.prev_year;
      const currYr = vmpc.curr_year;
      const currProfit = Number.isFinite(vmpc.curr_profit) ? vmpc.curr_profit : step.e;

      if (step.t === 'total') {
        const yrMatch = String(step.label).match(/((?:19|20)\d{2})/);
        const targetYr = yrMatch ? Number(yrMatch[1]) : (stepIdx === 0 ? prevYr : currYr);
        if (titleEl) titleEl.textContent = `Структура прибыли · ${targetYr || step.label} г.`;

        let yrRev = 0, yrProf = 0;
        const catTotals = new Map();
        for (const s of skusTs) {
          const yAgg = s.byYear.get(targetYr);
          if (!yAgg) continue;
          yrRev += yAgg.rev;
          yrProf += yAgg.prof;
          const c = catTotals.get(s.category) || { rev: 0, prof: 0, skus: 0 };
          c.rev += yAgg.rev;
          c.prof += yAgg.prof;
          c.skus += 1;
          catTotals.set(s.category, c);
        }
        const totalProfShow = Number.isFinite(step.v) ? step.v : yrProf;
        const yrCost = yrRev > 0 ? Math.max(0, yrRev - totalProfShow) : NaN;
        const yrMarg = yrRev > 0 ? (totalProfShow / yrRev) * 100 : NaN;
        const diffVsPrev = stepIdx > 0 && Number.isFinite(baseProfit) ? totalProfShow - baseProfit : NaN;
        const diffPct = Number.isFinite(diffVsPrev) && baseProfit ? (diffVsPrev / Math.abs(baseProfit)) * 100 : NaN;

        const catRows = [...catTotals.entries()]
          .map(([cat, c]) => ({
            cat,
            prof: c.prof,
            rev: c.rev,
            share: yrProf > 0 ? (c.prof / yrProf) * 100 : 0,
            marg: c.rev > 0 ? (c.prof / c.rev) * 100 : 0,
          }))
          .sort((a, b) => b.prof - a.prof);
        const tScale = pickTableRubScale(catRows.flatMap((r) => [r.prof, r.rev]));

        setSafeHtml(bodyEl, `
          <div class="drill-kpi-row">
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Прибыль</span>
              <div class="drill-kpi-val">${formatKpiRub(totalProfShow)}</div>
              ${Number.isFinite(diffVsPrev) ? `<span class="drill-kpi-sub ${deltaCls(diffVsPrev, false, 0.5)}">${fmtSignedRub(diffVsPrev)} (${diffPct > 0 ? '+' : ''}${diffPct.toFixed(1)}% к ${prevYr} г.)</span>` : ''}
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Выручка</span>
              <div class="drill-kpi-val">${yrRev > 0 ? formatKpiRub(yrRev) : '—'}</div>
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Затраты</span>
              <div class="drill-kpi-val">${Number.isFinite(yrCost) ? formatKpiRub(yrCost) : '—'}</div>
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Маржинальность</span>
              <div class="drill-kpi-val">${Number.isFinite(yrMarg) ? `${yrMarg.toFixed(1)}%` : '—'}</div>
            </div>
          </div>
          ${catRows.length ? renderDrillSection(
            `Вклад категорий в прибыль (${targetYr || ''} г.)`,
            `${catRows.length} кат. · ${tScale.unit}`,
            `<table class="tbl drill-tbl">
              <thead>
                <tr>
                  <th scope="col">Категория</th>
                  <th scope="col" class="num">Прибыль ${targetYr || ''}, ${tScale.unit}</th>
                  <th scope="col" class="num">Доля, %</th>
                  <th scope="col" class="num">Выручка ${targetYr || ''}, ${tScale.unit}</th>
                  <th scope="col" class="num">Маржа, %</th>
                </tr>
              </thead>
              <tbody>
                ${catRows.map((r) => `
                  <tr>
                    <td><b>${esc(r.cat)}</b></td>
                    <td class="num">${fmtTblRub(r.prof, tScale)}</td>
                    <td class="num">${r.share.toFixed(1)}</td>
                    <td class="num">${fmtTblRub(r.rev, tScale)}</td>
                    <td class="num">${r.marg.toFixed(1)}</td>
                  </tr>`).join('')}
              </tbody>
            </table>`,
            catRows.length > 7
          ) : '<p class="hint" style="margin:0">Нет данных по категориям для выбранного фильтра.</p>'}`);
      } else {
        // Factor drill-down: explain WHY this factor has its value via SKU-level YoY drivers matched to the factor metric
        const pctBase = baseProfit ? (step.v / Math.abs(baseProfit)) * 100 : 0;
        const totalDelta = currProfit - baseProfit;
        const factorHint = getVmpcFactorHint(step.label, step.v);
        const isNew = /Новинк/i.test(step.label);
        const isDisc = /Вывод/i.test(step.label);
        const isCost = /Затрат/i.test(step.label);
        const isVolume = /Объ[её]м/i.test(step.label);
        const isPrice = /Цена|Инфляц/i.test(step.label);
        const isMix = /Микс/i.test(step.label);
        const cleanStepLabel = String(step.label || '').replace(/Объем/g, 'Объём');
        if (titleEl) titleEl.textContent = `Фактор «${cleanStepLabel}» · ${prevYr || ''} → ${currYr || ''} г.`;

        let tableHtml = '';
        let factorKpiCard = '';
        if (isNew) {
          const newSkus = skusTs
            .filter((s) => !s.byYear.has(prevYr) && s.byYear.has(currYr))
            .map((s) => ({ ...s, cur: s.byYear.get(currYr) }))
            .sort((a, b) => Math.abs(b.cur.prof) - Math.abs(a.cur.prof));
          const hasU = newSkus.some((s) => s.cur.hasUnits && s.cur.units > 0);
          const sumNewUnits = newSkus.reduce((acc, s) => acc + (s.cur.hasUnits ? s.cur.units : 0), 0);
          factorKpiCard = `
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Новых позиций (${currYr})</span>
              <div class="drill-kpi-val">${newSkus.length} SKU</div>
              ${hasU ? `<span class="drill-kpi-sub">${fmtCompactUnits(sumNewUnits)} шт продано</span>` : ''}
            </div>`;
          const tScale = pickTableRubScale(newSkus.flatMap((s) => [s.cur.prof, s.cur.rev]));
          tableHtml = newSkus.length
            ? renderDrillSection(
                `Новые товары ${currYr} г.`,
                `${newSkus.length} SKU · ${tScale.unit}`,
                `<table class="tbl drill-tbl">
                  <thead><tr><th scope="col">Товар (SKU)</th><th scope="col">Категория</th>${hasU ? `<th scope="col" class="num">Продажи ${currYr}, шт</th>` : ''}<th scope="col" class="num">Прибыль ${currYr}, ${tScale.unit}</th><th scope="col" class="num">Выручка ${currYr}, ${tScale.unit}</th><th scope="col" class="num">Маржа, %</th></tr></thead>
                  <tbody>${newSkus.map((s) => `<tr><td><b>${esc(s.product)}</b></td><td class="drill-cat-cell">${esc(s.category)}</td>${hasU ? `<td class="num">${s.cur.hasUnits ? fmtCompactUnits(s.cur.units) : '—'}</td>` : ''}<td class="num ${deltaCls(s.cur.prof, false, 0.5)}">${fmtTblRub(s.cur.prof, tScale, true)}</td><td class="num">${fmtTblRub(s.cur.rev, tScale)}</td><td class="num">${s.cur.margPct.toFixed(1)}</td></tr>`).join('')}</tbody>
                </table>`,
                true
              )
            : '<p class="hint" style="margin:0">В выбранном срезе новых товаров в этом году нет.</p>';
        } else if (isDisc) {
          const discSkus = skusTs
            .filter((s) => s.byYear.has(prevYr) && !s.byYear.has(currYr))
            .map((s) => ({ ...s, prev: s.byYear.get(prevYr) }))
            .sort((a, b) => Math.abs(b.prev.prof) - Math.abs(a.prev.prof));
          const hasU = discSkus.some((s) => s.prev.hasUnits && s.prev.units > 0);
          const sumDiscUnits = discSkus.reduce((acc, s) => acc + (s.prev.hasUnits ? s.prev.units : 0), 0);
          factorKpiCard = `
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Выведено позиций</span>
              <div class="drill-kpi-val">${discSkus.length} SKU</div>
              ${hasU ? `<span class="drill-kpi-sub">было ${fmtCompactUnits(sumDiscUnits)} шт в ${prevYr} г.</span>` : ''}
            </div>`;
          const tScale = pickTableRubScale(discSkus.flatMap((s) => [s.prev.prof, s.prev.rev]));
          tableHtml = discSkus.length
            ? renderDrillSection(
                `Выведенные товары (нет в ${currYr} г.)`,
                `${discSkus.length} SKU · ${tScale.unit}`,
                `<table class="tbl drill-tbl">
                  <thead><tr><th scope="col">Товар (SKU)</th><th scope="col">Категория</th>${hasU ? `<th scope="col" class="num">Продажи ${prevYr}, шт</th>` : ''}<th scope="col" class="num">Вклад, ${tScale.unit}</th><th scope="col" class="num">Выручка ${prevYr}, ${tScale.unit}</th><th scope="col" class="num">Маржа ${prevYr}, %</th></tr></thead>
                  <tbody>${discSkus.map((s) => `<tr><td><b>${esc(s.product)}</b></td><td class="drill-cat-cell">${esc(s.category)}</td>${hasU ? `<td class="num">${s.prev.hasUnits ? fmtCompactUnits(s.prev.units) : '—'}</td>` : ''}<td class="num drill-neg">${fmtTblRub(-s.prev.prof, tScale, true)}</td><td class="num">${fmtTblRub(s.prev.rev, tScale)}</td><td class="num">${s.prev.margPct.toFixed(1)}</td></tr>`).join('')}</tbody>
                </table>`,
                true
              )
            : '<p class="hint" style="margin:0">В выбранном срезе выведенных товаров нет.</p>';
        } else {
          const paired = skusTs
            .filter((s) => s.byYear.has(prevYr) && s.byYear.has(currYr))
            .map((s) => {
              const p = s.byYear.get(prevYr);
              const c = s.byYear.get(currYr);
              return {
                ...s,
                prevRev: p.rev,
                currRev: c.rev,
                prevProf: p.prof,
                currProf: c.prof,
                dProf: c.prof - p.prof,
                prevCost: p.cost,
                currCost: c.cost,
                dCost: c.cost - p.cost,
                prevUnits: p.units,
                currUnits: c.units,
                dUnits: c.units - p.units,
                hasUnits: Boolean(p.hasUnits && c.hasUnits),
                prevPrice: p.avgPrice,
                currPrice: c.avgPrice,
                dPrice: Number.isFinite(p.avgPrice) && Number.isFinite(c.avgPrice) ? c.avgPrice - p.avgPrice : NaN,
                prevUnitCost: p.unitCost,
                currUnitCost: c.unitCost,
                dUnitCost: Number.isFinite(p.unitCost) && Number.isFinite(c.unitCost) ? c.unitCost - p.unitCost : NaN,
                dMarg: c.margPct - p.margPct,
                currMarg: c.margPct,
              };
            });

          const hasUnitsAny = paired.some((r) => r.hasUnits && (r.prevUnits > 0 || r.currUnits > 0));
          const totPrevUnits = paired.reduce((a, r) => a + (r.hasUnits ? r.prevUnits : 0), 0);
          const totCurrUnits = paired.reduce((a, r) => a + (r.hasUnits ? r.currUnits : 0), 0);
          const totPrevRev = paired.reduce((a, r) => a + r.prevRev, 0);
          const totCurrRev = paired.reduce((a, r) => a + r.currRev, 0);
          const totPrevCost = paired.reduce((a, r) => a + r.prevCost, 0);
          const totCurrCost = paired.reduce((a, r) => a + r.currCost, 0);

          if (paired.length) {
            if (isVolume && hasUnitsAny) {
              const dTotUnits = totCurrUnits - totPrevUnits;
              const dTotUnitsPct = totPrevUnits > 0 ? (dTotUnits / totPrevUnits) * 100 : NaN;
              factorKpiCard = `
                <div class="drill-kpi">
                  <span class="drill-kpi-lbl">Объём продаж (${prevYr} → ${currYr})</span>
                  <div class="drill-kpi-val">${fmtCompactUnits(totPrevUnits)} → ${fmtCompactUnits(totCurrUnits)} шт</div>
                  <span class="drill-kpi-sub ${deltaCls(dTotUnits, false, 0.5)}">${fmtCompactUnits(dTotUnits, true)} шт${Number.isFinite(dTotUnitsPct) ? ` (${dTotUnitsPct > 0 ? '+' : ''}${dTotUnitsPct.toFixed(1)}%)` : ''}</span>
                </div>`;
              const ranked = [...paired].sort((a, b) => Math.abs(b.dUnits) - Math.abs(a.dUnits));
              const tScale = pickTableRubScale(ranked.flatMap((r) => [r.currProf, r.dProf]));
              tableHtml = renderDrillSection(
                'Драйверы изменения объёма продаж по SKU',
                `${ranked.length} SKU · шт и ${tScale.unit}`,
                `<table class="tbl drill-tbl drill-tbl--wide-sup">
                  <thead><tr><th scope="col">Товар (SKU)</th><th scope="col">Категория</th><th scope="col" class="num">Продажи ${prevYr}, шт</th><th scope="col" class="num">Продажи ${currYr} (Δ), шт ↓</th><th scope="col" class="num">Прибыль ${currYr} (Δ), ${tScale.unit}</th></tr></thead>
                  <tbody>${ranked.map((r) => `<tr><td class="drill-sku-col">${esc(r.product)}</td><td class="drill-cat-cell">${esc(r.category)}</td><td class="num">${fmtCompactUnits(r.prevUnits)}</td><td class="num">${fmtValWithSupDelta(fmtCompactUnits(r.currUnits), r.dUnits, fmtCompactUnits(r.dUnits, true), false, 0.5)}</td><td class="num">${fmtValWithSupDelta(fmtTblRub(r.currProf, tScale), r.dProf, fmtTblRub(r.dProf, tScale, true), false, 0.5)}</td></tr>`).join('')}</tbody>
                </table>`,
                true
              );
            } else if (isPrice && hasUnitsAny) {
              const avgPrevP = totPrevUnits > 0 ? totPrevRev / totPrevUnits : NaN;
              const avgCurrP = totCurrUnits > 0 ? totCurrRev / totCurrUnits : NaN;
              const dAvgP = Number.isFinite(avgPrevP) && Number.isFinite(avgCurrP) ? avgCurrP - avgPrevP : NaN;
              const dAvgPPct = avgPrevP > 0 ? (dAvgP / avgPrevP) * 100 : NaN;
              factorKpiCard = `
                <div class="drill-kpi">
                  <span class="drill-kpi-lbl">Ср. цена портфеля (${prevYr} → ${currYr})</span>
                  <div class="drill-kpi-val">${fmtUnitRub(avgPrevP)} → ${fmtUnitRub(avgCurrP)} ₽</div>
                  ${Number.isFinite(dAvgP) ? `<span class="drill-kpi-sub ${deltaCls(dAvgP, false, 0.005)}">${fmtUnitRub(dAvgP, true)} ₽${Number.isFinite(dAvgPPct) ? ` (${dAvgPPct > 0 ? '+' : ''}${dAvgPPct.toFixed(1)}%)` : ''}</span>` : ''}
                </div>`;
              const ranked = [...paired].sort((a, b) => {
                const impA = Number.isFinite(a.dPrice) ? Math.abs(a.dPrice * Math.max(1, a.currUnits)) : 0;
                const impB = Number.isFinite(b.dPrice) ? Math.abs(b.dPrice * Math.max(1, b.currUnits)) : 0;
                return impB - impA;
              });
              const tScale = pickTableRubScale(ranked.flatMap((r) => [r.currProf, r.dProf]));
              tableHtml = renderDrillSection(
                'Драйверы изменения цены по SKU',
                `${ranked.length} SKU · ₽/шт и ${tScale.unit}`,
                `<table class="tbl drill-tbl">
                  <thead><tr><th scope="col">Товар (SKU)</th><th scope="col">Категория</th><th scope="col" class="num">Цена ${prevYr}, ₽</th><th scope="col" class="num">Цена ${currYr} (Δ), ₽</th><th scope="col" class="num">Прибыль ${currYr} (Δ), ${tScale.unit}</th></tr></thead>
                  <tbody>${ranked.map((r) => `<tr><td><b>${esc(r.product)}</b></td><td class="drill-cat-cell">${esc(r.category)}</td><td class="num">${fmtUnitRub(r.prevPrice)}</td><td class="num">${fmtValWithSupDelta(fmtUnitRub(r.currPrice), r.dPrice, fmtUnitRub(r.dPrice, true), false, 0.005)}</td><td class="num">${fmtValWithSupDelta(fmtTblRub(r.currProf, tScale), r.dProf, fmtTblRub(r.dProf, tScale, true), false, 0.5)}</td></tr>`).join('')}</tbody>
                </table>`,
                true
              );
            } else if (isCost) {
              const avgPrevC = hasUnitsAny && totPrevUnits > 0 ? totPrevCost / totPrevUnits : NaN;
              const avgCurrC = hasUnitsAny && totCurrUnits > 0 ? totCurrCost / totCurrUnits : NaN;
              const dAvgC = Number.isFinite(avgPrevC) && Number.isFinite(avgCurrC) ? avgCurrC - avgPrevC : NaN;
              const dAvgCPct = avgPrevC > 0 ? (dAvgC / avgPrevC) * 100 : NaN;
              if (Number.isFinite(avgPrevC) && Number.isFinite(avgCurrC)) {
                factorKpiCard = `
                  <div class="drill-kpi">
                    <span class="drill-kpi-lbl">Ср. себестоимость (${prevYr} → ${currYr})</span>
                    <div class="drill-kpi-val">${fmtUnitRub(avgPrevC)} → ${fmtUnitRub(avgCurrC)} ₽/шт</div>
                    <span class="drill-kpi-sub ${deltaCls(dAvgC, true, 0.005)}">${fmtUnitRub(dAvgC, true)} ₽${Number.isFinite(dAvgCPct) ? ` (${dAvgCPct > 0 ? '+' : ''}${dAvgCPct.toFixed(1)}%)` : ''}</span>
                  </div>`;
              }
              const ranked = [...paired].sort((a, b) => Math.abs(b.dCost) - Math.abs(a.dCost));
              const tScale = pickTableRubScale(ranked.flatMap((r) => [r.prevCost, r.currCost, r.dCost]));
              tableHtml = hasUnitsAny
                ? renderDrillSection(
                    'Драйверы изменения себестоимости по SKU',
                    `${ranked.length} SKU · ₽/шт и ${tScale.unit}`,
                    `<table class="tbl drill-tbl">
                      <thead><tr><th scope="col">Товар (SKU)</th><th scope="col">Категория</th><th scope="col" class="num">Себест. ${prevYr}, ₽/шт</th><th scope="col" class="num">Себест. ${currYr} (Δ), ₽/шт</th><th scope="col" class="num">Затраты ${currYr} (Δ), ${tScale.unit}</th></tr></thead>
                      <tbody>${ranked.map((r) => `<tr><td><b>${esc(r.product)}</b></td><td class="drill-cat-cell">${esc(r.category)}</td><td class="num">${fmtUnitRub(r.prevUnitCost)}</td><td class="num">${fmtValWithSupDelta(fmtUnitRub(r.currUnitCost), r.dUnitCost, fmtUnitRub(r.dUnitCost, true), true, 0.005)}</td><td class="num">${fmtValWithSupDelta(fmtTblRub(r.currCost, tScale), r.dCost, fmtTblRub(r.dCost, tScale, true), true, 0.5)}</td></tr>`).join('')}</tbody>
                    </table>`,
                    true
                  )
                : renderDrillSection(
                    'Драйверы изменения затрат по SKU',
                    `${ranked.length} SKU · ${tScale.unit}`,
                    `<table class="tbl drill-tbl">
                      <thead><tr><th scope="col">Товар (SKU)</th><th scope="col">Категория</th><th scope="col" class="num">Затраты ${prevYr}, ${tScale.unit}</th><th scope="col" class="num">Затраты ${currYr} (Δ), ${tScale.unit}</th><th scope="col" class="num">Маржа ${currYr} (Δ), %</th></tr></thead>
                      <tbody>${ranked.map((r) => `<tr><td><b>${esc(r.product)}</b></td><td class="drill-cat-cell">${esc(r.category)}</td><td class="num">${fmtTblRub(r.prevCost, tScale)}</td><td class="num">${fmtValWithSupDelta(fmtTblRub(r.currCost, tScale), r.dCost, fmtTblRub(r.dCost, tScale, true), true, 0.5)}</td><td class="num">${fmtValWithSupDelta(r.currMarg.toFixed(1), r.dMarg, fmtSignedPp(r.dMarg, false), false, 0.05)}</td></tr>`).join('')}</tbody>
                    </table>`,
                    true
                  );
            } else if (isMix) {
              const withShare = paired.map((r) => {
                const prevSh = hasUnitsAny && totPrevUnits > 0 ? (r.prevUnits / totPrevUnits) * 100 : (totPrevRev > 0 ? (r.prevRev / totPrevRev) * 100 : 0);
                const currSh = hasUnitsAny && totCurrUnits > 0 ? (r.currUnits / totCurrUnits) * 100 : (totCurrRev > 0 ? (r.currRev / totCurrRev) * 100 : 0);
                return { ...r, prevSh, currSh, dSh: currSh - prevSh };
              }).sort((a, b) => Math.abs(b.dSh) - Math.abs(a.dSh));
              const tScale = pickTableRubScale(withShare.flatMap((r) => [r.currProf, r.dProf]));
              const shBasis = hasUnitsAny ? 'в штуках' : 'в выручке';
              tableHtml = renderDrillSection(
                `Сдвиг структуры продаж по SKU (${shBasis})`,
                `${withShare.length} SKU · % и ${tScale.unit}`,
                `<table class="tbl drill-tbl">
                  <thead><tr><th scope="col">Товар (SKU)</th><th scope="col">Категория</th><th scope="col" class="num">Доля ${prevYr}, %</th><th scope="col" class="num">Доля ${currYr} (Δ), %</th><th scope="col" class="num">Прибыль ${currYr} (Δ), ${tScale.unit}</th></tr></thead>
                  <tbody>${withShare.map((r) => `<tr><td><b>${esc(r.product)}</b></td><td class="drill-cat-cell">${esc(r.category)}</td><td class="num">${r.prevSh.toFixed(1)}</td><td class="num">${fmtValWithSupDelta(r.currSh.toFixed(1), r.dSh, fmtSignedPp(r.dSh, false), false, 0.05)}</td><td class="num">${fmtValWithSupDelta(fmtTblRub(r.currProf, tScale), r.dProf, fmtTblRub(r.dProf, tScale, true), false, 0.5)}</td></tr>`).join('')}</tbody>
                </table>`,
                true
              );
            } else {
              const ranked = [...paired].sort((a, b) => Math.abs(b.dProf) - Math.abs(a.dProf));
              const tScale = pickTableRubScale(ranked.flatMap((r) => [r.prevProf, r.currProf, r.dProf]));
              tableHtml = renderDrillSection(
                'Драйверы изменения прибыли по SKU',
                `${ranked.length} SKU · ${tScale.unit}`,
                `<table class="tbl drill-tbl">
                  <thead><tr><th scope="col">Товар (SKU)</th><th scope="col">Категория</th><th scope="col" class="num">Прибыль ${prevYr}, ${tScale.unit}</th><th scope="col" class="num">Прибыль ${currYr} (Δ), ${tScale.unit}</th><th scope="col" class="num">Маржа ${currYr} (Δ), %</th></tr></thead>
                  <tbody>${ranked.map((r) => `<tr><td><b>${esc(r.product)}</b></td><td class="drill-cat-cell">${esc(r.category)}</td><td class="num">${fmtTblRub(r.prevProf, tScale)}</td><td class="num">${fmtValWithSupDelta(fmtTblRub(r.currProf, tScale), r.dProf, fmtTblRub(r.dProf, tScale, true), false, 0.5)}</td><td class="num">${fmtValWithSupDelta(r.currMarg.toFixed(1), r.dMarg, fmtSignedPp(r.dMarg, false), false, 0.05)}</td></tr>`).join('')}</tbody>
                </table>`,
                true
              );
            }
          } else {
            tableHtml = '<p class="hint" style="margin:0">Нет сопоставимых SKU за оба года в выбранном фильтре.</p>';
          }
        }

        const kpiScale = pickTableRubScale([baseProfit, currProfit]);
        const noteCls = step.v > 0.5 ? ' is-pos' : (step.v < -0.5 ? ' is-neg' : '');
        const pctSub = `${pctBase > 0 ? '+' : pctBase < 0 ? '−' : ''}${Math.abs(pctBase).toFixed(1)}% к прибыли ${prevYr || ''} г.`;
        setSafeHtml(bodyEl, `
          <div class="drill-kpi-row">
            <div class="drill-kpi drill-kpi--primary${noteCls}">
              <span class="drill-kpi-lbl">Влияние фактора</span>
              <div class="drill-kpi-val ${deltaCls(step.v, false, 0.5)}">${fmtSignedRub(step.v)}</div>
              <span class="drill-kpi-sub ${deltaCls(pctBase)}">${pctSub}</span>
            </div>
            ${factorKpiCard}
            <div class="drill-kpi drill-kpi--muted">
              <span class="drill-kpi-lbl">Прибыль (${prevYr || ''} → ${currYr || ''})</span>
              <div class="drill-kpi-val">${fmtTblRub(baseProfit, kpiScale)} → ${fmtTblRub(currProfit, kpiScale)} ${kpiScale.unit}</div>
              <span class="drill-kpi-sub ${deltaCls(totalDelta, false, 0.5)}">Итого ${fmtTblRub(totalDelta, kpiScale, true)} ${kpiScale.unit}</span>
            </div>
          </div>
          ${!factorKpiCard && factorHint ? `<div class="drill-note${noteCls}"><div class="drill-note-line">${esc(factorHint)}</div></div>` : ''}
          ${tableHtml}`);
      }
    } else {
      // ch2: Profit / Revenue / Units by categories & years (zero duplication, units in headers, single-line KPIs)
      const pb = bundle.profit_bars;
      const isRevMode = currentCh2Metric === 'revenue';
      const isUnitsMode = currentCh2Metric === 'units';
      const metricWord = isUnitsMode ? 'Объём (шт)' : (isRevMode ? 'Выручка' : 'Прибыль');
      const fmtCh2Kpi = (v) => (isUnitsMode ? formatKpiUnits(v) : formatKpiRub(v));
      const fmtCh2Signed = (v) => {
        if (!isUnitsMode) return fmtSignedRub(v);
        if (currentScaleMode === 'rub') {
          const rv = Math.round(v);
          const sign = rv > 0 ? '+' : (rv < 0 ? '−' : '');
          return `${sign}${fmtN(Math.abs(rv))} шт`;
        }
        return `${fmtCompactUnits(v, true)} шт`;
      };
      const rawCatPart = String(step.label).split('_')[0];
      const isOtherBlock = step.t !== 'total' && (rawCatPart === 'Другие' || rawCatPart === 'Прочие категории');
      const explicitCats = activeCh2ExplicitCats.size > 0
        ? new Set(activeCh2ExplicitCats)
        : new Set((pb?.category_bars || []).map((cb) => cb.category).filter((c) => c && c !== 'Другие' && c !== 'Прочие категории'));

      const { byYear: revByYear, byYearCat: revByYearCat, profitByYear, profitByYearCat, unitsByYear, unitsByYearCat } =
        computeYearlyRevenueMap(bundle, currentCatFilter, currentSkuFilter);
      const activeByYear = isUnitsMode ? unitsByYear : (isRevMode ? revByYear : profitByYear);
      const activeByYearCat = isUnitsMode ? unitsByYearCat : (isRevMode ? revByYearCat : profitByYearCat);
      const years = [...activeByYear.keys()].map(Number).filter(Number.isFinite).filter((y) => matchesYearFilter(y)).sort((a, b) => a - b);

      const yrMatch = String(step.label).match(/((?:19|20)\d{2})/);
      const stepYr = yrMatch ? Number(yrMatch[1]) : years[years.length - 1];
      const yrIdx = years.indexOf(stepYr);
      const prevYr = yrIdx > 0 ? years[yrIdx - 1] : null;

      if (step.t === 'total') {
        if (titleEl) titleEl.textContent = `${metricWord} по категориям · ${stepYr} г.`;
        const currTotal = activeByYear.get(String(stepYr)) ?? step.v;
        const prevTotal = prevYr != null ? activeByYear.get(String(prevYr)) : null;
        const dTotal = prevTotal != null ? currTotal - prevTotal : NaN;
        const dPct = prevTotal ? (dTotal / Math.abs(prevTotal)) * 100 : NaN;
        const yrRev = revByYear.get(String(stepYr)) || 0;
        const yrProf = profitByYear.get(String(stepYr)) || 0;
        const yrMarg = yrRev > 0 ? (yrProf / yrRev) * 100 : NaN;

        const currCatMap = activeByYearCat.get(String(stepYr)) || new Map();
        const prevCatMap = prevYr != null ? (activeByYearCat.get(String(prevYr)) || new Map()) : new Map();
        const catBreakdown = [...currCatMap.entries()]
          .map(([cat, val]) => {
            const pVal = prevCatMap.has(cat) ? prevCatMap.get(cat) : null;
            const rVal = revByYearCat.get(String(stepYr))?.get(cat) || 0;
            const prVal = profitByYearCat.get(String(stepYr))?.get(cat) || 0;
            return {
              cat,
              val,
              share: currTotal > 0 ? (val / currTotal) * 100 : 0,
              delta: pVal != null ? val - pVal : NaN,
              marg: rVal > 0 ? (prVal / rVal) * 100 : NaN,
            };
          })
          .sort((a, b) => b.val - a.val);
        const tScale = pickTableRubScale(catBreakdown.flatMap((r) => [r.val, r.delta]), isUnitsMode);

        setSafeHtml(bodyEl, `
          <div class="drill-kpi-row">
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">${metricWord}</span>
              <div class="drill-kpi-val">${fmtCh2Kpi(currTotal)}</div>
              ${Number.isFinite(dTotal) ? `<span class="drill-kpi-sub ${deltaCls(dTotal, false, 0.5)}">${fmtCh2Signed(dTotal)} (${dPct > 0 ? '+' : ''}${dPct.toFixed(1)}% к ${prevYr} г.)</span>` : ''}
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">${isRevMode ? 'Валовая прибыль' : 'Выручка'}</span>
              <div class="drill-kpi-val">${formatKpiRub(isRevMode ? yrProf : yrRev)}</div>
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Маржинальность</span>
              <div class="drill-kpi-val">${Number.isFinite(yrMarg) ? `${yrMarg.toFixed(1)}%` : '—'}</div>
            </div>
          </div>
          ${catBreakdown.length ? renderDrillSection(
            `Структура по категориям (${stepYr} г.)`,
            `${catBreakdown.length} кат. · ${tScale.unit}`,
            `<table class="tbl drill-tbl">
              <thead>
                <tr>
                  <th scope="col">Категория</th>
                  <th scope="col" class="num">${metricWord} ${stepYr}${prevYr != null ? ` (Δ к ${prevYr})` : ''}, ${tScale.unit}</th>
                  <th scope="col" class="num">Доля, %</th>
                  <th scope="col" class="num">Маржа, %</th>
                </tr>
              </thead>
              <tbody>
                ${catBreakdown.map((r) => `
                  <tr>
                    <td><b>${esc(r.cat)}</b></td>
                    <td class="num">${prevYr != null ? fmtValWithSupDelta(fmtTblRub(r.val, tScale), r.delta, fmtTblRub(r.delta, tScale, true), false, 0.5) : fmtTblRub(r.val, tScale)}</td>
                    <td class="num">${r.share.toFixed(1)}</td>
                    <td class="num">${Number.isFinite(r.marg) ? r.marg.toFixed(1) : '—'}</td>
                  </tr>`).join('')}
              </tbody>
            </table>`,
            catBreakdown.length > 7
          ) : '<p class="hint" style="margin:0">Нет данных по категориям.</p>'}`);
      } else {
        // Category change bar: explain WHICH SKUs drove the change (units hoisted to column headers, compact superscript deltas)
        const cleanCatTitle = isOtherBlock ? '«Другие категории»' : `«${rawCatPart}»`;
        if (titleEl) titleEl.textContent = `${metricWord} ${cleanCatTitle} · ${prevYr ? `${prevYr} → ${stepYr} г.` : `${stepYr} г.`}`;

        const matchingSkus = skusTs.filter((s) => (isOtherBlock ? !explicitCats.has(s.category) : s.category === rawCatPart));
        let prevCatVal = 0, currCatVal = 0, prevCatRev = 0, currCatRev = 0, prevCatProf = 0, currCatProf = 0;
        const otherCatMap = new Map();

        const skuDrivers = matchingSkus.map((s) => {
          const p = prevYr != null ? s.byYear.get(prevYr) : null;
          const c = s.byYear.get(stepYr) || null;
          const pv = p ? (isUnitsMode ? p.units : (isRevMode ? p.rev : p.prof)) : 0;
          const cv = c ? (isUnitsMode ? c.units : (isRevMode ? c.rev : c.prof)) : 0;
          prevCatVal += pv;
          currCatVal += cv;
          prevCatRev += p ? p.rev : 0;
          currCatRev += c ? c.rev : 0;
          prevCatProf += p ? p.prof : 0;
          currCatProf += c ? c.prof : 0;
          if (isOtherBlock) {
            const oc = otherCatMap.get(s.category) || { prev: 0, curr: 0 };
            oc.prev += pv;
            oc.curr += cv;
            otherCatMap.set(s.category, oc);
          }
          return {
            category: s.category,
            product: s.product,
            prev: pv,
            curr: cv,
            delta: cv - pv,
            marg: c ? c.margPct : NaN,
            tag: !p && c ? 'новинка' : (p && !c ? 'вывод' : ''),
          };
        }).filter((d) => Math.abs(d.prev) > 1e-6 || Math.abs(d.curr) > 1e-6);

        skuDrivers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
        const topDrivers = skuDrivers;

        const barDelta = Number.isFinite(step.v) ? step.v : (currCatVal - prevCatVal);
        const barPct = prevCatVal ? (barDelta / Math.abs(prevCatVal)) * 100 : NaN;
        const companyCurrTotal = activeByYear.get(String(stepYr)) || 0;
        const catShare = companyCurrTotal > 0 ? (currCatVal / companyCurrTotal) * 100 : NaN;
        const currCatMarg = currCatRev > 0 ? (currCatProf / currCatRev) * 100 : NaN;
        const prevCatMarg = prevCatRev > 0 ? (prevCatProf / prevCatRev) * 100 : NaN;
        const dCatMarg = Number.isFinite(currCatMarg) && Number.isFinite(prevCatMarg) ? currCatMarg - prevCatMarg : NaN;

        const kpiScale = pickTableRubScale([prevCatVal, currCatVal], isUnitsMode);
        const tScale = pickTableRubScale(topDrivers.flatMap((d) => [d.prev, d.curr, d.delta]), isUnitsMode);

        const otherCatsHtml = isOtherBlock && otherCatMap.size > 1
          ? (() => {
              const oArr = [...otherCatMap.entries()].sort((a, b) => Math.abs(b[1].curr - b[1].prev) - Math.abs(a[1].curr - a[1].prev));
              const oScale = pickTableRubScale(oArr.flatMap(([, v]) => [v.prev, v.curr, v.curr - v.prev]), isUnitsMode);
              return renderDrillSection(
                'Категории внутри «Других»',
                `${oArr.length} кат. · ${prevYr} → ${stepYr} · ${oScale.unit}`,
                `<table class="tbl drill-tbl">
                  <thead><tr><th scope="col">Категория</th><th scope="col" class="num">${metricWord} ${prevYr}, ${oScale.unit}</th><th scope="col" class="num">${metricWord} ${stepYr} (Δ), ${oScale.unit}</th></tr></thead>
                  <tbody>${oArr.map(([cat, v]) => {
                    const d = v.curr - v.prev;
                    return `<tr><td><b>${esc(cat)}</b></td><td class="num">${fmtTblRub(v.prev, oScale)}</td><td class="num">${fmtValWithSupDelta(fmtTblRub(v.curr, oScale), d, fmtTblRub(d, oScale, true), false, 0.5)}</td></tr>`;
                  }).join('')}</tbody>
                </table>`,
                false
              );
            })()
          : '';

        const ch2DeltaCls = barDelta > 0.5 ? ' is-pos' : (barDelta < -0.5 ? ' is-neg' : '');
        setSafeHtml(bodyEl, `
          <div class="drill-kpi-row">
            <div class="drill-kpi drill-kpi--primary${ch2DeltaCls}">
              <span class="drill-kpi-lbl">Изменение</span>
              <div class="drill-kpi-val ${deltaCls(barDelta, false, 0.5)}">${fmtTblRub(barDelta, kpiScale, true)} ${kpiScale.unit}</div>
              ${Number.isFinite(barPct) ? `<span class="drill-kpi-sub ${deltaCls(barDelta, false, 0.5)}">${barPct > 0 ? '+' : ''}${barPct.toFixed(1)}%</span>` : ''}
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">${metricWord} (${prevYr ? `${prevYr} → ${stepYr}` : stepYr})</span>
              <div class="drill-kpi-val">${fmtTblRub(prevCatVal, kpiScale)} → ${fmtTblRub(currCatVal, kpiScale)} ${kpiScale.unit}</div>
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Доля (${stepYr})</span>
              <div class="drill-kpi-val">${Number.isFinite(catShare) ? `${catShare.toFixed(1)}%` : '—'}</div>
            </div>
            <div class="drill-kpi">
              <span class="drill-kpi-lbl">Маржа (${stepYr})</span>
              <div class="drill-kpi-val">${Number.isFinite(currCatMarg) ? `${currCatMarg.toFixed(1)}%` : '—'}</div>
              ${Number.isFinite(dCatMarg) ? `<span class="drill-kpi-sub ${deltaCls(dCatMarg)}">${fmtSignedPp(dCatMarg)}</span>` : ''}
            </div>
          </div>
          ${otherCatsHtml}
          ${topDrivers.length ? renderDrillSection(
            'Драйверы изменения по SKU',
            `${topDrivers.length} SKU · ${tScale.unit}`,
            `<table class="tbl drill-tbl">
              <thead>
                <tr>
                  <th scope="col">Товар (SKU)</th>
                  ${isOtherBlock ? '<th scope="col">Категория</th>' : ''}
                  ${prevYr != null ? `<th scope="col" class="num">${metricWord} ${prevYr}, ${tScale.unit}</th>` : ''}
                  <th scope="col" class="num">${metricWord} ${stepYr}${prevYr != null ? ' (Δ)' : ''}, ${tScale.unit}</th>
                  <th scope="col" class="num">Маржа ${stepYr}, %</th>
                </tr>
              </thead>
              <tbody>
                ${topDrivers.map((d) => {
                  const currTxt = d.curr !== 0 ? fmtTblRub(d.curr, tScale) : (d.prev !== 0 ? '0' : '—');
                  const currCell = prevYr != null
                    ? fmtValWithSupDelta(currTxt, d.delta, fmtTblRub(d.delta, tScale, true), false, 0.5)
                    : currTxt;
                  return `
                    <tr>
                      <td><b>${esc(d.product)}</b>${d.tag ? ` <span class="drill-sku-tag">${d.tag}</span>` : ''}</td>
                      ${isOtherBlock ? `<td class="drill-cat-cell">${esc(d.category)}</td>` : ''}
                      ${prevYr != null ? `<td class="num">${d.prev ? fmtTblRub(d.prev, tScale) : '—'}</td>` : ''}
                      <td class="num">${currCell}</td>
                      <td class="num">${Number.isFinite(d.marg) ? d.marg.toFixed(1) : '—'}</td>
                    </tr>`;
                }).join('')}
              </tbody>
            </table>`,
            true
          ) : '<p class="hint" style="margin:0">Для выбранной категории товарных строк нет.</p>'}`);
      }
    }

    wfDrill.hidden = false;
  }

  const WF_CAT_PALETTE = ['#4F46E5', '#F59E0B', '#0EA5E9', '#9333EA', '#EC4899', '#64748B'];

  function computeYearlyRevenueMap(bundle, catFilter = 'all', skuFilter = 'all') {
    const byYear = new Map();
    const byYearCat = new Map();
    const profitByYear = new Map();
    const profitByYearCat = new Map();
    const unitsByYear = new Map();
    const unitsByYearCat = new Map();
    const tsSeries = bundle?.time_series?.series || [];
    for (const s of tsSeries) {
      const cat = s.category || String(s.series_name || '').split('_')[0] || 'Другие';
      if (catFilter !== 'all') {
        if (catFilter instanceof Set) {
          if (!catFilter.has(cat)) continue;
        } else if (cat !== catFilter) {
          continue;
        }
      }
      if (skuFilter !== 'all') {
        if (skuFilter instanceof Set) {
          if (!skuFilter.has(s.series_name)) continue;
        } else if (s.series_name !== skuFilter) {
          continue;
        }
      }
      for (const pt of (s.points || [])) {
        const yr = String(pt.year);
        if (Number.isFinite(pt.sales_units)) {
          unitsByYear.set(yr, (unitsByYear.get(yr) || 0) + pt.sales_units);
          if (!unitsByYearCat.has(yr)) unitsByYearCat.set(yr, new Map());
          const um = unitsByYearCat.get(yr);
          um.set(cat, (um.get(cat) || 0) + pt.sales_units);
        }
        if (!Number.isFinite(pt.sales_rub)) continue;
        byYear.set(yr, (byYear.get(yr) || 0) + pt.sales_rub);
        if (!byYearCat.has(yr)) byYearCat.set(yr, new Map());
        const cm = byYearCat.get(yr);
        cm.set(cat, (cm.get(cat) || 0) + pt.sales_rub);
        if (Number.isFinite(pt.margin_pct)) {
          const prof = pt.sales_rub * (pt.margin_pct / 100);
          profitByYear.set(yr, (profitByYear.get(yr) || 0) + prof);
          if (!profitByYearCat.has(yr)) profitByYearCat.set(yr, new Map());
          const pm = profitByYearCat.get(yr);
          pm.set(cat, (pm.get(cat) || 0) + prof);
        }
      }
    }
    return { byYear, byYearCat, profitByYear, profitByYearCat, unitsByYear, unitsByYearCat };
  }

  function drawSvgWaterfall(el, rawItems, label, chartId, opts = {}) {
    if (!el || !rawItems?.length) return;
    const revBgMap = opts.revBgMap || null;
    const stackSegmentsMap = opts.stackSegmentsMap || null;
    const metricLabel = opts.metricLabel || 'Итоговое значение';
    const isUnits = Boolean(opts.isUnits) || metricLabel === 'Штуки';

    const res = buildWaterfallGeometry(rawItems);
    // Attach optional revenue background and category stack segments to total steps
    res.steps.forEach((s) => {
      s.metricLabel = metricLabel;
      s.isUnits = isUnits;
      if (s.t === 'total') {
        const yrMatch = String(s.label).match(/\b((?:19|20)\d{2})\b/);
        const yrKey = yrMatch ? yrMatch[1] : String(s.label).trim();
        if (revBgMap && revBgMap.has(yrKey)) {
          s.revBg = revBgMap.get(yrKey);
        }
        if (stackSegmentsMap && stackSegmentsMap.has(yrKey)) {
          s.segments = stackSegmentsMap.get(yrKey);
        }
      }
    });

    // Expand Y top if hatched revenue background bars exceed profit max
    if (revBgMap && showRevenueBg) {
      const revVals = res.steps.map((s) => (Number.isFinite(s.revBg) ? s.revBg : 0));
      const maxWithRev = Math.max(res.top, ...revVals);
      if (maxWithRev > res.top) {
        const span = (maxWithRev - res.bot) || 1;
        res.step = niceStep(span / 5);
        res.top = Math.ceil(maxWithRev / res.step) * res.step;
      }
    }

    const isRubMode = currentScaleMode === 'rub';
    const W = 640, H = 314, L = isRubMode ? 96 : 74, R = isRubMode ? 24 : 26, T = isRubMode ? 36 : 30, B = 58;
    const pw = W - L - R, ph = H - T - B;
    const n = res.steps.length, sl = pw / n, bw = sl * 0.6;
    const y = (v) => T + ph - ((v - res.bot) / ((res.top - res.bot) || 1)) * ph;
    const baseProfit = res.steps[0]?.v || 0;
    const hatchId = `wf-hatch-${chartId}`;
    const isDark = isDarkMode();
    const hatchStroke = isDark ? 'rgba(203, 213, 225, 0.32)' : 'rgba(148, 163, 184, 0.45)';
    const hatchBorder = isDark ? 'rgba(203, 213, 225, 0.28)' : 'rgba(148, 163, 184, 0.4)';
    const yAxisTitle = isUnits ? 'Объём (шт)' : (metricLabel === 'Выручка' ? 'Выручка (₽)' : 'Прибыль (₽)');
    const xAxisTitle = chartId === 'ch1' ? 'Факторы изменения' : 'Годы и категории';

    let g = `<defs>
      <pattern id="${hatchId}" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0" y1="0" x2="0" y2="8" stroke="${hatchStroke}" stroke-width="3"/>
      </pattern>
    </defs>
    <text x="15" y="${T + ph / 2}" text-anchor="middle" class="at" transform="rotate(-90 15 ${T + ph / 2})" style="font-size:11px;font-family:Inter,system-ui,sans-serif">${esc(yAxisTitle)}</text>
    <text x="${L + pw / 2}" y="${H - 4}" text-anchor="middle" class="at" style="font-size:11px;font-family:Inter,system-ui,sans-serif">${esc(xAxisTitle)}</text>`;

    for (let v = res.bot; v <= res.top + 0.001; v += res.step) {
      const lbl = isRubMode
        ? fmtN(Math.round(v))
        : (Math.abs(v) >= 1e9 ? `${(v / 1e9).toFixed(1)} млрд` : Math.abs(v) >= 1e6 ? `${Math.round(v / 1e6)} млн` : Math.abs(v) >= 1e3 ? `${Math.round(v / 1e3)} тыс` : `${Math.round(v)}`);
      if (Math.abs(v) < 1e-6) {
        g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="gx"/>`;
      }
      g += `<text x="${L - 8}" y="${y(v) + 3}" text-anchor="end" class="at" style="${isRubMode ? 'font-size:9px' : ''}">${lbl}</text>`;
    }

    const catColorMap = new Map();
    if (stackSegmentsMap && stackSegmentsMap.size) {
      for (const arr of stackSegmentsMap.values()) {
        if (!Array.isArray(arr)) continue;
        for (const seg of arr) {
          if (seg.value > 0 && !catColorMap.has(seg.category)) {
            catColorMap.set(seg.category, catColorMap.size);
          }
        }
      }
    }

    const placedWfLbls = [];
    res.steps.forEach((s, k) => {
      const x = L + k * sl + (sl - bw) / 2;
      const hi = Math.max(s.s, s.e);
      const lo = Math.min(s.s, s.e);
      const c = { total: '#6F8091', up: '#00A87A', down: '#EF5B3F' }[s.t];
      const cx = x + bw / 2;
      const valLabel = formatCompactVal(s.v, currentScaleMode);
      const hasRevBg = showRevenueBg && s.t === 'total' && Number.isFinite(s.revBg) && s.revBg > hi;
      const topAnchor = hasRevBg ? s.revBg : hi;
      const barBottomY = Math.max(y(hi) + 4, y(lo));
      let textY = s.e < s.s ? barBottomY + 15 : y(topAnchor) - 7;

      const dimOther = chartId === 'ch2' && currentCatFilter !== 'all' &&
        s.t !== 'total' && !matchesCatFilter(String(s.label).split('_')[0]);
      const opacityAttr = dimOther ? 'opacity="0.32"' : '';
      const isPressed = activeWfSelection === `${chartId}:${k}`;

      let barShapes = '';
      if (hasRevBg) {
        const ry = y(s.revBg);
        const rh = Math.max(4, y(0) - ry);
        barShapes += `<rect x="${x}" y="${ry}" width="${bw}" height="${rh}" fill="url(#${hatchId})" stroke="${hatchBorder}" stroke-width="1" rx="6"/>`;
      }

      if (s.t === 'total' && Array.isArray(s.segments) && s.segments.length && s.v > 0) {
        let acc = 0;
        const posSegs = s.segments.filter((seg) => seg.value > 0);
        const segGap = 1.5;
        posSegs.forEach((seg, si) => {
          const segLo = acc;
          const segHi = acc + seg.value;
          acc = segHi;
          const isTopSeg = si === posSegs.length - 1;
          const rawTop = y(segHi);
          const rawBot = y(segLo);
          const topY = isTopSeg ? rawTop : rawTop + segGap;
          const h = Math.max(1, rawBot - topY);
          const colorIdx = catColorMap.has(seg.category) ? catColorMap.get(seg.category) : si;
          const segColor = WF_CAT_PALETTE[colorIdx % WF_CAT_PALETTE.length];
          barShapes += `<rect x="${x}" y="${topY}" width="${bw}" height="${h}" fill="${segColor}" fill-opacity="0.78" rx="2"/>`;
        });
      } else {
        barShapes += `<rect x="${x}" y="${y(hi)}" width="${bw}" height="${Math.max(4, y(lo) - y(hi))}" fill="${c}" rx="4"/>`;
      }

      g += `<g class="wf-bar" tabindex="0" role="button" aria-pressed="${isPressed}" data-chart="${chartId}" data-idx="${k}" aria-label="${esc(s.label)}: ${fmtN(s.v)} ${isUnits ? 'шт.' : 'рублей'}. Нажмите для детализации" ${opacityAttr}>${barShapes}</g>`;

      if (showChartLabels) {
        const alignLeftEdge = k === 0 && (isRubMode || hasRevBg);
        const alignRightEdge = k === n - 1 && (isRubMode || hasRevBg);
        const lblAnchor = alignRightEdge ? 'end' : (alignLeftEdge ? 'start' : 'middle');
        const lblX = alignRightEdge ? Math.min(W - 6, x + bw + 4) : (alignLeftEdge ? Math.max(L + 2, x - 2) : cx);
        const displayLbl = hasRevBg && !isRubMode ? `${valLabel} / ${formatCompactVal(s.revBg, currentScaleMode)}` : valLabel;
        const estW = Math.max(28, displayLbl.length * 6.0);
        const lx0 = lblAnchor === 'start' ? lblX : (lblAnchor === 'end' ? lblX - estW : lblX - estW / 2);
        const lx1 = lx0 + estW;
        for (const pb of placedWfLbls) {
          if (lx0 < pb.x1 + 5 && lx1 > pb.x0 - 5 && Math.abs(textY - pb.y) < 13) {
            textY = s.e < s.s ? textY + 14 : Math.max(11, textY - 14);
          }
        }
        placedWfLbls.push({ x0: lx0, x1: lx1, y: textY });
        if (hasRevBg && isRubMode) {
          const revLbl = `/ ${formatCompactVal(s.revBg, currentScaleMode)}`;
          const topLineY = Math.max(10, textY - 10);
          g += `<text x="${lblX}" y="${topLineY}" text-anchor="${lblAnchor}" class="at" style="pointer-events:none;font-size:8.5px" ${opacityAttr}><tspan x="${lblX}">${valLabel} </tspan><tspan x="${lblX}" dy="10">${revLbl}</tspan></text>`;
        } else {
          g += `<text x="${lblX}" y="${textY}" text-anchor="${lblAnchor}" class="at" style="pointer-events:none;font-size:${isRubMode ? '9px' : n > 11 ? '9.5px' : hasRevBg ? '10px' : '10.5px'};fill:var(--ink)" ${opacityAttr}>${displayLbl}</text>`;
        }
      }
      const xLblFont = n > 11 ? '9.5px' : n > 8 ? '10px' : '10.5px';
      const displayXRaw = ((chartId === 'ch2' && s.t !== 'total')
        ? String(s.label).replace(/_(?:19|20)\d{2}$/, '')
        : String(s.label)).replace(/Объем/g, 'Объём');
      const xParts = displayXRaw.split(/[\s_]+/).map((p) => (n > 10 && p.length > 9 ? `${p.slice(0, 8)}…` : p));
      g += `<text x="${cx}" y="${H - B + 16}" text-anchor="middle" class="at" style="pointer-events:none;font-size:${xLblFont}${s.t === 'total' ? ';font-weight:600;fill:var(--ink)' : ''}" ${opacityAttr}>${xParts.map((t, i) => `<tspan x="${cx}" dy="${i ? 11 : 0}">${esc(t)}</tspan>`).join('')}</text>`;

      if (k < n - 1) {
        g += `<line x1="${x + bw}" x2="${x + sl}" y1="${y(s.e)}" y2="${y(s.e)}" class="cn"/>`;
      }
    });

    // Compact legend under waterfall (categories across all visible years + hatched revenue background)
    const legendParts = [];
    if (stackSegmentsMap && stackSegmentsMap.size) {
      for (const [category, colorIdx] of catColorMap.entries()) {
        legendParts.push(`<span class="svg-chart-leg-item" style="cursor:default"><span class="svg-chart-leg-dot" style="background:${WF_CAT_PALETTE[colorIdx % WF_CAT_PALETTE.length]}"></span><span>${esc(category)}</span></span>`);
      }
      if (res.steps.some((s) => s.t === 'up')) {
        legendParts.push('<span class="svg-chart-leg-item" style="cursor:default"><span class="svg-chart-leg-dot" style="background:#00A87A"></span><span>Рост</span></span>');
      }
      if (res.steps.some((s) => s.t === 'down')) {
        legendParts.push('<span class="svg-chart-leg-item" style="cursor:default"><span class="svg-chart-leg-dot" style="background:#EF5B3F"></span><span>Снижение</span></span>');
      }
    }
    if (showRevenueBg && revBgMap && revBgMap.size) {
      legendParts.push('<span class="svg-chart-leg-item" style="cursor:default"><span class="bi-hatch-swatch" aria-hidden="true"></span><span>Выручка (фон)</span></span>');
    }
    const legendHtml = legendParts.length
      ? `<div class="svg-chart-legend" aria-label="Легенда графика">${legendParts.join('')}</div>`
      : '';

    setSafeHtml(el, `<div class="svg-chart-host"><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto" role="img" aria-label="${esc(label)}">${g}</svg>${legendHtml}</div>
    <table class="sr-only"><caption>${esc(label)}</caption><thead><tr><th scope="col">Показатель</th><th scope="col">${isUnits ? 'Значение, шт' : 'Значение, ₽'}</th></tr></thead><tbody>${res.steps.map((s) => `<tr><td>${esc(s.label)}</td><td>${fmtN(s.v)}</td></tr>`).join('')}</tbody></table>`);

    const exportName = chartId === 'ch1'
      ? 'sparkle_vmpc_ino'
      : (isUnits ? 'sparkle_units_by_category' : (metricLabel === 'Выручка' ? 'sparkle_revenue_by_category' : 'sparkle_profit_by_category'));
    const hostEl = el.querySelector('.svg-chart-host');
    const svgNode = hostEl?.querySelector('svg');
    if (hostEl && svgNode) {
      if (getChartsMod()?.attachPngExportButton) {
        getChartsMod().attachPngExportButton(hostEl, svgNode, exportName, isDark);
      } else {
        loadChartsMod().then((m) => {
          if (m?.attachPngExportButton && hostEl.isConnected && !hostEl.querySelector('.svg-chart-dl-btn')) {
            m.attachPngExportButton(hostEl, svgNode, exportName, isDark);
          }
        });
      }
    }

    $$('.wf-bar', el).forEach((barEl) => {
      const idx = Number(barEl.dataset.idx);
      const stepObj = res.steps[idx];
      barEl.addEventListener('pointerenter', (e) => showWfTooltip(stepObj, baseProfit, e));
      barEl.addEventListener('pointermove', (e) => positionTooltip(e.clientX, e.clientY));
      barEl.addEventListener('pointerleave', hideWfTooltip);
      barEl.addEventListener('focus', () => showWfTooltip(stepObj, baseProfit, barEl));
      barEl.addEventListener('blur', hideWfTooltip);
      barEl.addEventListener('click', () => openWfDrillDown(chartId, idx, stepObj, baseProfit));
      barEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openWfDrillDown(chartId, idx, stepObj, baseProfit);
        }
      });
    });
  }

  function computeSkuElasticityStats(bundle, category, product) {
    const prods = bundle?.elasticity?.products || [];
    const normCat = String(category || '').trim().toLowerCase();
    const normProd = String(product || '').trim().toLowerCase();
    const entry = prods.find((p) => {
      const c = String(p.category || String(p.series_name || '').split('_')[0] || '').trim().toLowerCase();
      const pr = String(p.product || String(p.series_name || '').split('_').slice(1).join('_') || '').trim().toLowerCase();
      return c === normCat && pr === normProd;
    }) || prods.find((p) => {
      const pr = String(p.product || String(p.series_name || '').split('_').slice(1).join('_') || '').trim().toLowerCase();
      return pr === normProd;
    });
    if (!entry || !Array.isArray(entry.points) || !entry.points.length) return null;

    const pts = entry.points.filter((pt) => Number.isFinite(pt.price) && Number.isFinite(pt.volume));
    if (!pts.length) return null;
    const n = pts.length;
    const prices = pts.map((p) => p.price);
    const vols = pts.map((p) => p.volume);
    const avgPrice = prices.reduce((a, b) => a + b, 0) / n;
    const avgVol = vols.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0;
    for (const pt of pts) {
      num += (pt.price - avgPrice) * (pt.volume - avgVol);
      den += (pt.price - avgPrice) ** 2;
    }
    const slope = Math.abs(den) > 1e-9 ? num / den : 0;
    const intercept = avgVol - slope * avgPrice;
    const rawElast = avgVol !== 0 ? slope * (avgPrice / avgVol) : 0;
    const elast = Math.abs(rawElast) < 0.05 ? 0 : rawElast;

    let status = 'Спрос без эффекта цены';
    let regimeKey = 'neutral';
    let advice = 'Цена почти не влияет на объём продаж — приоритет на наличие, сезонность и видимость на полке.';
    if (elast < -1) {
      status = 'Зависимый спрос';
      regimeKey = 'strong';
      advice = 'Покупатели остро реагируют на цену: повышение снижает выручку, лучше работают точечные промо и скидки.';
    } else if (elast < -0.15) {
      status = 'Устойчивый спрос';
      regimeKey = 'stable';
      advice = 'Товар продолжают покупать даже дороже — есть запас для плавного повышения цены и роста прибыли.';
    } else if (elast > 0.15) {
      status = 'Обратный спрос';
      regimeKey = 'atypical';
      advice = 'Объём рос одновременно с ценой — проверьте влияние высокого сезона, дефицита или смены позиционирования.';
    }

    return {
      elast,
      slope,
      intercept,
      status,
      regimeKey,
      advice,
      count: n,
      points: pts,
      minPrice: Math.min(...prices),
      maxPrice: Math.max(...prices),
      avgPrice,
      minVol: Math.min(...vols),
      maxVol: Math.max(...vols),
      avgVol
    };
  }

  function computeSkuSeasonalityStats(bundle, category, product) {
    const sh = bundle?.seasonality?.sales_seasonality;
    const ph = bundle?.seasonality?.prices_seasonality;
    if (!sh?.products?.length) return null;
    const normCat = String(category || '').trim().toLowerCase();
    const normProd = String(product || '').trim().toLowerCase();
    const idx = sh.products.findIndex((pr, i) =>
      String(sh.categories?.[i] || '').trim().toLowerCase() === normCat &&
      String(pr || '').trim().toLowerCase() === normProd
    );
    if (idx < 0) return null;
    const months = sh.months || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const sRow = sh.matrix?.[idx] || [];
    const pRow = ph?.matrix?.[idx] || [];
    let maxS = -Infinity, maxSM = null, minS = Infinity, minSM = null;
    sRow.forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      if (v > maxS) { maxS = v; maxSM = months[i]; }
      if (v < minS) { minS = v; minSM = months[i]; }
    });
    let maxP = -Infinity, maxPM = null, minP = Infinity, minPM = null;
    pRow.forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      if (v > maxP) { maxP = v; maxPM = months[i]; }
      if (v < minP) { minP = v; minPM = months[i]; }
    });
    return { months, sRow, pRow, maxS, maxSM, minS, minSM, maxP, maxPM, minP, minPM };
  }

  function buildSmoothSvgPath(pts) {
    if (!pts.length) return '';
    if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const c1x = p1.x + (p2.x - p0.x) / 6;
      const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6;
      const c2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
    return d;
  }

  function buildSeasonalityDrillSvg(seas, primaryMetric = 'sales') {
    const isPricesPrimary = primaryMetric === 'prices';
    const months = seas.months || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const primaryRaw = isPricesPrimary ? (seas.pRow || []) : (seas.sRow || []);
    const secondaryRaw = isPricesPrimary ? (seas.sRow || []) : (seas.pRow || []);
    const allVals = [...primaryRaw, ...secondaryRaw, 1.0].filter(Number.isFinite);
    if (allVals.length < 2) return '';

    const minRaw = Math.min(...allVals);
    const maxRaw = Math.max(...allVals);
    const pad = Math.max(0.06, (maxRaw - minRaw) * 0.14);
    const yMin = Math.max(0, Math.floor((minRaw - pad) * 20) / 20);
    const yMax = Math.ceil((maxRaw + pad) * 20) / 20;

    const W = 740, H = 152;
    const ml = 38, mr = 14, mt = 14, mb = 24;
    const pw = W - ml - mr, ph = H - mt - mb;
    const xAt = (i) => ml + (months.length > 1 ? (i / (months.length - 1)) * pw : pw / 2);
    const yAt = (v) => mt + ph - ((v - yMin) / Math.max(1e-6, yMax - yMin)) * ph;

    const primPts = [];
    const secPts = [];
    months.forEach((m, i) => {
      if (Number.isFinite(primaryRaw[i])) primPts.push({ x: xAt(i), y: yAt(primaryRaw[i]), v: primaryRaw[i], m });
      if (Number.isFinite(secondaryRaw[i])) secPts.push({ x: xAt(i), y: yAt(secondaryRaw[i]), v: secondaryRaw[i], m });
    });

    const primPath = buildSmoothSvgPath(primPts);
    const secPath = buildSmoothSvgPath(secPts);
    const baseBottomY = (mt + ph).toFixed(1);
    const areaPath = primPts.length > 1
      ? `${primPath} L ${primPts[primPts.length - 1].x.toFixed(1)} ${baseBottomY} L ${primPts[0].x.toFixed(1)} ${baseBottomY} Z`
      : '';
    const yOne = yAt(1.0);
    const primColor = isPricesPrimary ? '#4F46E5' : '#15803D';
    const secColor = '#64748B';
    const gradId = `seasGrad_${isPricesPrimary ? 'p' : 's'}`;

    const yTicks = [yMin, 1.0, yMax].filter((v, i, a) => i === 0 || Math.abs(v - a[i - 1]) > 0.04);
    const maxPrim = primPts.reduce((b, p) => (!b || p.v > b.v ? p : b), null);
    const minPrim = primPts.reduce((b, p) => (!b || p.v < b.v ? p : b), null);

    return `
      <section class="drill-section seas-drill-box">
        <div class="drill-section-hd">
          <span class="drill-section-title">Сезонный профиль по месяцам (индекс к среднему)</span>
          <span class="seas-drill-leg">
            <span class="seas-drill-leg-item">
              <svg width="16" height="8" viewBox="0 0 16 8" aria-hidden="true"><line x1="0" y1="4" x2="16" y2="4" stroke="${primColor}" stroke-width="2.2" stroke-linecap="round"/></svg>
              <span>${isPricesPrimary ? 'Цены' : 'Продажи'}</span>
            </span>
            ${secPts.length > 1 ? `
              <span class="seas-drill-leg-item">
                <svg width="16" height="8" viewBox="0 0 16 8" aria-hidden="true"><line x1="0" y1="4" x2="16" y2="4" stroke="${secColor}" stroke-width="1.75" stroke-dasharray="4 3"/></svg>
                <span>${isPricesPrimary ? 'Продажи' : 'Цены'}</span>
              </span>` : ''}
          </span>
        </div>
        <svg class="seas-drill-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="График сезонности продаж и цен по месяцам">
          <defs>
            <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="${primColor}" stop-opacity="0.20"/>
              <stop offset="100%" stop-color="${primColor}" stop-opacity="0.01"/>
            </linearGradient>
          </defs>
          <line x1="${ml}" y1="${yOne.toFixed(1)}" x2="${W - mr}" y2="${yOne.toFixed(1)}" stroke="currentColor" stroke-opacity="0.22" stroke-width="1" stroke-dasharray="3 3"/>
          ${yTicks.map((t) => `<text x="${ml - 6}" y="${(yAt(t) + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.58">${t.toFixed(2)}</text>`).join('')}
          ${months.map((m, i) => `<text x="${xAt(i).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="currentColor" fill-opacity="0.65">${fmtRuMonth(m)}</text>`).join('')}
          ${areaPath ? `<path d="${areaPath}" fill="url(#${gradId})"/>` : ''}
          ${secPath ? `<path d="${secPath}" fill="none" stroke="${secColor}" stroke-width="1.75" stroke-dasharray="5 4" stroke-linecap="round"/>` : ''}
          ${primPath ? `<path d="${primPath}" fill="none" stroke="${primColor}" stroke-width="2.2" stroke-linecap="round"/>` : ''}
          ${maxPrim ? `<circle cx="${maxPrim.x.toFixed(1)}" cy="${maxPrim.y.toFixed(1)}" r="3.5" fill="${primColor}" stroke="var(--sf)" stroke-width="1.5"/>` : ''}
          ${minPrim && minPrim !== maxPrim ? `<circle cx="${minPrim.x.toFixed(1)}" cy="${minPrim.y.toFixed(1)}" r="3.5" fill="#B91C1C" stroke="var(--sf)" stroke-width="1.5"/>` : ''}
        </svg>
      </section>`;
  }

  function showSkuDrill(item, opts = {}) {
    if (!skuDrill || !item) return;
    const bundle = getCurrentDataset();
    const source = opts.source || 'margin';
    const profit = (item.sales_rub || 0) - (item.costs_rub || 0);
    const quad = getQuadrantMeta(item.quadrant);
    const mmYearNum = bundle?.marg_map?.year || null;
    const mmYear = mmYearNum ? `${mmYearNum} г.` : '';
    const elastYear = bundle?.elasticity?.year ? `${bundle.elasticity.year} г.` : mmYear;
    const periodRange = getBundleYearRange(bundle);
    const elast = computeSkuElasticityStats(bundle, item.category, item.product);
    const seas = computeSkuSeasonalityStats(bundle, item.category, item.product);

    // Pull SKU YoY and monthly time-series for rich context (why this value / dynamics)
    const allTs = aggregateSkuTimeSeries(bundle);
    const skuTs = allTs.find(
      (s) =>
        s.category.toLowerCase() === String(item.category || '').toLowerCase() &&
        s.product.toLowerCase() === String(item.product || '').toLowerCase()
    ) || null;
    const tsYears = skuTs ? [...skuTs.byYear.keys()].sort((a, b) => a - b) : [];
    const lastYr = mmYearNum || tsYears[tsYears.length - 1];
    const prevYr = lastYr != null ? tsYears.filter((y) => y < lastYr).pop() : null;
    const curY = skuTs?.byYear.get(lastYr) || null;
    const prevY = prevYr != null ? skuTs?.byYear.get(prevYr) : null;
    const dRev = curY && prevY ? curY.rev - prevY.rev : NaN;
    const dProf = curY && prevY ? curY.prof - prevY.prof : NaN;
    const dMarg = curY && prevY ? curY.margPct - prevY.margPct : NaN;

    const titlePrefix = source === 'elasticity'
      ? 'Эластичность'
      : source === 'seasonality'
        ? 'Сезонность'
        : source === 'dynamics'
          ? 'Динамика'
          : 'Карточка SKU';
    const titlePeriod = source === 'elasticity'
      ? (elastYear || periodRange)
      : (source === 'seasonality' || source === 'dynamics' ? periodRange : mmYear);
    $('#sku-drill-title').textContent = `${titlePrefix}: ${item.category} · ${item.product}${titlePeriod ? ` (${titlePeriod})` : ''}`;

    const finMetaStrip = `
      <div class="drill-meta-strip">
        <span>Итог ${esc(mmYear || '')}: <b>${formatKpiRub(item.sales_rub)}</b> выручка · <b>${formatKpiRub(profit)}</b> прибыль · <b>${(item.margin_pct || 0).toFixed(1)}%</b> маржа</span>
        <span>Квадрант: <span class="drill-quad-pill is-${esc(item.quadrant || '')}">${esc(quad.label)}</span></span>
      </div>`;

    let html = '';

    if (source === 'elasticity' && elast) {
      const eFmt = `E ≈ ${elast.elast < 0 ? '−' + Math.abs(elast.elast).toFixed(1) : elast.elast.toFixed(1)}`;
      const eCls = elast.regimeKey === 'stable' ? 'drill-pos' : (elast.regimeKey === 'strong' ? 'drill-neg' : '');
      const eCardTint = elast.regimeKey === 'stable' ? ' is-pos' : (elast.regimeKey === 'strong' ? ' is-neg' : '');
      const unitCost = elast.avgPrice * (1 - (item.margin_pct || 0) / 100);
      const fmtRuRows = (cnt) => {
        const m10 = cnt % 10, m100 = cnt % 100;
        if (m10 === 1 && m100 !== 11) return `${cnt} строка`;
        if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return `${cnt} строки`;
        return `${cnt} строк`;
      };
      const sortedPts = [...(elast.points || [])].sort((a, b) => a.price - b.price);
      const totalN = sortedPts.length;
      const k = Math.max(1, Math.round(totalN * 0.1));
      const midStart = Math.max(0, Math.floor((totalN - k) / 2));
      const bandDefs = [
        { subLbl: 'верхние 10%', rows: sortedPts.slice(Math.max(0, totalN - k)), isAvg: false },
        { subLbl: 'средние 10%', rows: sortedPts.slice(midStart, midStart + k), isAvg: true },
        { subLbl: 'нижние 10%', rows: sortedPts.slice(0, k), isAvg: false },
      ];
      const levels = bandDefs.map((b) => {
        const rows = b.rows.length ? b.rows : sortedPts;
        const cnt = rows.length;
        const pMin = Math.round(rows[0].price);
        const pMax = Math.round(rows[cnt - 1].price);
        const priceRange = pMin === pMax ? fmtN(pMin) : `${fmtN(pMin)}–${fmtN(pMax)}`;
        let sumVol = 0, sumRev = 0, sumProf = 0, vMin = Infinity, vMax = -Infinity;
        for (const pt of rows) {
          sumVol += pt.volume;
          const r = pt.price * pt.volume;
          sumRev += r;
          sumProf += (pt.price - unitCost) * pt.volume;
          if (pt.volume < vMin) vMin = pt.volume;
          if (pt.volume > vMax) vMax = pt.volume;
        }
        const vol = cnt ? sumVol / cnt : 0;
        const rev = cnt ? sumRev / cnt : 0;
        const prof = cnt ? sumProf / cnt : 0;
        const marg = rev > 0 ? (prof / rev) * 100 : 0;
        const vMinR = Math.round(vMin), vMaxR = Math.round(vMax);
        const volRange = vMinR === vMaxR ? fmtN(vMinR) : `${fmtN(vMinR)}–${fmtN(vMaxR)}`;
        return { subLbl: b.subLbl, cnt, priceRange, vol, volRange, rev, prof, marg, isAvg: b.isAvg };
      });
      const elScale = pickTableRubScale(levels.flatMap((l) => [l.rev, l.prof]));
      const periodPerLbl = (totalN >= 250 && totalN <= 366)
        ? `в среднем за 1 день · всего ${fmtRuRows(totalN)}`
        : (totalN >= 48 && totalN <= 53)
          ? `в среднем за 1 неделю · всего ${fmtRuRows(totalN)}`
          : (totalN >= 10 && totalN <= 12)
            ? `в среднем за 1 месяц · всего ${fmtRuRows(totalN)}`
            : `в среднем на 1 строку файла · всего ${fmtRuRows(totalN)}`;
      html = `
        <div class="drill-kpi-row">
          <div class="drill-kpi drill-kpi--primary${eCardTint}">
            <span class="drill-kpi-lbl">Коэффициент E <button type="button" class="bi-help-btn bi-help-btn-xs" popovertarget="elast-help-pop" aria-label="Как читать коэффициент E" title="Как читать коэффициент E">?</button></span>
            <div class="drill-kpi-val ${eCls}">${eFmt}</div>
            <span class="drill-kpi-sub">${esc(elast.status)}</span>
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Выручка (${esc(elastYear || mmYear || '')})</span>
            <div class="drill-kpi-val">${formatKpiRub(item.sales_rub)}</div>
            <span class="drill-kpi-sub">Группа карты: ${esc(quad.label)}</span>
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Прибыль (${esc(elastYear || mmYear || '')})</span>
            <div class="drill-kpi-val">${formatKpiRub(profit)}</div>
            <span class="drill-kpi-sub">Маржа ${(item.margin_pct || 0).toFixed(1)}%</span>
          </div>
        </div>
        ${renderDrillSection(
          'Экономика по диапазонам цен',
          periodPerLbl,
          `<table class="tbl drill-tbl">
            <thead>
              <tr>
                <th scope="col">Диапазон цен, ₽</th>
                <th scope="col" class="num">Продажи (ср. / мин–макс), шт</th>
                <th scope="col" class="num">Выручка, ${elScale.unit}</th>
                <th scope="col" class="num">Маржа, %</th>
                <th scope="col" class="num">Прибыль, ${elScale.unit}</th>
              </tr>
            </thead>
            <tbody>
              ${levels.map((l) => `
                <tr${l.isAvg ? ' class="drill-row-avg"' : ''}>
                  <td>${l.isAvg ? `<b>${l.priceRange}</b>` : l.priceRange}<span class="drill-cell-sub">${l.subLbl} · ${fmtRuRows(l.cnt)}</span></td>
                  <td class="num">${fmtN(Math.round(l.vol))}<span class="drill-cell-sub">${l.volRange}</span></td>
                  <td class="num">${fmtTblRub(l.rev, elScale)}</td>
                  <td class="num">${l.marg.toFixed(1)}</td>
                  <td class="num">${fmtTblRub(l.prof, elScale)}</td>
                </tr>`).join('')}
            </tbody>
          </table>`,
          false
        )}
        <div class="drill-note" style="margin-top:0.875rem;margin-bottom:0">
          <div class="drill-note-line"><span class="drill-note-lbl">Что делать:</span> ${esc(elast.advice)}</div>
          <div class="drill-note-line"><span class="drill-note-lbl">Учитывайте рынок:</span> Продажи могут зависеть не только от вашей цены, но и от разницы между вашей ценой и ценами конкурентов.</div>
        </div>`;
    } else if (source === 'seasonality' && seas && Number.isFinite(seas.maxS)) {
      const ampPp = Math.round((seas.maxS - seas.minS) * 100);
      const seasMetric = opts.seasMetric || 'sales';
      const seasChartHtml = buildSeasonalityDrillSvg(seas, seasMetric);
      html = `
        <div class="drill-kpi-row">
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Пик продаж</span>
            <div class="drill-kpi-val drill-pos">${fmtRuMonth(seas.maxSM)} · ×${seas.maxS.toFixed(2)}</div>
            <span class="drill-kpi-sub">+${Math.round((seas.maxS - 1) * 100)}% к годовой норме</span>
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Спад продаж</span>
            <div class="drill-kpi-val drill-neg">${fmtRuMonth(seas.minSM)} · ×${seas.minS.toFixed(2)}</div>
            <span class="drill-kpi-sub">${Math.round((seas.minS - 1) * 100)}% к годовой норме</span>
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Макс. цена</span>
            <div class="drill-kpi-val">${seas.maxPM != null ? `${fmtRuMonth(seas.maxPM)} · ×${seas.maxP.toFixed(2)}` : '—'}</div>
            ${seas.maxPM != null ? `<span class="drill-kpi-sub">+${Math.round((seas.maxP - 1) * 100)}% к средней</span>` : ''}
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Промо / мин. цена</span>
            <div class="drill-kpi-val">${seas.minPM != null ? `${fmtRuMonth(seas.minPM)} · ×${seas.minP.toFixed(2)}` : '—'}</div>
            ${seas.minPM != null ? `<span class="drill-kpi-sub">${Math.round((seas.minP - 1) * 100)}% к средней</span>` : ''}
          </div>
        </div>
        ${seasChartHtml}
        <div class="drill-note">
          <div class="drill-note-line">Амплитуда спроса по году: <b>${ampPp} п.п.</b> (${fmtRuMonth(seas.minSM)} → ${fmtRuMonth(seas.maxSM)}). Планируйте запасы к ${fmtRuMonthTo(seas.maxSM)} и поддерживайте спрос акциями в ${fmtRuMonthIn(seas.minSM)}.</div>
        </div>
        ${finMetaStrip}`;
    } else if (source === 'dynamics' && skuTs && tsYears.length) {
      const pts = skuTs.points.filter((p) => matchesYearFilter(p.year));
      const avgMonthly = pts.length ? pts.reduce((a, p) => a + p.rev, 0) / pts.length : NaN;
      const peakPt = pts.reduce((best, p) => (!best || p.rev > best.rev ? p : best), null);
      const lowPt = pts.reduce((best, p) => (!best || p.rev < best.rev ? p : best), null);
      const yrRows = tsYears.filter((y) => matchesYearFilter(y)).map((y, idx, arr) => {
        const a = skuTs.byYear.get(y);
        const prevA = idx > 0 ? skuTs.byYear.get(arr[idx - 1]) : null;
        return {
          year: y,
          rev: a.rev,
          prof: a.prof,
          marg: a.margPct,
          dRev: prevA ? a.rev - prevA.rev : NaN,
        };
      });
      const tScale = pickTableRubScale(yrRows.flatMap((r) => [r.rev, r.prof, r.dRev]));
      html = `
        <div class="drill-kpi-row">
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Выручка (${lastYr} г.)</span>
            <div class="drill-kpi-val">${formatKpiRub(curY ? curY.rev : item.sales_rub)}</div>
            ${Number.isFinite(dRev) ? `<span class="drill-kpi-sub ${deltaCls(dRev, false, 0.5)}">${fmtSignedRub(dRev)} к ${prevYr} г.</span>` : ''}
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Среднемесячная</span>
            <div class="drill-kpi-val">${Number.isFinite(avgMonthly) ? formatKpiRub(avgMonthly) : '—'}</div>
            ${periodRange ? `<span class="drill-kpi-sub">за ${esc(periodRange)}</span>` : ''}
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Пиковый месяц</span>
            <div class="drill-kpi-val drill-pos">${peakPt ? `${fmtRuMonth(peakPt.month)} ${peakPt.year}` : '—'}</div>
            ${peakPt ? `<span class="drill-kpi-sub">${formatKpiRub(peakPt.rev)}</span>` : ''}
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Слабый месяц</span>
            <div class="drill-kpi-val drill-neg">${lowPt ? `${fmtRuMonth(lowPt.month)} ${lowPt.year}` : '—'}</div>
            ${lowPt ? `<span class="drill-kpi-sub">${formatKpiRub(lowPt.rev)}</span>` : ''}
          </div>
        </div>
        ${renderDrillSection(
          'Динамика по годам',
          `${yrRows.length} г. · ${tScale.unit}`,
          `<table class="tbl drill-tbl">
            <thead><tr><th scope="col">Год</th><th scope="col" class="num">Выручка (Δ), ${tScale.unit}</th><th scope="col" class="num">Прибыль, ${tScale.unit}</th><th scope="col" class="num">Маржа, %</th></tr></thead>
            <tbody>
              ${yrRows.map((r) => `<tr><td><b>${r.year}</b></td><td class="num">${fmtValWithSupDelta(fmtTblRub(r.rev, tScale), r.dRev, fmtTblRub(r.dRev, tScale, true), false, 0.5)}</td><td class="num">${fmtTblRub(r.prof, tScale)}</td><td class="num">${r.marg.toFixed(1)}</td></tr>`).join('')}
            </tbody>
          </table>`,
          false
        )}`;
    } else {
      // Margin Map drill-down: explain WHY in this quadrant vs portfolio midpoints + YoY dynamics + action
      const allMm = bundle?.marg_map?.items || [];
      const allMs = allMm.map((it) => Number(it.margin_pct)).filter(Number.isFinite);
      const allSs = allMm.map((it) => Number(it.sales_rub)).filter(Number.isFinite);
      const midM = Number.isFinite(bundle?.marg_map?.mid_margin)
        ? bundle.marg_map.mid_margin
        : (allMs.length ? (Math.min(...allMs) + Math.max(...allMs)) / 2 : NaN);
      const midS = Number.isFinite(bundle?.marg_map?.mid_sales)
        ? bundle.marg_map.mid_sales
        : (allSs.length ? (Math.min(...allSs) + Math.max(...allSs)) / 2 : NaN);
      const mDiff = Number.isFinite(midM) ? (item.margin_pct || 0) - midM : NaN;
      const sDiffPct = Number.isFinite(midS) && midS > 0 ? (((item.sales_rub || 0) - midS) / midS) * 100 : NaN;
      const whyParts = [];
      if (Number.isFinite(sDiffPct)) {
        const sWord = sDiffPct >= 0 ? 'выше' : 'ниже';
        whyParts.push(`выручка ${sWord} середины карты (${formatKpiRub(item.sales_rub)} при пороге ${formatKpiRub(midS)})`);
      }
      if (Number.isFinite(mDiff)) {
        const mWord = Math.abs(mDiff) < 0.5 ? (mDiff >= 0 ? 'чуть выше' : 'чуть ниже') : (mDiff >= 0 ? 'выше' : 'ниже');
        whyParts.push(`маржа ${mWord} середины (${(item.margin_pct || 0).toFixed(1)}% при пороге ${midM.toFixed(1)}%)`);
      }

      html = `
        <div class="drill-kpi-row">
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Выручка</span>
            <div class="drill-kpi-val">${formatKpiRub(item.sales_rub)}</div>
            ${Number.isFinite(dRev) ? `<span class="drill-kpi-sub ${deltaCls(dRev, false, 0.5)}">${fmtSignedRub(dRev)} к ${prevYr} г.</span>` : ''}
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Прибыль</span>
            <div class="drill-kpi-val">${formatKpiRub(profit)}</div>
            ${Number.isFinite(dProf) ? `<span class="drill-kpi-sub ${deltaCls(dProf, false, 0.5)}">${fmtSignedRub(dProf)} к ${prevYr} г.</span>` : ''}
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Маржинальность</span>
            <div class="drill-kpi-val">${(item.margin_pct || 0).toFixed(1)}%</div>
            ${Number.isFinite(dMarg) ? `<span class="drill-kpi-sub ${deltaCls(dMarg)}">${fmtSignedPp(dMarg)} к ${prevYr} г.</span>` : ''}
          </div>
          <div class="drill-kpi">
            <span class="drill-kpi-lbl">Квадрант</span>
            <div class="drill-kpi-val"><span class="drill-quad-pill is-${esc(item.quadrant || '')}">${esc(quad.label)}</span></div>
            <span class="drill-kpi-sub">по порогам карты</span>
          </div>
        </div>
        <div class="drill-note">
          ${whyParts.length ? `<div class="drill-note-line"><span class="drill-note-lbl">Почему здесь:</span> ${esc(whyParts.join('; '))}.</div>` : ''}
          <div class="drill-note-line"><span class="drill-note-lbl">Что делать:</span> ${esc(quad.advice)}</div>
        </div>
        ${elast ? `
          <div class="drill-meta-strip">
            <span class="drill-meta-group"><span>Эластичность: <b>E ≈ ${elast.elast < 0 ? '−' + Math.abs(elast.elast).toFixed(1) : elast.elast.toFixed(1)}</b> · ${esc(elast.status)}</span><button type="button" class="bi-help-btn bi-help-btn-xs" popovertarget="elast-help-pop" aria-label="Как читать коэффициент E" title="Как читать коэффициент E">?</button></span>
            <span>Ср. цена: <b>${fmtN(elast.avgPrice)} ₽</b> (${fmtN(elast.minPrice)}–${fmtN(elast.maxPrice)} ₽)</span>
          </div>` : ''}`;
    }

    setSafeHtml($('#sku-drill-body'), html);
    syncDrillOverlayLeft();
    skuDrill.hidden = false;
  }

  /* ==========================================================================
     Dashboard Data Coordination
     ========================================================================== */
  async function ensureDashboardDataAndRender() {
    loadChartsMod();
    await analyticsDiskRestorePromise;
    let bundle = getCurrentDataset();

    if (!bundle) {
      if (analyticsExplicitlyCleared) {
        syncAnalyticsView();
        renderDashboardEmptyState();
        return;
      }
      try {
        const smp = SAMPLES[0];
        const [, bytes, replyText] = await Promise.all([
          ensureWasmLazy(),
          fetchSampleAsUint8Array(smp.url),
          smp.reply ? fetch(smp.reply).then((r) => (r.ok ? r.text() : '')).catch(() => '') : Promise.resolve('')
        ]);
        bundle = await processExcelData(bytes, smp.name);
        currentAiComment = replyText || buildQuickSummaryFromMarginMap(bundle);
        bundle.ai_comment = currentAiComment;
        currentDatasetKey = '0';
      } catch (e) {
        console.warn('[Dashboard] Wasm live sample init fallback:', e);
        bundle = await fetchPrecomputedDemo('assets/samples/demo_test_data_fixed.json');
        setCurrentDataset(bundle, 'demo_test_data_fixed.json');
        currentDatasetKey = '0';
      }
    }

    syncDatasetSelectOptions(getCurrentFileName(), currentDatasetKey);
    populateCategoryFilter(bundle);
    syncAnalyticsView();
    renderDashboardAll(true);
  }

  function formatKpiRub(v) {
    if (!Number.isFinite(v)) return '—';
    if (currentScaleMode === 'rub') return `${fmtN(v)} ₽`;
    const a = Math.abs(v);
    if (a >= 1e9) return `${(v / 1e9).toFixed(2)} млрд ₽`;
    if (a >= 1e6) return `${(v / 1e6).toFixed(1)} млн ₽`;
    if (a >= 1e3) return `${Math.round(v / 1e3)} тыс ₽`;
    return `${Math.round(v)} ₽`;
  }

  function renderDashboardKpiStrip(bundle) {
    if (!bundle) return;
    const vmpc = bundle.vmpc || bundle.fig_vmpc;
    const selYears = allAvailableYears.filter((y) => matchesYearFilter(y)).sort((a, b) => a - b);
    let currYear = Number(vmpc?.curr_year);
    let prevYear = Number(vmpc?.prev_year);
    if (!Number.isFinite(currYear) && allAvailableYears.length > 0) {
      currYear = allAvailableYears[allAvailableYears.length - 1];
      prevYear = allAvailableYears.length >= 2 ? allAvailableYears[allAvailableYears.length - 2] : NaN;
    }
    if (currentYearFilter !== 'all') {
      if (selYears.length >= 2) {
        currYear = selYears[selYears.length - 1];
        prevYear = selYears[selYears.length - 2];
      } else if (selYears.length === 1) {
        currYear = selYears[0];
        const idx = allAvailableYears.indexOf(currYear);
        prevYear = idx > 0 ? allAvailableYears[idx - 1] : NaN;
      } else {
        currYear = NaN;
        prevYear = NaN;
      }
    }
    const yrLbl = Number.isFinite(currYear)
      ? (Number.isFinite(prevYear) ? `${currYear} к ${prevYear}` : String(currYear))
      : '';
    ['#dk-yr-1', '#dk-yr-2', '#dk-yr-3', '#dk-yr-4'].forEach((sel) => {
      const el = $(sel);
      if (el) el.textContent = yrLbl;
    });

    // Compute filtered Revenue & Profit for prevYear and currYear from time_series
    const tsSeries = bundle.time_series?.series || [];
    let prevRev = 0, currRev = 0, prevProf = 0, currProf = 0;
    let hasPrev = false, hasCurr = false;

    for (const s of tsSeries) {
      const cat = s.category || String(s.series_name || '').split('_')[0];
      if (!matchesCatFilter(cat) || !matchesSkuFilter(s.series_name)) continue;
      for (const pt of (s.points || [])) {
        if (!Number.isFinite(pt.sales_rub)) continue;
        const pVal = Number.isFinite(pt.margin_pct) ? pt.sales_rub * (pt.margin_pct / 100) : 0;
        if (pt.year === prevYear) { prevRev += pt.sales_rub; prevProf += pVal; hasPrev = true; }
        else if (pt.year === currYear) { currRev += pt.sales_rub; currProf += pVal; hasCurr = true; }
      }
    }

    // Fallback to vmpc totals when showing all years, categories and SKUs (only if VMPC computed non-zero profit)
    if (
      currentYearFilter === 'all' &&
      currentCatFilter === 'all' &&
      currentSkuFilter === 'all' &&
      Number.isFinite(vmpc?.prev_profit) &&
      Number.isFinite(vmpc?.curr_profit) &&
      (vmpc.prev_profit !== 0 || vmpc.curr_profit !== 0)
    ) {
      prevProf = vmpc.prev_profit;
      currProf = vmpc.curr_profit;
    }

    const prevCost = hasPrev ? (prevRev - prevProf) : NaN;
    const currCost = hasCurr ? (currRev - currProf) : NaN;
    const prevMarg = hasPrev && prevRev > 0 ? (prevProf / prevRev) * 100 : NaN;
    const currMarg = hasCurr && currRev > 0 ? (currProf / currRev) * 100 : NaN;

    const setKpi = (valSel, deltaSel, currVal, prevVal, isPct = false, invert = false) => {
      const vEl = $(valSel);
      const dEl = $(deltaSel);
      if (vEl) vEl.textContent = Number.isFinite(currVal) ? (isPct ? `${currVal.toFixed(1)}%` : formatKpiRub(currVal)) : '—';
      if (!dEl) return;
      if (!Number.isFinite(currVal) || !Number.isFinite(prevVal)) {
        dEl.textContent = '—';
        dEl.className = 'dash-kpi-delta';
        return;
      }
      const diff = currVal - prevVal;
      const arrow = diff > 0 ? '▲' : diff < 0 ? '▼' : '•';
      const sign = diff > 0 ? '+' : '';
      let cls = 'dash-kpi-delta';
      if (diff > 0) cls += invert ? ' is-neg' : ' is-pos';
      else if (diff < 0) cls += invert ? ' is-pos' : ' is-neg';
      if (isPct) {
        dEl.textContent = `${arrow} ${sign}${diff.toFixed(1)} п.п.`;
      } else {
        const pct = prevVal !== 0 ? (diff / Math.abs(prevVal)) * 100 : null;
        const pctStr = pct !== null && Number.isFinite(pct) ? ` (${sign}${pct.toFixed(1)}%)` : '';
        dEl.textContent = `${arrow} ${sign}${formatKpiRub(diff)}${pctStr}`;
      }
      dEl.className = cls;
    };

    setKpi('#dk-rev', '#dk-rev-d', hasCurr ? currRev : NaN, hasPrev ? prevRev : NaN, false, false);
    setKpi('#dk-cost', '#dk-cost-d', currCost, prevCost, false, true);
    setKpi('#dk-prof', '#dk-prof-d', hasCurr ? currProf : NaN, hasPrev ? prevProf : NaN, false, false);
    setKpi('#dk-marg', '#dk-marg-d', currMarg, prevMarg, true, false);
  }

  function openSkuDrillByKey(category, product, source = 'margin', extraOpts = {}) {
    const bundle = getCurrentDataset();
    if (!product && category) {
      // Category-level click from aggregated Dynamics chart -> filter to that category
      currentCatFilter = new Set([category]);
      renderBiCatPopover();
      renderBiSkuPopover(biSkuSearch?.value || '');
      updateBiFilterBadges();
      renderDashboardAll(false);
      toast(`Применён фильтр по категории: ${category}`);
      return;
    }
    const items = bundle?.marg_map?.items || [];
    const normCat = String(category || '').trim().toLowerCase();
    const normProd = String(product || '').trim().toLowerCase();
    const found = items.find((it) =>
      String(it.category || '').trim().toLowerCase() === normCat &&
      String(it.product || '').trim().toLowerCase() === normProd
    ) || items.find((it) =>
      String(it.product || '').trim().toLowerCase() === normProd
    );
    if (found) {
      showSkuDrill(found, { source, ...extraOpts });
    } else {
      toast(`Детализация для ${category} · ${product} недоступна в товарной матрице`);
    }
  }

  function renderDashboardAll(forceThemeRefresh = false) {
    const bundle = getCurrentDataset();
    if (!bundle) return;
    setDashboardEmptyChrome(false);
    renderDashboardKpiStrip(bundle);
    const activeTabBtn = $('#tabs [aria-selected="true"]');
    const activeIdx = activeTabBtn ? Number(activeTabBtn.dataset.t) : 0;
    renderDashboardTab(activeIdx, forceThemeRefresh);
  }

  function formatSimpleMd(md) {
    if (!md) return '';
    return esc(md)
      .replace(/^######\s+(.*)$/gm, '<h4>$1</h4>')
      .replace(/^###\s+(.*)$/gm, '<h4>$1</h4>')
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\n\n/g, '</p><p>')
      .replace(/\n/g, '<br>');
  }

  function renderDashboardTab(tabIdx) {
    const bundle = getCurrentDataset();
    if (!bundle) return;

    if (biRevBgBtn) biRevBgBtn.hidden = tabIdx !== 0;
    if (biLabelsBtn) {
      biLabelsBtn.hidden = tabIdx > 1;
      biLabelsBtn.setAttribute('aria-pressed', String(tabIdx === 1 ? showTab2Labels : showChartLabels));
    }

    const isDark = isDarkMode();

    if (tabIdx === 0) {
      const {
        byYear: revByYear,
        byYearCat: revByYearCat,
        profitByYear,
        profitByYearCat,
        unitsByYear,
        unitsByYearCat,
      } = computeYearlyRevenueMap(bundle, currentCatFilter, currentSkuFilter);
      const isAnyBiFilterActive =
        currentYearFilter !== 'all' || currentCatFilter !== 'all' || currentSkuFilter !== 'all';

      let vmpc = bundle.vmpc || bundle.fig_vmpc;
      let vmpcFilterError = (!vmpc && bundle.vmpc_notice) ? bundle.vmpc_notice : null;
      if (isAnyBiFilterActive) {
        const yArg = currentYearFilter === 'all' ? 'all' : [...currentYearFilter];
        const cArg = currentCatFilter === 'all' ? 'all' : [...currentCatFilter];
        const sArg = currentSkuFilter === 'all' ? 'all' : [...currentSkuFilter];
        const filtRes = runWasmVmpcFiltered(yArg, cArg, sArg);
        if (filtRes.ok && filtRes.data) {
          vmpc = filtRes.data;
        } else {
          vmpc = null;
          vmpcFilterError = filtRes.error || 'Недостаточно данных для факторного анализа (нужно минимум 2 года).';
        }
      }

      const ch1El = $('#ch1');
      const hasVmpcValues = Boolean(vmpc?.waterfall_items?.some((it) => Math.abs(Number(it.value) || 0) > 1e-6));
      activeVmpcSnapshot = hasVmpcValues ? vmpc : null;
      if (vmpc?.waterfall_items && hasVmpcValues) {
        const vmpcSub = isAnyBiFilterActive
          ? `${vmpc.prev_year} → ${vmpc.curr_year} · С учётом активных фильтров`
          : `${vmpc.prev_year} → ${vmpc.curr_year} · Клик по столбцу раскрывает детали`;
        $('#vmpc-years-lbl').textContent = vmpcSub;
        drawSvgWaterfall(ch1El, vmpc.waterfall_items, `Факторный анализ прибыли, ${vmpc.prev_year} и ${vmpc.curr_year}`, 'ch1', {
          revBgMap: revByYear,
          metricLabel: 'Прибыль'
        });
      } else if ((vmpcFilterError || (vmpc?.waterfall_items && !hasVmpcValues)) && ch1El) {
        const errMsg = vmpcFilterError || 'Для факторного анализа прибыли укажите «Выручка (руб.)» и «Затраты (руб.)» (или цену и себестоимость за шт.).';
        const isUnitsErr = /шт|объ[её]м/i.test(String(errMsg));
        const isFinErr = /выручк|затрат|прибыл/i.test(String(errMsg));
        $('#vmpc-years-lbl').textContent = isUnitsErr
          ? 'Нет данных об объёмах продаж (шт)'
          : (isFinErr ? 'Нет данных о выручке или затратах' : 'Требуется минимум 2 года с данными');
        const empty = document.createElement('div');
        empty.className = 'svg-chart-empty';
        empty.textContent = errMsg;
        ch1El.replaceChildren(empty);
      } else if (vmpc?.data?.[0]) {
        const tr = vmpc.data[0];
        const itemsList = (tr.x || []).map((lbl, i) => ({ label: lbl, value: tr.y[i], measure: tr.measure[i] }));
        drawSvgWaterfall(ch1El, itemsList, 'Факторный анализ прибыли', 'ch1', { revBgMap: revByYear, metricLabel: 'Прибыль' });
      }

      const pb = bundle.profit_bars || bundle.fig_profit_bars;
      const ch2Title = $('#ch2-title');
      const isCatOrSkuFiltered = currentCatFilter !== 'all' || currentSkuFilter !== 'all';
      syncCh2TopStepperUi();
      const fmtYrsLbl = (arr) => {
        const nums = arr.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
        if (!nums.length) return '';
        if (nums.length === 1) return `${nums[0]} г.`;
        const contiguous = nums.every((y, i) => i === 0 || y === nums[i - 1] + 1);
        return contiguous ? `${nums[0]}–${nums[nums.length - 1]} гг.` : `${nums.join(', ')} гг.`;
      };

      // Unified Top-N + «Другие» builder for BOTH Revenue and Profit
      const buildTopNCategoryWaterfall = (byYearMap, byYearCatMap, yrsList, topN) => {
        const catTotals = new Map();
        yrsList.forEach((yr) => {
          const cm = byYearCatMap.get(yr);
          if (!cm) return;
          for (const [cat, val] of cm.entries()) {
            catTotals.set(cat, (catTotals.get(cat) || 0) + (Number(val) || 0));
          }
        });
        const rankedCats = [...catTotals.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
        const topCats = rankedCats.slice(0, Math.min(topN, rankedCats.length));
        const topSet = new Set(topCats);
        const hasOther = rankedCats.length > topCats.length;
        const otherLabel = topSet.has('Другие') ? 'Прочие категории' : 'Другие';
        const displayCats = hasOther ? [...topCats, otherLabel] : [...topCats];

        const valForCatYear = (cat, yr) => {
          const cm = byYearCatMap.get(yr);
          if (!cm) return 0;
          if (!hasOther || cat !== otherLabel) return Number(cm.get(cat)) || 0;
          let sum = 0;
          for (const [c, v] of cm.entries()) {
            if (!topSet.has(c)) sum += Number(v) || 0;
          }
          return sum;
        };

        const items = [];
        const stacks = new Map();
        yrsList.forEach((yr, idx) => {
          if (idx > 0) {
            const prevYr = yrsList[idx - 1];
            displayCats.forEach((cat) => {
              const delta = valForCatYear(cat, yr) - valForCatYear(cat, prevYr);
              items.push({ label: `${cat}_${yr}`, value: delta, measure: 'relative' });
            });
          }
          items.push({ label: yr, value: Number(byYearMap.get(yr)) || 0, measure: 'absolute' });
          stacks.set(yr, displayCats.map((cat) => ({ category: cat, value: valForCatYear(cat, yr) })));
        });
        return { items, stacks, explicitCats: topSet };
      };

      if (ch2Title) ch2Title.textContent = 'Динамика по категориям и годам';
      const hasUnitsTotals = unitsByYear.size > 0 && [...unitsByYear.values()].some((v) => Math.abs(Number(v) || 0) > 1e-6);
      if (currentCh2Metric === 'units') {
        const yrs = [...unitsByYear.keys()].filter((yr) => matchesYearFilter(yr)).sort();
        const hasFilteredUnits = hasUnitsTotals && yrs.length > 0 && yrs.some((yr) => Math.abs(Number(unitsByYear.get(yr)) || 0) > 1e-6);
        if (hasFilteredUnits) {
          $('#bars-years-lbl').textContent = isCatOrSkuFiltered
            ? `${fmtYrsLbl(yrs)} · Штуки с учётом активных фильтров`
            : `${fmtYrsLbl(yrs)} · Топ-${currentCh2TopN} по штукам + «Другие»`;
          const built = buildTopNCategoryWaterfall(unitsByYear, unitsByYearCat, yrs, currentCh2TopN);
          activeCh2ExplicitCats = built.explicitCats;
          drawSvgWaterfall($('#ch2'), built.items, 'Динамика объёма (шт) по категориям и годам', 'ch2', {
            stackSegmentsMap: built.stacks,
            metricLabel: 'Штуки',
            isUnits: true
          });
        } else if ($('#ch2')) {
          $('#bars-years-lbl').textContent = 'Нет данных об объёмах продаж (шт)';
          const empty = document.createElement('div');
          empty.className = 'svg-chart-empty';
          empty.textContent = hasUnitsTotals
            ? 'За выбранные годы и фильтры нет данных об объёмах продаж (шт).'
            : 'Для динамики в штуках укажите колонку «Продажи (шт. / объём)» в настройке колонок.';
          $('#ch2').replaceChildren(empty);
        }
      } else if (currentCh2Metric === 'revenue' && revByYear.size) {
        const yrs = [...revByYear.keys()].filter((yr) => matchesYearFilter(yr)).sort();
        $('#bars-years-lbl').textContent = isCatOrSkuFiltered
          ? `${fmtYrsLbl(yrs)} · Выручка с учётом активных фильтров`
          : `${fmtYrsLbl(yrs)} · Топ-${currentCh2TopN} по выручке + «Другие»`;
        const built = buildTopNCategoryWaterfall(revByYear, revByYearCat, yrs, currentCh2TopN);
        activeCh2ExplicitCats = built.explicitCats;
        drawSvgWaterfall($('#ch2'), built.items, 'Динамика выручки по категориям и годам', 'ch2', {
          stackSegmentsMap: built.stacks,
          metricLabel: 'Выручка'
        });
      } else if ((isCatOrSkuFiltered || currentCh2TopN !== 2) && profitByYear.size) {
        const yrs = [...profitByYear.keys()].filter((yr) => matchesYearFilter(yr)).sort();
        $('#bars-years-lbl').textContent = isCatOrSkuFiltered
          ? `${fmtYrsLbl(yrs)} · С учётом активных фильтров`
          : `${fmtYrsLbl(yrs)} · Топ-${currentCh2TopN} по прибыли + «Другие»`;
        const built = buildTopNCategoryWaterfall(profitByYear, profitByYearCat, yrs, currentCh2TopN);
        activeCh2ExplicitCats = built.explicitCats;
        drawSvgWaterfall($('#ch2'), built.items, 'Динамика прибыли по категориям и годам', 'ch2', {
          revBgMap: revByYear,
          stackSegmentsMap: built.stacks,
          metricLabel: 'Прибыль'
        });
      } else if (pb?.x_labels && pb.waterfall_totals?.some((v) => Math.abs(Number(v) || 0) > 1e-6)) {
        const visibleYears = (pb.years || []).filter((y) => matchesYearFilter(y));
        $('#bars-years-lbl').textContent = `${fmtYrsLbl(visibleYears)} · Клик открывает таблицу по категориям`;
        const explicitBarCats = new Set((pb.category_bars || []).map((cb) => cb.category).filter((c) => c && c !== 'Другие' && c !== 'Прочие категории'));
        activeCh2ExplicitCats = explicitBarCats;
        const hasRealOtherCats = getBundleCategories(bundle).some((c) => !explicitBarCats.has(c));
        const fullItems = pb.x_labels
          .map((lbl, i) => ({ label: lbl, value: pb.waterfall_totals[i], measure: pb.measures[i] }))
          .filter((it) => hasRealOtherCats || !(it.measure === 'relative' && String(it.label).startsWith('Другие_') && Math.abs(Number(it.value) || 0) < 1e-6));
        const itemsList = currentYearFilter === 'all'
          ? fullItems
          : fullItems.filter((it) => {
              const m = String(it.label).match(/((?:19|20)\d{2})/);
              if (!m) return true;
              const yr = Number(m[1]);
              if (!matchesYearFilter(yr)) return false;
              // Only keep relative bridge steps if the preceding year is also visible
              if (it.measure !== 'absolute') {
                const idx = (pb.years || []).indexOf(yr);
                const prevY = idx > 0 ? pb.years[idx - 1] : null;
                return prevY != null && matchesYearFilter(prevY);
              }
              return true;
            });
        const profitStacks = new Map();
        visibleYears.forEach((yr) => {
          const xIdx = (pb.x_labels || []).indexOf(String(yr));
          if (xIdx < 0) return;
          const segs = (pb.category_bars || []).map((cb) => ({
            category: cb.category,
            value: Number(cb.values?.[xIdx]) || 0
          }));
          profitStacks.set(String(yr), segs);
        });
        drawSvgWaterfall($('#ch2'), itemsList, 'Динамика прибыли по категориям и годам', 'ch2', {
          revBgMap: revByYear,
          stackSegmentsMap: profitStacks,
          metricLabel: 'Прибыль'
        });
      } else if (pb?.data?.[0]) {
        const tr = pb.data[0];
        const itemsList = (tr.x || []).map((lbl, i) => ({ label: lbl, value: tr.y[i], measure: tr.measure[i] }));
        drawSvgWaterfall($('#ch2'), itemsList, 'Динамика прибыли по категориям и годам', 'ch2', { revBgMap: revByYear, metricLabel: 'Прибыль' });
      } else if ($('#ch2')) {
        $('#bars-years-lbl').textContent = 'Нет числовых показателей выручки или затрат';
        const empty = document.createElement('div');
        empty.className = 'svg-chart-empty';
        empty.textContent = bundle.profit_bars_notice || 'Для графика укажите колонку «Выручка (руб.)» и/или «Затраты (руб.)» в настройке колонок.';
        $('#ch2').replaceChildren(empty);
      }
    } else if (tabIdx === 1) {
      if (!getChartsMod()) {
        loadChartsMod().then(() => renderDashboardTab(tabIdx));
        return;
      }
      const mm = bundle.marg_map || bundle.fig_marg_map;
      const filteredYears = allAvailableYears.filter((y) => matchesYearFilter(y));
      const periodRange = filteredYears.length
        ? (filteredYears.length === 1 ? `${filteredYears[0]} г.` : `${filteredYears[0]}–${filteredYears[filteredYears.length - 1]} гг.`)
        : getBundleYearRange(bundle);
      if (mm && (mm.items?.length || mm.data?.length)) {
        const resolveMarginYLog = () => {
          if (currentMargScale === 'lin') return false;
          if (currentMargScale === 'log') return true;
          const pos = (mm.items || [])
            .map((it) => Number(it.sales_rub))
            .filter((v) => Number.isFinite(v) && v > 0)
            .sort((a, b) => a - b);
          if (pos.length < 6) return false;
          const med = pos[Math.floor(pos.length / 2)];
          const maxV = pos[pos.length - 1];
          return med > 0 && (maxV / med) >= 6;
        };
        const useMargLog = resolveMarginYLog();
        $$('[data-marg-scale]').forEach((b) => {
          b.setAttribute('aria-pressed', String(b.dataset.margScale === (useMargLog ? 'log' : 'lin')));
        });
        if (mm.year) {
          $('#marg-year-lbl').textContent = `${mm.year} г. · Клик по точке открывает детали SKU`;
        }
        getChartsMod().renderMarginMap('chart-marg-map', mm, isDark, currentCatFilter, (pt) => showSkuDrill(pt, { source: 'margin' }), currentQuadFilter, currentScaleMode, currentSkuFilter, useMargLog, showTab2Labels);
      } else if ($('#chart-marg-map')) {
        getChartsMod().clearSvgChart?.($('#chart-marg-map'));
        $('#marg-year-lbl').textContent = 'Нет данных о выручке по SKU';
        const empty = document.createElement('div');
        empty.className = 'svg-chart-empty';
        empty.textContent = bundle.marg_map_notice || 'Для карты маржинальности укажите колонку «Выручка (руб.)» в настройке колонок.';
        $('#chart-marg-map').replaceChildren(empty);
      }
      const tsSubLbl = $('#ts-sub-lbl');
      if (tsSubLbl) {
        tsSubLbl.textContent = `${periodRange ? `${periodRange} · ` : ''}Клик по линии открывает детали`;
      }
      const ts = bundle.time_series || bundle.fig_sales_change;
      const dynHost = $('#chart-sales-change');
      const hPx = 332;
      const onDynClick = (cat, prod) => openSkuDrillByKey(cat, prod, 'dynamics');
      const hasTsSales = Boolean((ts?.series || []).some((s) => (s.points || []).some((pt) => Math.abs(Number(pt.sales_rub) || 0) > 1e-6)));
      const hasTsUnits = Boolean((ts?.series || []).some((s) => (s.points || []).some((pt) => pt.sales_units != null && Number.isFinite(Number(pt.sales_units)) && Math.abs(Number(pt.sales_units)) > 1e-6)));
      const hasTsMarg = Boolean((ts?.series || []).some((s) => (s.points || []).some((pt) => pt.margin_pct != null && Number.isFinite(Number(pt.margin_pct)) && Math.abs(Number(pt.margin_pct)) > 1e-6)));
      if (currentTsView === 'margin') {
        if (ts && hasTsMarg) {
          getChartsMod().renderMargChange('chart-sales-change', ts, isDark, currentCatFilter, currentTsAgg, hPx, currentSkuFilter, onDynClick, currentYearFilter, showTab2Labels);
        } else if (dynHost) {
          getChartsMod().clearSvgChart?.(dynHost);
          const empty = document.createElement('div');
          empty.className = 'svg-chart-empty';
          empty.textContent = bundle.time_series_notice || 'Для динамики маржинальности укажите «Выручка (руб.)» и «Затраты (руб.)».';
          dynHost.replaceChildren(empty);
        }
      } else if (currentTsView === 'units') {
        if (ts && hasTsUnits) {
          getChartsMod().renderUnitsChange('chart-sales-change', ts, isDark, currentCatFilter, currentTsAgg, hPx, currentScaleMode, currentSkuFilter, onDynClick, currentYearFilter, showTab2Labels);
        } else if (dynHost) {
          getChartsMod().clearSvgChart?.(dynHost);
          const empty = document.createElement('div');
          empty.className = 'svg-chart-empty';
          empty.textContent = 'Для динамики в штуках укажите колонку «Продажи (шт. / объём)» в настройке колонок.';
          dynHost.replaceChildren(empty);
        }
      } else {
        if (ts && hasTsSales) {
          getChartsMod().renderSalesChange('chart-sales-change', ts, isDark, currentCatFilter, currentTsAgg, hPx, currentScaleMode, currentSkuFilter, onDynClick, currentYearFilter, showTab2Labels);
        } else if (dynHost) {
          getChartsMod().clearSvgChart?.(dynHost);
          const empty = document.createElement('div');
          empty.className = 'svg-chart-empty';
          empty.textContent = bundle.time_series_notice || 'Для динамики продаж укажите колонку «Выручка (руб.)» в настройке колонок.';
          dynHost.replaceChildren(empty);
        }
      }

      const insightText = currentAiComment || bundle.ai_comment || '';
      const card = $('#ai-insight-card');
      if (card && insightText) {
        card.hidden = false;
        setSafeHtml($('#ai-insight-body'), `<p>${formatSimpleMd(insightText)}</p>`);
      } else if (card) {
        card.hidden = true;
      }

      setTimeout(() => getChartsMod()?.resizeAllCharts?.(), 60);
    } else if (tabIdx === 2) {
      if (!getChartsMod()) {
        loadChartsMod().then(() => renderDashboardTab(tabIdx));
        return;
      }
      const periodRange = getBundleYearRange(bundle);
      const elastYearStr = bundle.elasticity?.year ? `${bundle.elasticity.year} г.` : periodRange;
      const seasPeriod = $('#seas-period-lbl');
      const elastPeriod = $('#elast-period-lbl');
      if (seasPeriod) seasPeriod.textContent = periodRange ? `(${periodRange})` : '';
      if (elastPeriod) elastPeriod.textContent = elastYearStr ? `(${elastYearStr})` : '';

      const sh = bundle.seasonality?.sales_seasonality || bundle.fig_sales_heat || bundle.fig_sales_heatmap;
      const ph = bundle.seasonality?.prices_seasonality || bundle.fig_prices_heat || bundle.fig_prices_heatmap;
      const shWrap = $('#seas-sales-wrap');
      const phWrap = $('#seas-prices-wrap');
      const showSh = currentSeasView === 'sales';
      const showPh = currentSeasView === 'prices';
      if (shWrap) shWrap.hidden = !showSh;
      if (phWrap) phWrap.hidden = !showPh;
      const heatH = 325;
      const onSeasSalesClick = (cat, prod) => openSkuDrillByKey(cat, prod, 'seasonality', { seasMetric: 'sales' });
      const onSeasPricesClick = (cat, prod) => openSkuDrillByKey(cat, prod, 'seasonality', { seasMetric: 'prices' });
      const onElastClick = (cat, prod) => openSkuDrillByKey(cat, prod, 'elasticity');
      if (showSh) {
        if (sh) getChartsMod().renderSalesHeatmap('chart-sales-heat', sh, isDark, currentCatFilter, heatH, currentSkuFilter, onSeasSalesClick);
        else if ($('#chart-sales-heat')) {
          getChartsMod().clearSvgChart?.($('#chart-sales-heat'));
          const empty = document.createElement('div');
          empty.className = 'svg-chart-empty';
          empty.textContent = bundle.seasonality_notice || 'Нет данных по сезонности продаж (укажите «Месяц»/«Дата» и «Продажи (шт. / объём)»).';
          $('#chart-sales-heat').replaceChildren(empty);
        }
      }
      if (showPh) {
        if (ph) getChartsMod().renderPricesHeatmap('chart-prices-heat', ph, isDark, currentCatFilter, heatH, currentSkuFilter, onSeasPricesClick);
        else if ($('#chart-prices-heat')) {
          getChartsMod().clearSvgChart?.($('#chart-prices-heat'));
          const empty = document.createElement('div');
          empty.className = 'svg-chart-empty';
          empty.textContent = bundle.seasonality_notice || 'Нет данных по сезонности цен (укажите «Месяц»/«Дата», «Выручка» и «Продажи (шт.)» или «Цена за шт.»).';
          $('#chart-prices-heat').replaceChildren(empty);
        }
      }
      const el = bundle.elasticity || bundle.fig_elasticity;
      if (el) getChartsMod().renderPriceElasticity('chart-elasticity', el, isDark, currentCatFilter, currentSkuFilter, onElastClick);
      else if ($('#chart-elasticity')) {
        getChartsMod().clearSvgChart?.($('#chart-elasticity'));
        const empty = document.createElement('div');
        empty.className = 'svg-chart-empty';
        empty.textContent = bundle.elasticity_notice || 'Нет данных по эластичности спроса (укажите «Продажи (шт.)» и «Выручка» / «Цена за шт.»).';
        $('#chart-elasticity').replaceChildren(empty);
      }

      setTimeout(() => getChartsMod()?.resizeAllCharts?.(), 60);
    }
  }


  // Dashboard Margin Map AI: supports both Cloud API and Local WebGPU Model
  const dashLocalPanel = $('#dash-local-ai-panel');
  const dashModelSelect = $('#dash-local-model-select');
  const dashModelDiff = $('#dash-local-model-diff');
  const dashMirrorToggle = $('#btn-dash-mirror-toggle');
  const dashMirrorWrap = $('#dash-local-mirror-wrap');
  const dashMirrorUrl = $('#dash-local-mirror-url');
  const dashCacheSwitch = $('#dash-local-cache-switch');
  const dashCacheStatus = $('#dash-local-cache-status');
  const dashCacheHint = $('#dash-local-cache-hint');
  const dashAiPill = $('#dash-ai-pill');
  const dashAiSettingsBtn = $('#dash-ai-settings-btn');
  const dashLocalProgressBox = $('#dash-local-progress-box');
  const dashLocalProg = $('#dash-local-prog');
  const dashLocalStatus = $('#dash-local-status');

  function syncDashAiModeUi() {
    const mode = $('input[name="dash-ai-mode"]:checked')?.value || 'local-ai';
    const isLocal = mode === 'local-ai';

    if (dashAiSettingsBtn) {
      dashAiSettingsBtn.textContent = isLocal ? 'Параметры модели' : 'Настройка API';
      dashAiSettingsBtn.setAttribute('aria-expanded', isLocal ? String(!dashLocalPanel?.hidden) : 'false');
    }
    if (!isLocal && dashLocalPanel) {
      dashLocalPanel.hidden = true;
    }
    if (dashAiPill) {
      if (isLocal) {
        const spec = localLlmService.getActiveModelSpec();
        dashAiPill.textContent = `${spec.shortName} · ${localLlmService.cacheEnabled ? 'кэш вкл' : 'автоудаление'}`;
      } else {
        dashAiPill.textContent = aiService.getSummaryBadge('dashboard');
      }
    }
  }

  $$('input[name="dash-ai-mode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      syncLocalAiControlsUi();
      syncDashAiModeUi();
    });
  });

  dashAiSettingsBtn?.addEventListener('click', () => {
    const mode = $('input[name="dash-ai-mode"]:checked')?.value || 'local-ai';
    if (mode === 'local-ai' && dashLocalPanel) {
      const nextHidden = !dashLocalPanel.hidden;
      dashLocalPanel.hidden = nextHidden;
      dashAiSettingsBtn.setAttribute('aria-expanded', String(!nextHidden));
      if (!nextHidden) syncLocalAiControlsUi();
    } else {
      openApiDialog('', 'dashboard');
    }
  });

  $('#btn-cancel-dash-local')?.addEventListener('click', async () => {
    localLlmService.terminateWorker();
    if (!localLlmService.cacheEnabled) {
      await localLlmService.purgeAllLocalCaches();
    }
    await refreshLocalCacheStatus();
    if (dashLocalProgressBox) dashLocalProgressBox.hidden = true;
    const btn = $('#btn-ai-analyze-marg');
    if (btn) {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = 'Сгенерировать через AI';
    }
    toast('Локальная генерация выводов отменена');
  });

  function persistDashboardAiCacheIfDisk() {
    if (!analyticsPersistDisk) return;
    const bundle = getCurrentDataset();
    if (!bundle) return;
    saveAnalyticsToDisk({
      bundle,
      fileName: getCurrentFileName(),
      datasetKey: currentDatasetKey,
      isCustom: currentDatasetKey === 'user',
      meta: lastAnalyticsMeta
    });
  }

  function buildDashboardAiPayload(bundle) {
    const mm = bundle?.marg_map;
    const quadAliases = {
      'Топ товары': new Set(['Топ товары', 'top_right']),
      'Рассмотреть пути повышения маржинальности': new Set(['Рассмотреть пути повышения маржинальности', 'top_left']),
      'Рассмотреть пути повышения продаж': new Set(['Рассмотреть пути повышения продаж', 'bottom_right']),
      'Отстающие товары': new Set(['Отстающие товары', 'bottom_left'])
    };

    const filteredItems = (mm?.items || []).filter((it) => {
      const catOk = matchesCatFilter(it.category);
      const skuKey = `${it.category}_${it.product}`;
      const skuOk = matchesSkuFilter(skuKey) || matchesSkuFilter(it.product);
      const quadOk = !currentQuadFilter || currentQuadFilter === 'all' ||
        it.quadrant === currentQuadFilter || Boolean(quadAliases[currentQuadFilter]?.has(it.quadrant));
      return catOk && skuOk && quadOk;
    });

    const enrichedItems = filteredItems.map((it) => {
      const profitRub = (it.sales_rub || 0) - (it.costs_rub || 0);
      const quadMeta = getQuadrantMeta(it.quadrant);
      const elasticity = computeSkuElasticityStats(bundle, it.category, it.product);
      const seasonality = computeSkuSeasonalityStats(bundle, it.category, it.product);
      return {
        ...it,
        profit_rub: profitRub,
        quadrant_ru: quadMeta.label,
        elasticity,
        seasonality
      };
    });

    const filterParts = [];
    if (currentCatFilter instanceof Set) filterParts.push(`Категории: ${[...currentCatFilter].join(', ')}`);
    if (currentSkuFilter instanceof Set) filterParts.push(`SKU: ${currentSkuFilter.size} шт.`);
    if (currentQuadFilter && currentQuadFilter !== 'all') filterParts.push(`Группа: ${getQuadrantMeta(currentQuadFilter).label}`);

    return {
      year: mm?.year || '',
      elasticityYear: bundle?.elasticity?.year || mm?.year || '',
      periodRange: getBundleYearRange(bundle),
      filterNote: filterParts.join(' · '),
      items: enrichedItems
    };
  }

  function getDashboardAiCacheKey(mode, payload) {
    const modelId = mode === 'local-ai'
      ? (localLlmService.getActiveModelSpec()?.id || 'local')
      : (aiService.getTaskConfig('dashboard')?.model || aiService.model || 'api');
    const yrKey = currentYearFilter === 'all' ? 'all' : [...currentYearFilter].sort().join(',');
    const catKey = currentCatFilter === 'all' ? 'all' : [...currentCatFilter].sort().join(',');
    const skuKey = currentSkuFilter === 'all' ? 'all' : [...currentSkuFilter].sort().join(',');
    const totalSales = Math.round(payload.items.reduce((acc, it) => acc + (it.sales_rub || 0), 0));
    return `${mode}|${modelId}|${currentDatasetKey}|${getCurrentFileName()}|${yrKey}|${catKey}|${skuKey}|${currentQuadFilter}|${payload.items.length}|${totalSales}`;
  }

  function renderAiInsightCard(reply) {
    currentAiComment = reply;
    const bundle = getCurrentDataset();
    if (bundle) bundle.ai_comment = reply;
    const card = $('#ai-insight-card');
    if (card) {
      card.hidden = false;
      setSafeHtml($('#ai-insight-body'), `<p>${formatSimpleMd(reply)}</p>`);
    }
  }

  $('#btn-ai-analyze-marg')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const bundle = getCurrentDataset();
    if (!bundle?.marg_map) {
      toast('Сначала загрузите аналитические данные');
      return;
    }

    const aiPayload = buildDashboardAiPayload(bundle);
    if (!aiPayload.items.length) {
      toast('По выбранным фильтрам нет товаров для AI-анализа');
      return;
    }

    const mode = $('input[name="dash-ai-mode"]:checked')?.value || 'local-ai';
    const cacheKey = getDashboardAiCacheKey(mode, aiPayload);
    if (dashAiInsightCache.has(cacheKey)) {
      renderAiInsightCard(dashAiInsightCache.get(cacheKey));
      toast('Загружен кэшированный вывод AI (данные и фильтры не менялись)');
      return;
    }

    if (mode === 'local-ai') {
      if (!localLlmService.isEngineReadyForCurrentModel()) {
        const confirmed = await confirmLocalDownload();
        if (!confirmed) {
          toast('Загрузка локальной модели отменена');
          return;
        }
      }

      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
      const origLabel = btn.textContent;
      btn.textContent = 'Локальный AI анализирует…';
      if (dashLocalProgressBox && dashLocalProg && dashLocalStatus) {
        dashLocalProgressBox.hidden = false;
        dashLocalProg.value = 2;
        dashLocalStatus.textContent = 'Проверка WebGPU и подготовка…';
      }

      try {
        const reply = await localLlmService.analyzeMarginMap(aiPayload, {
          onProgress: ({ pct, stage }) => {
            if (dashLocalProg) dashLocalProg.value = pct;
            if (dashLocalStatus) dashLocalStatus.textContent = stage;
          }
        });
        setDashAiInsightBounded(cacheKey, reply);
        renderAiInsightCard(reply);
        persistDashboardAiCacheIfDisk();
        await refreshLocalCacheStatus();
        toast('Выводы локального AI обновлены (матрица + эластичность)');
      } catch (err) {
        console.error('[Local AI Margin Map]', err);
        if (!localLlmService.aborted) {
          toast(`Ошибка WebGPU: ${err.message}`);
        }
      } finally {
        if (dashLocalProgressBox) dashLocalProgressBox.hidden = true;
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        btn.textContent = origLabel;
      }
      return;
    }

    // Cloud API mode
    if (!aiService.hasKey()) {
      openApiDialog('Укажите API-ключ (по умолчанию ProxyAPI) для генерации выводов.');
      return;
    }

    btn.setAttribute('aria-busy', 'true');
    btn.disabled = true;
    const origLabel = btn.textContent;
    btn.textContent = 'AI анализирует товары…';

    try {
      const reply = await aiService.analyzeMarginMap(aiPayload);
      setDashAiInsightBounded(cacheKey, reply);
      renderAiInsightCard(reply);
      persistDashboardAiCacheIfDisk();
      toast('Выводы AI обновлены (матрица + эластичность)');
    } catch (err) {
      console.error('[AI Margin Map]', err);
      toast(`Ошибка API: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.removeAttribute('aria-busy');
      btn.textContent = origLabel;
    }
  });


      syncDashAiModeUi();

  initializedApi = {
    ensureDashboardDataAndRender,
    renderDashboardAll,
    renderDashboardTab,
    syncAnalyticsView,
    runSample,
    clearAnalyticsDataset,
    setAnalyticsStorageMode,
    renderBiDatasetPopover,
    syncDashAiModeUi,
    syncDrillOverlayLeft,
    clearCustomDatasetCache: () => {
      customDatasetCache = null;
      if (lastExcelContext?.sampleKey === 'user') lastExcelContext = null;
    },
    getDashboardState: () => ({
      persistDisk: analyticsPersistDisk,
      datasetKey: currentDatasetKey,
      customDatasetCache,
      aiCacheSize: dashAiInsightCache.size,
      hasDataset: Boolean(getCurrentDataset())
    })
  };
  return initializedApi;
}
