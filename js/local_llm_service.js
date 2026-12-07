/**
 * Sparkle Level 2 Local Browser AI Service (WebGPU + Zero-Server Cache Lifecycle)
 * Provides commercially permissive open-weight models (Qwen3 & Qwen3.5, Apache 2.0)
 * via WebLLM in a background Web Worker, optional custom S3 mirror URL,
 * strict row-count verification with auto-retry, live tok/s telemetry,
 * and strict auto-purge on tab close by default.
 */

// Держите версию синхронной с импортом в local_llm_worker.js
const WEBLLM_VERSION = '0.2.89';
const WEBLLM_CDN = `https://esm.run/@mlc-ai/web-llm@${WEBLLM_VERSION}`;

export const DEFAULT_LOCAL_BATCH_SIZE = 1;

const NON_BRAND_ABBREV_RE = /^(П\/Ф|Ж\/Б|С\/Б|СТ\/Б|П\/Э|П\/П|К\/К|М\/У|В\/У|П\/Б|П\/К|Д\/П|Т\/П|Ф\/П|П\/СТ|ПЛ\/СТ|ПЛ\/Б|ПЛ\/ВАН|СТ\/ФЛ|ФЛ|ФЛ-ПАК|ФЛОУ-ПАК|ПЮР-ПАК|ДОЙ-ПАК|ПАК|ПАЧ|ЛОТ|ТУБА|БЛИСТ|БЛИСТЕР|БЗМЖ|В\/С|С\/С|С\/М|Г\/А|Б\/К|ОХЛ|ЗАМ|ПР-ВО|Р-Р|УП|Б\/УП|КГ|ШТ|МЛ|Г|Л|БЛ|ГОСТ|КЛЮЧ|КЛЮЧ\s+ГОСТ|АКЦ|ТВИСТ|Х\/Б|1С|1\s*КАТ)$/i;
const PURE_MEASURE_RE = /^\d+(?:[.,]\d+)?(?:\s*[*×xх\-]\s*\d+(?:[.,]\d+)?)?\s*(?:г|гр|кг|мг|мл|л|см|мм|м|мкм|вт|в|тб|гб|шт|пар[аы]?)$/i;

export function sanitizeLocalExtractedValue(header, rawVal, allHeaders = [], rawLine = '') {
  let val = normalizeExtractedValue(rawVal);
  if (val === '—') return { value: '—', wasHeaderEcho: false };

  const normHdr = String(header || '').trim().toLowerCase();
  const escapedHdr = normHdr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (escapedHdr) {
    val = val.replace(new RegExp(`^${escapedHdr}\\s*[:\\-–]\\s*`, 'i'), '').trim();
  }
  val = val.replace(/^(категория|бренд|жирность|упаковка|вес|объ[её]м|цена)\s*[:\-–]\s*/i, '').trim();
  val = normalizeExtractedValue(val);
  if (val === '—') return { value: '—', wasHeaderEcho: false };

  const low = val.toLowerCase();
  const headerSet = new Set(allHeaders.map((h) => String(h || '').trim().toLowerCase()));
  ['категория', 'бренд', 'жирность', 'упаковка', 'вес', 'объём', 'объем', 'цена', 'цен'].forEach((w) => headerSet.add(w));
  if (headerSet.has(low)) {
    return { value: '—', wasHeaderEcho: true };
  }

  const rawNorm = String(rawLine || '').trim().toLowerCase();

  // Price column sanity: must contain a digit and cannot be 0, %, or a weight/volume/dimension unit
  if (/цен[аы]|price|стоимост/i.test(normHdr)) {
    if (!/\d/.test(val) || /^0+(?:[.,]0+)?%?$/.test(val)) return { value: '—', wasHeaderEcho: false };
    if (/(%|г|гр|кг|мг|мл|л|шт|см|мм|м|вт|гб|мкм|рул|пач|кор|пар[аы]?)\s*$/i.test(val) && !/(р|руб|₽)/i.test(val)) {
      return { value: '—', wasHeaderEcho: false };
    }
    if (rawNorm && !/\d\s*(р|руб|₽)(?![а-яё])/i.test(rawNorm) && !/мрц\s*\d/i.test(rawNorm)) {
      return { value: '—', wasHeaderEcho: false };
    }
  }

  // Fat % column sanity: clean leading "% ", require a digit, disallow non-fat units, require '%' in raw line
  if (/жирност|fat/i.test(normHdr)) {
    val = val.replace(/^%\s*(?=\d)/, '').trim();
    if (!/\d/.test(val)) return { value: '—', wasHeaderEcho: false };
    if (/(г|гр|кг|мг|мл|л|шт|см|мм|м|вт|гб|мкм|кл|рул)(?![А-Яа-яЁё])/i.test(val)) return { value: '—', wasHeaderEcho: false };
    if (rawNorm && !rawNorm.includes('%')) return { value: '—', wasHeaderEcho: false };
    if (/^0+(?:[.,]0+)?%?$/.test(val) && rawNorm && !/(?<![0-9])0(?:[.,]0+)?%/.test(rawNorm)) return { value: '—', wasHeaderEcho: false };
  }

  // Packaging column sanity: reject pure numeric weight/volume/dimension strings (e.g. "400Г", "0,75Л", "200ММ")
  if (/упаковк|тара|pack/i.test(normHdr)) {
    if (PURE_MEASURE_RE.test(val) || /^вес\s+кг$/i.test(val) || /^1\s*кат$/i.test(val)) {
      return { value: '—', wasHeaderEcho: false };
    }
  }

  // Weight / volume column sanity: must contain a digit and cannot be a price in rubles
  if (/вес|масс|объ[её]м|weight|volume/i.test(normHdr)) {
    if (!/\d/.test(val)) return { value: '—', wasHeaderEcho: false };
    if (/\d\s*(р|руб|₽)\s*$/i.test(val)) return { value: '—', wasHeaderEcho: false };
  }

  // Brand column sanity: cannot copy the entire raw product string verbatim or be a pure packaging/tech abbreviation
  if (/бренд|brand|марк/i.test(normHdr)) {
    if (NON_BRAND_ABBREV_RE.test(val)) return { value: '—', wasHeaderEcho: false };
    if (rawNorm && rawNorm.length >= 16 && low === rawNorm) return { value: '—', wasHeaderEcho: false };
  }

  return { value: val, wasHeaderEcho: false };
}

