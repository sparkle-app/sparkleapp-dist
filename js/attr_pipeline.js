/**
 * Sparkle Unified Attribute Extraction Pipeline (JSONL / NDJSON + 1-based "i")
 * Shared by both Cloud/Local API (ai_service.js) and Browser WebGPU (local_llm_service.js).
 * Pure ES module with zero DOM dependencies.
 */

export const RETRY_THINKING_BUDGET_TOKENS = 1536;

const NON_BRAND_ABBREV_RE = /^(П\/Ф|Ж\/Б|С\/Б|СТ\/Б|П\/Э|П\/П|К\/К|М\/У|В\/У|П\/Б|П\/К|Д\/П|Т\/П|Ф\/П|П\/СТ|ПЛ\/СТ|ПЛ\/Б|ПЛ\/ВАН|СТ\/ФЛ|ФЛ|ФЛ-ПАК|ФЛОУ-ПАК|ПЮР-ПАК|ДОЙ-ПАК|ПАК|ПАЧ|ЛОТ|ТУБ|ТУБА|БЛСТ|БЛИСТ|БЛИСТЕР|БЗМЖ|ЗМЖ|В\/С|С\/С|С\/М|Г\/А|Б\/К|ОХЛ|ЗАМ|ПР-ВО|Р-Р|УП|Б\/УП|Б\/П|Б\/МЕШ|КГ|ШТ|МЛ|Г|Л|БЛ|ГОСТ|КЛЮЧ|КЛЮЧ\s+ГОСТ|АКЦ|МРЦ|ВЕС|НАР|ТВИСТ|Х\/Б|1С|1\s*КАТ)$/i;
const PURE_MEASURE_RE = /^\d+(?:[.,]\d+)?(?:\s*[*×xх\-]\s*\d+(?:[.,]\d+)?)?\s*(?:г|гр|кг|мг|мл|л|см|мм|м|мкм|вт|в|тб|гб|шт|рул|пар[аы]?)$/i;
const NON_PACK_WORDS_RE = /^(зам|заморож(?:енн(?:ый|ая|ое|ые))?|охл|охлажд(?:ённ|енн)(?:ый|ая|ое|ые)|вес|весов(?:ой|ая|ое|ые)|мрц|акц|акция|нар|нарезка|уп|упаковка|плт|плитка|вес\s+кг|1\s*кат)$/i;

export const BASE_SYSTEM_PROMPT = [
  'Ты — система структурированного разбора номенклатуры товаров.',
  '',
  'Формат входных данных:',
  '- Первая строка содержит список целевых параметров, разделённых запятой и пробелом.',
  '- Каждая следующая строка содержит номер и исходное название товара в формате "<номер>. <название>" (может содержать торговые, складские и технические сокращения).',
  '',
  'Задача:',
  'Для каждого товара извлеки значения всех параметров из первой строки.',
  '',
  'Правила разбора:',
  '1. Используй точные названия параметров из первой входной строки в качестве ключей. Не добавляй лишних полей и не пропускай заданные.',
  '2. Интерпретируй сокращения, единицы измерения и числовые показатели строго в контексте всего названия: одно и то же сокращение или числовой формат может иметь разный смысл для разных типов товаров.',
  '3. Расшифровывай сокращения и аббревиатуры в понятные нормализованные значения на русском языке. Не оставляй сырые сокращения там, где смысл однозначно восстанавливается.',
  '4. Строго соблюдай смысл каждого параметра: не подставляй в поле характеристику, которая ему не соответствует.',
  '5. Если параметр отсутствует в названии или его нельзя достоверно определить, указывай null. Не выдумывай данные, которых нет в исходной строке.',
  '6. Сохраняй исходный порядок и нумерацию товаров: не пропускай, не дублируй, не объединяй и не фильтруй строки.',
  '7. Начинай текстовые значения с заглавной буквы. Если для всех товаров в списке параметр отсутствует (например, вес у инструментов или посуды), указывай null во всех строках — не заполняй поле габаритами, размером или характеристиками.',
  '',
  'Формат вывода:',
  '- Отвечай строго в формате JSON Lines (NDJSON): один компактный валидный JSON-объект на строку, по одному на каждый товар.',
  '- В каждом объекте первым ключом укажи "i" с целым числом — номером товара из входного списка, затем все параметры из первой строки строго в том же порядке. Исходное название товара в ответ не включай.',
  '- Не пиши никаких пояснений, комментариев, итогов и markdown-обёрток до или после вывода.'
].join('\n');

