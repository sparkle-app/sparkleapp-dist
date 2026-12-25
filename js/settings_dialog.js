/**
 * Sparkle — AI Settings Dialog (<dialog id="api-dlg">) & Shared Local WebGPU Controls
 * Lazy-loaded on first Settings click or AI panel interaction.
 */

import { getCurrentDataset, getCurrentFileName } from './excel_handler.js?v=3.58.28';
import {
  aiService,
  PROVIDER_PRESETS,
  MODEL_CATALOG,
  LOCAL_MODELS_CATALOG,
  THINKING_LEVELS,
  THINKING_EXTRA_OUT_K,
  DEFAULT_MODEL_ID,
  getDefaultThinkingForTask,
  getSupportedThinkingLevelsForTask,
  resolveModelIdForProvider,
  getModelCatalogEntry,
  estimateCost1000Rub,
  isShortPromptCached,
  estimateQualityWithThinking,
  estimateDashboardCostRub
} from './ai_service.js?v=3.58.28';
import { localLlmService, LOCAL_MODEL_TIERS } from './local_llm_service.js?v=3.58.28';
import { datasetStore, formatBytes } from './dataset_store.js?v=3.58.28';
import { esc, setSafeHtml } from './ui_helpers.js?v=3.58.28';
import {
  readAnalyticsPersistFlag,
  loadAnalyticsRecordFromDisk,
  readMarketPersistFlag,
  writeMarketPersistFlag,
  loadMarketRecordFromDisk,
  clearMarketDiskCache
} from './analytics_storage.js?v=3.58.28';
import {
  readAttrPersistFlag,
  writeAttrPersistFlag,
  loadAttrCheckpointFromDisk,
  loadAttrResultFromDisk,
  clearAllAttrDiskData
} from './attr_checkpoint_store.js?v=3.58.28';

'use strict';

let initializedApi = null;