export const LOCAL_MODEL_TIERS = {
  'qwen3-0.6b': {
    key: 'qwen3-0.6b',
    id: 'Qwen3-0.6B-q4f16_1-MLC',
    hfUrl: 'https://huggingface.co/mlc-ai/Qwen3-0.6B-q4f16_1-MLC',
    shortName: 'Qwen3 0.6B',
    group: 'Смартфоны и лёгкие ноутбуки',
    selectLabel: 'Qwen3 0.6B (~450 МБ · смартфоны / лёгкая)',
    sizeText: '~450 МБ',
    dlTimeText: '~1–2 мин',
    dlDetailText: '~1–2 мин (~450 МБ при 50 Мбит/с)',
    vramText: '~1,0 ГБ VRAM',
    vramShort: '~1,0 ГБ',
    qualityScore: 2.8,
    minRamGb: 2,
    minStorageGb: 0.6,
    minMaxBufferMb: 128,
    allowMobile: true,
    requiresF16: true,
    defaultBatchSize: 1,
    compactPrompt: true,
    tpsText: '~65–110 ток/с',
    batchEtaText: '~2–4 мин / 1 000 товаров',
    speedDetailText: '~2–4 мин / 1 000 товаров (~65–110 ток/с)',
    qualityNote: 'Сверхлёгкий каркас для смартфонов и простых названий (на сложных 1С-сокращениях много пропусков)',
    accuracyShort: '2.8/10 · Сверхлёгкая (простые чеки)',
    license: 'Apache 2.0 (коммерция разрешена)',
    licenseShort: 'Apache 2.0 (коммерция разрешена)',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3-0.6B/blob/main/LICENSE'
  },
  'qwen3.5-0.8b': {
    key: 'qwen3.5-0.8b',
    id: 'Qwen3.5-0.8B-q4f16_1-MLC',
    hfUrl: 'https://huggingface.co/mlc-ai/Qwen3.5-0.8B-q4f16_1-MLC',
    shortName: 'Qwen3.5 0.8B',
    group: 'Смартфоны и лёгкие ноутбуки',
    selectLabel: 'Qwen3.5 0.8B (~430 МБ · новая лёгкая)',
    sizeText: '~430 МБ',
    dlTimeText: '~1–2 мин',
    dlDetailText: '~1–2 мин (~430 МБ при 50 Мбит/с)',
    vramText: '~1,6 ГБ VRAM',
    vramShort: '~1,6 ГБ',
    qualityScore: 3.5,
    minRamGb: 4,
    minStorageGb: 0.6,
    minMaxBufferMb: 128,
    allowMobile: true,
    requiresF16: true,
    defaultBatchSize: 1,
    compactPrompt: true,
    tpsText: '~55–95 ток/с',
    batchEtaText: '~2–4 мин / 1 000 товаров',
    speedDetailText: '~2–4 мин / 1 000 товаров (~55–95 ток/с)',
    qualityNote: 'Новое поколение Qwen3.5 для смартфонов и лёгких ноутбуков: заметно стабильнее 0.6B в JSON',
    accuracyShort: '3.5/10 · Лёгкая Qwen3.5 (смартфоны)',
    license: 'Apache 2.0 (коммерция разрешена)',
    licenseShort: 'Apache 2.0 (коммерция разрешена)',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3.5-0.8B/blob/main/LICENSE'
  },
  'qwen3-1.7b': {
    key: 'qwen3-1.7b',
    id: 'Qwen3-1.7B-q4f16_1-MLC',
    hfUrl: 'https://huggingface.co/mlc-ai/Qwen3-1.7B-q4f16_1-MLC',
    shortName: 'Qwen3 1.7B',
    group: 'Смартфоны и лёгкие ноутбуки',
    selectLabel: 'Qwen3 1.7B (~1,1 ГБ · быстрая)',
    sizeText: '~1,1 ГБ',
    dlTimeText: '~3–4 мин',
    dlDetailText: '~3–4 мин (~1,1 ГБ при 50 Мбит/с)',
    vramText: '~2,0 ГБ VRAM',
    vramShort: '~2,0 ГБ',
    qualityScore: 4.2,
    minRamGb: 4,
    minStorageGb: 1.3,
    minMaxBufferMb: 256,
    allowMobile: true,
    requiresF16: true,
    defaultBatchSize: 1,
    compactPrompt: true,
    tpsText: '~35–60 ток/с',
    batchEtaText: '~3–6 мин / 1 000 товаров',
    speedDetailText: '~3–6 мин / 1 000 товаров (~35–60 ток/с)',
    qualityNote: 'Базовый разбор типового русского ритейла (слабее на редких 1С-аббревиатурах)',
    accuracyShort: '4.2/10 · Базовая (типовые чеки)',
    license: 'Apache 2.0 (коммерция разрешена)',
    licenseShort: 'Apache 2.0 (коммерция разрешена)',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3-1.7B/blob/main/LICENSE'
  },
  'qwen3.5-2b': {
    key: 'qwen3.5-2b',
    id: 'Qwen3.5-2B-q4f16_1-MLC',
    hfUrl: 'https://huggingface.co/mlc-ai/Qwen3.5-2B-q4f16_1-MLC',
    shortName: 'Qwen3.5 2B',
    group: 'Смартфоны и лёгкие ноутбуки',
    selectLabel: 'Qwen3.5 2B (~1,0 ГБ · новая быстрая)',
    sizeText: '~1,0 ГБ',
    dlTimeText: '~2–4 мин',
    dlDetailText: '~2–4 мин (~1,0 ГБ при 50 Мбит/с)',
    vramText: '~2,2 ГБ VRAM',
    vramShort: '~2,2 ГБ',
    qualityScore: 5.0,
    minRamGb: 4,
    minStorageGb: 1.3,
    minMaxBufferMb: 256,
    allowMobile: true,
    requiresF16: true,
    defaultBatchSize: 1,
    compactPrompt: true,
    tpsText: '~30–55 ток/с',
    batchEtaText: '~4–7 мин / 1 000 товаров',
    speedDetailText: '~4–7 мин / 1 000 товаров (~30–55 ток/с)',
    qualityNote: 'Компактная Qwen3.5: лучше держит структуру JSON и русские термины при ~1 ГБ веса',
    accuracyShort: '5.0/10 · Быстрая Qwen3.5',
    license: 'Apache 2.0 (коммерция разрешена)',
    licenseShort: 'Apache 2.0 (коммерция разрешена)',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3.5-2B/blob/main/LICENSE'
  },
  'qwen3-4b': {
    key: 'qwen3-4b',
    id: 'Qwen3-4B-q4f16_1-MLC',
    hfUrl: 'https://huggingface.co/mlc-ai/Qwen3-4B-q4f16_1-MLC',
    shortName: 'Qwen3 4B',
    group: 'ПК и мощные ноутбуки',
    selectLabel: 'Qwen3 4B (~2,5 ГБ · проверенная)',
    sizeText: '~2,5 ГБ',
    dlTimeText: '~6–9 мин',
    dlDetailText: '~6–9 мин (~2,5 ГБ при 50 Мбит/с)',
    vramText: '~3,4 ГБ VRAM',
    vramShort: '~3,4 ГБ',
    qualityScore: 5.6,
    minRamGb: 8,
    minStorageGb: 2.8,
    minMaxBufferMb: 512,
    allowMobile: false,
    requiresF16: true,
    defaultBatchSize: 1,
    compactPrompt: false,
    tpsText: '~20–45 ток/с',
    batchEtaText: '~5–10 мин / 1 000 товаров',
    speedDetailText: '~5–10 мин / 1 000 товаров (~20–45 ток/с)',
    qualityNote: 'Уверенная классическая модель для типовых и среднесложных чеков РФ',
    accuracyShort: '5.6/10 · Средняя (классическая 4B)',
    license: 'Apache 2.0 (коммерция разрешена)',
    licenseShort: 'Apache 2.0 (коммерция разрешена)',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3-4B/blob/main/LICENSE'
  },
  'qwen3.5-4b': {
    key: 'qwen3.5-4b',
    id: 'Qwen3.5-4B-q4f16_1-MLC',
    hfUrl: 'https://huggingface.co/mlc-ai/Qwen3.5-4B-q4f16_1-MLC',
    shortName: 'Qwen3.5 4B',
    group: 'ПК и мощные ноутбуки',
    selectLabel: 'Qwen3.5 4B (~2,3 ГБ · баланс)',
    sizeText: '~2,3 ГБ',
    dlTimeText: '~6–8 мин',
    dlDetailText: '~6–8 мин (~2,3 ГБ при 50 Мбит/с)',
    vramText: '~3,9 ГБ VRAM',
    vramShort: '~3,9 ГБ',
    qualityScore: 6.3,
    minRamGb: 8,
    minStorageGb: 2.6,
    minMaxBufferMb: 512,
    allowMobile: false,
    requiresF16: true,
    defaultBatchSize: 1,
    compactPrompt: false,
    tpsText: '~20–42 ток/с',
    batchEtaText: '~5–10 мин / 1 000 товаров',
    speedDetailText: '~5–10 мин / 1 000 товаров (~20–42 ток/с)',
    qualityNote: 'Оптимальный баланс скорости и точности: новая архитектура Qwen3.5 лучше расшифровывает сокращения',
    accuracyShort: '6.3/10 · Баланс (Qwen3.5)',
    license: 'Apache 2.0 (коммерция разрешена)',
    licenseShort: 'Apache 2.0 (коммерция разрешена)',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3.5-4B/blob/main/LICENSE'
  },
  'qwen3-8b': {
    key: 'qwen3-8b',
    id: 'Qwen3-8B-q4f16_1-MLC',
    hfUrl: 'https://huggingface.co/mlc-ai/Qwen3-8B-q4f16_1-MLC',
    shortName: 'Qwen3 8B',
    group: 'ПК и мощные ноутбуки',
    selectLabel: 'Qwen3 8B (~4,8 ГБ · GPU ≥ 8 ГБ)',
    sizeText: '~4,8 ГБ',
    dlTimeText: '~12–16 мин',
    dlDetailText: '~12–16 мин (~4,8 ГБ при 50 Мбит/с)',
    vramText: '~6,0 ГБ VRAM',
    vramShort: '~6,0 ГБ',
    qualityScore: 6.6,
    minRamGb: 8,
    minStorageGb: 5.2,
    minMaxBufferMb: 1024,
    allowMobile: false,
    requiresF16: true,
    defaultBatchSize: 1,
    compactPrompt: false,
    tpsText: '~18–45 ток/с',
    batchEtaText: '~6–12 мин / 1 000 товаров',
    speedDetailText: '~6–12 мин / 1 000 товаров (~18–45 ток/с)',
    qualityNote: 'Крупная модель Qwen3 для дискретных GPU ≥ 8 ГБ VRAM (заметно уступает облачным 9+ на тяжёлых 1С-прайсах)',
    accuracyShort: '6.6/10 · Повышенная (Qwen3 8B)',
    license: 'Apache 2.0 (коммерция разрешена)',
    licenseShort: 'Apache 2.0 (коммерция разрешена)',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3-8B/blob/main/LICENSE'
  },
  'qwen3.5-9b': {
    key: 'qwen3.5-9b',
    id: 'Qwen3.5-9B-q4f16_1-MLC',
    hfUrl: 'https://huggingface.co/mlc-ai/Qwen3.5-9B-q4f16_1-MLC',
    fallbackF32Id: 'Qwen3.5-9B-q4f32_1-MLC',
    fallbackF32HfUrl: 'https://huggingface.co/mlc-ai/Qwen3.5-9B-q4f32_1-MLC',
    fallbackF32VramText: '~7,5 ГБ VRAM (FP32)',
    fallbackF32VramShort: '~7,5 ГБ',
    fallbackF32SpeedDetailText: '~9–18 мин / 1 000 товаров (~11–28 ток/с · FP32)',
    shortName: 'Qwen3.5 9B',
    group: 'ПК и мощные ноутбуки',
    selectLabel: 'Qwen3.5 9B (~4,7 ГБ · макс. локально)',
    sizeText: '~4,7 ГБ',
    dlTimeText: '~12–15 мин',
    dlDetailText: '~12–15 мин (~4,7 ГБ при 50 Мбит/с)',
    vramText: '~6,4 ГБ VRAM',
    vramShort: '~6,4 ГБ',
    qualityScore: 7.2,
    minRamGb: 8,
    minStorageGb: 5.1,
    minMaxBufferMb: 1024,
    allowMobile: false,
    requiresF16: true,
    defaultBatchSize: 1,
    compactPrompt: false,
    tpsText: '~15–38 ток/с',
    batchEtaText: '~7–14 мин / 1 000 товаров',
    speedDetailText: '~7–14 мин / 1 000 товаров (~15–38 ток/с)',
    qualityNote: 'Максимум локального качества (4-bit веса ~4,7 ГБ; на GPU без shader-f16 автоматически включается FP32-режим)',
    accuracyShort: '7.2/10 · Максимум локально',
    license: 'Apache 2.0 (коммерция разрешена)',
    licenseShort: 'Apache 2.0 (коммерция разрешена)',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3.5-9B/blob/main/LICENSE'
  }
};