export const GLOSSARY_AND_CONVENTIONS_BLOCK = [
  'Словарь сокращений 1С/РФ:',
  '- Товары и свойства: М-КО/МОЛ-КО=молоко, К-СА=колбаса, ХЛ-ЦЫ=хлебцы, СГЩ=сгущённое, ЙОГ-Т=йогурт, КОНФ=конфеты, СИГ-ТЫ=сигареты, П/Ф=полуфабрикат, БЗМЖ=без заменителя молочного жира, ЗМЖ=с заменителем молочного жира, В/С=высший сорт, С/С=слабосолёное, Б/К=без кости.',
  '- Тара и упаковка: Ж/Б=жестяная банка, С/Б=стеклянная банка, СТ/Б=стеклянная бутылка, П/Б=пластиковая бутылка, ПЭТ=ПЭТ-бутылка, П/К=пластиковая канистра, Т/П=тетрапак, К/К=картонная коробка, Д/П=дой-пак, В/У=вакуумная упаковка, М/У=мягкая упаковка, П/Э / П/П / ПАК=пакет, Б/П=бумажный пакет, Б/МЕШ=бумажный мешок, Б/УП=без упаковки, ФЛ=флакон, П/СТ / ПЛ/СТ=пластиковый стакан, ЛОТ=лоток, ПАЧ=пачка, ТУБ=туба, БЛСТ=блистер. Контекстно: Ф/П в кондитерке/мороженом = флоу-пак, в пиве = фильтрованное пастеризованное (не упаковка).',
  '',
  'Правила для типовых полей (если они запрошены):',
  '- Категория: указывай конкретный вид товара (например, «Пельмени», а не «Полуфабрикат»; разделяй «Грунт для рассады» и «Грунтовка»), без перечисления характеристик в скобках.',
  '- Бренд: только реальная торговая марка; не подставляй категорию, сорт или общие слова.',
  '- Жирность: только для молочных продуктов, масел, сыров, мороженого и соусов/майонеза; исключай крепость алкоголя, % какао, состав ткани и % растворов.',
  '- Упаковка: состояния товара (ЗАМ, ОХЛ), ВЕС, МРЦ, АКЦ, НАР, форму продукта (ПЛТ/плитка) и буквальное «УП» без вида тары не указывай как упаковку.',
  '- Вес / объём: указывай массу, объём или фасовку в штуках/рулонах/пачках самого товара (200г, 0,9л, 20шт, 4рул); не включай внутренние характеристики изделия (вместимость пустой посуды/контейнеров/термосов, количество листов 48Л/500Л, память 32ГБ, число лезвий, весовой диапазон ребёнка на подгузниках).'
].join('\n');

export const PREFILLED_VERIFY_BLOCK = [
  'Проверка предзаполненных значений:',
  'Если в конце строки товара указано [уже указано: Поле=Значение], сохрани это исходное значение в соответствующем ключе JSON и заполни остальные поля. Если указанное значение явно противоречит товару, добавь в объект ключ "_d": {"Поле": "Ожидаемое значение"}.'
].join('\n');

/**
 * Strip <think>...</think> reasoning blocks (including unclosed trailing <think>... if truncated).
 */
export function stripThinkTags(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
}

export function normalizeAttrValue(rawVal) {
  if (rawVal === undefined || rawVal === null) return '—';
  const s = String(rawVal).trim();
  if (!s) return '—';
  if (/^[-—–]+$/.test(s) || /^(null|none|undefined|n\/a|н\/д|нет|\/?no_think)$/i.test(s)) return '—';
  return s;
}

/**
 * Deterministic post-sanitizer for extracted attribute values.
 * Rejects header echo, obvious unit mismatches, and non-packaging state tokens.
 */
