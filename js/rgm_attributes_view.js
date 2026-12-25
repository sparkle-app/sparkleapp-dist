/**
 * Sparkle — RGM Attribute Extraction View (#attributes)
 * Lazy-loaded on first visit to #attributes (Level 1 Wasm / Level 2 WebGPU / Level 3 API).
 */

import { initWasmEngine, getWasmEngine } from './wasm_loader.js?v=3.58.28';
import { aiService } from './ai_service.js?v=3.58.28';
import { localLlmService } from './local_llm_service.js?v=3.58.28';
import { esc, setSafeHtml, closePopupMenu, setupPopupMenu, downloadBlob } from './ui_helpers.js?v=3.58.28';
import { csvEscape } from './bi_utils.js?v=3.58.28';
import {
  readAttrPersistFlag,
  writeAttrPersistFlag,
  saveAttrCheckpointToDisk,
  loadAttrCheckpointFromDisk,
  clearAttrCheckpointFromDisk,
  saveAttrResultToDisk,
  loadAttrResultFromDisk,
  clearAllAttrDiskData
} from './attr_checkpoint_store.js?v=3.58.28';

'use strict';

let initializedApi = null;

export function initRgmAttributesView(deps) {
  if (initializedApi) return initializedApi;
  const {
    $,
    $$,
    toast,
    openApiDialog,
    setStepState,
    bindFullTooltips,
    syncLocalAiControlsUi,
    refreshLocalCacheStatus,
    confirmLocalDownload,
    confirmDataAction
  } = deps;

  const B = $('[data-v="attributes"]');
  const SAMPLE_RGM = 'сырпарм200гготовкупотр599рСЫРЗАВОД';
  let lastRgmCsv = '';
  let lastRgmRealCsv = '';
  let lastRgmMatrix = [];
  let lastRgmHeaders = [];
  let lastRgmRows = [];
  let lastRgmCellStyles = {};

  const rgmInstrWrap = $('#rgm-instr-wrap');
  const rgmInstructions = $('#rgm-instructions');
  const wasmSubNote = $('#wasm-sub-note');
  const apiSubBar = $('#api-sub-bar');
  const localAiPanel = $('#local-ai-panel');
  const resLimitNote = $('#res-limit-note');
  const localAiProgressBox = $('#local-ai-progress-box');
  const localAiProg = $('#local-ai-prog');
  const localAiStatus = $('#local-ai-status');
  const rgmSkeleton = $('#rgm-skeleton');
  const rgmStorageSeg = $('#rgm-storage-seg');
  const rgmResumeBar = $('#rgm-resume-bar');
  const rgmResumeText = $('#rgm-resume-text');
  const btnRgmResume = $('#btn-rgm-resume');
  const btnRgmPartialShow = $('#btn-rgm-partial-show');
  const btnRgmResumeDiscard = $('#btn-rgm-resume-discard');

  let activeCheckpoint = null;

  function syncApiBatchHint() {
    const rec = aiService.getRecommendedBatchSize();
    const hintEl = $('#api-batch-def-hint');
    const inp = $('#api-batch-size');
    const dec = $('#api-batch-dec');
    if (hintEl) hintEl.textContent = `(по умолч. ${rec})`;
    if (inp) inp.value = String(aiService.batchSize);
    if (dec) dec.disabled = aiService.batchSize <= 1;
  }

  function syncRgmStorageUi() {
    const isDisk = readAttrPersistFlag();
    if (rgmStorageSeg) {
      $$('[data-rgm-storage]', rgmStorageSeg).forEach((btn) => {
        const wantDisk = btn.dataset.rgmStorage === 'disk';
        btn.setAttribute('aria-pressed', String(wantDisk === isDisk));
      });
    }
  }

  function updateResumeBar() {
    if (!rgmResumeBar) return;
    if (!activeCheckpoint || !Array.isArray(activeCheckpoint.resolvedEntries) || !activeCheckpoint.resolvedEntries.length) {
      rgmResumeBar.hidden = true;
      return;
    }
    const done = activeCheckpoint.doneItems || activeCheckpoint.resolvedEntries.length;
    const total = activeCheckpoint.totalItems || activeCheckpoint.productLines?.length || done;
    const where = readAttrPersistFlag() ? 'IndexedDB' : 'RAM';
    if (rgmResumeText) {
      rgmResumeText.textContent = `Незавершённый разбор (${where}): готово ${done} из ${total} товаров.`;
    }
    if (btnRgmPartialShow) btnRgmPartialShow.hidden = done <= 0;
    rgmResumeBar.hidden = false;
  }

  async function setAttrStorageMode(toDisk, { confirm = true } = {}) {
    const curDisk = readAttrPersistFlag();
    if (Boolean(toDisk) === curDisk) return false;
    const ok = confirm && typeof confirmDataAction === 'function'
      ? await confirmDataAction({
        title: toDisk
          ? 'Сохранять прогресс и таблицу на диск (IndexedDB)?'
          : 'Перевести разбор атрибутов в режим «Сессия»?',
        description: toDisk
          ? 'Промежуточные чекпоинты будут сохраняться на диске в IndexedDB по мере обработки пакетов (для возобновления после перезагрузки). После завершения чекпоинты удалятся автоматически, останется только итоговая таблица.'
          : 'Все чекпоинты и сохранённая таблица будут удалены с диска (IndexedDB). Данные останутся только в памяти текущей сессии до закрытия вкладки.',
        confirmLabel: toDisk ? 'Включить Диск' : 'Перевести в Сессию',
        danger: !toDisk
      })
      : true;
    if (!ok) return false;

    writeAttrPersistFlag(Boolean(toDisk));
    if (toDisk) {
      if (activeCheckpoint) {
        await saveAttrCheckpointToDisk(activeCheckpoint);
      } else if (lastRgmRows.length && lastRgmHeaders.length) {
        await saveAttrResultToDisk({
          headers: lastRgmHeaders,
          coreHeaders: lastRgmCoreHeaders,
          secondaryHeaders: lastRgmSecondaryHeaders,
          rows: lastRgmRows,
          matrix: lastRgmMatrix,
          cellStyles: lastRgmCellStyles,
          csv: lastRgmCsv,
          realCsv: lastRgmRealCsv
        });
      }
      toast('Выделение атрибутов: Диск (IndexedDB)');
    } else {
      await clearAllAttrDiskData();
      toast('Выделение атрибутов: Сессия (RAM), данные на диске очищены');
    }
    syncRgmStorageUi();
    updateResumeBar();
    return true;
  }

  if (rgmStorageSeg) {
    $$('[data-rgm-storage]', rgmStorageSeg).forEach((btn) => {
      btn.addEventListener('click', () => {
        setAttrStorageMode(btn.dataset.rgmStorage === 'disk', { confirm: true });
      });
    });
  }

  $('#btn-rgm-clear-hdr')?.addEventListener('click', async () => {
    const ok = await confirmDataAction({
      title: 'Очистить данные выделения атрибутов?',
      description: readAttrPersistFlag()
        ? 'Загруженный файл, промежуточные чекпоинты и итоговая таблица будут удалены из памяти сессии и из IndexedDB браузера.'
        : 'Загруженный файл и итоговая таблица будут удалены из памяти текущей сессии.',
      confirmLabel: 'Очистить',
      danger: true
    });
    if (!ok) return;
    clearRgmState();
    await clearAllAttrDiskData();
    updateResumeBar();
    toast('Данные выделения атрибутов очищены');
  });

  function syncRgmModeUi() {
    const mode = $('input[name="rgm-mode"]:checked')?.value || 'wasm';

    if (wasmSubNote) wasmSubNote.hidden = mode !== 'wasm';
    if (localAiPanel) localAiPanel.hidden = mode !== 'local-ai';
    if (apiSubBar) apiSubBar.hidden = mode !== 'ai';

    if (rgmInstructions && rgmInstrWrap) {
      const isWasm = mode === 'wasm';
      rgmInstructions.disabled = isWasm;
      rgmInstrWrap.classList.toggle('is-disabled', isWasm);
      if (isWasm) {
        rgmInstrWrap.title = 'Инструкции доступны только при выборе AI (Локальный AI WebGPU или AI-агент API)';
        rgmInstructions.placeholder = 'Доступно для AI (WebGPU / API)';
      } else {
        rgmInstrWrap.title = 'Произвольные инструкции для AI-обработки строк';
        rgmInstructions.placeholder = 'Например: бренды с заглавной; «ж/б» → «Жестяная банка»';
      }
    }

    if (mode === 'local-ai') {
      localLlmService.bindTabCloseAutoPurgeOnce?.();
      syncLocalAiControlsUi();
    }
  }

  $$('input[name="rgm-mode"]').forEach((radio) => {
    radio.addEventListener('change', syncRgmModeUi);
  });

  $('#btn-cancel-local-ai')?.addEventListener('click', async () => {
    const mode = $('input[name="rgm-mode"]:checked')?.value || 'wasm';
    aiService.cancelActiveRequest();
    localLlmService.terminateWorker();
    if (mode === 'local-ai' && !localLlmService.cacheEnabled) {
      await localLlmService.purgeAllLocalCaches();
    }
    await refreshLocalCacheStatus();
    setStepState(B, 'i');
    $('#send').removeAttribute('aria-busy');
    toast(mode === 'ai' ? 'API-обработка отменена' : 'Локальная обработка отменена');
  });

  function bindBatchStepper({ inputId, decId, incId, errId, step, defaultValue, getValue, setValue }) {
    const inp = $(inputId);
    const decBtn = $(decId);
    const incBtn = $(incId);
    const errEl = $(errId);
    if (!inp) return;

    const syncButtons = (val) => {
      if (decBtn) decBtn.disabled = val <= 1;
    };

    const clearErr = () => {
      inp.removeAttribute('aria-invalid');
      if (errEl) errEl.hidden = true;
    };

    const showErr = () => {
      inp.setAttribute('aria-invalid', 'true');
      if (errEl) errEl.hidden = false;
    };

    const resolveDefault = () => (typeof defaultValue === 'function' ? defaultValue() : defaultValue);

    const commit = (rawVal, fallbackToDefault = true) => {
      const cleaned = String(rawVal ?? '').trim();
      const parsed = Number.parseInt(cleaned, 10);
      if (!/^\d+$/.test(cleaned) || !Number.isFinite(parsed) || parsed < 1) {
        if (fallbackToDefault) {
          const safe = Math.max(1, getValue() || resolveDefault());
          inp.value = String(safe);
          clearErr();
          syncButtons(safe);
          return safe;
        }
        showErr();
        return null;
      }
      const saved = setValue(parsed);
      inp.value = String(saved);
      clearErr();
      syncButtons(saved);
      return saved;
    };

    const initial = Math.max(1, getValue() || resolveDefault());
    inp.value = String(initial);
    syncButtons(initial);

    inp.addEventListener('input', () => {
      const cleaned = inp.value.trim();
      if (/^\d+$/.test(cleaned) && Number.parseInt(cleaned, 10) >= 1) {
        const saved = setValue(Number.parseInt(cleaned, 10));
        clearErr();
        syncButtons(saved);
      } else if (cleaned === '') {
        clearErr();
      }
    });

    inp.addEventListener('blur', () => {
      commit(inp.value, true);
    });

    inp.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(inp.value, true);
        inp.blur();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const cur = Math.max(1, Number.parseInt(inp.value, 10) || getValue() || resolveDefault());
        commit(cur + step, true);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const cur = Math.max(1, Number.parseInt(inp.value, 10) || getValue() || resolveDefault());
        commit(Math.max(1, cur - step), true);
      }
    });

    decBtn?.addEventListener('click', () => {
      const cur = Math.max(1, Number.parseInt(inp.value, 10) || getValue() || resolveDefault());
      commit(Math.max(1, cur - step), true);
    });

    incBtn?.addEventListener('click', () => {
      const cur = Math.max(1, Number.parseInt(inp.value, 10) || getValue() || resolveDefault());
      commit(cur + step, true);
    });
  }

  bindBatchStepper({
    inputId: '#api-batch-size',
    decId: '#api-batch-dec',
    incId: '#api-batch-inc',
    errId: '#api-batch-err',
    step: 10,
    defaultValue: () => aiService.getRecommendedBatchSize(),
    getValue: () => aiService.batchSize,
    setValue: (v) => aiService.setBatchSize(v)
  });

  bindBatchStepper({
    inputId: '#local-batch-size',
    decId: '#local-batch-dec',
    incId: '#local-batch-inc',
    errId: '#local-batch-err',
    step: 1,
    defaultValue: () => localLlmService.getDefaultBatchSize(),
    getValue: () => localLlmService.batchSize,
    setValue: (v) => localLlmService.setBatchSize(v)
  });

  // Toggletip hover/focus & accessibility sync for API Free Tier limits (? button)
  (() => {
    const trigger = $('#faq-limits-help-btn');
    const tip = $('#faq-limits-tip');
    if (!trigger || !tip) return;

    // Fallback for browsers where popover="hint" degrades to "manual" (e.g. Safari)
    const probe = document.createElement('div');
    probe.popover = 'hint';
    if (probe.popover !== 'hint') {
      document.addEventListener('beforetoggle', (e) => {
        if (e.target === tip && e.newState === 'open' && tip.getAttribute('popover') === 'hint') {
          tip.popover = 'auto';
        }
      }, true);
    }

    // Sync aria-expanded from popover toggle (capture phase because toggle does not bubble)
    document.addEventListener('toggle', (e) => {
      if (e.target === tip) {
        trigger.setAttribute('aria-expanded', String(e.newState === 'open'));
      }
    }, true);

    // Hover & keyboard focus fallback when native interestfor is not supported
    if (!('interestForElement' in HTMLButtonElement.prototype)) {
      let closeTimer = null;
      const cancelClose = () => {
        if (closeTimer) {
          clearTimeout(closeTimer);
          closeTimer = null;
        }
      };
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

  localLlmService.bindTabCloseAutoPurgeOnce?.();

  const rgmColsInput = $('#rgm-cols');
  const rgmProductsInput = $('#inp');
  const rgmFileInput = $('#rgm-file-inp');
  const rgmImportNote = $('#rgm-import-note');
  const rgmImportText = $('#rgm-import-text');
  const importDlg = $('#import-dlg');
  const impSecondaryChk = $('#imp-secondary-chk');
  const impProgressBox = $('#imp-progress-box');
  const impProgressStage = $('#imp-progress-stage');
  const impProgressPct = $('#imp-progress-pct');
  const impProgressBar = $('#imp-progress-bar');
  const impProgressFile = $('#imp-progress-file');
  const impCancelLoadBtn = $('#imp-cancel-load');
  const impMappingBox = $('#imp-mapping-box');
  const impMapFile = $('#imp-map-file');
  const impMapSummary = $('#imp-map-summary');
  const impMapList = $('#imp-map-list');
  const impParamsChips = $('#imp-params-chips');
  const impParamsCnt = $('#imp-params-cnt');
  const impParamAddInp = $('#imp-param-add-inp');
  const impParamAddBtn = $('#imp-param-add-btn');
  const impMapError = $('#imp-map-error');
  const impChooseFileBtn = $('#imp-choose-file');
  const impApplyBtn = $('#imp-apply-btn');
  const impRechooseBtn = $('#imp-rechoose-btn');

  let importMode = 'simple';
  let importPreserveSecondary = false;
  let pendingAnalyzedFile = null;
  let pendingColumnRoles = {};
  let pendingSecondaryMemory = new Set();
  let pendingTargetParams = [];
  let importedContext = null;
  let chipAnnounceTimer = null;
  let activeImportAbortController = null;

  function setImportLoadingProgress(pct, stage = 'Чтение файла…', fileLabel = '') {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (impProgressBar) impProgressBar.value = clamped;
    if (impProgressPct) impProgressPct.textContent = `${clamped}%`;
    if (impProgressStage && stage) impProgressStage.textContent = stage;
    if (impProgressFile && fileLabel) impProgressFile.textContent = fileLabel;
  }

  function abortActiveImportLoad() {
    if (activeImportAbortController) {
      activeImportAbortController.abort();
      activeImportAbortController = null;
    }
    if (impProgressBox) impProgressBox.hidden = true;
  }

  function announceChipOrder(msg) {
    const live = $('#live');
    if (!live) return;
    clearTimeout(chipAnnounceTimer);
    live.textContent = '';
    chipAnnounceTimer = setTimeout(() => { live.textContent = msg; }, 500);
  }

  function moveChipNode(container, chip, refNode) {
    if ('moveBefore' in Element.prototype) {
      container.moveBefore(chip, refNode || null);
    } else if (refNode) {
      refNode.before(chip);
    } else {
      container.append(chip);
    }
  }

  function animateChipsFlip(container, beforeRects) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const chips = [...container.querySelectorAll('.imp-param-chip')];
    chips.forEach((chip) => {
      const prev = beforeRects.get(chip);
      if (!prev) return;
      const next = chip.getBoundingClientRect();
      const dx = prev.left - next.left;
      const dy = prev.top - next.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
      chip.animate(
        [{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }],
        { duration: 160, easing: 'ease-out' }
      );
    });
  }

  function syncTargetParamsFromDom() {
    if (!impParamsChips) return;
    const chips = [...impParamsChips.querySelectorAll('.imp-param-chip')];
    pendingTargetParams = chips.map((el) => el.dataset.paramName || '').filter(Boolean);
    chips.forEach((el, idx) => {
      const rm = el.querySelector('.imp-chip-rm');
      if (rm) rm.dataset.paramIdx = String(idx);
    });
  }

  function colIndexToExcelLetter(idx) {
    let n = idx;
    let out = '';
    while (n >= 0) {
      out = String.fromCharCode((n % 26) + 65) + out;
      n = Math.floor(n / 26) - 1;
    }
    return out;
  }

  function addTargetParamsFromList(items) {
    const seen = new Set(pendingTargetParams.map((p) => p.toLowerCase()));
    let added = 0;
    for (const raw of items) {
      const cleaned = String(raw || '').trim();
      const low = cleaned.toLowerCase();
      if (!cleaned || seen.has(low)) continue;
      seen.add(low);
      pendingTargetParams.push(cleaned);
      added++;
    }
    return added;
  }

  function syncImportModeUi() {
    $$('input[name="imp-mode"]').forEach((r) => {
      r.checked = r.value === importMode;
    });
    if (impSecondaryChk) impSecondaryChk.checked = importPreserveSecondary;
  }

  function clearImportedBuffer() {
    importedContext = null;
    if (rgmImportNote) rgmImportNote.hidden = true;
    if (rgmImportText) rgmImportText.textContent = '';
    if (rgmFileInput) rgmFileInput.value = '';
  }

  function resetImportDialogMapping() {
    pendingAnalyzedFile = null;
    pendingColumnRoles = {};
    pendingSecondaryMemory = new Set();
    pendingTargetParams = [];
    if (impMappingBox) impMappingBox.hidden = true;
    impMapList?.replaceChildren();
    impParamsChips?.replaceChildren();
    if (impParamAddInp) impParamAddInp.value = '';
    if (impMapError) {
      impMapError.hidden = true;
      impMapError.textContent = '';
    }
    if (impChooseFileBtn) impChooseFileBtn.hidden = false;
    if (impApplyBtn) {
      impApplyBtn.hidden = true;
      impApplyBtn.disabled = false;
    }
    if (impRechooseBtn) impRechooseBtn.hidden = true;
  }

  function updateImportValidationState() {
    if (!pendingAnalyzedFile || !impApplyBtn) return true;
    const cols = pendingAnalyzedFile.columns || [];
    const unassignedCount = cols.filter((c) => !pendingColumnRoles[c.index]).length;
    const productCount = cols.filter((c) => pendingColumnRoles[c.index] === 'product').length;
    let errorMsg = '';

    if (unassignedCount > 0) {
      errorMsg = `Выберите роль для всех колонок (не выбрано: ${unassignedCount}).`;
    } else if (productCount !== 1) {
      errorMsg = 'Выберите ровно одну колонку с ролью «Название товара».';
    } else if (pendingTargetParams.length === 0) {
      errorMsg = 'Добавьте хотя бы один атрибут для выделения.';
    }

    impApplyBtn.disabled = Boolean(errorMsg);
    if (impMapError) {
      impMapError.textContent = errorMsg;
      impMapError.hidden = !errorMsg;
    }
    return !errorMsg;
  }

  function bindChipReorderInteractions(container) {
    let activePointerId = null;
    let dragChip = null;
    let dragHandle = null;
    let startX = 0;
    let startY = 0;
    let currentRefNode = undefined;
    let kbdGrabbedChip = null;
    let kbdOriginRef = null;
    let isMovingKbd = false;

    const clearDropMarkers = () => {
      container.querySelectorAll('.is-drop-before, .is-drop-after').forEach((el) => {
        el.classList.remove('is-drop-before', 'is-drop-after');
      });
    };

    const computeDropRef = (clientX, clientY, movingChip) => {
      const siblings = [...container.querySelectorAll('.imp-param-chip')].filter((el) => el !== movingChip);
      if (!siblings.length) return { refNode: null, markerEl: null, markerSide: null };

      // Group siblings by visual row (wrapped flex) using layout boxes
      const rects = siblings.map((el) => ({ el, r: el.getBoundingClientRect() }));
      let closest = null;
      let bestRowDist = Infinity;
      for (const item of rects) {
        const cy = (item.r.top + item.r.bottom) / 2;
        const dist = Math.abs(clientY - cy);
        if (dist < bestRowDist) {
          bestRowDist = dist;
          closest = item;
        }
      }
      const targetRowY = (closest.r.top + closest.r.bottom) / 2;
      const rowItems = rects.filter((item) => Math.abs((item.r.top + item.r.bottom) / 2 - targetRowY) < 18);

      for (const item of rowItems) {
        const midX = item.r.left + item.r.width / 2;
        if (clientX < midX) {
          return { refNode: item.el, markerEl: item.el, markerSide: 'before' };
        }
      }
      const lastInRow = rowItems[rowItems.length - 1];
      return {
        refNode: lastInRow.el.nextElementSibling,
        markerEl: lastInRow.el,
        markerSide: 'after'
      };
    };

    const finishPointerDrag = (commit) => {
      if (!dragChip) return;
      const chip = dragChip;
      const handle = dragHandle;
      const refNode = currentRefNode;
      const beforeRects = new Map(
        [...container.querySelectorAll('.imp-param-chip')].map((el) => [el, el.getBoundingClientRect()])
      );

      clearDropMarkers();
      chip.classList.remove('is-dragging');
      chip.style.translate = '';
      document.documentElement.classList.remove('is-chip-dragging');
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('pointercancel', onPointerCancel);
      document.removeEventListener('keydown', onDragKeyDown, true);

      if (handle && activePointerId !== null && handle.hasPointerCapture?.(activePointerId)) {
        try { handle.releasePointerCapture(activePointerId); } catch { /* ignore */ }
      }

      activePointerId = null;
      dragChip = null;
      dragHandle = null;
      currentRefNode = undefined;

      if (commit && refNode !== undefined && refNode !== chip && refNode !== chip.nextElementSibling) {
        chip.getAnimations?.().forEach((a) => a.finish());
        moveChipNode(container, chip, refNode);
        syncTargetParamsFromDom();
        chip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        animateChipsFlip(container, beforeRects);
        const pos = [...container.querySelectorAll('.imp-param-chip')].indexOf(chip) + 1;
        announceChipOrder(`Параметр «${chip.dataset.paramName}» перемещён на позицию ${pos}`);
      } else if (!commit) {
        animateChipsFlip(container, beforeRects);
        announceChipOrder(`Перемещение атрибута «${chip.dataset.paramName}» отменено`);
      }
    };

    const onPointerMove = (e) => {
      if (!dragChip || e.pointerId !== activePointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      dragChip.style.translate = `${dx}px ${dy}px`;

      clearDropMarkers();
      const { refNode, markerEl, markerSide } = computeDropRef(e.clientX, e.clientY, dragChip);
      if (refNode === dragChip.nextElementSibling || refNode === dragChip) {
        currentRefNode = undefined;
        return;
      }
      currentRefNode = refNode;
      if (markerEl && markerSide) {
        markerEl.classList.add(markerSide === 'before' ? 'is-drop-before' : 'is-drop-after');
      }
    };

    const onPointerUp = (e) => {
      if (!dragChip || e.pointerId !== activePointerId) return;
      finishPointerDrag(true);
    };

    const onPointerCancel = (e) => {
      if (!dragChip || e.pointerId !== activePointerId) return;
      finishPointerDrag(false);
    };

    const onDragKeyDown = (e) => {
      if (e.key === 'Escape' && dragChip) {
        e.preventDefault();
        e.stopPropagation();
        finishPointerDrag(false);
      }
    };

    container.querySelectorAll('.imp-chip-handle').forEach((handle) => {
      const chip = handle.closest('.imp-param-chip');
      if (!chip) return;

      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || activePointerId !== null) return;
        e.preventDefault();
        activePointerId = e.pointerId;
        dragChip = chip;
        dragHandle = handle;
        startX = e.clientX;
        startY = e.clientY;
        currentRefNode = undefined;
        chip.classList.add('is-dragging');
        document.documentElement.classList.add('is-chip-dragging');
        handle.setPointerCapture?.(e.pointerId);
        document.addEventListener('pointermove', onPointerMove);
        document.addEventListener('pointerup', onPointerUp);
        document.addEventListener('pointercancel', onPointerCancel);
        document.addEventListener('keydown', onDragKeyDown, true);
      });

      handle.addEventListener('lostpointercapture', () => {
        if (dragChip === chip) finishPointerDrag(false);
      });

      handle.addEventListener('keydown', (e) => {
        const grabbed = kbdGrabbedChip === chip;
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!grabbed) {
            if (kbdGrabbedChip) {
              kbdGrabbedChip.classList.remove('is-kbd-grabbed');
              kbdGrabbedChip.querySelector('.imp-chip-handle')?.setAttribute('aria-pressed', 'false');
            }
            kbdGrabbedChip = chip;
            kbdOriginRef = chip.nextElementSibling;
            chip.classList.add('is-kbd-grabbed');
            handle.setAttribute('aria-pressed', 'true');
            announceChipOrder(`Параметр «${chip.dataset.paramName}» захвачен. Стрелки влево/вправо — переместить, Пробел — закрепить, Esc — отменить.`);
          } else {
            chip.classList.remove('is-kbd-grabbed');
            handle.setAttribute('aria-pressed', 'false');
            kbdGrabbedChip = null;
            kbdOriginRef = null;
            const pos = [...container.querySelectorAll('.imp-param-chip')].indexOf(chip) + 1;
            announceChipOrder(`Параметр «${chip.dataset.paramName}» закреплён на позиции ${pos}`);
          }
          return;
        }

        if (!grabbed) return;

        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          const beforeRects = new Map(
            [...container.querySelectorAll('.imp-param-chip')].map((el) => [el, el.getBoundingClientRect()])
          );
          isMovingKbd = true;
          moveChipNode(container, chip, kbdOriginRef);
          syncTargetParamsFromDom();
          chip.classList.remove('is-kbd-grabbed');
          handle.setAttribute('aria-pressed', 'false');
          chip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          handle.focus({ preventScroll: true });
          isMovingKbd = false;
          animateChipsFlip(container, beforeRects);
          kbdGrabbedChip = null;
          kbdOriginRef = null;
          announceChipOrder(`Перемещение атрибута «${chip.dataset.paramName}» отменено`);
          return;
        }

        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          const targetRef = e.key === 'ArrowLeft'
            ? chip.previousElementSibling
            : chip.nextElementSibling?.nextElementSibling ?? null;
          if (e.key === 'ArrowLeft' && !chip.previousElementSibling) return;
          if (e.key === 'ArrowRight' && !chip.nextElementSibling) return;

          const beforeRects = new Map(
            [...container.querySelectorAll('.imp-param-chip')].map((el) => [el, el.getBoundingClientRect()])
          );
          isMovingKbd = true;
          moveChipNode(container, chip, targetRef);
          syncTargetParamsFromDom();
          chip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          handle.focus({ preventScroll: true });
          isMovingKbd = false;
          animateChipsFlip(container, beforeRects);
          const pos = [...container.querySelectorAll('.imp-param-chip')].indexOf(chip) + 1;
          announceChipOrder(`Атрибут «${chip.dataset.paramName}» — позиция ${pos}`);
        }
      });

      handle.addEventListener('blur', () => {
        if (isMovingKbd || kbdGrabbedChip !== chip) return;
        chip.classList.remove('is-kbd-grabbed');
        handle.setAttribute('aria-pressed', 'false');
        kbdGrabbedChip = null;
        kbdOriginRef = null;
      });
    });
  }

  function renderImportTargetParams() {
    if (!impParamsChips || !impParamsCnt) return;
    impParamsCnt.textContent = `${pendingTargetParams.length} шт.`;

    if (!pendingTargetParams.length) {
      setSafeHtml(impParamsChips, '<span class="imp-params-empty">Список пуст — добавьте хотя бы один атрибут ниже.</span>');
    } else {
      setSafeHtml(impParamsChips, pendingTargetParams.map((param, idx) => `
        <span class="imp-param-chip" role="listitem" data-param-name="${esc(param)}">
          <button type="button" class="imp-chip-handle" aria-label="Переместить атрибут ${esc(param)}" aria-pressed="false" title="Перетащите для смены порядка или нажмите Пробел и стрелки">⋮⋮</button>
          <span class="imp-param-chip-txt">${esc(param)}</span>
          <button type="button" class="imp-chip-rm" data-param-idx="${idx}" aria-label="Удалить атрибут ${esc(param)}">×</button>
        </span>
      `).join(''));

      $$('.imp-chip-rm', impParamsChips).forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.paramIdx);
          if (idx >= 0 && idx < pendingTargetParams.length) {
            const [removed] = pendingTargetParams.splice(idx, 1);
            const removedLow = String(removed || '').toLowerCase();
            let clearedColRole = false;
            if (pendingAnalyzedFile && Array.isArray(pendingAnalyzedFile.columns)) {
              pendingAnalyzedFile.columns.forEach((c) => {
                if (pendingColumnRoles[c.index] === 'param' && c.name.toLowerCase() === removedLow) {
                  pendingColumnRoles[c.index] = null;
                  clearedColRole = true;
                }
              });
            }
            if (clearedColRole) {
              renderImportMappingList();
            } else {
              renderImportTargetParams();
              updateImportValidationState();
            }
          }
        });
      });

      bindChipReorderInteractions(impParamsChips);
    }
  }

  function renderImportMappingList() {
    if (!pendingAnalyzedFile || !impMapList || !impMapSummary) return;
    const cols = pendingAnalyzedFile.columns || [];
    const paramCnt = cols.filter((c) => pendingColumnRoles[c.index] === 'param').length;
    const secCnt = importPreserveSecondary ? cols.filter((c) => pendingColumnRoles[c.index] === 'secondary').length : 0;
    if (impMapFile) impMapFile.textContent = pendingAnalyzedFile.fileName;
    impMapSummary.textContent = `${paramCnt} парам. · ${secCnt} второст. · ${pendingAnalyzedFile.dataRows.length} стр.`;

    setSafeHtml(impMapList, cols.map((c) => {
      const role = Object.prototype.hasOwnProperty.call(pendingColumnRoles, c.index)
        ? pendingColumnRoles[c.index]
        : c.role;
      const unassigned = !role;
      const colLetter = colIndexToExcelLetter(c.index);
      const sampleHtml = c.sample
        ? `<span class="imp-map-col-sample" title="${esc(c.sample)}">· ${esc(c.sample)}</span>`
        : '';
      const unassignedBadge = unassigned
        ? '<span class="imp-unassigned-tag">Выберите роль</span>'
        : '';
      const secDisabledAttr = importPreserveSecondary ? '' : ' disabled title="Включите чекбокс «Сохранять второстепенные данные» выше"';

      return `
        <div class="imp-map-row${unassigned ? ' is-unassigned' : ''}" data-col-idx="${c.index}">
          <div class="imp-map-col-info">
            <span class="imp-map-col-letter">${colLetter}</span>
            <span class="imp-map-col-name">${esc(c.name)}</span>
            <span class="imp-map-col-cnt">(${c.nonEmptyCount} зап.)</span>
            ${sampleHtml}
            ${unassignedBadge}
          </div>
          <div class="imp-role-pills" data-col-idx="${c.index}">
            <button type="button" class="imp-role-btn" data-role="product" aria-pressed="${role === 'product'}">Название товара</button>
            <button type="button" class="imp-role-btn" data-role="param" aria-pressed="${role === 'param'}">Атрибут</button>
            <button type="button" class="imp-role-btn" data-role="secondary" aria-pressed="${role === 'secondary'}"${secDisabledAttr}>Второстепенный</button>
            <button type="button" class="imp-role-btn" data-role="ignore" aria-pressed="${role === 'ignore'}">Пропустить</button>
          </div>
        </div>`;
    }).join(''));

    $$('.imp-role-btn', impMapList).forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) return;
        const idx = Number(btn.closest('.imp-role-pills')?.dataset.colIdx);
        const nextRole = btn.dataset.role;
        const col = cols.find((c) => c.index === idx);

        if (nextRole === 'product') {
          cols.forEach((other) => {
            if (other.index !== idx && pendingColumnRoles[other.index] === 'product') {
              pendingColumnRoles[other.index] = null;
            }
          });
          pendingSecondaryMemory.delete(idx);
          pendingColumnRoles[idx] = 'product';
        } else if (nextRole === 'secondary') {
          if (!importPreserveSecondary) return;
          pendingColumnRoles[idx] = 'secondary';
          pendingSecondaryMemory.add(idx);
        } else if (nextRole === 'param') {
          pendingSecondaryMemory.delete(idx);
          pendingColumnRoles[idx] = 'param';
          if (col && col.name) {
            addTargetParamsFromList([col.name]);
          }
        } else {
          pendingSecondaryMemory.delete(idx);
          pendingColumnRoles[idx] = 'ignore';
        }

        renderImportMappingList();
      });
    });

    renderImportTargetParams();
    updateImportValidationState();
  }

  function handleAddImportParam() {
    if (!impParamAddInp) return;
    const parts = impParamAddInp.value
      .split(/[,;]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (!parts.length) return;
    addTargetParamsFromList(parts);
    impParamAddInp.value = '';
    renderImportTargetParams();
    updateImportValidationState();
    impParamAddInp.focus();
  }

  async function applyAnalyzedImport(analyzed, rolesOverride = null, targetHeaders = null) {
    const { buildImportPayload } = await import('./file_import.js?v=3.58.28');
    const payload = buildImportPayload(analyzed, {
      mode: importMode,
      preserveSecondary: importPreserveSecondary,
      columnRoles: rolesOverride,
      targetHeaders
    });

    if (rgmColsInput && payload.headers.length) {
      rgmColsInput.value = payload.headers.join(', ');
      rgmColsInput.removeAttribute('aria-invalid');
    }
    if (rgmProductsInput) {
      rgmProductsInput.value = payload.products.slice(0, 100).join('\n');
      rgmProductsInput.removeAttribute('aria-invalid');
    }

    importedContext = payload;
    const tags = [];
    if (payload.mode === 'use-data') tags.push('сверка данных');
    if (payload.preserveSecondary && payload.secondaryHeaders.length) {
      tags.push(`+${payload.secondaryHeaders.length} второст.`);
    }
    const capNote = payload.products.length > 100
      ? `показаны первые 100 из ${payload.products.length}`
      : `${payload.products.length} стр.`;
    const extraTag = tags.length ? ` · ${tags.join(' · ')}` : '';

    if (rgmImportText) {
      rgmImportText.textContent = `«${payload.fileName}»: ${capNote}${extraTag}`;
    }
    if (rgmImportNote) {
      rgmImportNote.hidden = !(payload.products.length > 100 || payload.mode === 'use-data' || (payload.preserveSecondary && payload.secondaryHeaders.length > 0));
    }
    toast(`Загружено «${payload.fileName}»: ${payload.products.length} строк${extraTag}`);
  }

  rgmColsInput?.addEventListener('input', () => rgmColsInput.removeAttribute('aria-invalid'));
  rgmProductsInput?.addEventListener('input', () => {
    rgmProductsInput.removeAttribute('aria-invalid');
    if (importedContext) clearImportedBuffer();
  });

  $('#btn-rgm-clear-import')?.addEventListener('click', () => {
    clearImportedBuffer();
    toast('Импорт сброшен — используются данные из текстового поля');
  });

  $('#btn-rgm-upload')?.addEventListener('click', () => {
    syncImportModeUi();
    resetImportDialogMapping();
    importDlg?.showModal();
  });

  $('#imp-dlg-close')?.addEventListener('click', () => {
    abortActiveImportLoad();
    importDlg?.close();
  });
  importDlg?.addEventListener('close', () => abortActiveImportLoad());
  impCancelLoadBtn?.addEventListener('click', () => {
    abortActiveImportLoad();
    if (pendingAnalyzedFile) {
      if (impMappingBox) impMappingBox.hidden = false;
      if (impApplyBtn) impApplyBtn.hidden = false;
      if (impRechooseBtn) impRechooseBtn.hidden = false;
    } else {
      if (impChooseFileBtn) impChooseFileBtn.hidden = false;
    }
    toast('Загрузка файла отменена');
  });
  impChooseFileBtn?.addEventListener('click', () => rgmFileInput?.click());
  impRechooseBtn?.addEventListener('click', () => rgmFileInput?.click());
  impParamAddBtn?.addEventListener('click', handleAddImportParam);
  impParamAddInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      handleAddImportParam();
    }
  });

  $$('input[name="imp-mode"]').forEach((r) => {
    r.addEventListener('change', () => {
      importMode = r.value === 'use-data' ? 'use-data' : 'simple';
      syncImportModeUi();
      if (pendingAnalyzedFile) renderImportMappingList();
    });
  });

  impSecondaryChk?.addEventListener('change', () => {
    importPreserveSecondary = Boolean(impSecondaryChk.checked);
    if (pendingAnalyzedFile) {
      const cols = pendingAnalyzedFile.columns || [];
      if (!importPreserveSecondary) {
        cols.forEach((c) => {
          if (pendingColumnRoles[c.index] === 'secondary') {
            pendingSecondaryMemory.add(c.index);
            pendingColumnRoles[c.index] = 'ignore';
          }
        });
      } else {
        cols.forEach((c) => {
          if (pendingSecondaryMemory.has(c.index) && pendingColumnRoles[c.index] === 'ignore') {
            pendingColumnRoles[c.index] = 'secondary';
          }
        });
      }
    }
    syncImportModeUi();
    if (pendingAnalyzedFile) renderImportMappingList();
  });

  impApplyBtn?.addEventListener('click', async () => {
    if (!pendingAnalyzedFile || !updateImportValidationState()) return;
    try {
      await applyAnalyzedImport(pendingAnalyzedFile, pendingColumnRoles, pendingTargetParams);
      importDlg?.close();
      resetImportDialogMapping();
    } catch (err) {
      toast(`Ошибка импорта: ${err.message}`);
    }
  });

  rgmFileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    abortActiveImportLoad();
    const controller = new AbortController();
    activeImportAbortController = controller;

    const sizeMb = (file.size / (1024 * 1024)).toFixed(file.size >= 1024 * 1024 ? 1 : 2);
    const fileLabel = `${file.name} (${sizeMb} МБ)`;
    setImportLoadingProgress(0, 'Подготовка файла…', fileLabel);
    if (impMappingBox) impMappingBox.hidden = true;
    if (impChooseFileBtn) impChooseFileBtn.hidden = true;
    if (impApplyBtn) impApplyBtn.hidden = true;
    if (impRechooseBtn) impRechooseBtn.hidden = true;
    if (impProgressBox) impProgressBox.hidden = false;
    syncImportModeUi();
    if (importDlg && !importDlg.open) importDlg.showModal();

    try {
      const { analyzeAttributesFileWithProgress } = await import('./file_import.js?v=3.58.28');
      const existingCols = (rgmColsInput ? rgmColsInput.value : '')
        .split(/[,;]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      const analyzed = await analyzeAttributesFileWithProgress(file, {
        existingCols,
        signal: controller.signal,
        onProgress: (pct, stage) => {
          if (activeImportAbortController === controller) {
            setImportLoadingProgress(pct, stage);
          }
        }
      });

      if (activeImportAbortController !== controller) return;
      activeImportAbortController = null;
      if (impProgressBox) impProgressBox.hidden = true;

      pendingAnalyzedFile = analyzed;
      pendingColumnRoles = {};
      pendingSecondaryMemory = new Set();
      pendingTargetParams = [];

      analyzed.columns.forEach((c) => {
        if (c.role === 'secondary' && !importPreserveSecondary) {
          pendingSecondaryMemory.add(c.index);
          pendingColumnRoles[c.index] = 'ignore';
        } else {
          pendingColumnRoles[c.index] = c.role;
          if (c.role === 'secondary') pendingSecondaryMemory.add(c.index);
        }
      });

      addTargetParamsFromList(existingCols);
      addTargetParamsFromList(analyzed.packedHeaders || []);
      addTargetParamsFromList(
        analyzed.columns
          .filter((c) => pendingColumnRoles[c.index] === 'param')
          .map((c) => c.name)
      );

      renderImportMappingList();
      if (impMappingBox) impMappingBox.hidden = false;
      if (impChooseFileBtn) impChooseFileBtn.hidden = true;
      if (impApplyBtn) impApplyBtn.hidden = false;
      if (impRechooseBtn) impRechooseBtn.hidden = false;
      syncImportModeUi();
      if (importDlg && !importDlg.open) importDlg.showModal();
    } catch (err) {
      if (activeImportAbortController === controller) {
        activeImportAbortController = null;
      }
      if (impProgressBox) impProgressBox.hidden = true;
      if (err?.name === 'AbortError') return;
      console.error('[RGM File Import]', err);
      if (pendingAnalyzedFile) {
        if (impMappingBox) impMappingBox.hidden = false;
        if (impApplyBtn) impApplyBtn.hidden = false;
        if (impRechooseBtn) impRechooseBtn.hidden = false;
      } else if (impChooseFileBtn) {
        impChooseFileBtn.hidden = false;
      }
      toast(`Ошибка импорта: ${err.message}`);
    } finally {
      rgmFileInput.value = '';
    }
  });

  const HEADER_FAMILIES = [
    /категор|category/i,
    /бренд|марк|brand/i,
    /жирн|fat/i,
    /упаков|тар|pack/i,
    /вес|об[ъь]?[её]м|weight|volume/i,
    /цен|price/i,
    /вкус|flavor/i,
    /стран|country/i,
    /производ|vendor|maker/i
  ];

  function findPrefilledValue(pfObj, targetHeader) {
    if (!pfObj) return '';
    if (Object.hasOwn(pfObj, targetHeader) && pfObj[targetHeader]) return pfObj[targetHeader];
    const targetLow = String(targetHeader || '').toLowerCase().trim();
    const entries = Object.entries(pfObj).filter(([, v]) => v);
    // 1) Case-insensitive exact match
    for (const [k, v] of entries) {
      if (k.toLowerCase().trim() === targetLow) return v;
    }
    // 2) Semantic family match (e.g., "Название категории" <-> "Категория")
    const fam = HEADER_FAMILIES.find((re) => re.test(targetLow));
    if (fam) {
      for (const [k, v] of entries) {
        if (fam.test(k.toLowerCase())) return v;
      }
    }
    return '';
  }

  function isWasmValueCompatible(prefilled, wasmVal) {
    const a = String(prefilled || '').toLowerCase().trim();
    const b = String(wasmVal || '').toLowerCase().trim();
    if (!a || !b || b === '—') return true;
    if (a === b) return true;
    // Numeric comparison (e.g., "20%" vs "20", "300 г" vs "300")
    const na = a.replace(',', '.').match(/-?\d+(?:\.\d+)?/);
    const nb = b.replace(',', '.').match(/-?\d+(?:\.\d+)?/);
    if (na && nb && Math.abs(parseFloat(na[0]) - parseFloat(nb[0])) < 0.001) return true;
    // Root / substring overlap (4+ char stems)
    if (a.includes(b) || b.includes(a)) return true;
    const stemA = a.replace(/[^а-яa-z0-9]/gi, '').slice(0, 4);
    const stemB = b.replace(/[^а-яa-z0-9]/gi, '').slice(0, 4);
    if (stemA.length >= 4 && stemB.length >= 4 && (a.includes(stemB) || b.includes(stemA))) return true;
    return false;
  }

  function fillB() {
    clearImportedBuffer();
    if (rgmColsInput) {
      rgmColsInput.value = 'Категория, бренд, жирность, упаковка, вес, цена';
      rgmColsInput.removeAttribute('aria-invalid');
    }
    if (rgmProductsInput) {
      rgmProductsInput.value = `${SAMPLE_RGM}\nБЗМЖ смет Луговушка 20% 300г пл/ст 129р\n6*0.5л вода мин Горный Ключ пэт 240р`;
      rgmProductsInput.removeAttribute('aria-invalid');
    }
  }

  $('#fill').addEventListener('click', fillB);
  $('#send').addEventListener('click', () => runB());

  let completionTimerId = null;

  btnRgmResume?.addEventListener('click', () => {
    if (!activeCheckpoint) return;
    if (rgmColsInput && activeCheckpoint.headers?.length) {
      rgmColsInput.value = activeCheckpoint.headers.join(', ');
    }
    if (rgmProductsInput && activeCheckpoint.productLines?.length && !activeCheckpoint.importSnapshot?.rows?.length) {
      rgmProductsInput.value = activeCheckpoint.productLines.join('\n');
    }
    if (rgmInstructions && typeof activeCheckpoint.customInstr === 'string') {
      rgmInstructions.value = activeCheckpoint.customInstr;
    }
    if (activeCheckpoint.mode) {
      const radio = $(`input[name="rgm-mode"][value="${activeCheckpoint.mode}"]`);
      if (radio) {
        radio.checked = true;
        syncRgmModeUi();
      }
    }
    runB({ resumeCheckpoint: activeCheckpoint });
  });

  btnRgmPartialShow?.addEventListener('click', () => {
    if (!activeCheckpoint || !activeCheckpoint.resolvedEntries?.length) return;
    const resolvedMap = new Map(activeCheckpoint.resolvedEntries);
    const hdrs = activeCheckpoint.headers || [];
    const lines = activeCheckpoint.productLines || [];
    const partialRows = lines.map((raw) => {
      const entry = resolvedMap.get(raw.trim());
      return {
        raw,
        attributes: entry?.attributes || Object.fromEntries(hdrs.map((h) => [h, '—'])),
        disputes: entry?.disputes || {}
      };
    });
    renderRgmResultTable(hdrs, partialRows, null);
    toast(`Показан частичный результат (${activeCheckpoint.resolvedEntries.length} из ${activeCheckpoint.totalItems || lines.length} уник. товаров)`);
  });

  btnRgmResumeDiscard?.addEventListener('click', async () => {
    activeCheckpoint = null;
    updateResumeBar();
    await clearAttrCheckpointFromDisk();
    toast('Незавершённый прогресс сброшен');
  });

  let lastRgmCoreHeaders = [];
  let lastRgmSecondaryHeaders = [];

  function neutralizeTxtFormula(val) {
    const s = String(val ?? '').replace(/[\r\n]+/g, ' ').replace(/#/g, '№');
    const trimmed = s.trim();
    const isSafeNumOrDash = /^-?\d+(?:[.,]\d+)?$/.test(trimmed) || trimmed === '-' || trimmed === '—';
    return (!isSafeNumOrDash && (/^[\s\u0000-\u001F]*[=+\-@]/.test(s) || /^\t/.test(s))) ? `'${s}` : s;
  }

  function renderRgmResultTable(headers, rows, activeImport = null) {
    const secondaryHeaders = (activeImport && activeImport.preserveSecondary)
      ? (activeImport.secondaryHeaders || [])
      : [];
    const fullHeaders = ['Название товара', ...headers, ...secondaryHeaders];

    lastRgmCoreHeaders = [...headers];
    lastRgmSecondaryHeaders = [...secondaryHeaders];
    lastRgmHeaders = [...headers, ...secondaryHeaders];
    lastRgmRows = rows.map((row, rIdx) => {
      if (secondaryHeaders.length > 0 && !row.secondary) {
        const srcSec = activeImport?.rows?.[rIdx]?.secondary;
        if (srcSec) return { ...row, secondary: { ...srcSec } };
      }
      return row;
    });
    lastRgmCellStyles = {};
    let disputedRowCount = 0;

    lastRgmMatrix = [
      fullHeaders,
      ...lastRgmRows.map((row, rIdx) => {
        const secObj = row.secondary
          || ((activeImport && activeImport.preserveSecondary) ? (activeImport.rows?.[rIdx]?.secondary || {}) : {});
        const disputes = row.disputes || {};
        const disputedKeys = Object.keys(disputes);
        if (disputedKeys.length > 0) {
          disputedRowCount++;
          lastRgmCellStyles[`${rIdx + 1}:0`] = 'red';
          disputedKeys.forEach((dk) => {
            const cIdx = headers.indexOf(dk);
            if (cIdx >= 0) {
              lastRgmCellStyles[`${rIdx + 1}:${cIdx + 1}`] = 'yellow';
            }
          });
        }
        return [
          row.raw,
          ...headers.map((h) => (row.attributes && Object.hasOwn(row.attributes, h) ? row.attributes[h] : '') ?? ''),
          ...secondaryHeaders.map((sh) => (secObj && Object.hasOwn(secObj, sh) ? secObj[sh] : '') ?? '')
        ];
      })
    ];
    lastRgmCsv = lastRgmMatrix
      .map((r) => r.map(neutralizeTxtFormula).join('#'))
      .join('\n');
    lastRgmRealCsv = lastRgmMatrix.map((r) => r.map(csvEscape).join(';')).join('\r\n');

    const previewRows = lastRgmRows.slice(0, 10);
    const hasMoreRows = lastRgmRows.length > 10;

    const tableHtml = `
      <table class="tbl">
        <caption class="sr-only">Результат выделения атрибутов</caption>
        <thead>
          <tr>
            <th scope="col">Название товара</th>
            ${headers.map((x) => `<th scope="col">${esc(x)}</th>`).join('')}
            ${secondaryHeaders.map((x) => `<th scope="col">${esc(x)}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${previewRows.map((row, rIdx) => {
            const disputes = row.disputes || {};
            const disputedKeys = Object.keys(disputes);
            const hasDispute = disputedKeys.length > 0;
            const secObj = row.secondary
              || ((activeImport && activeImport.preserveSecondary) ? (activeImport.rows?.[rIdx]?.secondary || {}) : {});
            const nameTip = hasDispute
              ? `${row.raw} — спорные поля: ${disputedKeys.join(', ')}`
              : row.raw;
            return `
              <tr>
                <td class="${hasDispute ? 'cell-dispute-name' : ''}">
                  <span class="cell-trunc" tabindex="0" data-full="${esc(nameTip)}" aria-label="${esc(nameTip)}">${esc(row.raw)}</span>
                </td>
                ${headers.map((h) => {
                  const val = (row.attributes && Object.hasOwn(row.attributes, h) && row.attributes[h]) ? row.attributes[h] : '—';
                  const exp = Object.hasOwn(disputes, h) ? disputes[h] : '';
                  if (exp) {
                    const tip = `Спорное значение из файла · ожидалось: «${exp}»`;
                    return `<td class="cell-dispute-val" tabindex="0" data-full="${esc(tip)}">${esc(val)}</td>`;
                  }
                  return `<td>${esc(val)}</td>`;
                }).join('')}
                ${secondaryHeaders.map((sh) => `<td>${esc((secObj && Object.hasOwn(secObj, sh) && secObj[sh]) ? secObj[sh] : '—')}</td>`).join('')}
              </tr>`;
          }).join('')}
        </tbody>
      </table>`;

    const resEl = $('#res');
    setSafeHtml(resEl, tableHtml);
    if (resLimitNote) {
      const noteParts = [];
      if (hasMoreRows) {
        noteParts.push(esc(`Показаны первые 10 из ${rows.length.toLocaleString('ru-RU')} строк`));
      }
      if (activeImport?.mode === 'use-data') {
        if (disputedRowCount > 0) {
          noteParts.push(`<span class="res-dispute-badge is-alert">спорных строк: ${disputedRowCount.toLocaleString('ru-RU')}</span>`);
        } else {
          noteParts.push('<span class="res-dispute-badge is-ok">спорных строк: 0</span>');
        }
      }
      if (secondaryHeaders.length > 0) {
        noteParts.push(esc(`+${secondaryHeaders.length} второст. столбцов`));
      }
      const suffix = (hasMoreRows || secondaryHeaders.length > 0)
        ? ' — полная таблица в экспорте.'
        : '';
      resLimitNote.hidden = noteParts.length === 0;
      setSafeHtml(resLimitNote, noteParts.length ? `${noteParts.join(' · ')}${suffix}` : '');
    }
    bindFullTooltips(resEl);
    setStepState(B, 'd');
  }

  async function runB({ resumeCheckpoint = null } = {}) {
    if (B.dataset.s === 'r') return;
    if (completionTimerId !== null) {
      clearTimeout(completionTimerId);
      completionTimerId = null;
    }
    const colsRaw = (rgmColsInput ? rgmColsInput.value : '').trim();
    const parsedCols = resumeCheckpoint?.headers?.length
      ? [...resumeCheckpoint.headers]
      : colsRaw.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
    const activeImport = resumeCheckpoint
      ? (resumeCheckpoint.importSnapshot?.rows?.length ? resumeCheckpoint.importSnapshot : null)
      : (importedContext && importedContext.rows?.length ? importedContext : null);
    const importSnapshot = activeImport
      ? {
          mode: activeImport.mode,
          preserveSecondary: Boolean(activeImport.preserveSecondary),
          secondaryHeaders: [...(activeImport.secondaryHeaders || [])],
          rows: activeImport.rows.map((r) => ({
            raw: r.raw,
            prefilled: r.prefilled ? { ...r.prefilled } : null,
            secondary: r.secondary ? { ...r.secondary } : null
          }))
        }
      : null;
    const productLines = resumeCheckpoint?.productLines?.length
      ? [...resumeCheckpoint.productLines]
      : (activeImport
        ? activeImport.rows.map((r) => r.raw)
        : (rgmProductsInput ? rgmProductsInput.value : '')
          .split('\n')
          .map((x) => x.trim())
          .filter(Boolean));

    if (!parsedCols.length) {
      rgmColsInput?.setAttribute('aria-invalid', 'true');
      rgmColsInput?.focus();
      toast('Укажите хотя бы один столбец через запятую');
      return;
    }
    if (!productLines.length) {
      rgmProductsInput?.setAttribute('aria-invalid', 'true');
      rgmProductsInput?.focus();
      toast('Введите хотя бы одно название товара');
      return;
    }
    rgmColsInput?.removeAttribute('aria-invalid');
    rgmProductsInput?.removeAttribute('aria-invalid');

    const rgmMode = resumeCheckpoint?.mode || $('input[name="rgm-mode"]:checked')?.value || 'wasm';
    if (rgmMode === 'ai' && !aiService.hasKey()) {
      openApiDialog('Укажите API-ключ для запуска AI-разбора номенклатуры.');
      return;
    }
    if (rgmMode === 'local-ai' && !localLlmService.isEngineReadyForCurrentModel()) {
      const confirmed = await confirmLocalDownload();
      if (!confirmed) {
        toast('Загрузка локальной модели отменена');
        return;
      }
    }

    if (rgmMode === 'ai') aiService.aborted = false;
    if (rgmMode === 'local-ai') localLlmService.aborted = false;
    if (rgmResumeBar) rgmResumeBar.hidden = true;
    setStepState(B, 'r');
    $('#send').setAttribute('aria-busy', 'true');
    if (localAiProgressBox && rgmSkeleton) {
      const showProgress = rgmMode === 'local-ai' || rgmMode === 'ai';
      localAiProgressBox.hidden = !showProgress;
      rgmSkeleton.hidden = showProgress;
      if (showProgress && localAiProg && localAiStatus) {
        localAiProg.value = 5;
        localAiStatus.textContent = rgmMode === 'local-ai'
          ? 'Проверка WebGPU и подготовка…'
          : 'Подготовка пакетов для API…';
      }
    }
    const t0 = Date.now();

    try {
      let headers = parsedCols;
      let rows;

      const customInstr = resumeCheckpoint && typeof resumeCheckpoint.customInstr === 'string'
        ? resumeCheckpoint.customInstr
        : (rgmInstructions ? rgmInstructions.value.trim() : '');
      const initialResolvedMap = resumeCheckpoint?.resolvedEntries?.length
        ? new Map(resumeCheckpoint.resolvedEntries)
        : null;

      const prefilledByProduct = new Map();
      if (activeImport && activeImport.mode === 'use-data') {
        activeImport.rows.forEach((r) => {
          if (r.prefilled && Object.keys(r.prefilled).length && !prefilledByProduct.has(r.raw)) {
            const mapped = {};
            headers.forEach((h) => {
              const val = findPrefilledValue(r.prefilled, h);
              if (val) mapped[h] = val;
            });
            if (Object.keys(mapped).length) prefilledByProduct.set(r.raw, mapped);
          }
        });
      }

      const handleBatchCheckpoint = async ({ doneItems, totalItems, resolvedEntries }) => {
        if (!resolvedEntries || !resolvedEntries.length) return;
        activeCheckpoint = {
          mode: rgmMode,
          headers,
          productLines,
          customInstr,
          importSnapshot,
          doneItems,
          totalItems,
          resolvedEntries
        };
        if (readAttrPersistFlag()) {
          await saveAttrCheckpointToDisk(activeCheckpoint);
        }
      };

      if (rgmMode === 'ai') {
        rows = await aiService.extractAttributesWithAi(headers, productLines, customInstr, {
          batchSize: aiService.batchSize,
          prefilledByProduct,
          initialResolvedMap,
          onBatchComplete: handleBatchCheckpoint,
          onProgress: ({ pct, stage }) => {
            if (localAiProg) localAiProg.value = pct;
            if (localAiStatus) localAiStatus.textContent = stage;
          }
        });
      } else if (rgmMode === 'local-ai') {
        rows = await localLlmService.extractAttributes(headers, productLines, {
          batchSize: localLlmService.batchSize,
          customInstructions: customInstr,
          prefilledByProduct,
          initialResolvedMap,
          onBatchComplete: handleBatchCheckpoint,
          onProgress: ({ pct, stage }) => {
            if (localAiProg) localAiProg.value = pct;
            if (localAiStatus) localAiStatus.textContent = stage;
          }
        });
        await refreshLocalCacheStatus();
      } else {
        await initWasmEngine();
        const engine = getWasmEngine();
        if (!engine || typeof engine.extractAttributes !== 'function') {
          throw new Error('Модуль WebAssembly не инициализирован');
        }
        // Deduplicate unique lines for Wasm extraction, then map 1-to-N back to all rows
        const uniqueLines = [...new Set(productLines)];
        const combinedPayload = `${headers.join(', ')}\n${uniqueLines.join('\n')}`;
        const res = engine.extractAttributes(combinedPayload);
        const parsed = typeof res === 'string' ? JSON.parse(res) : res;
        headers = parsed.headers || headers;
        const wasmByRaw = new Map();
        (parsed.rows || []).forEach((r) => wasmByRaw.set(r.raw, r.attributes || {}));

        rows = productLines.map((raw, idx) => {
          const wasmAttrs = wasmByRaw.get(raw) || {};
          const pf = activeImport && activeImport.mode === 'use-data'
            ? (activeImport.rows[idx]?.prefilled || Object.create(null))
            : Object.create(null);
          const attributes = Object.create(null);
          const disputes = Object.create(null);
          headers.forEach((h) => {
            const pfVal = findPrefilledValue(pf, h);
            const wVal = (Object.hasOwn(wasmAttrs, h) && wasmAttrs[h]) ? wasmAttrs[h] : '—';
            if (pfVal) {
              attributes[h] = pfVal;
              if (wVal && wVal !== '—' && !isWasmValueCompatible(pfVal, wVal)) {
                disputes[h] = wVal;
              }
            } else {
              attributes[h] = wVal;
            }
          });
          return { raw, attributes, disputes };
        });
      }

      // Completion: always remove temporary checkpoints; persist final table only in Disk mode
      activeCheckpoint = null;
      updateResumeBar();
      await clearAttrCheckpointFromDisk();

      completionTimerId = setTimeout(async () => {
        completionTimerId = null;
        try {
          renderRgmResultTable(headers, rows, activeImport);
          if (readAttrPersistFlag()) {
            await saveAttrResultToDisk({
              headers: lastRgmHeaders,
              coreHeaders: lastRgmCoreHeaders,
              secondaryHeaders: lastRgmSecondaryHeaders,
              rows: lastRgmRows,
              matrix: lastRgmMatrix,
              cellStyles: lastRgmCellStyles,
              csv: lastRgmCsv,
              realCsv: lastRgmRealCsv
            });
          }
        } catch (finErr) {
          console.error('[RGM] Completion render/save failed:', finErr);
        } finally {
          $('#send')?.removeAttribute('aria-busy');
        }
      }, rgmMode === 'local-ai' ? 0 : Math.max(0, 350 - (Date.now() - t0)));
    } catch (err) {
      console.error('[RGM] Attribute extraction failed:', err);
      updateResumeBar();
      const wasAborted = rgmMode === 'ai'
        ? Boolean(aiService.aborted)
        : (rgmMode === 'local-ai' ? Boolean(localLlmService.aborted) : false);
      const msg = String(err?.message || err || 'Неизвестная ошибка при обработке.');
      if (wasAborted) {
        setStepState(B, 'i');
      } else {
        const errTitleEl = $('#rgm-err-title');
        const errMsgEl = $('#rgm-err-msg');
        const errApiBtn = $('#btn-rgm-err-api');
        const modeTitle = rgmMode === 'ai'
          ? 'Ошибка запроса к AI-модели (API)'
          : (rgmMode === 'local-ai' ? 'Ошибка локальной AI-модели' : 'Ошибка разбора');
        if (errTitleEl) errTitleEl.textContent = modeTitle;
        if (errMsgEl) errMsgEl.textContent = msg;
        if (errApiBtn) errApiBtn.hidden = rgmMode !== 'ai';
        setStepState(B, 'e');
        toast(`Ошибка: ${msg}`);
      }
      $('#send').removeAttribute('aria-busy');
    }
  }

  $('#btn-rgm-err-retry')?.addEventListener('click', () => {
    if (activeCheckpoint?.resolvedEntries?.length) {
      runB({ resumeCheckpoint: activeCheckpoint });
    } else {
      $('#send')?.click();
    }
  });

  const dlTrigger = $('#rgm-dl-trigger');
  const dlMenu = $('#rgm-dl-menu');
  const dsOpenTrigger = $('#ds-open-trigger');
  const dsOpenMenu = $('#ds-open-menu');

  function initDownloadMenu() {
    setupPopupMenu(dlTrigger, dlMenu);
    setupPopupMenu(dsOpenTrigger, dsOpenMenu);
  }

  $('#btn-rgm-xlsx').addEventListener('click', async () => {
    closePopupMenu(dlTrigger, dlMenu, true);
    if (!lastRgmMatrix.length) return;
    try {
      const { buildXlsxBytes } = await import('./xlsx_export.js?v=3.58.28');
      const bytes = buildXlsxBytes(lastRgmMatrix, 'Атрибуты', { cellStyles: lastRgmCellStyles });
      downloadBlob(
        bytes,
        'Атрибуты товаров.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
    } catch (err) {
      console.error('[XLSX Export]', err);
      toast(`Ошибка экспорта XLSX: ${err.message}`);
    }
  });

  $('#btn-rgm-csv')?.addEventListener('click', () => {
    closePopupMenu(dlTrigger, dlMenu, true);
    if (!lastRgmRealCsv) return;
    downloadBlob('\uFEFF' + lastRgmRealCsv, 'Атрибуты товаров.csv', 'text/csv;charset=utf-8');
  });

  $('#btn-rgm-txt').addEventListener('click', () => {
    closePopupMenu(dlTrigger, dlMenu, true);
    if (!lastRgmCsv) return;
    downloadBlob(lastRgmCsv, 'Атрибуты товаров.txt', 'text/plain;charset=utf-8');
  });

  function clearRgmState() {
    if (completionTimerId !== null) {
      clearTimeout(completionTimerId);
      completionTimerId = null;
      $('#send')?.removeAttribute('aria-busy');
    }
    clearImportedBuffer();
    activeCheckpoint = null;
    updateResumeBar();
    lastRgmCsv = '';
    lastRgmRealCsv = '';
    lastRgmHeaders = [];
    lastRgmCoreHeaders = [];
    lastRgmSecondaryHeaders = [];
    lastRgmRows = [];
    lastRgmMatrix = [];
    lastRgmCellStyles = {};
    $('#res')?.replaceChildren();
    if (resLimitNote) resLimitNote.hidden = true;
    if (B) setStepState(B, 'i');
  }

  function getRgmState() {
    return {
      matrix: lastRgmMatrix,
      headers: lastRgmHeaders,
      rows: lastRgmRows,
      importedCount: importedContext?.rows?.length || 0
    };
  }

  function closeDsOpenMenu() {
    closePopupMenu(dsOpenTrigger, dsOpenMenu, false);
  }

  syncRgmModeUi();
  syncApiBatchHint();
  syncRgmStorageUi();
  initDownloadMenu();
  if (B) bindFullTooltips(B);

  // Restore Disk checkpoint or final table if Disk mode is enabled
  if (readAttrPersistFlag()) {
    (async () => {
      const savedCp = await loadAttrCheckpointFromDisk();
      if (!readAttrPersistFlag()) return;
      if (savedCp?.resolvedEntries?.length) {
        activeCheckpoint = savedCp;
        updateResumeBar();
        return;
      }
      const savedRes = await loadAttrResultFromDisk();
      if (!readAttrPersistFlag()) return;
      if (savedRes?.headers?.length && savedRes?.rows?.length) {
        const coreHdrs = Array.isArray(savedRes.coreHeaders) && savedRes.coreHeaders.length
          ? savedRes.coreHeaders
          : savedRes.headers;
        const secHdrs = Array.isArray(savedRes.secondaryHeaders) ? savedRes.secondaryHeaders : [];
        const restoredImport = secHdrs.length
          ? { preserveSecondary: true, secondaryHeaders: secHdrs, rows: savedRes.rows }
          : null;
        renderRgmResultTable(coreHdrs, savedRes.rows, restoredImport);
      }
    })();
  }

  initializedApi = {
    fillB,
    runB,
    syncRgmModeUi,
    syncApiBatchHint,
    syncRgmStorageUi,
    setAttrStorageMode,
    clearRgmState,
    getRgmState,
    closeDsOpenMenu
  };
  return initializedApi;
}