function stripThinkTags(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
}

export function normalizeExtractedValue(rawVal) {
  if (rawVal === undefined || rawVal === null) return '—';
  const s = String(rawVal).trim();
  if (!s) return '—';
  if (/^[-—–]+$/.test(s) || /^(null|none|undefined|n\/a|н\/д|нет|не\s+указан[оаы]?|не\s+определен[оаы]?|отсутствует)$/i.test(s)) return '—';
  return s;
}

export function formatTokPerSec(tps) {
  if (!Number.isFinite(tps) || tps <= 0) return '';
  return `${tps >= 100 ? Math.round(tps) : tps.toFixed(1).replace('.', ',')} ток/с`;
}

/**
 * Pure parser & strict row-count validator for JSON output from Local LLM.
 * Supports both index-keyed objects ("0".."expectedCount-1") and flat single-row objects
 * (when flatSingle=true && expectedCount===1), sanitizes small-model echoes/type mismatches,
 * and rejects all-header-echo rows so they are automatically retried.
 */
export function parseLocalBatchResponse(rawText, headers, expectedCount, { flatSingle = false, rawLines = [] } = {}) {
  const text = stripThinkTags(rawText || '{}');
  let jsonObj = null;
  try {
    jsonObj = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (m) {
      try { jsonObj = JSON.parse(m[0]); } catch { jsonObj = null; }
    }
  }

  const parsedByIdx = new Map();
  const missingIndices = [];

  if (jsonObj && typeof jsonObj === 'object' && !Array.isArray(jsonObj)) {
    for (let idx = 0; idx < expectedCount; idx++) {
      let src = jsonObj[String(idx)];
      if ((!src || typeof src !== 'object' || Array.isArray(src)) && flatSingle && expectedCount === 1 && idx === 0) {
        src = jsonObj;
      }
      if (!src || typeof src !== 'object' || Array.isArray(src)) {
        missingIndices.push(idx);
        continue;
      }
      // Require at least one recognized column key (short cN or full header name)
      const hasRecognizedKey = headers.some((h, hIdx) => src[`c${hIdx}`] !== undefined || src[h] !== undefined);
      if (!hasRecognizedKey) {
        missingIndices.push(idx);
        continue;
      }
      const attrs = {};
      let headerEchoCount = 0;
      const rawLine = rawLines[idx] || '';
      headers.forEach((h, hIdx) => {
        const shortKey = `c${hIdx}`;
        const rawVal = src[shortKey] !== undefined ? src[shortKey] : src[h];
        const clean = sanitizeLocalExtractedValue(h, rawVal, headers, rawLine);
        if (clean.wasHeaderEcho) headerEchoCount++;
        attrs[h] = clean.value;
      });
      // If the model echoed column names as values for half or more columns, treat row as malformed for retry
      if (headers.length >= 2 && headerEchoCount >= Math.max(2, Math.ceil(headers.length / 2))) {
        missingIndices.push(idx);
        continue;
      }
      const disputes = {};
      const rawDisputes = (src.d && typeof src.d === 'object')
        ? src.d
        : (src.disputed && typeof src.disputed === 'object' ? src.disputed : null);
      if (rawDisputes) {
        Object.entries(rawDisputes).forEach(([k, v]) => {
          const resolvedKey = /^c\d+$/.test(k) ? (headers[Number(k.slice(1))] || k) : k;
          const cleanV = normalizeExtractedValue(v);
          if (resolvedKey && cleanV !== '—') disputes[resolvedKey] = cleanV;
        });
      }
      parsedByIdx.set(idx, { attrs, disputes });
    }
  } else {
    for (let idx = 0; idx < expectedCount; idx++) missingIndices.push(idx);
  }

  return {
    parsedByIdx,
    missingIndices,
    matchedCount: parsedByIdx.size,
    expectedCount
  };
}

function normalizeMirrorUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    const isLocal = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.username || u.password) return '';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal)) return '';
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function isTrustedHfModelUrl(rawUrl, expectedHfUrl) {
  try {
    const actual = new URL(String(rawUrl || ''));
    const expected = new URL(expectedHfUrl);
    const actualPath = actual.pathname.replace(/\/+$/, '');
    const expectedPath = expected.pathname.replace(/\/+$/, '');
    return (
      !actual.username &&
      !actual.password &&
      actual.protocol === 'https:' &&
      actual.hostname === 'huggingface.co' &&
      expected.hostname === 'huggingface.co' &&
      expectedPath.startsWith('/mlc-ai/') &&
      (actualPath === expectedPath || actualPath.startsWith(`${expectedPath}/`))
    );
  } catch {
    return false;
  }
}

function isTrustedModelLibUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return (
      !u.username &&
      !u.password &&
      u.protocol === 'https:' &&
      u.hostname === 'raw.githubusercontent.com' &&
      u.pathname.startsWith('/mlc-ai/binary-mlc-llm-libs/') &&
      u.pathname.endsWith('.wasm')
    );
  } catch {
    return false;
  }
}

const STORAGE_KEYS = {
  MODEL_KEY: 'sparkle_local_model_key',
  CACHE_ENABLED: 'sparkle_local_cache_enabled',
  DIRTY_PURGE: 'sparkle_local_cache_dirty',
  MIRROR_URL: 'sparkle_local_mirror_url',
  BATCH_SIZE: 'sparkle_local_batch_size'
};

class LocalLlmService {
  constructor() {
    this.worker = null;
    this.engine = null;
    this.loadedModelId = '';
    this.webllm = null;
    this.aborted = false;
    this.isBusy = false;

    this.cacheEnabled = this.getStoredCacheEnabled();
    this.modelKey = this.cacheEnabled ? this.getStoredModelKey() : 'qwen3.5-4b';
    this.mirrorUrl = this.cacheEnabled ? this.getStoredMirrorUrl() : '';
    const storedBatch = this.cacheEnabled ? this.getStoredBatchSize(null) : null;
    this.batchSizeCustom = storedBatch !== null;
    this.batchSize = storedBatch !== null ? storedBatch : this.getDefaultBatchSize(this.modelKey);
    this.capabilities = null;
  }

