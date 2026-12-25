/**
 * Pure BI / Dashboard / Export utility helpers (zero DOM dependencies).
 * Extracted from app.js for maintainability and direct Node unit testing.
 */

export const DASH_REQUIRED_COL_GROUPS = [
  { label: 'Год', test: (h) => /(?:^|[\s_(])(?:год|year)(?:$|[\s_)])/i.test(h) || /^(?:год|year)$/i.test(h) },
  { label: 'Категория', test: (h) => /категор|category/i.test(h) },
  { label: 'Товар', test: (h) => /товар|product|sku|назван|наименован/i.test(h) },
  { label: 'Продажи (руб)', test: (h) => /выручк|продаж.*руб|sales.*rub|revenue|sales_rub|продажи$/i.test(h) },
  { label: 'Затраты / себестоимость (руб)', test: (h) => /себестоим|затрат|cost|cogs/i.test(h) }
];

export function validateSavedDatasetForDashboard(ds) {
  const matrix = Array.isArray(ds?.matrix) ? ds.matrix : [];
  const headerRow = matrix.length > 0 && Array.isArray(matrix[0])
    ? matrix[0].map((c) => String(c ?? '').trim())
    : (Array.isArray(ds?.headers) ? ds.headers.map((c) => String(c ?? '').trim()) : []);
  const rowCount = matrix.length > 1 ? matrix.length - 1 : Number(ds?.rowCount || 0);

  const missing = [];
  for (const grp of DASH_REQUIRED_COL_GROUPS) {
    if (!headerRow.some((h) => grp.test(h))) {
      missing.push(grp.label);
    }
  }
  if (rowCount <= 0) {
    return {
      compatible: false,
      missing,
      reason: 'Набор не содержит строк данных для расчёта дашборда VMPC-INO.'
    };
  }
  if (missing.length > 0) {
    return {
      compatible: false,
      missing,
      reason: `Невозможно построить дашборд: отсутствуют обязательные столбцы — ${missing.join(', ')}. Для базового дашборда нужны Год, Категория, Товар, Продажи (руб) и Затраты (руб).`
    };
  }
  return { compatible: true, missing: [], reason: '' };
}

export const fmtN = (v) => Math.round(v).toLocaleString('ru-RU');

export const niceStep = (x) => {
  if (!x || !Number.isFinite(x)) return 1;
  const p = 10 ** Math.floor(Math.log10(x));
  const f = x / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
};

export function formatCompactVal(v, mode = 'auto') {
  if (mode === 'rub') {
    return `${fmtN(v)}`;
  }
  if (Math.abs(v) >= 1e9) return `${(v / 1e9).toFixed(1)} млрд`;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)} млн`;
  if (Math.abs(v) >= 1e3) return `${Math.round(v / 1e3)} тыс`;
  return `${Math.round(v)}`;
}

export function buildWaterfallGeometry(rawItems) {
  let run = 0;
  const steps = rawItems.map((it) => {
    const isTotal = it.measure === 'absolute' || Boolean(it.total);
    if (isTotal) {
      run = it.value;
      return { label: it.label, v: it.value, s: 0, e: it.value, t: 'total' };
    }
    const st = run;
    run += it.value;
    return { label: it.label, v: it.value, s: st, e: run, t: it.value >= 0 ? 'up' : 'down' };
  });

  const minVal = Math.min(0, ...steps.map((x) => Math.min(x.s, x.e)));
  const maxVal = Math.max(0, ...steps.map((x) => Math.max(x.s, x.e)));
  const span = (maxVal - minVal) || 1;
  const step = niceStep(span / 5);
  const bot = Math.floor(minVal / step) * step;
  const top = Math.ceil(maxVal / step) * step;
  return { steps, step, bot, top };
}

export const SKU_QUAD_META = {
  top_right: {
    label: 'Звёзды (лидеры продаж)',
    advice: 'Сильный товар с высокой выручкой и маржой: держите в наличии и не снижайте цену без необходимости.'
  },
  top_left: {
    label: 'Повысить маржу',
    advice: 'Товар хорошо продаётся, но приносит мало прибыли с каждой штуки: проверьте закупочную цену, доставку или попробуйте чуть поднять цену.'
  },
  bottom_right: {
    label: 'Растить продажи',
    advice: 'Высокая прибыль с каждой штуки, но покупают редко: попробуйте акции, наборы или более заметную выкладку.'
  },
  bottom_left: {
    label: 'Отстающие товары',
    advice: 'Низкие и продажи, и прибыль: рассмотрите сокращение остатков или замену товара.'
  }
};

export function getQuadrantMeta(rawQuad) {
  if (!rawQuad) return { label: '—', advice: 'Отслеживать динамику маржинальности и эластичности цены.' };
  if (SKU_QUAD_META[rawQuad]) return SKU_QUAD_META[rawQuad];
  const ruMap = {
    'Топ товары': SKU_QUAD_META.top_right,
    'Рассмотреть пути повышения маржинальности': SKU_QUAD_META.top_left,
    'Рассмотреть пути повышения продаж': SKU_QUAD_META.bottom_right,
    'Отстающие товары': SKU_QUAD_META.bottom_left
  };
  return ruMap[rawQuad] || { label: String(rawQuad), advice: 'Отслеживать динамику маржинальности и эластичности цены.' };
}

export function getBundleYears(bundle) {
  const yrs = new Set();
  (bundle?.profit_bars?.years || []).forEach((y) => {
    if (Number.isFinite(Number(y))) yrs.add(Number(y));
  });
  if (bundle?.vmpc?.prev_year) yrs.add(Number(bundle.vmpc.prev_year));
  if (bundle?.vmpc?.curr_year) yrs.add(Number(bundle.vmpc.curr_year));
  if (!yrs.size && bundle?.marg_map?.year) yrs.add(Number(bundle.marg_map.year));
  (bundle?.time_series?.periods || []).forEach((p) => {
    const y = Number(String(p).split('_')[0]);
    if (Number.isFinite(y)) yrs.add(y);
  });
  return [...yrs].filter(Number.isFinite).sort((a, b) => a - b);
}

export function getBundleCategories(bundle) {
  const cats = new Set();
  (bundle?.marg_map?.items || []).forEach((x) => { if (x?.category) cats.add(x.category); });
  (bundle?.time_series?.series || []).forEach((s) => { if (s?.category) cats.add(s.category); });
  (bundle?.seasonality?.sales_seasonality?.categories || []).forEach((c) => { if (c) cats.add(c); });
  (bundle?.elasticity?.products || []).forEach((p) => { if (p?.category) cats.add(p.category); });
  return [...cats].sort((a, b) => a.localeCompare(b, 'ru'));
}

export function getBundleYearRange(bundle) {
  const sorted = getBundleYears(bundle);
  if (!sorted.length) return '';
  return sorted.length === 1 ? `${sorted[0]} г.` : `${sorted[0]}–${sorted[sorted.length - 1]} гг.`;
}

export function csvEscape(v) {
  let s = String(v ?? '');
  const trimmed = s.trim();
  const isSafeNumericOrDash = /^-?\d+(?:[.,]\d+)?$/.test(trimmed) || trimmed === '-' || trimmed === '—';
  if (!isSafeNumericOrDash && (/^[\s\u0000-\u001F]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s) || /[\r\n][\s\u0000-\u001F]*[=+\-@]/.test(s))) {
    s = `'${s}`;
  }
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