export function sanitizeExtractedValue(header, rawVal, allHeaders = [], rawLine = '') {
  let val = normalizeAttrValue(rawVal);
  if (val === '—') return '—';

  const normHdr = String(header || '').trim().toLowerCase();
  const escapedHdr = normHdr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (escapedHdr) {
    val = val.replace(new RegExp(`^${escapedHdr}\\s*[:\\-–]\\s*`, 'i'), '').trim();
  }
  val = val.replace(/^(категория|бренд|жирность|упаковка|вес|объ[её]м|цена)\s*[:\-–]\s*/i, '').trim();
  val = normalizeAttrValue(val);
  if (val === '—') return '—';

  const low = val.toLowerCase();
  const headerSet = new Set(allHeaders.map((h) => String(h || '').trim().toLowerCase()));
  ['категория', 'бренд', 'жирность', 'упаковка', 'вес', 'объём', 'объем', 'цена', 'цен'].forEach((w) => headerSet.add(w));
  if (headerSet.has(low)) return '—';

  const rawNorm = String(rawLine || '').trim().toLowerCase();

  // Price sanity
  if (/цен[аы]|price|стоимост/i.test(normHdr)) {
    if (!/\d/.test(val) || /^0+(?:[.,]0+)?%?$/.test(val)) return '—';
    if (/(%|г|гр|кг|мг|мл|л|шт|см|мм|м|вт|гб|мкм|рул|пач|кор|пар[аы]?)\s*$/i.test(val) && !/(р|руб|₽)/i.test(val)) {
      return '—';
    }
    if (rawNorm && !/\d\s*(р|руб|₽)(?![а-яё])/i.test(rawNorm) && !/мрц\s*\d/i.test(rawNorm)) {
      return '—';
    }
  }

  // Fat % sanity
  if (/жирност|fat/i.test(normHdr)) {
    val = val.replace(/^%\s*(?=\d)/, '').trim();
    if (!/\d/.test(val)) return '—';
    if (/(г|гр|кг|мг|мл|л|шт|см|мм|м|вт|гб|мкм|кл|рул)(?![А-Яа-яЁё])/i.test(val)) return '—';
    if (rawNorm && !rawNorm.includes('%')) return '—';
    if (/^0+(?:[.,]0+)?%?$/.test(val) && rawNorm && !/(?<![0-9])0(?:[.,]0+)?%/.test(rawNorm)) return '—';
  }

  // Packaging sanity: strip trailing state/property qualifiers & reject non-packaging tokens
  if (/упаковк|тара|pack/i.test(normHdr)) {
    const cleanedParts = val
      .split(/[,;]+/)
      .map((p) => p.trim())
      .filter((p) => p && !NON_PACK_WORDS_RE.test(p) && !/^(без\s+заменителя|с\s+заменителем|высший\s+сорт|слабосол[её]н|без\s+кости|без\s+кожи|порционн|глазированн|охлажд|заморож)/i.test(p));
    if (!cleanedParts.length) return '—';
    val = cleanedParts.join(', ');
    if (PURE_MEASURE_RE.test(val) || NON_PACK_WORDS_RE.test(val)) return '—';
  }

  // Weight / volume / count sanity
  if (/вес|масс|объ[её]м|weight|volume/i.test(normHdr)) {
    if (!/\d/.test(val)) return '—';
    if (/\d\s*(р|руб|₽)\s*$/i.test(val)) return '—';
    if (/(гб|вт|мкм|листов|глазк|хлопок|\bden\b|ворс|ширина|вал\s+\d)/i.test(val) && !/\d\s*(г|гр|кг|мл|л|шт|рул|пар[аы]?)(?![а-яё])/i.test(val)) {
      return '—';
    }
    if (/^\d+(?:[.,]\d+)?(?:\s*[*×xх\/\-]\s*\d+(?:[.,]\d+)?)?\s*(?:мм|см|м|")(?:\s|$)/i.test(val) && !/\d\s*(г|гр|кг|мл|л|шт|рул|пар[аы]?)(?![а-яё])/i.test(val)) {
      return '—';
    }
  }

  // Brand sanity
  if (/бренд|brand|марк/i.test(normHdr)) {
    if (val.includes('?')) return '—';
    if (NON_BRAND_ABBREV_RE.test(val)) return '—';
    if (rawNorm && rawNorm.length >= 16 && low === rawNorm) return '—';
  }

  return val;
}

/**
 * Build unified system & user prompts strictly matching the JSONL + 1-based "i" specification.
 * - Line 1 of user message: exact comma+space separated headers.
 * - Lines 2..N+1 of user message: "<1-based index>. <product name>" (+ optional prefilled hint).
 */
export function buildAttributePrompts(headers, sliceItems, {
  includeGlossary = true,
  customInstructions = '',
  hasPrefilled = false,
  appendNoThink = false
} = {}) {
  const sysParts = [BASE_SYSTEM_PROMPT];
  if (includeGlossary) {
    sysParts.push(GLOSSARY_AND_CONVENTIONS_BLOCK);
  }
  if (hasPrefilled) {
    sysParts.push(PREFILLED_VERIFY_BLOCK);
  }
  const extraTrimmed = String(customInstructions || '').trim();
  if (extraTrimmed) {
    sysParts.push(`Дополнительные инструкции от пользователя:\n${extraTrimmed}`);
  }
  const systemPrompt = sysParts.join('\n\n');

  const itemLines = sliceItems.map((entry, idx) => {
    const raw = typeof entry === 'string' ? entry : String(entry?.raw || '');
    const pf = typeof entry === 'object' ? entry?.prefilled : null;
    if (!hasPrefilled || !pf) {
      return `${idx + 1}. ${raw}`;
    }
    const pairs = Object.entries(pf)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${v}`);
    return pairs.length
      ? `${idx + 1}. ${raw} [уже указано: ${pairs.join(', ')}]`
      : `${idx + 1}. ${raw}`;
  });

  let userPrompt = `${headers.join(', ')}\n${itemLines.join('\n')}`;
  if (appendNoThink) {
    userPrompt += '\n/no_think';
  }

  return { systemPrompt, userPrompt };
}

/**
 * Extract candidate JSON objects from raw NDJSON / JSONL output.
 * Handles markdown fences, extra blank lines, JSON arrays fallback, and concatenated objects.
 */
function extractJsonObjectsFromText(cleanedText) {
  const objects = [];
  const trimmed = cleanedText.trim();
  if (!trimmed) return objects;

  // Fast path: line-by-line JSONL
  const lines = trimmed.split(/\r?\n/);
  let anyParsed = false;
  let hadUnparsedBraceLine = false;
  for (const rawLine of lines) {
    let line = rawLine.trim();
    if (!line) continue;
    // Strip trailing comma if model emitted array-style lines
    if (line.endsWith(',')) line = line.slice(0, -1).trim();
    if (!line.startsWith('{') || !line.endsWith('}')) {
      if (line.includes('{')) hadUnparsedBraceLine = true;
      continue;
    }
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        objects.push(obj);
        anyParsed = true;
      } else {
        hadUnparsedBraceLine = true;
      }
    } catch {
      hadUnparsedBraceLine = true;
    }
  }
  if (anyParsed && !hadUnparsedBraceLine) return objects;
  objects.length = 0;

  // Fallback 1: entire output is a JSON array of objects
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
    }
    if (parsed && typeof parsed === 'object') {
      return [parsed];
    }
  } catch { /* ignore */ }

  // Fallback 2: balanced-brace scanner (handles concatenated {..}{..} or prose around JSON objects)
  let depth = 0;
  let inStr = false;
  let escaped = false;
  let start = -1;
  for (let pos = 0; pos < trimmed.length; pos++) {
    const ch = trimmed[pos];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = pos;
      depth++;
    } else if (ch === '}') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start >= 0) {
          const chunk = trimmed.slice(start, pos + 1);
          try {
            const obj = JSON.parse(chunk);
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
              objects.push(obj);
            }
          } catch { /* ignore broken object */ }
          start = -1;
        }
      }
    }
  }
  return objects;
}

/**
 * Pure parser & validator for JSONL / NDJSON output with 1-based integer index "i" (1..expectedCount).
 * Returns 0-based `parsedByIdx` (Map<number, { attributes, disputes }>) and `missingIndices` (number[]).
 */
export function parseJsonlBatchResponse(rawText, headers, expectedCount, { rawLines = [], sanitize = true } = {}) {
  const noThink = stripThinkTags(rawText);
  const cleaned = noThink
    .replace(/```[a-zA-Z0-9_-]*\s*/g, '')
    .replace(/```/g, '')
    .trim();

  const objects = extractJsonObjectsFromText(cleaned);
  const byZeroIdx = new Map();

  for (const obj of objects) {
    let zeroIdx = -1;
    const rawIdx = obj.i ?? obj.index ?? obj.id;
    if (rawIdx !== undefined && rawIdx !== null && rawIdx !== '') {
      const n = Number(rawIdx);
      if (Number.isInteger(n) && n >= 1 && n <= expectedCount) {
        zeroIdx = n - 1;
      }
    } else if (expectedCount === 1 && objects.length === 1) {
      // Single-row call where model omitted "i"
      zeroIdx = 0;
    }

    if (zeroIdx < 0 || zeroIdx >= expectedCount || byZeroIdx.has(zeroIdx)) {
      continue;
    }

    // Build case-insensitive key lookup for resilient header matching
    const lowerKeyMap = new Map();
    for (const [k, v] of Object.entries(obj)) {
      const lk = String(k).trim().toLowerCase();
      if (!lowerKeyMap.has(lk)) lowerKeyMap.set(lk, v);
    }

    const rawLine = rawLines[zeroIdx] || '';
    const attributes = Object.create(null);
    let hasAnyHeaderKey = false;
    headers.forEach((h) => {
      let val;
      if (Object.hasOwn(obj, h)) {
        val = obj[h];
        hasAnyHeaderKey = true;
      } else {
        const lk = String(h).trim().toLowerCase();
        if (lowerKeyMap.has(lk)) {
          val = lowerKeyMap.get(lk);
          hasAnyHeaderKey = true;
        }
      }
      attributes[h] = sanitize
        ? sanitizeExtractedValue(h, val, headers, rawLine)
        : normalizeAttrValue(val);
    });

    if (!hasAnyHeaderKey) continue;

    const disputes = Object.create(null);
    const rawDisputes = obj._d || obj.d || obj.disputes;
    if (rawDisputes && typeof rawDisputes === 'object' && !Array.isArray(rawDisputes)) {
      for (const [dk, dv] of Object.entries(rawDisputes)) {
        const matchedHeader = headers.find((h) => h.toLowerCase() === String(dk).trim().toLowerCase()) || String(dk).trim();
        const exp = normalizeAttrValue(dv);
        if (matchedHeader && exp !== '—') {
          disputes[matchedHeader] = exp;
        }
      }
    }

    byZeroIdx.set(zeroIdx, { attributes, disputes });
  }

  const missingIndices = [];
  for (let idx = 0; idx < expectedCount; idx++) {
    if (!byZeroIdx.has(idx)) {
      missingIndices.push(idx);
    }
  }

  return {
    parsedByIdx: byZeroIdx,
    missingIndices,
    matchedCount: byZeroIdx.size,
    expectedCount
  };
}

/**
 * Plan retry slices for missing/broken indices:
 * - Up to 5 missing items -> strictly 1-by-1 for surgical accuracy and zero index drift.
 * - More than 5 missing items -> small safe chunks (<=10) to avoid RPM exhaustion, then 1-by-1 on next pass.
 */
export function planRetryChunks(missingIndices, attempt = 0) {
  if (!Array.isArray(missingIndices) || missingIndices.length === 0) return [];
  if (missingIndices.length <= 5 || attempt >= 1) {
    return missingIndices.map((idx) => [idx]);
  }
  const chunkSize = Math.min(10, Math.max(2, Math.ceil(missingIndices.length / 2)));
  const chunks = [];
  for (let i = 0; i < missingIndices.length; i += chunkSize) {
    chunks.push(missingIndices.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Resolve effective thinking level & budget for main pass vs retry pass.
 * Supports the hybrid 'off+medium' mode: off on main pass, medium (capped at 1536 tokens) on retries.
 */
export function resolveThinkingForPass(configuredLevel, isRetry = false) {
  const lvl = String(configuredLevel || 'off');
  if (lvl === 'off+medium') {
    if (isRetry) {
      return { thinkingLevel: 'medium', thinkingBudget: RETRY_THINKING_BUDGET_TOKENS };
    }
    return { thinkingLevel: 'off', thinkingBudget: null };
  }
  return { thinkingLevel: lvl, thinkingBudget: null };
}