  getDefaultBatchSize(key = this.modelKey) {
    return LOCAL_MODEL_TIERS[key]?.defaultBatchSize || DEFAULT_LOCAL_BATCH_SIZE;
  }

  getStoredModelKey() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.MODEL_KEY);
      const v = raw === 'qwen3.5-9b-f32' ? 'qwen3.5-9b' : raw;
      return LOCAL_MODEL_TIERS[v] ? v : 'qwen3.5-4b';
    } catch {
      return 'qwen3.5-4b';
    }
  }

  setModelKey(key) {
    const norm = key === 'qwen3.5-9b-f32' ? 'qwen3.5-9b' : key;
    this.modelKey = LOCAL_MODEL_TIERS[norm] ? norm : 'qwen3.5-4b';
    if (!this.batchSizeCustom) {
      this.batchSize = this.getDefaultBatchSize(this.modelKey);
    }
    try {
      if (this.cacheEnabled) {
        localStorage.setItem(STORAGE_KEYS.MODEL_KEY, this.modelKey);
      } else {
        localStorage.removeItem(STORAGE_KEYS.MODEL_KEY);
      }
    } catch { /* ignore */ }
  }

  getStoredBatchSize(fallback = this.getDefaultBatchSize()) {
    try {
      const raw = Number.parseInt(localStorage.getItem(STORAGE_KEYS.BATCH_SIZE) || '', 10);
      return Number.isFinite(raw) && raw >= 1 ? raw : fallback;
    } catch {
      return fallback;
    }
  }

  setBatchSize(val, { isDefaultReset = false } = {}) {
    const def = this.getDefaultBatchSize();
    const n = Number.parseInt(String(val ?? ''), 10);
    this.batchSize = Number.isFinite(n) && n >= 1 ? n : def;
    this.batchSizeCustom = !isDefaultReset && this.batchSize !== def;
    try {
      if (this.cacheEnabled && this.batchSizeCustom) {
        localStorage.setItem(STORAGE_KEYS.BATCH_SIZE, String(this.batchSize));
      } else {
        localStorage.removeItem(STORAGE_KEYS.BATCH_SIZE);
      }
    } catch { /* ignore */ }
    return this.batchSize;
  }

  getStoredCacheEnabled() {
    try {
      return localStorage.getItem(STORAGE_KEYS.CACHE_ENABLED) === '1';
    } catch {
      return false;
    }
  }

  setCacheEnabled(enabled) {
    this.cacheEnabled = Boolean(enabled);
    try {
      if (this.cacheEnabled) {
        localStorage.setItem(STORAGE_KEYS.CACHE_ENABLED, '1');
        localStorage.setItem(STORAGE_KEYS.MODEL_KEY, this.modelKey);
        localStorage.removeItem(STORAGE_KEYS.DIRTY_PURGE);
        if (this.mirrorUrl) localStorage.setItem(STORAGE_KEYS.MIRROR_URL, this.mirrorUrl);
        if (this.batchSizeCustom) localStorage.setItem(STORAGE_KEYS.BATCH_SIZE, String(this.batchSize));
      } else {
        Object.values(STORAGE_KEYS).forEach((k) => localStorage.removeItem(k));
      }
    } catch { /* ignore */ }
  }

  getStoredMirrorUrl() {
    try {
      return normalizeMirrorUrl(localStorage.getItem(STORAGE_KEYS.MIRROR_URL) || '');
    } catch {
      return '';
    }
  }

  setMirrorUrl(url) {
    const raw = String(url || '').trim();
    const normalized = normalizeMirrorUrl(raw);
    if (raw && !normalized) {
      console.warn('[LocalLlmService] Некорректный URL зеркала (требуется https://):', raw);
    }
    this.mirrorUrl = normalized;
    try {
      if (this.cacheEnabled && this.mirrorUrl) {
        localStorage.setItem(STORAGE_KEYS.MIRROR_URL, this.mirrorUrl);
      } else {
        localStorage.removeItem(STORAGE_KEYS.MIRROR_URL);
      }
    } catch { /* ignore */ }
    if (this.loadedModelId && !this.isBusy) {
      this.terminateWorker();
    }
  }

  getActiveModelSpec() {
    return LOCAL_MODEL_TIERS[this.modelKey] || LOCAL_MODEL_TIERS['qwen3.5-4b'];
  }

  resolveRuntimeModel(spec, hasF16 = true) {
    const s = spec || this.getActiveModelSpec();
    if (!hasF16 && s.fallbackF32Id) {
      return {
        id: s.fallbackF32Id,
        hfUrl: s.fallbackF32HfUrl || s.hfUrl,
        precision: 'FP32',
        isF32Fallback: true,
        displayName: `${s.shortName} (FP32)`,
        vramText: s.fallbackF32VramText || `${s.vramText} (FP32)`,
        vramShort: s.fallbackF32VramShort || s.vramShort,
        speedDetailText: s.fallbackF32SpeedDetailText || s.speedDetailText
      };
    }
    const precision = s.requiresF16 === false ? 'FP32' : 'FP16';
    const vramWithPrec = /\(FP(16|32)\)/i.test(s.vramText) ? s.vramText : `${s.vramText} (${precision})`;
    return {
      id: s.id,
      hfUrl: s.hfUrl,
      precision,
      isF32Fallback: false,
      displayName: s.fallbackF32Id ? `${s.shortName} (${precision})` : s.shortName,
      vramText: vramWithPrec,
      vramShort: s.vramShort,
      speedDetailText: s.speedDetailText
    };
  }

  isEngineReadyForCurrentModel() {
    const spec = this.getActiveModelSpec();
    const hasF16 = this.capabilities ? this.capabilities.hasF16 : true;
    const runtime = this.resolveRuntimeModel(spec, hasF16);
    return Boolean(this.engine && this.loadedModelId === runtime.id);
  }

  getDirtyFlag() {
    try {
      return localStorage.getItem(STORAGE_KEYS.DIRTY_PURGE) === '1';
    } catch {
      return false;
    }
  }

  markDirtyIfEphemeral() {
    if (!this.cacheEnabled) {
      try {
        localStorage.setItem(STORAGE_KEYS.DIRTY_PURGE, '1');
      } catch { /* ignore */ }
    }
  }

  async ensureWebLlmLoaded() {
    if (!this.webllm) {
      this.webllm = await import(WEBLLM_CDN);
    }
    return this.webllm;
  }

  async checkWebGpuSupport() {
    if (!('gpu' in navigator) || typeof navigator.gpu?.requestAdapter !== 'function') {
      return { ok: false, reason: 'Браузер не поддерживает WebGPU (нужен современный Chrome/Edge или Safari с WebGPU).' };
    }
    try {
      const adapter = (await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }))
        || (await navigator.gpu.requestAdapter());
      if (!adapter) {
        return { ok: false, reason: 'Не найден совместимый GPU-адаптер WebGPU.' };
      }
      const maxBufferBytes = adapter.limits?.maxBufferSize || null;
      const maxStorageBytes = adapter.limits?.maxStorageBufferBindingSize || null;
      const hasF16 = Boolean(adapter.features && typeof adapter.features.has === 'function' && adapter.features.has('shader-f16'));
      let info = adapter.info || null;
      if (!info && typeof adapter.requestAdapterInfo === 'function') {
        try { info = await adapter.requestAdapterInfo(); } catch { /* ignore */ }
      }
      const rawVendor = String(info?.vendor || '').trim();
      const rawArch = String(info?.architecture || '').trim();
      const rawDesc = String(info?.description || '').trim();
      const vendorMap = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel', apple: 'Apple', qualcomm: 'Qualcomm', arm: 'ARM' };
      const vendorNice = vendorMap[rawVendor.toLowerCase()] || (rawVendor ? rawVendor.toUpperCase() : '');
      const gpuLabel = rawDesc && rawDesc.length <= 36
        ? rawDesc
        : [vendorNice, rawArch].filter(Boolean).join(' ').trim();

      return {
        ok: true,
        maxBufferMb: maxBufferBytes ? Math.round(maxBufferBytes / (1024 * 1024)) : null,
        maxStorageMb: maxStorageBytes ? Math.round(maxStorageBytes / (1024 * 1024)) : null,
        hasF16,
        gpuVendor: rawVendor.toLowerCase(),
        gpuLabel
      };
    } catch (err) {
      return { ok: false, reason: `Ошибка инициализации WebGPU: ${err.message}` };
    }
  }

  async inspectDeviceCapabilities(force = false) {
    if (this.capabilities && !force) return this.capabilities;

    const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '') : '';
    const isIos = /iPhone|iPad|iPod/i.test(ua);
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
      (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1 && typeof screen !== 'undefined' && Math.min(screen.width, screen.height) <= 820);

    const deviceMemoryGb = (typeof navigator !== 'undefined' && typeof navigator.deviceMemory === 'number' && navigator.deviceMemory > 0)
      ? navigator.deviceMemory
      : null;

    const gpu = await this.checkWebGpuSupport();

    let freeStorageGb = null;
    try {
      if (typeof navigator !== 'undefined' && navigator.storage && typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        if (typeof est.quota === 'number' && typeof est.usage === 'number') {
          freeStorageGb = Math.max(0, (est.quota - est.usage) / (1024 ** 3));
        }
      }
    } catch { /* ignore */ }

    const models = {};
    for (const [key, spec] of Object.entries(LOCAL_MODEL_TIERS)) {
      const usesF32Fallback = Boolean(gpu.ok && spec.requiresF16 && !gpu.hasF16 && spec.fallbackF32Id);
      if (!gpu.ok) {
        models[key] = { available: false, reason: gpu.reason || 'WebGPU недоступен', usingF32Fallback: false };
      } else if (spec.requiresF16 && !gpu.hasF16 && !usesF32Fallback) {
        models[key] = { available: false, reason: 'GPU/драйвер WebGPU не поддерживает shader-f16', usingF32Fallback: false };
      } else if (isMobile && !spec.allowMobile) {
        models[key] = { available: false, reason: 'Мобильный браузер: высокий риск OOM (используйте 2B / 1.7B / 0.8B)', usingF32Fallback: false };
      } else if (deviceMemoryGb !== null && deviceMemoryGb < spec.minRamGb) {
        models[key] = { available: false, reason: `Мало ОЗУ (${deviceMemoryGb} ГБ, нужно ≥ ${spec.minRamGb} ГБ)`, usingF32Fallback: false };
      } else if (gpu.maxBufferMb !== null && gpu.maxBufferMb < spec.minMaxBufferMb) {
        models[key] = { available: false, reason: `Лимит буфера WebGPU ${gpu.maxBufferMb} МБ (нужно ≥ ${spec.minMaxBufferMb} МБ)`, usingF32Fallback: false };
      } else if (freeStorageGb !== null && freeStorageGb < spec.minStorageGb) {
        models[key] = { available: false, reason: `Мало места в кэше браузера (${freeStorageGb.toFixed(1)} ГБ, нужно ≥ ${spec.minStorageGb} ГБ)`, usingF32Fallback: false };
      } else {
        models[key] = { available: true, reason: '', usingF32Fallback: usesF32Fallback };
      }
    }

    let recommendedModelKey = 'qwen3.5-4b';
    if (isMobile) {
      recommendedModelKey = (!isIos && deviceMemoryGb !== null && deviceMemoryGb >= 6 && models['qwen3.5-2b']?.available)
        ? 'qwen3.5-2b'
        : (models['qwen3.5-0.8b']?.available ? 'qwen3.5-0.8b' : 'qwen3-0.6b');
    } else if (!models['qwen3.5-4b']?.available) {
      const fallbackOrder = ['qwen3-4b', 'qwen3.5-2b', 'qwen3-1.7b', 'qwen3.5-9b', 'qwen3.5-0.8b', 'qwen3-0.6b'];
      recommendedModelKey = fallbackOrder.find((k) => models[k]?.available) || 'qwen3.5-4b';
    }

    if (!models[this.modelKey]?.available && models[recommendedModelKey]?.available) {
      this.modelKey = recommendedModelKey;
    }

    this.capabilities = {
      webgpuOk: gpu.ok,
      webgpuReason: gpu.reason || '',
      isMobile,
      deviceMemoryGb,
      maxBufferMb: gpu.maxBufferMb || null,
      maxStorageMb: gpu.maxStorageMb || null,
      hasF16: Boolean(gpu.hasF16),
      gpuVendor: gpu.gpuVendor || '',
      gpuLabel: gpu.gpuLabel || '',
      freeStorageGb,
      models,
      recommendedModelKey
    };
    return this.capabilities;
  }

  async inspectCacheStatus() {
    let webllmKeysCount = 0;
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        for (const name of keys) {
          if (name.startsWith('webllm')) {
            const cache = await caches.open(name);
            const entries = await cache.keys();
            webllmKeysCount += entries.length;
          }
        }
      }
    } catch { /* ignore */ }

    if (webllmKeysCount > 0) {
      return { cached: true, entries: webllmKeysCount };
    }

    try {
      if (this.webllm) {
        for (const spec of Object.values(LOCAL_MODEL_TIERS)) {
          const ids = spec.fallbackF32Id ? [spec.id, spec.fallbackF32Id] : [spec.id];
          for (const id of ids) {
            if (await this.webllm.hasModelInCache(id)) {
              return { cached: true, entries: 1, model: spec.shortName };
            }
          }
        }
      }
    } catch { /* ignore */ }

    return { cached: false, entries: 0 };
  }

  async getCacheStats() {
    let entries = 0;
    let bytes = 0;
    try {
      if ('caches' in window) {
        const keys = await caches.keys();
        for (const name of keys) {
          if (name.startsWith('webllm')) {
            const cache = await caches.open(name);
            const reqs = await cache.keys();
            entries += reqs.length;
            for (const req of reqs) {
              try {
                const resp = await cache.match(req);
                const len = Number(resp?.headers?.get('content-length'));
                if (Number.isFinite(len) && len > 0) bytes += len;
              } catch { /* ignore */ }
            }
          }
        }
      }
    } catch { /* ignore */ }

    const loadedSpec = this.loadedModelId
      ? Object.values(LOCAL_MODEL_TIERS).find((t) => t.id === this.loadedModelId || t.fallbackF32Id === this.loadedModelId)
      : null;

    return {
      cached: entries > 0,
      entries,
      bytes,
      loadedModelName: loadedSpec ? loadedSpec.shortName : ''
    };
  }

  terminateWorker() {
    this.aborted = true;
    this.isBusy = false;
    if (this.engine && typeof this.engine.unload === 'function') {
      try {
        this.engine.unload();
      } catch { /* ignore */ }
    }
    this.engine = null;
    this.loadedModelId = '';
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch { /* ignore */ }
      this.worker = null;
    }
  }

  purgeStorageBestEffortSync() {
    this.terminateWorker();
    try {
      if ('caches' in window) {
        caches.keys().then((names) => {
          names.filter((n) => n.startsWith('webllm')).forEach((n) => caches.delete(n));
        }).catch(() => {});
      }
      if ('indexedDB' in window) {
        ['webllm/model', 'webllm/config', 'webllm/wasm'].forEach((dbName) => {
          try { indexedDB.deleteDatabase(dbName); } catch { /* ignore */ }
        });
        if (typeof indexedDB.databases === 'function') {
          indexedDB.databases().then((dbs) => {
            dbs.filter((d) => d.name && d.name.includes('webllm')).forEach((d) => {
              try { indexedDB.deleteDatabase(d.name); } catch { /* ignore */ }
            });
          }).catch(() => {});
        }
      }
    } catch { /* ignore */ }
  }

  async purgeCacheFilesOnly() {
    try {
      if (this.webllm?.deleteModelAllInfoInCache) {
        for (const spec of Object.values(LOCAL_MODEL_TIERS)) {
          await this.webllm.deleteModelAllInfoInCache(spec.id).catch(() => {});
          if (spec.fallbackF32Id) {
            await this.webllm.deleteModelAllInfoInCache(spec.fallbackF32Id).catch(() => {});
          }
        }
      }
    } catch { /* ignore */ }

    try {
      if ('caches' in window) {
        const names = await caches.keys();
        await Promise.all(
          names.filter((n) => n.startsWith('webllm')).map((n) => caches.delete(n))
        );
      }
    } catch { /* ignore */ }

    try {
      if ('indexedDB' in window) {
        const candidateDbs = new Set(['webllm/model', 'webllm/config', 'webllm/wasm']);
        if (typeof indexedDB.databases === 'function') {
          const dbs = await indexedDB.databases();
          dbs.forEach((d) => {
            if (d.name && d.name.includes('webllm')) candidateDbs.add(d.name);
          });
        }
        await Promise.all([...candidateDbs].map((name) => new Promise((resolve) => {
          try {
            const req = indexedDB.deleteDatabase(name);
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
            req.onblocked = () => resolve();
          } catch {
            resolve();
          }
        })));
      }
    } catch { /* ignore */ }

    try {
      localStorage.removeItem(STORAGE_KEYS.DIRTY_PURGE);
    } catch { /* ignore */ }
  }

  async purgeAllLocalCaches() {
    this.terminateWorker();
    await this.purgeCacheFilesOnly();
  }

  buildAppConfig(webllm, modelId) {
    const spec = Object.values(LOCAL_MODEL_TIERS).find((t) => t.id === modelId || t.fallbackF32Id === modelId);
    if (!spec) {
      throw new Error(`Неизвестная локальная модель: ${modelId}`);
    }
    const expectedHfUrl = modelId === spec.fallbackF32Id ? (spec.fallbackF32HfUrl || spec.hfUrl) : spec.hfUrl;

    const baseCfg = {
      ...webllm.prebuiltAppConfig,
      useIndexedDBCache: false
    };

    const entry = (baseCfg.model_list || []).find((item) => item.model_id === modelId);
    if (!entry) {
      throw new Error(`Модель ${modelId} не найдена в webllm.prebuiltAppConfig.`);
    }

    if (!isTrustedModelLibUrl(entry.model_lib)) {
      throw new Error(`Отклонён недоверенный адрес WebGPU-шейдера (.wasm): ${entry.model_lib}`);
    }

    const mirrorClean = normalizeMirrorUrl(this.mirrorUrl);
    if (!mirrorClean) {
      if (!isTrustedHfModelUrl(entry.model, expectedHfUrl)) {
        throw new Error(`Отклонён недоверенный адрес весов модели: ${entry.model}`);
      }
      return {
        ...baseCfg,
        model_list: [entry]
      };
    }

    // При активном зеркале веса берутся с mirrorClean, а .wasm-шейдер остаётся с официального GitHub mlc-ai.
    return {
      ...baseCfg,
      model_list: [{ ...entry, model: `${mirrorClean}/${modelId}` }]
    };
  }

  async initEngine(onProgress) {
    const gpuCheck = await this.checkWebGpuSupport();
    if (!gpuCheck.ok) {
      throw new Error(gpuCheck.reason);
    }

    const spec = this.getActiveModelSpec();
    const runtime = this.resolveRuntimeModel(spec, gpuCheck.hasF16);
    if (spec.requiresF16 && !gpuCheck.hasF16 && !runtime.isF32Fallback) {
      throw new Error('Ваш GPU или драйвер WebGPU не поддерживает расширение shader-f16, необходимое для этой модели. Выберите Qwen3.5 9B (авто-режим FP32) или облачный API.');
    }
    if (this.engine && this.loadedModelId === runtime.id) {
      return this.engine;
    }

    this.terminateWorker();
    this.aborted = false;
    this.markDirtyIfEphemeral();

    const displayName = runtime.displayName || spec.shortName;
    if (onProgress) {
      onProgress({ pct: 2, stage: `Загружаем движок WebLLM для ${displayName}…` });
    }

    const webllm = await this.ensureWebLlmLoaded();
    if (this.aborted) throw new Error('Операция отменена пользователем.');

    const appConfig = this.buildAppConfig(webllm, runtime.id);
    const workerUrl = new URL('./local_llm_worker.js?v=3.55.7', import.meta.url);
    this.worker = new Worker(workerUrl, { type: 'module' });
    const startTime = Date.now();

    this.engine = await webllm.CreateWebWorkerMLCEngine(
      this.worker,
      runtime.id,
      {
        appConfig,
        initProgressCallback: (report) => {
          if (this.aborted) return;
          const pct = Math.min(99, Math.max(2, Math.round((report.progress || 0) * 100)));
          const elapsedSec = Math.max(1, (Date.now() - startTime) / 1000);
          let etaStr = '';
          if (pct > 5 && pct < 98 && elapsedSec > 3) {
            const remSec = Math.round((elapsedSec / pct) * (100 - pct));
            etaStr = remSec >= 60 ? ` · ~${Math.ceil(remSec / 60)} мин` : ` · ~${remSec} сек`;
          }
          if (onProgress) {
            onProgress({ pct, stage: `Загрузка ${displayName} (${pct}%): ${report.text || 'подготовка весов…'}${etaStr}` });
          }
        }
      }
    );

    if (this.aborted) {
      this.terminateWorker();
      throw new Error('Загрузка отменена пользователем.');
    }

    this.loadedModelId = runtime.id;
    return this.engine;
  }

  /**
   * Extract attributes from product lines using Local WebGPU LLM.
   * - Clean input without heuristic Wasm guesses (prevents draft poisoning).
   * - Compact short column keys (c0, c1, ...) and index-keyed rows ("0", "1", ...).
   * - Strict row-count verification with automatic sub-batch retry for missing/malformed rows.
   * - Live token/sec speed telemetry and continuous progress updates.
   */
  async extractAttributes(headers, productLines, { customInstructions = '', batchSize = null, onProgress = null, prefilledByProduct = null, _engineOverride = null } = {}) {
    this.aborted = false;
    this.isBusy = true;
    const spec = this.getActiveModelSpec();
    const hasPrefilled = Boolean(prefilledByProduct && prefilledByProduct.size > 0);
    const effectiveBatchSize = Math.max(1, Number.parseInt(String(batchSize ?? this.batchSize), 10) || DEFAULT_LOCAL_BATCH_SIZE);

    try {
      const engine = _engineOverride || await this.initEngine(onProgress);
      const runtime = this.resolveRuntimeModel(spec, this.capabilities ? this.capabilities.hasF16 : (this.loadedModelId !== spec.fallbackF32Id));
      const modelLabel = runtime.displayName || spec.shortName;

      const uniqueMap = new Map();
      productLines.forEach((raw) => {
        const key = raw.trim();
        if (key && !uniqueMap.has(key)) {
          const prefilled = hasPrefilled ? (prefilledByProduct.get(key) || null) : null;
          uniqueMap.set(key, { raw: key, prefilled, attrs: null, disputes: {} });
        }
      });

      const uniqueItems = [...uniqueMap.values()];
      const totalItems = uniqueItems.length;
      const totalBatches = Math.max(1, Math.ceil(totalItems / effectiveBatchSize));
      const tInferStart = Date.now();
      let doneItems = 0;
      let rollingTps = 0;

      const emitProgress = (labelSuffix = '') => {
        if (!onProgress) return;
        const pct = Math.min(98, Math.max(5, Math.round((doneItems / Math.max(1, totalItems)) * 93) + 5));
        const elapsedSec = (Date.now() - tInferStart) / 1000;
        let eta = '';
        if (doneItems > 0 && doneItems < totalItems && elapsedSec > 1) {
          const remSec = Math.round((elapsedSec / doneItems) * (totalItems - doneItems));
          eta = remSec >= 60 ? ` · осталось ~${Math.ceil(remSec / 60)} мин` : ` · ~${remSec} сек`;
        }
        const tpsStr = rollingTps > 0 ? ` · ${formatTokPerSec(rollingTps)}` : '';
        const extra = labelSuffix ? ` · ${labelSuffix}` : '';
        onProgress({
          pct,
          tps: rollingTps,
          stage: `${modelLabel} (${pct}%): ${doneItems}/${totalItems} товаров${tpsStr}${eta}${extra}`
        });
      };

      const processSliceWithRetry = async (slice, attempt = 0) => {
        if (this.aborted) throw new Error('Обработка отменена пользователем.');
        if (!slice.length) return;

        const flatSingle = slice.length === 1;
        const rawLines = slice.map((item) => item.raw);
        const rowsPrompt = slice.map((item, idx) => {
          const pfPairs = item.prefilled
            ? Object.entries(item.prefilled).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`)
            : [];
          const pfStr = pfPairs.length ? ` [уже указано: ${pfPairs.join(', ')}]` : '';
          return flatSingle ? `${item.raw}${pfStr}` : `${idx}: ${item.raw}${pfStr}`;
        }).join('\n');

        const { parsedByIdx, missingIndices, tps } = await this.inferBatchJson(
          engine,
          headers,
          rowsPrompt,
          slice.length,
          customInstructions,
          hasPrefilled,
          { flatSingle, rawLines, useFullPrompt: !spec.compactPrompt }
        );

        if (Number.isFinite(tps) && tps > 0) {
          rollingTps = rollingTps > 0 ? (rollingTps * 0.6 + tps * 0.4) : tps;
        }

        // Apply strictly verified rows (matched by exact numeric index key)
        for (const [idx, res] of parsedByIdx.entries()) {
          const item = slice[idx];
          if (!item) continue;
          item.attrs = { ...res.attrs };
          item.disputes = { ...res.disputes };
          if (item.prefilled) {
            headers.forEach((h) => {
              if (item.prefilled[h]) item.attrs[h] = item.prefilled[h];
            });
          }
          doneItems++;
        }

        // Strict count check: if any items were missed or malformed, retry ONLY missing items in smaller sub-batches
        if (missingIndices.length > 0 && attempt < 2) {
          const missingItems = missingIndices.map((idx) => slice[idx]).filter(Boolean);
          const nextSubSize = missingItems.length === 1
            ? 1
            : Math.max(1, Math.floor(Math.min(slice.length, missingItems.length) / 2));
          for (let s = 0; s < missingItems.length; s += nextSubSize) {
            if (this.aborted) throw new Error('Обработка отменена пользователем.');
            const sub = missingItems.slice(s, s + nextSubSize);
            emitProgress(`допроверка ${sub.length} поз.`);
            await processSliceWithRetry(sub, attempt + 1);
          }
        } else if (missingIndices.length > 0) {
          // Final fallback after retries exhausted: explicitly mark remaining unresolved rows as '—' preserving prefilled
          missingIndices.forEach((idx) => {
            const item = slice[idx];
            if (!item) return;
            const attrs = {};
            headers.forEach((h) => {
              attrs[h] = (item.prefilled && item.prefilled[h]) ? item.prefilled[h] : '—';
            });
            item.attrs = attrs;
            item.disputes = {};
            doneItems++;
          });
        }
      };

      for (let b = 0; b < totalBatches; b++) {
        if (this.aborted) throw new Error('Обработка отменена пользователем.');
        const slice = uniqueItems.slice(b * effectiveBatchSize, (b + 1) * effectiveBatchSize);
        emitProgress(`пакет ${b + 1}/${totalBatches}`);
        await processSliceWithRetry(slice, 0);
        emitProgress();
      }

      if (onProgress) {
        const tpsFinal = rollingTps > 0 ? ` · ${formatTokPerSec(rollingTps)}` : '';
        onProgress({ pct: 100, tps: rollingTps, stage: `Готово (${modelLabel}${tpsFinal})` });
      }

      return productLines.map((orig) => {
        const entry = uniqueMap.get(orig.trim());
        const attributes = {};
        headers.forEach((h) => {
          attributes[h] = normalizeExtractedValue(entry?.attrs?.[h]);
        });
        return { raw: orig, attributes, disputes: entry?.disputes || {} };
      });
    } finally {
      this.isBusy = false;
      if (!_engineOverride && !this.cacheEnabled) {
        if (this.aborted) {
          await this.purgeAllLocalCaches().catch(() => {});
        } else {
          await this.purgeCacheFilesOnly().catch(() => {});
        }
      }
    }
  }

  buildBatchJsonSchema(headers, rowCount, verifyPrefilled = false, { flatSingle = false } = {}) {
    // All local models (0.6B-9B, 0 RUB/token) use direct semantic column names instead of c0..cN
    // so every generated value has an explicit column anchor right next to it (eliminates column shift).
    const itemProps = {};
    const requiredCols = [];
    headers.forEach((h) => {
      itemProps[h] = { type: 'string' };
      requiredCols.push(h);
    });
    if (verifyPrefilled) {
      itemProps.d = {
        type: 'object',
        additionalProperties: { type: 'string' }
      };
    }
    const rowSchema = {
      type: 'object',
      properties: itemProps,
      required: requiredCols,
      additionalProperties: false
    };
    if (flatSingle && rowCount === 1) {
      return JSON.stringify(rowSchema);
    }
    const rootProps = {};
    const requiredRows = [];
    for (let r = 0; r < rowCount; r++) {
      const rk = String(r);
      rootProps[rk] = rowSchema;
      requiredRows.push(rk);
    }
    return JSON.stringify({
      type: 'object',
      properties: rootProps,
      required: requiredRows,
      additionalProperties: false
    });
  }

  async inferBatchJson(engine, headers, rowsPrompt, rowCount, customInstructions = '', verifyPrefilled = false, { flatSingle = false, rawLines = [], useFullPrompt = false } = {}) {
    const extraInstrBlock = customInstructions && customInstructions.trim()
      ? `\nДополнительные инструкции аналитика:\n${customInstructions.trim()}`
      : '';
    const verifyBlock = verifyPrefilled
      ? '\nЕсли в строке есть [уже указано: Поле=Значение] и оно ошибочно, укажи верное в "d": {"Поле": "..."}, сохранив исходное в основном поле.'
      : '';

    const colsList = headers.map((h) => `"${h}"`).join(', ');
    let sysPrompt;
    const userBody = rowsPrompt;

    if (useFullPrompt) {
      // Full API-grade prompt for larger local models (4B, 8B, 9B) with direct JSON column keys.
      // Invariant prefix is cached in WebLLM KV-cache across requests.
      const apiRules = [
        'Ты точный аналитический парсер русскоязычных розничных и чековых номенклатур 1С/FMCG.',
        'Словарь сокращений 1С/РФ: М-КО/МОЛ-КО=молоко, К-СА=колбаса, ХЛ-ЦЫ=хлебцы, СГЩ=сгущённое, ЙОГ-Т=йогурт, КОНФ=конфеты, СИГ-ТЫ=сигареты, П/Ф=полуфабрикат, БЗМЖ=без заменителя молочного жира, ЗМЖ=с заменителем молочного жира, В/С=высший сорт, С/С=слабосолёное, ОХЛ=охлаждённое, ЗАМ=замороженное, Б/К=без кости; Упаковка: Ж/Б=жестяная банка, СТ/Б=стеклянная бутылка/банка, С/Б=стеклянная банка, ПЭТ=ПЭТ-бутылка, П/Б=пластиковая бутылка, П/К=пластиковая канистра, Т/П=тетрапак, Д/П=дой-пак, Ф/П или ФЛ-ПАК=флоу-пак, П/Э=полиэтиленовый пакет, К/К=картонная коробка, М/У=мягкая упаковка, В/У=вакуумная упаковка, П/СТ или ПЛ/СТ=пластиковый стакан, ФЛ=флакон, ЛОТ=лоток, ПАЧ=пачка, МЕШ=мешок, Б/УП=без упаковки.',
        'Строгие правила:',
        '- Расшифровывай сокращения на русском (например, в Категорию и Упаковку пиши полные понятные названия).',
        '- Бренд указывай ТОЛЬКО при наличии реальной торговой марки (например ТМ ХРУСТ -> Хруст, КЛ-СКИЙ МК -> Клинский МК, К-КОЛА -> Кока-Кола, ЕСС-КИ -> Ессентуки, УТЕНОК -> Утёнок). Никогда не подставляй категорию, сорт или общие слова в бренд (если бренда нет — строго "—").',
        '- Жирность — только для молочных/масложировых продуктов; крепость алкоголя (4,5%, 40%), состав ткани (100% х/б), какао (72%) и концентрация лекарств (3%, 0,1%) — НЕ жирность.',
        '- Не путай 48Л/500Л (листы бумаги), 4РУЛ (рулоны), 32ГБ (память), 3 ЛЕЗВ, 3 ГЛАЗКА и 7-18КГ (вес ребёнка на подгузниках) с весом или ценой товара.',
        '- Если параметра нет в названии — пиши строго "—".'
      ].join('\n');
      const fmtLine = (flatSingle && rowCount === 1)
        ? `Разбери название товара и верни строго JSON с ключами: ${colsList}.`
        : `Разбери каждую строку товара и верни строго JSON по номерам ("0", "1", ...) с ключами: ${colsList}. Не смешивай соседние строки.`;
      sysPrompt = `${apiRules}\n${fmtLine}${verifyBlock}${extraInstrBlock}`;
    } else if (flatSingle && rowCount === 1) {
      // Short sterile prompt for compact models (0.6B-2B): zero concrete domain nouns to prevent parroting.
      sysPrompt = `Разбери название товара по полям JSON: ${colsList}. Расшифровывай сокращения. Если параметра нет (например, нет бренда), пиши "—". Не выдумывай данные.${verifyBlock}${extraInstrBlock}`;
    } else {
      sysPrompt = `Разбери каждую строку товара в JSON по номерам ("0", "1", ...) с полями: ${colsList}. Расшифровывай сокращения. Если параметра нет (например, нет бренда), пиши "—". Не выдумывай данные и не смешивай соседние строки.${verifyBlock}${extraInstrBlock}`;
    }

    const userPrompt = `${userBody}\n/no_think`;
    const schemaStr = this.buildBatchJsonSchema(headers, rowCount, verifyPrefilled, { flatSingle });
    const maxTokens = Math.min(2048, Math.max(192, rowCount * (headers.length * 18 + 28)));
    const reqBase = {
      messages: [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0,
      max_tokens: maxTokens,
      extra_body: { enable_thinking: false }
    };

    const t0 = performance.now();
    let completion;
    try {
      // Constrained Decoding via WebLLM XGrammar JSON Schema
      completion = await engine.chat.completions.create({
        ...reqBase,
        response_format: { type: 'json_object', schema: schemaStr }
      });
    } catch {
      completion = await engine.chat.completions.create({
        ...reqBase,
        response_format: { type: 'json_object' }
      });
    }
    const dtSec = Math.max(0.05, (performance.now() - t0) / 1000);

    const rawContent = completion?.choices?.[0]?.message?.content || '{}';
    const decodeTps = Number(completion?.usage?.extra?.decode_tokens_per_s);
    const compTokens = Number(completion?.usage?.completion_tokens);
    const tps = Number.isFinite(decodeTps) && decodeTps > 0
      ? decodeTps
      : ((Number.isFinite(compTokens) && compTokens > 0 ? compTokens : Math.max(1, Math.round(rawContent.length / 3.2))) / dtSec);

    const parsed = parseLocalBatchResponse(rawContent, headers, rowCount, { flatSingle, rawLines });
    return { ...parsed, tps };
  }

  /**
   * Generate strategic Margin Map insights locally via WebGPU LLM (supports large files via top-35 SKU summary).
   */
  async analyzeMarginMap(margMap, { onProgress = null } = {}) {
    this.aborted = false;
    this.isBusy = true;
    const spec = this.getActiveModelSpec();

    try {
      const engine = await this.initEngine(onProgress);
      const items = (margMap?.items || [])
        .toSorted((a, b) => (b.sales_rub || 0) - (a.sales_rub || 0))
        .slice(0, 35);

      const lines = items.map((it) => {
        const profit = Number.isFinite(it.profit_rub) ? it.profit_rub : ((it.sales_rub || 0) - (it.costs_rub || 0));
        const quad = it.quadrant_ru || it.quadrant || '—';
        let line = `${it.category} | ${it.product} | Выручка: ${Math.round(it.sales_rub || 0)} ₽ | Прибыль: ${Math.round(profit)} ₽ | Маржа: ${(it.margin_pct || 0).toFixed(1)}% | Группа: ${quad}`;
        if (it.elasticity) {
          const el = it.elasticity;
          line += ` | E≈${el.elast.toFixed(1)} (${el.status}) | Ср.цена: ${Math.round(el.avgPrice)} ₽ (${Math.round(el.minPrice)}–${Math.round(el.maxPrice)} ₽) | Ср.объём: ${Math.round(el.avgVol)} шт | ${el.advice}`;
        }
        if (it.seasonality && Number.isFinite(it.seasonality.maxS)) {
          line += ` | Пик продаж: мес.${it.seasonality.maxSM} (×${it.seasonality.maxS.toFixed(2)})`;
        }
        return line;
      }).join('\n');

      const elastYear = margMap?.elasticityYear || margMap?.year || '';
      const periodInfo = elastYear
        ? `матрица за ${margMap?.year || elastYear} г., эластичность за ${elastYear} г.`
        : `за ${margMap?.year || ''} год`;

      if (onProgress) {
        onProgress({ pct: 65, stage: `${spec.shortName}: анализ матрицы и эластичности (${items.length} SKU)…` });
      }

      const completion = await engine.chat.completions.create({
        messages: [
          {
            role: 'system',
            content: 'Ты ведущий коммерческий аналитик по ассортименту, ценообразованию и росту прибыли. Учитывай маржинальность, группу матрицы, коэффициент эластичности E (E<-1 — лучше акции; -1<E<0 — можно плавно поднять цену; E≈0 — цена почти не влияет; E>0 — проверить сезон/дефицит), среднюю цену, диапазон цен и объём. Отвечай кратко, простым языком на русском.'
          },
          {
            role: 'user',
            content: `Проанализируй товары (${periodInfo}) и выдели:\n1) Топ-3 товара с наибольшим потенциалом роста прибыли (с учётом E, цен и маржи);\n2) Конкретные действия по ценам и акциям для каждого.\n\nДанные:\n${lines}\n/no_think`
          }
        ],
        temperature: 0.25,
        max_tokens: 1000,
        extra_body: { enable_thinking: false }
      });

      if (onProgress) {
        onProgress({ pct: 100, stage: `Готово (${spec.shortName})` });
      }
      return stripThinkTags(completion?.choices?.[0]?.message?.content || '');
    } finally {
      this.isBusy = false;
      if (!this.cacheEnabled) {
        if (this.aborted) {
          await this.purgeAllLocalCaches().catch(() => {});
        } else {
          await this.purgeCacheFilesOnly().catch(() => {});
        }
      }
    }
  }

  /**
   * Analyze intersections of PESTEL / Horizon Scanning signals locally via WebGPU LLM.
   */
  async analyzeRiskIntersections(signals = [], { onProgress = null } = {}) {
    const list = (signals || []).slice(0, 18);
    if (list.length < 2) {
      throw new Error('Для анализа стыков нужно минимум 2 сигнала в выборке.');
    }

    this.aborted = false;
    this.isBusy = true;
    const spec = this.getActiveModelSpec();

    try {
      const engine = await this.initEngine(onProgress);
      const lines = list.map((s, idx) =>
        `${idx + 1}. [${s.pestelLabel || s.pestel} | ${s.curveLabel || s.curve}${s.period ? ` | ${s.period}` : ''}] ${s.title}${s.impact ? ` — ${s.impact}` : ''}`
      ).join('\n');

      if (onProgress) {
        onProgress({ pct: 65, stage: `${spec.shortName}: поиск рисков на стыках (${list.length} сигналов)…` });
      }

      const completion = await engine.chat.completions.create({
        messages: [
          {
            role: 'system',
            content: 'Ты риск-менеджер по Horizon Scanning и PESTEL. Найди 3 конкретных риска на стыках 2–3 сигналов. Верни СТРОГО валидный JSON-объект {"risks":[{"title":"краткий риск до 90 символов","signals":"какие сигналы пересекаются","rationale":"почему это опасно для бизнеса (1-2 предложения)","probability":0|1|2,"impact":0|1|2}]} где probability 0=Вероятно,1=Возможно,2=Маловероятно; impact 0=Небольшое,1=Умеренное,2=Существенное. Отвечай на русском.'
          },
          {
            role: 'user',
            content: `Сигналы внешней среды:\n${lines}\n/no_think`
          }
        ],
        temperature: 0.25,
        max_tokens: 900,
        response_format: { type: 'json_object' },
        extra_body: { enable_thinking: false }
      });

      if (onProgress) {
        onProgress({ pct: 100, stage: `Готово (${spec.shortName})` });
      }

      const text = stripThinkTags(completion?.choices?.[0]?.message?.content || '{}');
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        const m = text.match(/\{[\s\S]*\}/);
        if (m) {
          try { parsed = JSON.parse(m[0]); } catch { parsed = null; }
        }
      }
      const arr = Array.isArray(parsed?.risks) ? parsed.risks : (Array.isArray(parsed) ? parsed : []);
      const clean = arr
        .filter((x) => x && typeof x === 'object' && String(x.title || '').trim())
        .slice(0, 4)
        .map((x) => ({
          title: String(x.title).trim().slice(0, 140),
          signals: String(x.signals || 'Стык выбранных сигналов').trim().slice(0, 180),
          rationale: String(x.rationale || '').trim().slice(0, 320),
          probability: [0, 1, 2].includes(Number(x.probability)) ? Number(x.probability) : 1,
          impact: [0, 1, 2].includes(Number(x.impact)) ? Number(x.impact) : 1
        }));

      if (!clean.length) {
        throw new Error('Локальная модель не смогла сформировать список рисков. Попробуйте ещё раз.');
      }
      return clean;
    } finally {
      this.isBusy = false;
      if (!this.cacheEnabled) {
        if (this.aborted) {
          await this.purgeAllLocalCaches().catch(() => {});
        } else {
          await this.purgeCacheFilesOnly().catch(() => {});
        }
      }
    }
  }
}

export const localLlmService = new LocalLlmService();