export function initSettingsDialog(deps) {
  if (initializedApi) return initializedApi;
  const {
    $,
    $$,
    app,
    toast,
    confirmDataAction,
    isDarkMode,
    applyTheme,
    getUiPrefsPersist,
    setUiPrefsPersistence,
    getDashboardApi,
    getMarketApi,
    getRgmApi,
    getRiskStore,
    ensureDashboardReady,
    ensureMarketReady,
    ensureRiceReady,
    ensureRiskReady,
    refreshSavedDatasetsUi
  } = deps;
  /* ==========================================================================
     AI Settings Dialog (<dialog id="api-dlg">) & Live Agent Execution
     ========================================================================== */
  const apiDlg = $('#api-dlg');
  const apiForm = $('#api-form');
  const apiProviderSel = $('#api-provider');
  const apiProtocolSel = $('#api-protocol');
  const apiBaseUrlInp = $('#api-base-url');
  const apiModelInp = $('#api-model');
  const apiKeyInp = $('#api-key');
  const apiTestBtn = $('#api-test-btn');
  const apiClearBtn = $('#api-clear-btn');
  const apiStatusEl = $('#api-test-status');
  const apiDocsNote = $('#api-docs-note');

  const settingsTabButtons = $$('[data-settings-tab]');
  const settingsPanelApi = $('#settings-panel-api');
  const settingsPanelData = $('#settings-panel-data');
  const settingsDataList = $('#settings-data-list');
  const dmSummaryPills = $('#dm-summary-pills');
  const btnClearAllData = $('#btn-clear-all-data');

  let defaultDatasetStoragePref = 'session';

  const apiKeyStorageSeg = $('#api-key-storage-seg');

  function syncApiKeyStorageBadge() {
    if (apiKeyStorageSeg) {
      $$('[data-api-storage]', apiKeyStorageSeg).forEach((btn) => {
        const isPersist = btn.dataset.apiStorage === 'localstorage';
        btn.setAttribute('aria-pressed', String(isPersist === Boolean(aiService.persistKey)));
      });
    }
  }

  if (apiKeyStorageSeg) {
    $$('[data-api-storage]', apiKeyStorageSeg).forEach((btn) => {
      btn.addEventListener('click', async () => {
        const wantPersist = btn.dataset.apiStorage === 'localstorage';
        if (wantPersist === Boolean(aiService.persistKey)) return;
        const ok = await confirmDataAction({
          title: wantPersist
            ? 'Сохранять API-ключ в localStorage?'
            : 'Перевести API-ключ в память сессии (RAM)?',
          description: wantPersist
            ? 'API-ключ и настройки ИИ будут сохраняться в localStorage этого браузера между перезагрузками. Не рекомендуется на чужих или общих ПК.'
            : 'API-ключ будет удалён из localStorage и останется только в оперативной памяти (RAM) до закрытия или обновления вкладки (F5).',
          confirmLabel: wantPersist ? 'Сохранять в localStorage' : 'Перевести в RAM',
          danger: false
        });
        if (!ok) return;
        aiService.setKeyPersistence(wantPersist);
        syncApiBadges();
        await renderSettingsDataPanel();
        toast(wantPersist ? 'API-ключ сохраняется в localStorage' : 'API-ключ переведён в память сессии (RAM)');
      });
    });
  }

  function syncApiBadges() {
    const hasKey = aiService.hasKey();
    $$('[data-api-badge]').forEach((el) => {
      const task = el.dataset.apiTask || 'attributes';
      el.textContent = aiService.getSummaryBadge(task);
      el.classList.toggle('is-no-key', !hasKey);
      el.classList.toggle('is-ready', hasKey);
    });
    $$('[data-open-api="attributes"]').forEach((btn) => {
      btn.classList.toggle('is-key-cta', !hasKey);
    });
    syncApiKeyStorageBadge();
    getDashboardApi()?.syncDashAiModeUi?.();
    getRgmApi()?.syncApiBatchHint?.();
  }

  const apiModelSelect = $('#api-model-select');
  const apiModelCustomWrap = $('#api-model-custom-wrap');
  const apiPriceNoteEl = $('#api-price-note');
  const apiThinkingAttrSel = $('#api-thinking-attr');
  const apiThinkingDashSel = $('#api-thinking-dash');
  const apiThinkingRiskSel = $('#api-thinking-risk');

  const CUSTOM_MODEL_VALUE = '__custom__';
  let pendingThinkingAttr = aiService.getTaskConfig('attributes').thinkingLevel || 'off';
  let pendingThinkingDash = aiService.getTaskConfig('dashboard').thinkingLevel || 'medium';
  let pendingThinkingRisk = aiService.getTaskConfig('risk').thinkingLevel || 'medium';

  function getEffectiveSelectedModel() {
    if (!apiModelSelect) return apiModelInp?.value.trim() || DEFAULT_MODEL_ID;
    if (apiModelSelect.value === CUSTOM_MODEL_VALUE) {
      return apiModelInp?.value.trim() || '';
    }
    return apiModelSelect.value || DEFAULT_MODEL_ID;
  }

  function formatRubPrice(val) {
    if (!Number.isFinite(val)) return '—';
    if (val < 0.1) return `~${val.toFixed(2).replace('.', ',')} ₽`;
    if (val < 10) return `~${val.toFixed(1).replace('.', ',')} ₽`;
    return `~${Math.round(val).toLocaleString('ru-RU')} ₽`;
  }

  function populateThinkingSelect(sel, allowedLevels, defaultLvl, selectedLvl, dashEntry = null, { includeHybrid = false } = {}) {
    if (!sel) return;
    const allLevels = includeHybrid
      ? THINKING_LEVELS
      : THINKING_LEVELS.filter((l) => l !== 'off+medium');
    setSafeHtml(sel, allLevels.map((lvl) => {
      const supported = allowedLevels.includes(lvl);
      const isDef = supported && lvl === defaultLvl;
      const baseLbl = lvl === 'off+medium' ? 'off+medium (ретраи)' : lvl;
      let label = baseLbl;
      if (!supported) {
        label = `${baseLbl} (недоступно)`;
      } else if (dashEntry) {
        const estRub = estimateDashboardCostRub(dashEntry, lvl);
        const priceStr = Number.isFinite(estRub) ? formatRubPrice(estRub) : '';
        label = isDef
          ? `${baseLbl} · по умолч.${priceStr ? ` (${priceStr})` : ''}`
          : `${baseLbl}${priceStr ? ` (${priceStr})` : ''}`;
      } else {
        label = isDef ? `${baseLbl} (по умолч.)` : baseLbl;
      }
      return `<option value="${lvl}"${supported ? '' : ' disabled'}>${label}</option>`;
    }).join(''));
    sel.value = selectedLvl;
  }

  function refreshSelectedModelOptionMetrics(selectedModelId, attrThinking) {
    if (!apiModelSelect) return;
    const selVal = apiModelSelect.value;
    [...apiModelSelect.options].forEach((opt) => {
      if (opt.disabled || opt.value === CUSTOM_MODEL_VALUE) return;
      const entry = getModelCatalogEntry(opt.value);
      if (!entry) return;
      const isSelected = opt.value === selVal && selVal !== CUSTOM_MODEL_VALUE;
      const lvl = isSelected ? attrThinking : (entry.defaultThinking || 'off');
      const qNum = estimateQualityWithThinking(entry, lvl);
      const cNum = estimateCost1000Rub(entry, lvl);
      const qEl = opt.querySelector('.opt-qual');
      const cEl = opt.querySelector('.opt-cost');
      if (qEl && Number.isFinite(qNum)) {
        qEl.textContent = `${qNum.toFixed(1)}/10`;
        qEl.className = `opt-qual ${getQualityToneClass(qNum)}`;
      }
      if (cEl && Number.isFinite(cNum)) {
        setSafeHtml(cEl, `${esc(formatRubPrice(cNum))}<span class="sr-only"> за 1 000 товаров</span>`);
        cEl.className = `opt-cost ${getCostToneClass(cNum)}`;
      }
    });
    // Force Chromium <selectedcontent> to re-clone the mutated <option> children
    if (selVal && selVal !== CUSTOM_MODEL_VALUE) {
      apiModelSelect.selectedIndex = -1;
      apiModelSelect.value = selVal;
    }
  }

  function syncModelPricingAndThinking(modelId, reqAttrThinking = null, reqDashThinking = null, reqRiskThinking = null) {
    const isCustom = apiModelSelect?.value === CUSTOM_MODEL_VALUE;
    const entry = getModelCatalogEntry(modelId);
    const allowedAttr = isCustom || !entry
      ? THINKING_LEVELS
      : getSupportedThinkingLevelsForTask(modelId, 'attributes');
    const allowedDeep = isCustom || !entry
      ? THINKING_LEVELS.filter((l) => l !== 'off+medium')
      : getSupportedThinkingLevelsForTask(modelId, 'dashboard');
    const defAttr = getDefaultThinkingForTask(modelId, 'attributes');
    const defDash = getDefaultThinkingForTask(modelId, 'dashboard');
    const defRisk = getDefaultThinkingForTask(modelId, 'risk');

    let nextAttr = reqAttrThinking || pendingThinkingAttr || defAttr;
    if (!allowedAttr.includes(nextAttr)) nextAttr = defAttr;
    pendingThinkingAttr = nextAttr;

    let nextDash = reqDashThinking || pendingThinkingDash || defDash;
    if (!allowedDeep.includes(nextDash)) nextDash = defDash;
    pendingThinkingDash = nextDash;

    let nextRisk = reqRiskThinking || pendingThinkingRisk || defRisk;
    if (!allowedDeep.includes(nextRisk)) nextRisk = defRisk;
    pendingThinkingRisk = nextRisk;

    populateThinkingSelect(apiThinkingAttrSel, allowedAttr, defAttr, pendingThinkingAttr, null, { includeHybrid: true });
    populateThinkingSelect(apiThinkingDashSel, allowedDeep, defDash, pendingThinkingDash, (!isCustom && entry) ? entry : null);
    populateThinkingSelect(apiThinkingRiskSel, allowedDeep, defRisk, pendingThinkingRisk, (!isCustom && entry) ? entry : null);
    refreshSelectedModelOptionMetrics(modelId, pendingThinkingAttr);

    if (apiPriceNoteEl) {
      const isLocalApi = apiProviderSel?.value === 'local_api';
      const colsHintEl = $('.api-model-cols-hint', apiDlg);
      const priceLinkEl = $('.api-price-link', apiDlg);
      if (colsHintEl) colsHintEl.hidden = isLocalApi || isCustom;
      if (priceLinkEl) priceLinkEl.hidden = isLocalApi;
      if (isLocalApi) {
        apiPriceNoteEl.textContent = 'Локальный сервер · 0 ₽ · батч по умолч. 20';
      } else if (entry && !isCustom) {
        const thinkExtraK = THINKING_EXTRA_OUT_K[pendingThinkingAttr] || 0;
        const inPart = isShortPromptCached(entry) ? '36k вход · 6k кэш' : '42k вход';
        const outPart = thinkExtraK > 0 ? `30k выход · ${thinkExtraK}k мысли` : '30k выход';
        apiPriceNoteEl.textContent = `1k тов.: ${inPart} · ${outPart}`;
      } else {
        apiPriceNoteEl.textContent = 'Свой Model ID · тариф провайдера';
      }
    }
  }

  function getQualityToneClass(score) {
    if (!Number.isFinite(score)) return 'tone-muted';
    if (score >= 9.0) return 'tone-good';
    if (score >= 7.0) return 'tone-mid';
    return 'tone-low';
  }

  function getCostToneClass(estRub) {
    if (!Number.isFinite(estRub)) return 'tone-muted';
    if (estRub <= 15) return 'tone-good';
    if (estRub <= 90) return 'tone-mid';
    return 'tone-low';
  }

  function populateModelSelect(providerId, protocolId, targetModelId = '') {
    if (!apiModelSelect) return;
    const matching = MODEL_CATALOG.filter((m) =>
      (providerId === 'custom' || m.providers.includes(providerId)) &&
      m.protocols.includes(protocolId)
    );
    const pool = matching.length ? matching : MODEL_CATALOG;

    const groups = new Map();
    pool.forEach((entry) => {
      const g = entry.company || 'Модели';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(entry);
    });

    const col2Companies = new Set(['OpenAI', 'Anthropic']);
    const groupCount = groups.size;
    let col2Idx = 0;

    let html = '<button type="button"><selectedcontent></selectedcontent></button>';
    for (const [companyName, entries] of groups.entries()) {
      let grpCls = 'optgrp-c1';
      if (groupCount === 1) {
        grpCls = 'optgrp-full';
      } else if (col2Companies.has(companyName)) {
        grpCls = col2Idx === 0 ? 'optgrp-c2-first' : 'optgrp-c2-second';
        col2Idx++;
      }
      html += `<optgroup class="${grpCls}" label="${esc(companyName)}">`;
      entries.forEach((entry) => {
        const resolvedId = resolveModelIdForProvider(entry, providerId, protocolId);
        const estNum = estimateCost1000Rub(entry, entry.defaultThinking || 'off');
        const est = formatRubPrice(estNum);
        const qual = entry.qualityScore ? `${entry.qualityScore.toFixed(1)}/10` : '—';
        const qualTone = getQualityToneClass(entry.qualityScore);
        const costTone = getCostToneClass(estNum);
        html += `<option value="${esc(resolvedId)}"><span class="opt-row"><span class="opt-name">${esc(entry.label)}</span><span class="sr-only"> · Качество </span><span class="opt-qual ${qualTone}">${qual}</span><span class="sr-only"> · </span><span class="opt-cost ${costTone}">${esc(est)}<span class="sr-only"> за 1 000 товаров</span></span></span></option>`;
      });
      html += '</optgroup>';
    }

    if (Array.isArray(LOCAL_MODELS_CATALOG) && LOCAL_MODELS_CATALOG.length) {
      const localLeft = LOCAL_MODELS_CATALOG.filter((lm) => /^local\/qwen3-/i.test(lm.id));
      const localRight = LOCAL_MODELS_CATALOG.filter((lm) => /^local\/qwen3\.5-/i.test(lm.id));
      const localOther = LOCAL_MODELS_CATALOG.filter((lm) => !/^local\/qwen3(?:\.5)?-/i.test(lm.id));
      if (localOther.length) localRight.push(...localOther);
      const localHint = 'Показаны для сравнения. Выбрать локальную модель можно в блоке «Способ обработки → Локальный AI».';
      const renderLocalOpt = (lm) => {
        const qual = lm.qualityScore ? `${lm.qualityScore.toFixed(1)}/10` : '—';
        const qualTone = getQualityToneClass(lm.qualityScore);
        return `<option value="${esc(lm.id)}" disabled data-hint="${esc(localHint)}" aria-description="${esc(localHint)}"><span class="opt-row"><span class="opt-name">${esc(lm.label)}<span class="opt-local-badge">локально</span></span><span class="sr-only"> · Качество </span><span class="opt-qual ${qualTone}">${qual}</span><span class="sr-only"> · </span><span class="opt-cost tone-good">0 ₽<span class="sr-only"> за 1 000 товаров</span></span></span></option>`;
      };
      html += '<optgroup class="optgrp-local-l" label="Локальные · Qwen3 (WebGPU)">';
      localLeft.forEach((lm) => { html += renderLocalOpt(lm); });
      html += '</optgroup>';
      if (localRight.length) {
        html += '<optgroup class="optgrp-local-r" label="Локальные · Qwen3.5 (WebGPU)">';
        localRight.forEach((lm) => { html += renderLocalOpt(lm); });
        html += '</optgroup>';
      }
    }

    html += `<option class="opt-custom-item" value="${CUSTOM_MODEL_VALUE}"><span class="opt-row"><span class="opt-name opt-custom">Другая модель (ввести вручную)…</span><span class="opt-qual"></span><span class="opt-cost"></span></span></option>`;
    setSafeHtml(apiModelSelect, html);

    const normTarget = String(targetModelId || '').trim();
    const options = [...apiModelSelect.options].map((o) => o.value);
    if (normTarget && options.includes(normTarget)) {
      apiModelSelect.value = normTarget;
      if (apiModelCustomWrap) apiModelCustomWrap.hidden = true;
      if (apiModelInp) apiModelInp.required = false;
    } else if (normTarget) {
      // Try matching by catalog entry (e.g. switching provider prefix)
      const entry = getModelCatalogEntry(normTarget);
      const resolved = entry ? resolveModelIdForProvider(entry, providerId, protocolId) : '';
      if (resolved && options.includes(resolved)) {
        apiModelSelect.value = resolved;
        if (apiModelCustomWrap) apiModelCustomWrap.hidden = true;
        if (apiModelInp) apiModelInp.required = false;
      } else {
        apiModelSelect.value = CUSTOM_MODEL_VALUE;
        if (apiModelInp) {
          apiModelInp.value = normTarget;
          apiModelInp.required = true;
        }
        if (apiModelCustomWrap) apiModelCustomWrap.hidden = false;
      }
    } else {
      apiModelSelect.selectedIndex = 0;
      if (apiModelCustomWrap) apiModelCustomWrap.hidden = true;
      if (apiModelInp) apiModelInp.required = false;
    }

    syncModelPricingAndThinking(getEffectiveSelectedModel());
  }

  function syncAllowedProtocols(providerId) {
    const preset = PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.proxyapi;
    const allowed = preset.allowedProtocols || ['openai', 'anthropic', 'google'];
    if (apiProtocolSel) {
      [...apiProtocolSel.options].forEach((opt) => {
        opt.disabled = !allowed.includes(opt.value);
      });
      if (!allowed.includes(apiProtocolSel.value)) {
        apiProtocolSel.value = preset.defaultProtocol || allowed[0];
      }
    }
    const isEditableUrl = providerId === 'custom' || providerId === 'local_api';
    if (apiBaseUrlInp) {
      apiBaseUrlInp.readOnly = !isEditableUrl;
      apiBaseUrlInp.classList.toggle('api-readonly-url', !isEditableUrl);
      apiBaseUrlInp.title = providerId === 'local_api'
        ? 'Адрес локального сервера (LM Studio: http://127.0.0.1:1234/v1, Ollama: http://127.0.0.1:11434/v1)'
        : (isEditableUrl
          ? 'Укажите базовый URL совместимого API'
          : 'Официальный URL провайдера (для своего адреса выберите «Другой провайдер»)');
    }
    if (apiDocsNote) {
      const noteSpan = apiDocsNote.querySelector('span');
      if (noteSpan) {
        noteSpan.textContent = providerId === 'local_api'
          ? 'Включите CORS в LM Studio / Ollama. Для долгих прогонов добавьте сайт в исключения Memory Saver (Chrome/Edge).'
          : 'Задайте лимит расходов и удалите ключ после работы.';
      }
    }
    return apiProtocolSel ? apiProtocolSel.value : preset.defaultProtocol;
  }

  function updatePresetSuggestions(providerId, protocolId, overwriteInputs = false) {
    const preset = PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.proxyapi;
    const validProtocol = syncAllowedProtocols(providerId);
    const effectiveProto = (preset.allowedProtocols || ['openai', 'anthropic', 'google']).includes(protocolId)
      ? protocolId
      : validProtocol;
    const url = preset.urls[effectiveProto] || preset.urls[preset.defaultProtocol] || 'https://api.proxyapi.ru/v1';
    const models = preset.models[effectiveProto] || preset.models[preset.defaultProtocol] || [DEFAULT_MODEL_ID];

    if (overwriteInputs || (providerId !== 'custom' && providerId !== 'local_api')) {
      apiBaseUrlInp.value = url;
    } else if (providerId === 'local_api' && !apiBaseUrlInp.value.trim()) {
      apiBaseUrlInp.value = url;
    }
    if (providerId === 'local_api' && apiKeyInp && (overwriteInputs || !apiKeyInp.value.trim())) {
      apiKeyInp.value = preset.defaultApiKey || 'localkey';
    }
    if (overwriteInputs) {
      populateModelSelect(providerId, effectiveProto, models[0] || DEFAULT_MODEL_ID);
    } else {
      populateModelSelect(providerId, effectiveProto, aiService.model || models[0] || DEFAULT_MODEL_ID);
    }
  }

  window.addEventListener('storage', (e) => {
    if (!e.key || e.key.startsWith('sparkle_ai_')) {
      aiService.loadFromStorage();
      syncApiBadges();
    }
  });


  function setDefaultDatasetStoragePref(mode) {
    defaultDatasetStoragePref = mode === 'indexeddb' ? 'indexeddb' : 'session';
    $$('input[name="ds-storage"]').forEach((r) => {
      r.checked = r.value === defaultDatasetStoragePref;
    });
  }

  async function renderSettingsDataPanel() {
    if (!settingsDataList) return;
    const dashPersistFlag = readAnalyticsPersistFlag();
    const mktPersistFlag = readMarketPersistFlag();
    const [dsStats, localCacheInfo, rm, diskAnalyticsRec, diskMarketRec, savedAttrCp, savedAttrRes] = await Promise.all([
      datasetStore.getStats(),
      localLlmService.getCacheStats ? localLlmService.getCacheStats().catch(() => null) : Promise.resolve(null),
      ensureRiceReady(),
      (!getDashboardApi() && dashPersistFlag) ? loadAnalyticsRecordFromDisk() : Promise.resolve(null),
      (!getMarketApi() && mktPersistFlag) ? loadMarketRecordFromDisk() : Promise.resolve(null),
      loadAttrCheckpointFromDisk(),
      loadAttrResultFromDisk(),
      ensureRiskReady()
    ]);

    const idbSupported = datasetStore.isIndexedDbSupported();
    const mktState = getMarketApi()?.getMarketState?.() || {
      persistDisk: mktPersistFlag,
      hasDataset: Boolean(diskMarketRec?.matrix),
      isDemo: !diskMarketRec?.matrix,
      sourceName: diskMarketRec?.sourceName || ''
    };
    const dashState = getDashboardApi()?.getDashboardState?.() || {
      persistDisk: dashPersistFlag,
      datasetKey: diskAnalyticsRec?.bundle ? 'user' : '0',
      customDatasetCache: null,
      aiCacheSize: Array.isArray(diskAnalyticsRec?.aiCacheEntries) ? diskAnalyticsRec.aiCacheEntries.length : 0,
      hasDataset: Boolean(getCurrentDataset() || diskAnalyticsRec?.bundle),
      diskFileName: diskAnalyticsRec?.fileName || ''
    };
    const rgmState = getRgmApi()?.getRgmState?.() || { matrix: [], rows: [], headers: [], importedCount: 0 };
    const rgmResCount = rgmState.rows.length;
    const importedCount = rgmState.importedCount;
    const attrPersist = readAttrPersistFlag();
    const hasUserRamDash = Boolean(dashState.customDatasetCache || (dashState.datasetKey === 'user' && !dashState.persistDisk && dashState.hasDataset));
    const hasSessionWorkData = Boolean(
      hasUserRamDash || importedCount > 0 || (!attrPersist && (rgmResCount > 0 || rgmState.matrix.length > 1))
    );
    const localCacheBytes = (localCacheInfo && typeof localCacheInfo.bytes === 'number') ? localCacheInfo.bytes : 0;
    const localCacheEntries = (localCacheInfo && typeof localCacheInfo.entries === 'number') ? localCacheInfo.entries : 0;
    const localLoadedName = (localCacheInfo && localCacheInfo.loadedModelName) ? localCacheInfo.loadedModelName : '';
    const hasUiCustomRam = isDarkMode() || Boolean(app?.classList.contains('col')) || Boolean(localLlmService.mirrorUrl || localMirrorUrl?.value?.trim());

    const hasApiCustomSettings = aiService.provider !== 'proxyapi'
      || aiService.profiles?.attributes?.model !== DEFAULT_MODEL_ID
      || aiService.batchSize !== aiService.getRecommendedBatchSize();

    // Compute unified 3-level status ('empty' | 'ram' | 'disk') for every category
    const apiStatus = aiService.hasKey()
      ? (aiService.persistKey
        ? { level: 'disk', text: 'На диске · localStorage' }
        : { level: 'ram', text: 'В сессии' })
      : (hasApiCustomSettings
        ? (aiService.persistKey
          ? { level: 'disk', text: 'На диске · настройки (без ключа)' }
          : { level: 'ram', text: 'В сессии · настройки' })
        : { level: 'empty', text: 'Пусто' });

    const dsStatus = dsStats.idbCount > 0
      ? { level: 'disk', text: `На диске · IDB: ${dsStats.idbCount} (${formatBytes(dsStats.idbBytes)})${dsStats.ramCount ? ` · Сессия: ${dsStats.ramCount}` : ''}` }
      : (dsStats.ramCount > 0
        ? { level: 'ram', text: `В сессии · ${dsStats.ramCount} (${formatBytes(dsStats.ramBytes)})` }
        : { level: 'empty', text: 'Пусто' });

    const webgpuStatus = (localCacheBytes > 0 || localCacheEntries > 0)
      ? { level: 'disk', text: localCacheBytes > 0 ? `На диске · ${formatBytes(localCacheBytes)}` : `На диске · кэш (${localCacheEntries} ф.)` }
      : (localLoadedName
        ? { level: 'ram', text: `В сессии · ${localLoadedName}` }
        : (localLlmService.cacheEnabled
          ? { level: 'disk', text: 'На диске · кэш вкл. (пуст)' }
          : { level: 'empty', text: 'Пусто' }));

    const sessionWorkParts = [];
    if (!attrPersist && rgmResCount > 0) sessionWorkParts.push(`разбор: ${rgmResCount}`);
    if (importedCount > 0) sessionWorkParts.push(`импорт: ${importedCount}`);
    if (hasUserRamDash) sessionWorkParts.push('Excel');
    const sessionWorkStatus = hasSessionWorkData
      ? { level: 'ram', text: sessionWorkParts.length ? `В сессии · ${sessionWorkParts.join(', ')}` : 'В сессии' }
      : { level: 'empty', text: 'Пусто' };

    const attrCpCount = Array.isArray(savedAttrCp?.resolvedEntries) ? savedAttrCp.resolvedEntries.length : 0;
    const attrDiskRowCount = Array.isArray(savedAttrRes?.rows) ? savedAttrRes.rows.length : 0;
    const attrStatus = attrPersist
      ? (attrCpCount > 0
        ? { level: 'disk', text: `На диске · чекпоинт (${attrCpCount})` }
        : ((attrDiskRowCount > 0 || rgmResCount > 0)
          ? { level: 'disk', text: `На диске · таблица (${attrDiskRowCount || rgmResCount})` }
          : { level: 'disk', text: 'На диске · пусто' }))
      : (rgmResCount > 0
        ? { level: 'ram', text: `В сессии · ${rgmResCount} стр.` }
        : { level: 'empty', text: 'Пусто' });

    const riceStats = rm.getRiceStorageStats();
    const uiStatus = getUiPrefsPersist()
      ? { level: 'disk', text: `На диске · тема: ${isDarkMode() ? 'тёмная' : 'светлая'}` }
      : (hasUiCustomRam
        ? { level: 'ram', text: `В сессии · тема: ${isDarkMode() ? 'тёмная' : 'светлая'}` }
        : { level: 'empty', text: 'Пусто' });

    const groups = [
      {
        id: 'ai',
        label: 'ИИ',
        items: [
          {
            id: 'api',
            title: 'API-ключ и настройки ИИ',
            desc: 'Ключ и параметры подключения к облачным провайдерам.',
            status: apiStatus,
            modes: [
              { value: 'ram', label: 'Сессия', active: !aiService.persistKey },
              { value: 'localstorage', label: 'Диск', active: aiService.persistKey }
            ],
            actions: [
              { id: 'clear-api', label: 'Очистить', disabled: !aiService.hasKey() && !hasApiCustomSettings && !aiService.persistKey }
            ]
          },
          {
            id: 'webgpu',
            title: 'Локальные модели (WebGPU)',
            desc: 'Веса Qwen3 / Qwen3.5 в браузере (автоудаление или кэш).',
            status: webgpuStatus,
            modes: [
              { value: 'autopurge', label: 'Автоочистка', active: !localLlmService.cacheEnabled },
              { value: 'cache', label: 'Диск', active: localLlmService.cacheEnabled }
            ],
            actions: [
              { id: 'clear-webgpu', label: 'Очистить', disabled: localCacheBytes === 0 && localCacheEntries === 0 && !localLoadedName && !localLlmService.cacheEnabled }
            ]
          }
        ]
      },
      {
        id: 'data',
        label: 'Данные',
        items: [
          {
            id: 'session-work',
            title: 'Рабочие данные сессии',
            desc: 'Загруженные Excel/CSV, таблицы и контекст импорта.',
            status: sessionWorkStatus,
            fixedMode: 'Только сессия',
            modes: [],
            actions: [
              { id: 'clear-session-work', label: 'Очистить', disabled: !hasSessionWorkData }
            ]
          },
          {
            id: 'attributes-store',
            title: 'Выделение атрибутов (прогресс и таблица)',
            desc: 'Чекпоинты возобновления и итоговая таблица разбора атрибутов.',
            status: attrStatus,
            modes: [
              { value: 'ram', label: 'Сессия', active: !attrPersist },
              { value: 'disk', label: 'Диск', active: attrPersist, disabled: !idbSupported }
            ],
            actions: [
              {
                id: 'clear-attributes-store',
                label: 'Очистить',
                disabled: !attrPersist && attrCpCount === 0 && attrDiskRowCount === 0 && rgmResCount === 0 && importedCount === 0
              }
            ]
          },
          {
            id: 'datasets',
            title: 'Сохранённые датасеты',
            desc: 'Таблицы из «Выделения атрибутов» для других вкладок.',
            status: dsStatus,
            modes: [
              { value: 'session', label: 'Сессия', active: defaultDatasetStoragePref === 'session' },
              { value: 'indexeddb', label: 'Диск', active: defaultDatasetStoragePref === 'indexeddb', disabled: !idbSupported }
            ],
            actions: [
              { id: 'clear-ds-all', label: 'Очистить', disabled: dsStats.ramCount === 0 && dsStats.idbCount === 0 }
            ]
          },
          {
            id: 'analytics',
            title: 'Аналитика компании и дашборд',
            desc: 'Загруженный Excel-файл, рассчитанные метрики дашборда и кэш AI-выводов.',
            status: (() => {
              const hasBundle = dashState.hasDataset;
              const aiCnt = dashState.aiCacheSize;
              const aiSuffix = aiCnt > 0 ? ` · AI-кэш: ${aiCnt}` : '';
              if (!hasBundle && !aiCnt) return { level: 'empty', text: 'Пусто' };
              const isDemoDash = hasBundle && (dashState.datasetKey === '0' || dashState.datasetKey === '1');
              const dsName = getCurrentFileName() || dashState.diskFileName || 'набор';
              if (dashState.persistDisk) {
                return {
                  level: 'disk',
                  text: isDemoDash
                    ? 'Демо-набор'
                    : `На диске · ${dsName}${aiSuffix}`
                };
              }
              return {
                level: 'ram',
                text: isDemoDash
                  ? 'Демо-набор'
                  : `В сессии · ${dsName}${aiSuffix}`
              };
            })(),
            modes: [
              { value: 'ram', label: 'Сессия', active: !dashState.persistDisk },
              { value: 'disk', label: 'Диск', active: dashState.persistDisk, disabled: !idbSupported }
            ],
            actions: [
              { id: 'clear-analytics', label: 'Очистить', disabled: !dashState.hasDataset && !dashState.persistDisk && dashState.aiCacheSize === 0 }
            ]
          },
          {
            id: 'market',
            title: 'Аналитика рынка и дашборд',
            desc: 'Загруженный куб продаж/промо, соответствие колонок и активные фильтры рынка.',
            status: (() => {
              if (!mktState.hasDataset && !mktState.persistDisk) return { level: 'empty', text: 'Пусто' };
              if (mktState.isDemo && !mktState.persistDisk) return { level: 'ram', text: 'Демо-куб' };
              const name = mktState.sourceName || 'набор';
              if (mktState.persistDisk) {
                return { level: 'disk', text: mktState.hasDataset ? `На диске · ${name}` : 'На диске · пусто' };
              }
              return { level: 'ram', text: `В сессии · ${name}` };
            })(),
            modes: [
              { value: 'ram', label: 'Сессия', active: !mktState.persistDisk },
              { value: 'disk', label: 'Диск', active: mktState.persistDisk, disabled: !idbSupported }
            ],
            actions: [
              { id: 'clear-market', label: 'Очистить', disabled: !mktState.hasDataset && !mktState.persistDisk }
            ]
          },
          {
            id: 'rice',
            title: 'Приоритизация (RICE)',
            desc: 'Список стратегических инициатив, перенесённые действия по рискам (-Р), оценки R/I/C/E и статусы.',
            status: riceStats.status,
            modes: [
              { value: 'ram', label: 'Сессия', active: !riceStats.persist },
              { value: 'localstorage', label: 'Диск', active: riceStats.persist }
            ],
            actions: [
              { id: 'clear-rice', label: 'Очистить', disabled: riceStats.count === 0 }
            ]
          },
          {
            id: 'risk-workspace',
            title: 'Риск-менеджмент (Фреймворк PESTEL и Карта 3×3)',
            desc: 'Единый реестр рисков, сигналы PESTEL, матрица 3×3, пороги осей и кэш AI-анализа рисков.',
            status: (() => {
              const st = getRiskStore() ? (getRiskStore().getStorageStats?.() || getRiskStore().getStats?.()) : null;
              if (!st) return { level: 'ram', text: 'Демо-набор' };
              const rawStatus = st.status || { level: st.count > 0 ? 'ram' : 'empty', text: st.count > 0 ? `Демо-набор · ${st.count}` : 'Пусто' };
              if (rawStatus.level === 'demo' || (st.isDemo && rawStatus.level === 'empty' && st.count > 0)) {
                return { level: 'ram', text: rawStatus.text || `Демо-набор · ${st.count}` };
              }
              return rawStatus;
            })(),
            modes: [
              { value: 'ram', label: 'Сессия', active: !((getRiskStore()?.getStorageStats?.() || getRiskStore()?.getStats?.())?.persist) },
              { value: 'disk', label: 'Диск', active: Boolean((getRiskStore()?.getStorageStats?.() || getRiskStore()?.getStats?.())?.persist), disabled: !idbSupported }
            ],
            actions: [
              {
                id: 'clear-risk-workspace',
                label: 'Очистить',
                disabled: (() => {
                  const st = getRiskStore()?.getStorageStats?.() || getRiskStore()?.getStats?.();
                  return !st || (st.count === 0 && !st.hasCustom && st.aiCacheCount === 0 && !st.persist);
                })()
              }
            ]
          }
        ]
      },
      {
        id: 'extra',
        label: 'Дополнительно',
        items: [
          {
            id: 'ui-prefs',
            title: 'Настройки интерфейса',
            desc: 'Тема оформления, боковая панель и зеркало WebGPU.',
            status: uiStatus,
            modes: [
              { value: 'ram', label: 'Сессия', active: !getUiPrefsPersist() },
              { value: 'localstorage', label: 'Диск', active: getUiPrefsPersist() }
            ],
            actions: [
              { id: 'clear-ui-prefs', label: 'Сбросить', disabled: !getUiPrefsPersist() && !hasUiCustomRam }
            ]
          }
        ]
      }
    ];

    // Show groups/rows with active data first so occupied slots are immediately visible above the fold
    const rankLevel = (lvl) => (lvl === 'disk' ? 0 : (lvl === 'ram' ? 1 : 2));
    groups.forEach((g) => {
      g.items.sort((a, b) => rankLevel(a.status.level) - rankLevel(b.status.level));
    });
    groups.sort((a, b) => {
      const aHas = a.items.some((i) => i.status.level !== 'empty') ? 0 : 1;
      const bHas = b.items.some((i) => i.status.level !== 'empty') ? 0 : 1;
      return aHas - bHas;
    });

    const items = groups.flatMap((g) => g.items);

    // Top summary indicators + Clear All disabled state
    const diskCount = items.filter((i) => i.status.level === 'disk').length;
    const ramCount = items.filter((i) => i.status.level === 'ram').length;
    const emptyCount = items.filter((i) => i.status.level === 'empty').length;

    if (dmSummaryPills) {
      setSafeHtml(dmSummaryPills, `
        <span class="dm-status ${diskCount > 0 ? 'is-disk' : 'is-empty'}"><span class="dm-dot" aria-hidden="true"></span>На диске: ${diskCount}</span>
        <span class="dm-status ${ramCount > 0 ? 'is-ram' : 'is-empty'}"><span class="dm-dot" aria-hidden="true"></span>В сессии: ${ramCount}</span>
        <span class="dm-status is-empty"><span class="dm-dot" aria-hidden="true"></span>Пусто: ${emptyCount}</span>
      `);
    }
    if (btnClearAllData) {
      btnClearAllData.disabled = diskCount === 0 && ramCount === 0;
    }

    setSafeHtml(settingsDataList, groups.map((group) => `
      <section class="dm-group" aria-labelledby="dm-grp-${group.id}">
        <h3 class="dm-group-title" id="dm-grp-${group.id}">${esc(group.label)}</h3>
        <div class="dm-group-box">
          ${group.items.map((item) => `
            <article class="dm-row" data-dm-id="${item.id}">
              <div class="dm-row-main">
                <div class="dm-row-hd">
                  <span class="dm-card-title">${esc(item.title)}</span>
                  <span class="dm-status is-${item.status.level}"><span class="dm-dot" aria-hidden="true"></span>${esc(item.status.text)}</span>
                </div>
                <div class="dm-card-desc">${esc(item.desc)}</div>
              </div>
              ${item.fixedMode
                ? `<span class="dm-fixed-mode">${esc(item.fixedMode)}</span>`
                : `<div class="dm-seg" role="group" aria-label="Режим хранения: ${esc(item.title)}">
                    ${item.modes.map((m) => `
                      <button type="button" class="dm-seg-btn" data-dm-mode="${item.id}:${m.value}" aria-pressed="${m.active}"${m.disabled ? ' disabled' : ''}>${esc(m.label)}</button>
                    `).join('')}
                  </div>`
              }
              <div class="dm-row-actions">
                ${item.actions.map((a) => `
                  <button type="button" class="bt sm" data-dm-action="${a.id}"${a.title ? ` title="${esc(a.title)}"` : ''}${a.disabled ? ' disabled' : ''}>${esc(a.label)}</button>
                `).join('')}
              </div>
            </article>
          `).join('')}
        </div>
      </section>
    `).join(''));

    $$('[data-dm-mode]', settingsDataList).forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled || btn.getAttribute('aria-pressed') === 'true') return;
        const [cat, val] = btn.dataset.dmMode.split(':');

        if (cat === 'api') {
          const toPersist = val === 'localstorage';
          const ok = await confirmDataAction({
            title: toPersist ? 'Сохранять API-ключ на диск (localStorage)?' : 'Перевести API-ключ в режим «Сессия»?',
            description: toPersist
              ? 'API-ключ и настройки ИИ будут сохранены на диске в профиле браузера и останутся после перезагрузки страницы (до ручной очистки). Не рекомендуется на общих ПК.'
              : 'API-ключ и настройки ИИ будут немедленно удалены с диска (localStorage) и останутся только в памяти текущей сессии до закрытия или обновления вкладки.',
            confirmLabel: toPersist ? 'Включить Диск' : 'Перевести в Сессию'
          });
          if (!ok) return;
          aiService.setKeyPersistence(toPersist);
          syncApiBadges();
          toast(toPersist ? 'API-ключ: Диск (localStorage)' : 'API-ключ: Сессия (RAM)');
        } else if (cat === 'attributes-store') {
          const toDisk = val === 'disk';
          if (getRgmApi()?.setAttrStorageMode) {
            await getRgmApi().setAttrStorageMode(toDisk, { confirm: true });
          } else {
            const ok = await confirmDataAction({
              title: toDisk
                ? 'Сохранять прогресс и таблицу на диск (IndexedDB)?'
                : 'Перевести разбор атрибутов в режим «Сессия»?',
              description: toDisk
                ? 'Промежуточные чекпоинты будут сохраняться на диске в IndexedDB по мере обработки пакетов (для возобновления после перезагрузки). После завершения чекпоинты удалятся автоматически, останется только итоговая таблица.'
                : 'Все чекпоинты и сохранённая таблица будут удалены с диска (IndexedDB). Данные останутся только в памяти текущей сессии до закрытия вкладки.',
              confirmLabel: toDisk ? 'Включить Диск' : 'Перевести в Сессию',
              danger: !toDisk
            });
            if (!ok) return;
            writeAttrPersistFlag(toDisk);
            if (!toDisk) {
              await clearAllAttrDiskData();
            }
            toast(toDisk
              ? 'Выделение атрибутов: Диск (IndexedDB)'
              : 'Выделение атрибутов: Сессия (RAM), данные на диске очищены');
          }
        } else if (cat === 'datasets') {
          const toIdb = val === 'indexeddb';
          const ok = await confirmDataAction({
            title: toIdb ? 'Сохранять новые датасеты на диск (IndexedDB)?' : 'Сохранять новые датасеты в режиме «Сессия»?',
            description: toIdb
              ? 'В окне сохранения датасетов по умолчанию будет выбираться локальный диск (IndexedDB браузера), данные переживут перезагрузку страницы.'
              : 'В окне сохранения датасетов по умолчанию будет выбираться режим «Сессия» — данные исчезнут при обновлении или закрытии вкладки.',
            confirmLabel: toIdb ? 'Включить Диск' : 'Перевести в Сессию'
          });
          if (!ok) return;
          setDefaultDatasetStoragePref(toIdb ? 'indexeddb' : 'session');
          toast(toIdb ? 'Режим датасетов по умолчанию: Диск (IndexedDB)' : 'Режим датасетов по умолчанию: Сессия (RAM)');
        } else if (cat === 'webgpu') {
          const toCache = val === 'cache';
          const ok = await confirmDataAction({
            title: toCache ? 'Включить кэш локальной модели в браузере?' : 'Включить автоудаление локальной модели?',
            description: toCache
              ? 'Веса локальной модели Qwen3 / Qwen3.5 будут сохраняться на диске в кэше браузера, чтобы не скачивать их повторно.'
              : 'Автоудаление будет включено, а текущий кэш весов локальной модели в браузере будет очищен.',
            confirmLabel: toCache ? 'Включить Диск' : 'Включить автоочистку'
          });
          if (!ok) return;
          await handleCacheSwitchChange(toCache);
        } else if (cat === 'analytics') {
          const toDisk = val === 'disk';
          const dash = await ensureDashboardReady();
          await dash.setAnalyticsStorageMode(toDisk, { confirm: true });
        } else if (cat === 'market') {
          const toDisk = val === 'disk';
          const mkt = await ensureMarketReady();
          await mkt.setMarketStorageMode(toDisk, { confirm: true });
        } else if (cat === 'rice') {
          const toPersist = val === 'localstorage';
          const ok = await confirmDataAction({
            title: toPersist ? 'Сохранять инициативы RICE на диск (localStorage)?' : 'Перевести RICE в режим «Сессия»?',
            description: toPersist
              ? 'Список инициатив RICE будет сохраняться на диске в localStorage браузера и переживёт перезагрузку страницы.'
              : 'Сохранённые инициативы будут удалены с диска (localStorage) и останутся только в памяти текущей сессии до закрытия вкладки.',
            confirmLabel: toPersist ? 'Включить Диск' : 'Перевести в Сессию'
          });
          if (!ok) return;
          const rm2 = await ensureRiceReady();
          rm2.setRicePersistence(toPersist);
          toast(toPersist ? 'Приоритизация (RICE): Диск (localStorage)' : 'Приоритизация (RICE): Сессия (RAM)');
        } else if (cat === 'risk-workspace') {
          const toDisk = val === 'disk';
          await getRiskStore()?.setStorageMode(toDisk, { confirm: true });
        } else if (cat === 'ui-prefs') {
          const toPersist = val === 'localstorage';
          const ok = await confirmDataAction({
            title: toPersist ? 'Сохранять настройки интерфейса на диск (localStorage)?' : 'Перевести настройки интерфейса в режим «Сессия»?',
            description: toPersist
              ? 'Тема оформления и состояние боковой панели будут сохраняться на диске в localStorage и переживут перезагрузку страницы.'
              : 'Сохранённые настройки интерфейса будут удалены с диска (localStorage). При следующем обновлении (F5) сайт откроется с настройками по умолчанию.',
            confirmLabel: toPersist ? 'Включить Диск' : 'Перевести в Сессию'
          });
          if (!ok) return;
          setUiPrefsPersistence(toPersist);
          toast(toPersist ? 'Настройки интерфейса: Диск (localStorage)' : 'Настройки интерфейса: Сессия (RAM)');
        }
        await renderSettingsDataPanel();
      });
    });

    $$('[data-dm-action]', settingsDataList).forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        const act = btn.dataset.dmAction;

        if (act === 'clear-api') {
          const ok = await confirmDataAction({
            title: 'Очистить API-ключ и настройки ИИ?',
            description: 'API-ключ и пользовательские настройки подключения будут сброшены из памяти сессии и из localStorage браузера.',
            confirmLabel: 'Очистить',
            danger: true
          });
          if (!ok) return;
          aiService.clearAllSettings();
          if (apiKeyInp) apiKeyInp.value = '';
          const apiBatchInp = $('#api-batch-size');
          if (apiBatchInp) apiBatchInp.value = String(aiService.batchSize);
          syncApiBadges();
          toast('API-ключ и настройки ИИ сброшены');
        } else if (act === 'clear-ds-all') {
          const ok = await confirmDataAction({
            title: 'Очистить сохранённые датасеты?',
            description: 'Все сохранённые наборы атрибутов будут удалены из памяти сессии (RAM) и из локальной базы IndexedDB.',
            confirmLabel: 'Очистить',
            danger: true
          });
          if (!ok) return;
          datasetStore.clearSession();
          await datasetStore.clearIndexedDb();
          await refreshSavedDatasetsUi();
          toast('Сохранённые датасеты очищены');
        } else if (act === 'clear-webgpu') {
          const ok = await confirmDataAction({
            title: 'Очистить кэш локальных AI-моделей?',
            description: 'Все скачанные веса моделей WebGPU будут удалены из кэша браузера. При следующем запуске модель скачается заново.',
            confirmLabel: 'Очистить кэш',
            danger: true
          });
          if (!ok) return;
          await clearAllLocalCacheAction();
        } else if (act === 'clear-attributes-store') {
          const ok = await confirmDataAction({
            title: 'Очистить данные выделения атрибутов?',
            description: 'Промежуточные чекпоинты и сохранённая таблица разбора товаров будут удалены из памяти сессии (RAM) и из IndexedDB браузера.',
            confirmLabel: 'Очистить разбор',
            danger: true
          });
          if (!ok) return;
          await clearAllAttrDiskData();
          getRgmApi()?.clearRgmState?.();
          toast('Данные выделения атрибутов очищены');
        } else if (act === 'clear-session-work') {
          const ok = await confirmDataAction({
            title: 'Очистить рабочие данные текущей сессии?',
            description: 'Загруженный файл импорта, таблица результатов разбора атрибутов в RAM и пользовательский файл Дашборда в RAM будут сброшены.',
            confirmLabel: 'Очистить сессию',
            danger: true
          });
          if (!ok) return;
          if (hasUserRamDash) {
            await getDashboardApi()?.clearAnalyticsDataset?.({ silent: true });
          } else {
            getDashboardApi()?.clearCustomDatasetCache?.();
          }
          if (!readAttrPersistFlag()) {
            getRgmApi()?.clearRgmState?.();
          }
          toast('Рабочие данные текущей сессии очищены');
        } else if (act === 'clear-analytics') {
          const ok = await confirmDataAction({
            title: 'Удалить данные аналитики компании и дашборда?',
            description: 'Загруженный Excel-файл и рассчитанные метрики будут удалены из памяти сессии и из IndexedDB браузера.',
            confirmLabel: 'Удалить данные',
            danger: true
          });
          if (!ok) return;
          const dash = await ensureDashboardReady();
          await dash.clearAnalyticsDataset();
        } else if (act === 'clear-market') {
          const ok = await confirmDataAction({
            title: 'Удалить загруженные данные аналитики рынка?',
            description: 'Загруженный файл рынка будет удалён из памяти сессии и из IndexedDB браузера.',
            confirmLabel: 'Удалить данные',
            danger: true
          });
          if (!ok) return;
          const mkt = await ensureMarketReady();
          await mkt.clearMarketDataset({ confirm: false });
        } else if (act === 'clear-rice') {
          const ok = await confirmDataAction({
            title: 'Очистить список инициатив RICE?',
            description: 'Все инициативы RICE будут удалены из памяти сессии и из localStorage браузера.',
            confirmLabel: 'Очистить RICE',
            danger: true
          });
          if (!ok) return;
          const rm3 = await ensureRiceReady();
          rm3.clearRiceData();
          toast('Список инициатив RICE очищен');
        } else if (act === 'clear-risk-workspace') {
          const ok = await confirmDataAction({
            title: 'Очистить единый реестр рисков (PESTEL и Карта 3×3)?',
            description: 'Все риски, сигналы PESTEL, стратегии, планы мер и кэш AI-анализа стыков будут удалены из памяти сессии (RAM) и из IndexedDB браузера.',
            confirmLabel: 'Очистить риски',
            danger: true
          });
          if (!ok) return;
          await getRiskStore()?.clearAllData();
        } else if (act === 'clear-ui-prefs') {
          const ok = await confirmDataAction({
            title: 'Сбросить настройки интерфейса?',
            description: 'Тема вернётся к светлой, боковая панель развернётся, режим хранения вернётся в RAM, а сохранённые ключи интерфейса будут удалены из localStorage.',
            confirmLabel: 'Сбросить',
            danger: true
          });
          if (!ok) return;
          setUiPrefsPersistence(false);
          applyTheme('light', { persist: false });
          app.classList.remove('col');
          $('#tg')?.setAttribute('aria-expanded', 'true');
          if (localMirrorUrl) localMirrorUrl.value = '';
          if (dashMirrorUrl) dashMirrorUrl.value = '';
          localLlmService.setMirrorUrl('');
          toast('Настройки интерфейса сброшены');
        }
        await renderSettingsDataPanel();
      });
    });
  }

  btnClearAllData?.addEventListener('click', async () => {
    if (btnClearAllData.disabled) return;
    const ok = await confirmDataAction({
      title: 'Очистить ВСЕ данные приложения?',
      description: 'Будут безвозвратно удалены: API-ключ и настройки ИИ, аналитика и дашборд, таблица RICE, единый реестр рисков, сохранённые датасеты (RAM и IndexedDB), кэш локальных WebGPU-моделей, рабочие таблицы в RAM и настройки интерфейса.',
      confirmLabel: 'Очистить всё',
      danger: true
    });
    if (!ok) return;

    aiService.clearAllSettings();
    if (apiKeyInp) apiKeyInp.value = '';
    const apiBatchInp = $('#api-batch-size');
    if (apiBatchInp) apiBatchInp.value = String(aiService.batchSize);
    datasetStore.clearSession();
    await datasetStore.clearIndexedDb();
    await localLlmService.purgeAllLocalCaches();
    localLlmService.setMirrorUrl?.('');
    localLlmService.setModelKey?.('qwen3.5-4b');
    localLlmService.setCacheEnabled?.(false);
    localLlmService.setBatchSize?.(localLlmService.getDefaultBatchSize?.() || 1, { isDefaultReset: true });
    const locBatchInp = $('#local-batch-size');
    if (locBatchInp) locBatchInp.value = String(localLlmService.batchSize);
    getDashboardApi()?.clearCustomDatasetCache?.();
    getRgmApi()?.clearRgmState?.();
    writeAttrPersistFlag(false);
    await clearAllAttrDiskData();
    getRgmApi()?.syncRgmStorageUi?.();
    setUiPrefsPersistence(false);
    const rmAll = await ensureRiceReady();
    await ensureRiskReady();
    rmAll.setRicePersistence(false);
    rmAll.clearRiceData();
    await getRiskStore()?.setStorageMode(false, { confirm: false, silent: true });
    await getRiskStore()?.clearAllData({ silent: true });
    const dashAll = await ensureDashboardReady();
    await dashAll.setAnalyticsStorageMode(false, { confirm: false, silent: true });
    await dashAll.clearAnalyticsDataset({ silent: true });
    const mktAll = await ensureMarketReady();
    writeMarketPersistFlag(false);
    await clearMarketDiskCache();
    await mktAll.setMarketStorageMode(false, { confirm: false, silent: true });
    await mktAll.clearMarketDataset({ confirm: false, silent: true });
    applyTheme('light', { persist: false });
    app.classList.remove('col');
    $('#tg')?.setAttribute('aria-expanded', 'true');
    if (localMirrorUrl) localMirrorUrl.value = '';
    if (dashMirrorUrl) dashMirrorUrl.value = '';
    setDefaultDatasetStoragePref('session');
    syncApiBadges();
    syncLocalAiControlsUi();
    await refreshLocalCacheStatus();
    await refreshSavedDatasetsUi();
    await renderSettingsDataPanel();
    toast('Все локальные данные Sparkle App полностью очищены');
  });

  function selectSettingsTab(tabKey, moveFocus = false) {
    const isData = tabKey === 'data';
    settingsTabButtons.forEach((btn) => {
      const active = btn.dataset.settingsTab === (isData ? 'data' : 'api');
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      btn.toggleAttribute('focusgroupstart', active);
      if (active && moveFocus) btn.focus();
    });
    if (settingsPanelApi) settingsPanelApi.hidden = isData;
    if (settingsPanelData) settingsPanelData.hidden = !isData;
    if (isData) {
      renderSettingsDataPanel();
    }
  }

  settingsTabButtons.forEach((btn, idx) => {
    btn.addEventListener('click', () => selectSettingsTab(btn.dataset.settingsTab));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        let nextIdx = idx;
        if (e.key === 'ArrowRight') nextIdx = (idx + 1) % settingsTabButtons.length;
        else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + settingsTabButtons.length) % settingsTabButtons.length;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = settingsTabButtons.length - 1;
        selectSettingsTab(settingsTabButtons[nextIdx].dataset.settingsTab, true);
      }
    });
  });

  function openSettingsDialog(tab = 'api', statusMessage = '') {
    if (!apiDlg) return;
    const attrCfg = aiService.getTaskConfig('attributes');
    const dashCfg = aiService.getTaskConfig('dashboard');
    const riskCfg = aiService.getTaskConfig('risk');

    apiProviderSel.value = aiService.provider || 'proxyapi';
    apiProtocolSel.value = aiService.protocol || 'openai';
    apiBaseUrlInp.value = aiService.baseUrl || 'https://api.proxyapi.ru/v1';
    apiModelInp.value = attrCfg.model || DEFAULT_MODEL_ID;
    pendingThinkingAttr = attrCfg.thinkingLevel || getDefaultThinkingForTask(attrCfg.model, 'attributes');
    pendingThinkingDash = dashCfg.thinkingLevel || getDefaultThinkingForTask(dashCfg.model, 'dashboard');
    pendingThinkingRisk = riskCfg.thinkingLevel || getDefaultThinkingForTask(riskCfg.model, 'risk');
    apiKeyInp.value = aiService.key || '';
    apiKeyInp.type = 'password';

    updatePresetSuggestions(apiProviderSel.value, apiProtocolSel.value, false);
    populateModelSelect(apiProviderSel.value, apiProtocolSel.value, attrCfg.model || DEFAULT_MODEL_ID);
    syncModelPricingAndThinking(getEffectiveSelectedModel(), pendingThinkingAttr, pendingThinkingDash, pendingThinkingRisk);
    syncApiKeyStorageBadge();
    if (apiStatusEl) apiStatusEl.textContent = statusMessage;
    selectSettingsTab(tab);
    if (!apiDlg.open) apiDlg.showModal();
  }

  function openApiDialog(statusMessage = '') {
    openSettingsDialog('api', statusMessage);
  }


  $('#api-close')?.addEventListener('click', () => apiDlg.close());
  apiDlg?.addEventListener('close', () => { apiDlg.returnValue = ''; });

  apiProviderSel?.addEventListener('change', () => {
    const preset = PROVIDER_PRESETS[apiProviderSel.value] || PROVIDER_PRESETS.proxyapi;
    apiProtocolSel.value = preset.defaultProtocol || 'openai';
    updatePresetSuggestions(apiProviderSel.value, apiProtocolSel.value, true);
    const nextModel = getEffectiveSelectedModel();
    syncModelPricingAndThinking(
      nextModel,
      getDefaultThinkingForTask(nextModel, 'attributes'),
      getDefaultThinkingForTask(nextModel, 'dashboard'),
      getDefaultThinkingForTask(nextModel, 'risk')
    );
    if (apiStatusEl) apiStatusEl.textContent = '';
  });

  apiProtocolSel?.addEventListener('change', () => {
    updatePresetSuggestions(apiProviderSel.value, apiProtocolSel.value, true);
    const nextModel = getEffectiveSelectedModel();
    syncModelPricingAndThinking(
      nextModel,
      getDefaultThinkingForTask(nextModel, 'attributes'),
      getDefaultThinkingForTask(nextModel, 'dashboard'),
      getDefaultThinkingForTask(nextModel, 'risk')
    );
    if (apiStatusEl) apiStatusEl.textContent = '';
  });

  apiModelSelect?.addEventListener('change', () => {
    const isCustom = apiModelSelect.value === CUSTOM_MODEL_VALUE;
    if (apiModelCustomWrap) apiModelCustomWrap.hidden = !isCustom;
    if (apiModelInp) {
      apiModelInp.required = isCustom;
      if (isCustom) {
        apiModelInp.focus();
      } else {
        apiModelInp.value = apiModelSelect.value;
      }
    }
    const nextModel = getEffectiveSelectedModel();
    syncModelPricingAndThinking(
      nextModel,
      getDefaultThinkingForTask(nextModel, 'attributes'),
      getDefaultThinkingForTask(nextModel, 'dashboard'),
      getDefaultThinkingForTask(nextModel, 'risk')
    );
  });

  apiModelInp?.addEventListener('input', () => {
    if (apiModelSelect?.value === CUSTOM_MODEL_VALUE) {
      syncModelPricingAndThinking(apiModelInp.value.trim(), pendingThinkingAttr, pendingThinkingDash, pendingThinkingRisk);
    }
  });

  apiThinkingAttrSel?.addEventListener('change', () => {
    syncModelPricingAndThinking(getEffectiveSelectedModel(), apiThinkingAttrSel.value, pendingThinkingDash, pendingThinkingRisk);
  });

  // Hover/focus fallback for #thinking-attr-tip popover="hint"
  (() => {
    const trigger = $('#thinking-attr-help-btn');
    const tip = $('#thinking-attr-tip');
    if (!trigger || !tip) return;
    const probe = document.createElement('div');
    probe.popover = 'hint';
    if (probe.popover !== 'hint') {
      document.addEventListener('beforetoggle', (e) => {
        if (e.target === tip && e.newState === 'open' && tip.getAttribute('popover') === 'hint') {
          tip.popover = 'auto';
        }
      }, true);
    }
    document.addEventListener('toggle', (e) => {
      if (e.target === tip) {
        trigger.setAttribute('aria-expanded', String(e.newState === 'open'));
      }
    }, true);
    if (!('interestForElement' in HTMLButtonElement.prototype)) {
      let closeTimer = null;
      const cancelClose = () => { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } };
      const openTip = () => {
        cancelClose();
        if (typeof tip.showPopover === 'function' && !tip.matches(':popover-open')) {
          try { tip.showPopover(); } catch { /* ignore */ }
        }
      };
      const scheduleClose = () => {
        cancelClose();
        closeTimer = setTimeout(() => {
          if (typeof tip.hidePopover === 'function' && tip.matches(':popover-open')) {
            try { tip.hidePopover(); } catch { /* ignore */ }
          }
        }, 140);
      };
      trigger.addEventListener('pointerenter', openTip);
      trigger.addEventListener('focus', openTip);
      trigger.addEventListener('pointerleave', scheduleClose);
      trigger.addEventListener('blur', scheduleClose);
      tip.addEventListener('pointerenter', cancelClose);
      tip.addEventListener('pointerleave', scheduleClose);
    }
  })();

  apiThinkingDashSel?.addEventListener('change', () => {
    syncModelPricingAndThinking(getEffectiveSelectedModel(), pendingThinkingAttr, apiThinkingDashSel.value, pendingThinkingRisk);
  });

  apiThinkingRiskSel?.addEventListener('change', () => {
    syncModelPricingAndThinking(getEffectiveSelectedModel(), pendingThinkingAttr, pendingThinkingDash, apiThinkingRiskSel.value);
  });

  apiForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const modelVal = getEffectiveSelectedModel();
    if (!modelVal) {
      if (apiStatusEl) apiStatusEl.textContent = 'Укажите идентификатор модели (Model ID).';
      apiModelInp?.focus();
      return;
    }
    const validUrl = aiService.validateBaseUrl(apiBaseUrlInp.value);
    if (!validUrl) {
      if (apiStatusEl) apiStatusEl.textContent = 'Некорректный Base URL: требуется защищённый адрес https:// (или http://localhost) без логина/пароля в URL.';
      apiBaseUrlInp?.focus();
      return;
    }
    aiService.saveConfig({
      provider: apiProviderSel.value,
      protocol: apiProtocolSel.value,
      baseUrl: validUrl,
      profiles: {
        attributes: { model: modelVal, thinkingLevel: pendingThinkingAttr },
        dashboard: { model: modelVal, thinkingLevel: pendingThinkingDash },
        risk: { model: modelVal, thinkingLevel: pendingThinkingRisk }
      },
      apiKey: apiKeyInp.value
    });
    syncApiBadges();
    apiDlg.close();
    toast('Настройки AI API сохранены');
  });

  apiTestBtn?.addEventListener('click', async () => {
    const keyVal = apiKeyInp.value.trim();
    if (!keyVal) {
      if (apiStatusEl) apiStatusEl.textContent = 'Введите API-ключ для проверки соединения.';
      apiKeyInp.focus();
      return;
    }
    const modelVal = getEffectiveSelectedModel();
    if (!modelVal) {
      if (apiStatusEl) apiStatusEl.textContent = 'Укажите идентификатор модели (Model ID).';
      apiModelInp?.focus();
      return;
    }
    const validUrl = aiService.validateBaseUrl(apiBaseUrlInp.value);
    if (!validUrl) {
      if (apiStatusEl) apiStatusEl.textContent = 'Некорректный Base URL: требуется защищённый адрес https:// (или http://localhost) без логина/пароля в URL.';
      apiBaseUrlInp?.focus();
      return;
    }
    aiService.saveConfig({
      provider: apiProviderSel.value,
      protocol: apiProtocolSel.value,
      baseUrl: validUrl,
      profiles: {
        attributes: { model: modelVal, thinkingLevel: pendingThinkingAttr },
        dashboard: { model: modelVal, thinkingLevel: pendingThinkingDash },
        risk: { model: modelVal, thinkingLevel: pendingThinkingRisk }
      },
      apiKey: keyVal
    });
    syncApiBadges();
    apiTestBtn.setAttribute('aria-busy', 'true');
    if (apiStatusEl) apiStatusEl.textContent = 'Проверяем соединение с API…';

    try {
      const reply = await aiService.testConnection();
      if (apiStatusEl) apiStatusEl.textContent = `Успешно (${aiService.protocol}): ${reply || 'OK'}`;
    } catch (err) {
      if (apiStatusEl) apiStatusEl.textContent = `Ошибка: ${err.message}`;
    } finally {
      apiTestBtn.removeAttribute('aria-busy');
    }
  });

  apiClearBtn?.addEventListener('click', async () => {
    const ok = await confirmDataAction({
      title: 'Очистить API-ключ?',
      description: 'API-ключ будет удалён из памяти сессии и из localStorage браузера. Настройки провайдера и модели останутся.',
      confirmLabel: 'Очистить ключ',
      danger: true
    });
    if (!ok) return;
    aiService.clearConfig();
    apiKeyInp.value = '';
    syncApiBadges();
    if (apiStatusEl) apiStatusEl.textContent = 'API-ключ очищен из браузера.';
    toast('API-ключ удалён');
  });

  const dashModelSelect = $('#dash-local-model-select');
  const dashModelDiff = $('#dash-local-model-diff');
  const dashMirrorToggle = $('#btn-dash-mirror-toggle');
  const dashMirrorWrap = $('#dash-local-mirror-wrap');
  const dashMirrorUrl = $('#dash-local-mirror-url');
  const dashCacheSwitch = $('#dash-local-cache-switch');
  const dashCacheStatus = $('#dash-local-cache-status');
  const dashCacheHint = $('#dash-local-cache-hint');

  /* ==========================================================================
     RGM Attribute Extraction: Level 1 (Wasm) / Level 2 (WebGPU) / Level 3 (API)
     ========================================================================== */
  const localModelSelect = $('#local-model-select');
  const localModelDiff = $('#local-model-diff');
  const localMirrorToggle = $('#btn-local-mirror-toggle');
  const localMirrorWrap = $('#local-mirror-wrap');
  const localMirrorUrl = $('#local-mirror-url');
  const localCacheSwitch = $('#local-cache-switch');
  const localCacheStatus = $('#local-cache-status');
  const localCacheHint = $('#local-cache-hint');
  const localConfirmDlg = $('#local-confirm-dlg');
  const localConfirmBody = $('#local-confirm-body');
  const localConfirmSwitch = $('#local-confirm-cache-switch');
  const localConfirmGo = $('#local-confirm-go');
  const localConfirmCancel = $('#local-confirm-cancel');
  const localConfirmX = $('#local-confirm-x');
  localConfirmDlg?.addEventListener('close', () => { localConfirmDlg.returnValue = ''; });

  async function refreshLocalCacheStatus() {
    const status = await localLlmService.inspectCacheStatus();
    const hasFiles = Boolean(status.cached);
    const text = !localLlmService.cacheEnabled
      ? (hasFiles ? 'Очистится' : '')
      : (hasFiles ? 'Сохранён' : 'Пуст');
    [localCacheStatus, dashCacheStatus].forEach((el) => {
      if (!el) return;
      el.textContent = text;
      el.hidden = !text;
    });
    ['#btn-clear-local-cache', '#btn-clear-dash-cache'].forEach((sel) => {
      const btn = $(sel);
      if (btn) btn.hidden = !hasFiles && !localLlmService.cacheEnabled;
    });
  }

  function safeExternalUrl(raw, fallback = 'https://www.apache.org/licenses/LICENSE-2.0') {
    try {
      const u = new URL(String(raw || ''), window.location.origin);
      return u.protocol === 'https:' ? u.href : fallback;
    } catch {
      return fallback;
    }
  }

  let localDeviceCaps = null;

  async function refreshLocalDeviceCapabilities(force = false) {
    try {
      localDeviceCaps = await localLlmService.inspectDeviceCapabilities(force);
    } catch {
      localDeviceCaps = null;
    }
    applyLocalModelCapabilitiesToSelects();
    renderLocalModelDiff();
  }

  function applyLocalModelCapabilitiesToSelects() {
    const groups = new Map();
    Object.values(LOCAL_MODEL_TIERS).forEach((spec) => {
      const g = spec.group || 'Локальные модели';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(spec);
    });

    let html = '<button type="button"><selectedcontent></selectedcontent></button>';
    for (const [groupName, specs] of groups.entries()) {
      html += `<optgroup label="${esc(groupName)}">`;
      specs.forEach((spec) => {
        const cap = localDeviceCaps?.models?.[spec.key];
        const isDisabled = Boolean(cap && !cap.available);
        const runtime = localLlmService.resolveRuntimeModel(spec, localDeviceCaps ? localDeviceCaps.hasF16 : true);
        const qual = Number.isFinite(spec.qualityScore) ? `${spec.qualityScore.toFixed(1)}/10` : '—';
        const qualTone = getQualityToneClass(spec.qualityScore);
        const reasonBadge = isDisabled ? `<span class="opt-local-badge">${esc(cap.reason)}</span>` : '';
        html += `<option value="${esc(spec.key)}"${isDisabled ? ' disabled' : ''}><span class="loc-opt-row"><span class="opt-name">${esc(runtime.displayName || spec.shortName)}${reasonBadge}</span><span class="sr-only"> (${esc(spec.sizeText)}) · Качество </span><span class="opt-qual ${qualTone}">${qual}</span><span class="sr-only"> · VRAM </span><span class="loc-opt-vram">${esc(runtime.vramShort || runtime.vramText)}</span></span></option>`;
      });
      html += '</optgroup>';
    }

    [localModelSelect, dashModelSelect].forEach((sel) => {
      if (!sel) return;
      setSafeHtml(sel, html);
      sel.value = localLlmService.modelKey;
    });
  }

  function buildLocalHardwareHint(caps) {
    if (!caps) return '';
    if (!caps.webgpuOk) {
      return `<li class="spec-tile spec-hw-warn"><span class="spec-k">WebGPU</span><span class="spec-v">${esc(caps.webgpuReason)}</span></li>`;
    }
    const disabledEntries = Object.entries(caps.models || {})
      .filter(([, st]) => !st.available)
      .map(([k, st]) => `${LOCAL_MODEL_TIERS[k]?.shortName || k} (${st.reason})`);
    if (disabledEntries.length) {
      return `<li class="spec-tile spec-hw-warn"><span class="spec-k">Совет</span><span class="spec-v">Выберите ${esc(LOCAL_MODEL_TIERS[caps.recommendedModelKey]?.shortName || '2B')}</span></li>`;
    }
    const v = caps.gpuVendor || '';
    let recText = '3.5 4B (баланс) · 2B (быстрее)';
    if (v === 'nvidia' || v === 'amd') {
      const vName = v === 'nvidia' ? 'NVIDIA' : 'AMD';
      recText = `${vName}: 3.5 4B · 9B от 8 ГБ VRAM`;
    } else if (v === 'apple') {
      recText = 'Apple: 3.5 4B · 9B от 16 ГБ ОЗУ';
    } else if (v === 'intel') {
      recText = 'Intel: 3.5 2B · 4B точнее';
    }
    return `<li class="spec-tile"><span class="spec-k">Совет</span><span class="spec-v" title="${esc(recText)}">${esc(recText)}</span></li>`;
  }

  function renderLocalModelDiff() {
    const spec = localLlmService.getActiveModelSpec();
    const runtime = localLlmService.resolveRuntimeModel(spec, localDeviceCaps ? localDeviceCaps.hasF16 : true);
    const licHref = esc(safeExternalUrl(spec.licenseUrl));
    const hwRowHtml = buildLocalHardwareHint(localDeviceCaps);
    const html = `
      <li class="spec-tile"><span class="spec-k">Скорость</span><span class="spec-v">${esc(runtime.speedDetailText || `${spec.batchEtaText} (${spec.tpsText})`)}</span></li>
      <li class="spec-tile"><span class="spec-k">Загрузка</span><span class="spec-v">${esc(spec.dlDetailText || `${spec.dlTimeText} (${spec.sizeText})`)}</span></li>
      <li class="spec-tile"><span class="spec-k">Память</span><span class="spec-v">${esc(runtime.vramText)}</span></li>
      ${hwRowHtml}
      <li class="spec-tile spec-tile-last">
        <span class="spec-k">Лицензия</span>
        <a class="spec-v spec-license-link" href="${licHref}" target="_blank" rel="noopener noreferrer" title="Открыть официальный файл LICENSE модели">${esc(spec.licenseShort || spec.license)} <span aria-hidden="true">↗</span></a>
      </li>`;
    [localModelDiff, dashModelDiff].forEach((el) => {
      if (el) setSafeHtml(el, html);
    });
  }

  function applySwitchUi(el, checked) {
    if (!el) return;
    el.checked = Boolean(checked);
    if (!('switch' in HTMLInputElement.prototype)) {
      el.classList.add('sw-fallback');
      el.setAttribute('role', 'switch');
    }
    el.setAttribute('aria-checked', String(el.checked));
  }


  function setMirrorWrapOpen(btn, wrap, isOpen) {
    if (!wrap) return;
    wrap.hidden = !isOpen;
    if (btn) {
      btn.setAttribute('aria-expanded', String(isOpen));
      btn.classList.toggle('is-active', isOpen);
    }
  }

  function syncLocalAiControlsUi() {
    applyLocalModelCapabilitiesToSelects();
    if (!localDeviceCaps) refreshLocalDeviceCapabilities();
    [localMirrorUrl, dashMirrorUrl].forEach((inp) => {
      if (inp) inp.value = localLlmService.mirrorUrl || '';
    });
    if (localLlmService.mirrorUrl) {
      setMirrorWrapOpen(localMirrorToggle, localMirrorWrap, true);
      setMirrorWrapOpen(dashMirrorToggle, dashMirrorWrap, true);
    }
    renderLocalModelDiff();

    applySwitchUi(localCacheSwitch, localLlmService.cacheEnabled);
    applySwitchUi(dashCacheSwitch, localLlmService.cacheEnabled);
    applySwitchUi(localConfirmSwitch, localLlmService.cacheEnabled);

    const cachePolicyHtml = localLlmService.cacheEnabled
      ? '<span class="cache-policy-k">Локальный кэш</span><span class="cache-policy-v">Старт за ~2–5 сек</span>'
      : '<span class="cache-policy-k">Автоочистка</span><span class="cache-policy-v">При закрытии или отмене</span>';
    [localCacheHint, dashCacheHint].forEach((el) => {
      if (el) setSafeHtml(el, cachePolicyHtml);
    });

    const localBatchInp = $('#local-batch-size');
    const localBatchDec = $('#local-batch-dec');
    const localBatchDefHint = $('#local-batch-def-hint');
    if (localBatchInp) localBatchInp.value = String(localLlmService.batchSize);
    if (localBatchDec) localBatchDec.disabled = localLlmService.batchSize <= 1;
    if (localBatchDefHint) localBatchDefHint.textContent = `(по умолч. ${localLlmService.getDefaultBatchSize()})`;

    refreshLocalCacheStatus();
    getDashboardApi()?.syncDashAiModeUi?.();
  }

  function renderConfirmModalBody() {
    if (!localConfirmBody) return;
    const spec = localLlmService.getActiveModelSpec();
    const runtime = localLlmService.resolveRuntimeModel(spec, localDeviceCaps ? localDeviceCaps.hasF16 : true);
    const srcUrl = localLlmService.mirrorUrl
      ? esc(localLlmService.mirrorUrl)
      : 'Hugging Face CDN (mlc-ai)';
    setSafeHtml(localConfirmBody, `
      <p><b>Что произойдёт сейчас:</b> браузер скачает локальную нейросеть <b>${esc(runtime.displayName || spec.shortName)}</b> (${esc(spec.sizeText)}, ${esc(runtime.vramText)}) напрямую без передачи ваших данных на сторонний сервер.</p>
      <p><b>Откуда скачивается:</b> веса модели — <code>${srcUrl}</code>; движок WebLLM — <code>esm.run</code>; WebGPU-шейдеры (.wasm) — <code>raw.githubusercontent.com</code>.</p>
      <p><b>Куда сохраняется:</b> во временное/локальное хранилище <code>Cache API</code> вашего браузера на этом компьютере.</p>
      <p><b>Производительность и качество:</b> ${esc(spec.tpsText)}, ${esc(spec.batchEtaText)}. ${esc(spec.qualityNote)}.</p>
      <p><b>Когда модель удалится:</b> при выключенном переключателе ниже (по умолчанию) все скачанные файлы удаляются <b>сразу после обработки, при отмене или при закрытии вкладки</b> — даже если загрузка успела дойти только до 5%, 50% или 100%.</p>`);
  }

  function confirmLocalDownload() {
    return new Promise((resolve) => {
      if (!localConfirmDlg) {
        resolve(true);
        return;
      }
      syncLocalAiControlsUi();
      renderConfirmModalBody();

      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        localConfirmGo?.removeEventListener('click', onGo);
        localConfirmCancel?.removeEventListener('click', onCancel);
        localConfirmX?.removeEventListener('click', onCancel);
        localConfirmDlg.removeEventListener('close', onClose);
        if (localConfirmDlg.open) localConfirmDlg.close();
        resolve(ok);
      };
      const onGo = () => finish(true);
      const onCancel = () => finish(false);
      const onClose = () => finish(false);

      localConfirmGo?.addEventListener('click', onGo);
      localConfirmCancel?.addEventListener('click', onCancel);
      localConfirmX?.addEventListener('click', onCancel);
      localConfirmDlg.addEventListener('close', onClose);
      localConfirmDlg.showModal();
    });
  }


  function handleModelSelectChange(e) {
    const nextKey = e.target.value;
    const cap = localDeviceCaps?.models?.[nextKey];
    if (cap && !cap.available) {
      toast(`Модель недоступна: ${cap.reason}`);
      applyLocalModelCapabilitiesToSelects();
      return;
    }
    localLlmService.setModelKey(nextKey);
    syncLocalAiControlsUi();
    const spec = localLlmService.getActiveModelSpec();
    toast(`Выбрана локальная модель: ${spec.shortName}`);
  }

  localModelSelect?.addEventListener('change', handleModelSelectChange);
  dashModelSelect?.addEventListener('change', handleModelSelectChange);

  function bindMirrorToggle(btn, wrap, input) {
    btn?.addEventListener('click', () => {
      if (!wrap) return;
      const nextOpen = wrap.hidden;
      setMirrorWrapOpen(btn, wrap, nextOpen);
      if (nextOpen && input) input.focus();
    });
  }

  bindMirrorToggle(localMirrorToggle, localMirrorWrap, localMirrorUrl);
  bindMirrorToggle(dashMirrorToggle, dashMirrorWrap, dashMirrorUrl);

  function handleMirrorInputChange(e) {
    localLlmService.setMirrorUrl(e.target.value);
    syncLocalAiControlsUi();
    toast(localLlmService.mirrorUrl ? 'Установлено зеркало для весов' : 'Используется Hugging Face CDN');
  }

  localMirrorUrl?.addEventListener('change', handleMirrorInputChange);
  dashMirrorUrl?.addEventListener('change', handleMirrorInputChange);

  async function handleCacheSwitchChange(enabled) {
    localLlmService.setCacheEnabled(enabled);
    syncLocalAiControlsUi();

    if (!enabled) {
      await localLlmService.purgeAllLocalCaches();
      await refreshLocalCacheStatus();
      toast('Кэширование отключено — сохранённые файлы модели удалены');
    } else {
      toast('Кэширование включено — модель будет сохраняться в браузере');
    }
  }

  localCacheSwitch?.addEventListener('change', () => handleCacheSwitchChange(localCacheSwitch.checked));
  dashCacheSwitch?.addEventListener('change', () => handleCacheSwitchChange(dashCacheSwitch.checked));
  localConfirmSwitch?.addEventListener('change', () => handleCacheSwitchChange(localConfirmSwitch.checked));

  async function clearAllLocalCacheAction() {
    await localLlmService.purgeAllLocalCaches();
    await refreshLocalCacheStatus();
    toast('Кэш локальной модели полностью очищен');
  }

  $('#btn-clear-local-cache')?.addEventListener('click', clearAllLocalCacheAction);
  $('#btn-clear-dash-cache')?.addEventListener('click', clearAllLocalCacheAction);


  syncApiBadges();
  syncLocalAiControlsUi();

  initializedApi = {
    openSettingsDialog,
    openApiDialog,
    renderSettingsDataPanel,
    syncApiBadges,
    syncLocalAiControlsUi,
    refreshLocalCacheStatus,
    confirmLocalDownload
  };
  return initializedApi;
}
