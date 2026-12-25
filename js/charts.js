/**
 * Sparkle Native SVG Chart Adapter
 * Renders all 6 Dashboard analytical visualizations using svg_charts.js (0 KB external dependencies).
 */

import {
  renderScatterSvg,
  renderLineSvg,
  renderHeatmapSvg,
  renderElasticityGridSvg,
  clearSvgChart,
  resizeAllRegisteredCharts,
  formatAxisDateLabel,
} from './svg_charts.js?v=3.58.28';
import { esc, setSafeHtml } from './ui_helpers.js?v=3.58.28';

export { attachPngExportButton, clearSvgChart } from './svg_charts.js?v=3.58.28';

function fmtRubScale(v, scaleMode = 'auto') {
  if (!Number.isFinite(v)) return '—';
  if (scaleMode === 'rub') return `${Math.round(v).toLocaleString('ru-RU')} ₽`;
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(2)} млрд ₽`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)} млн ₽`;
  if (a >= 1e3) return `${Math.round(v / 1e3)} тыс ₽`;
  return `${Math.round(v)} ₽`;
}

function fmtUnitsScale(v, scaleMode = 'auto') {
  if (!Number.isFinite(v)) return '—';
  if (scaleMode === 'rub') return `${Math.round(v).toLocaleString('ru-RU')} шт`;
  const a = Math.abs(v);
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)} млн шт`;
  if (a >= 1e3) return `${Math.round(v / 1e3)} тыс шт`;
  return `${Math.round(v)} шт`;
}

function fmtShortVal(v, scaleMode = 'auto') {
  if (!Number.isFinite(v)) return '';
  if (scaleMode === 'rub') return Math.round(v).toLocaleString('ru-RU');
  const a = Math.abs(v);
  if (a >= 1e9) return `${(v / 1e9).toFixed(1)} млрд`;
  if (a >= 1e6) return `${(v / 1e6).toFixed(1)} млн`;
  if (a >= 1e3) return `${Math.round(v / 1e3)} тыс`;
  return String(Math.round(v));
}

function hideSparkleChartTip() {
  const tip = document.getElementById('wf-tip');
  if (tip) tip.hidden = true;
}

function showSparkleChartTip(el, html, ev) {
  const tip = document.getElementById('wf-tip');
  if (!tip || !html) return;
  setSafeHtml(tip, html);
  tip.hidden = false;
  const pad = 12;
  const w = tip.offsetWidth || 230;
  const h = tip.offsetHeight || 84;
  let clientX = ev?.clientX;
  let clientY = ev?.clientY;
  if (!Number.isFinite(clientX) || clientX <= 0) {
    const r = el.getBoundingClientRect();
    clientX = r.left + r.width / 2;
    clientY = r.top + 40;
  }
  let left = clientX + 14;
  let top = clientY - h - 10;
  if (left + w + pad > window.innerWidth) left = Math.max(pad, clientX - w - 14);
  if (top < pad) top = clientY + 18;
  if (top + h + pad > window.innerHeight) top = Math.max(pad, window.innerHeight - h - pad);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}

function formatQuadrantRu(quadrant) {
  const map = {
    top_right: 'Звёзды',
    top_left: 'Повысить маржу',
    bottom_right: 'Растить продажи',
    bottom_left: 'Отстающие',
  };
  return map[quadrant] || quadrant || '—';
}

const QUADRANT_ALIASES = {
  top_right: ['top_right', 'Топ товары', 'Звёзды'],
  top_left: ['top_left', 'Рассмотреть пути повышения маржинальности', 'Повысить маржу'],
  bottom_right: ['bottom_right', 'Рассмотреть пути повышения продаж', 'Растить продажи'],
  bottom_left: ['bottom_left', 'Отстающие товары', 'Отстающие'],
};

function canonicalQuadrant(val) {
  const s = String(val || '').trim();
  for (const [key, list] of Object.entries(QUADRANT_ALIASES)) {
    if (list.includes(s)) return key;
  }
  return s;
}

function matchesQuadrant(filterVal, item) {
  if (!filterVal || filterVal === 'all') return true;
  const itemKey = canonicalQuadrant(item?.quadrant || item?.recommendation || item);
  if (filterVal instanceof Set) {
    for (const fv of filterVal) {
      if (canonicalQuadrant(fv) === itemKey) return true;
    }
    return false;
  }
  return canonicalQuadrant(filterVal) === itemKey;
}

function matchesFilterSet(filter, val) {
  if (!filter || filter === 'all') return true;
  if (filter instanceof Set) return filter.has(val);
  return val === filter;
}

/**
 * 1. Margin vs Sales Quadrant Map
 */
export function renderMarginMap(
  containerId,
  marginData,
  isDark = false,
  categoryFilter = 'all',
  onPointSelect = null,
  quadrantFilter = 'all',
  scaleMode = 'auto',
  skuFilter = 'all',
  yLogScale = false,
  showDataLabels = false
) {
  const el = document.getElementById(containerId);
  if (!el || !marginData) return;

  const filteredItems = (marginData.items || []).filter((it) => {
    const catOk = matchesFilterSet(categoryFilter, it.category);
    const skuKey = `${it.category}_${it.product}`;
    const skuOk = matchesFilterSet(skuFilter, skuKey) || matchesFilterSet(skuFilter, it.product);
    const quadOk = matchesQuadrant(quadrantFilter, it);
    return catOk && skuOk && quadOk;
  });

  const palette = ['#4F46E5', '#F59E0B', '#0EA5E9', '#14B8A6', '#EC4899', '#64748B'];
  const cats = [...new Set(filteredItems.map((it) => it.category))].sort((a, b) => a.localeCompare(b, 'ru'));
  const catColor = new Map(cats.map((c, idx) => [c, palette[idx % palette.length]]));

  const allItems = marginData.items || [];
  const allMs = allItems.map((it) => Number(it.margin_pct)).filter(Number.isFinite);
  const allSs = allItems.map((it) => Number(it.sales_rub)).filter(Number.isFinite);
  const midM = Number.isFinite(marginData.mid_margin)
    ? marginData.mid_margin
    : (allMs.length ? (Math.min(...allMs) + Math.max(...allMs)) / 2 : 0);
  const midS = Number.isFinite(marginData.mid_sales)
    ? marginData.mid_sales
    : (allSs.length ? (Math.min(...allSs) + Math.max(...allSs)) / 2 : 0);

  const rangeItems = filteredItems.length > 0 ? filteredItems : allItems;
  const xs = rangeItems.map((it) => Number(it.margin_pct)).filter(Number.isFinite);
  const ys = rangeItems.map((it) => Number(it.sales_rub)).filter(Number.isFinite);
  const baseMinX = allMs.length ? Math.min(...allMs) : midM - 5;
  const baseMaxX = allMs.length ? Math.max(...allMs) : midM + 5;
  const baseMinY = allSs.length ? Math.min(...allSs) : 0;
  const baseMaxY = allSs.length ? Math.max(...allSs) : Math.max(100, midS * 2);
  const isQuadFiltered = Boolean(quadrantFilter && quadrantFilter !== 'all');
  const rawXMin = isQuadFiltered ? baseMinX : (xs.length ? Math.min(...xs, midM) : baseMinX);
  const rawXMax = isQuadFiltered ? baseMaxX : (xs.length ? Math.max(...xs, midM) : baseMaxX);
  const rawYMin = isQuadFiltered ? baseMinY : (ys.length ? Math.min(...ys, midS) : baseMinY);
  const rawYMax = isQuadFiltered ? baseMaxY : (ys.length ? Math.max(...ys, midS) : baseMaxY);
  const xSpan = Math.max(0.5, rawXMax - rawXMin);
  const ySpan = Math.max(100, rawYMax - rawYMin);
  const xPad = xSpan * 0.14;
  const yPad = ySpan * 0.14;
  const xMin = rawXMin - xPad;
  const xMax = rawXMax + xPad;

  const posYs = (isQuadFiltered ? allSs : ys).filter((v) => v > 0).sort((a, b) => a - b);
  const useLogY = Boolean(yLogScale) && posYs.length >= 2;
  let yMin;
  let yMax;
  if (useLogY) {
    const p03 = posYs[Math.floor(posYs.length * 0.03)] ?? posYs[0];
    const robustLow = (posYs.length >= 12 && p03 / posYs[0] >= 5) ? p03 * 0.65 : posYs[0];
    const minPos = Math.min(robustLow, midS > 0 ? midS : Infinity);
    const maxPos = Math.max(posYs[posYs.length - 1], midS > 0 ? midS : 0);
    const logLo = Math.log10(Math.max(1, minPos));
    const logHi = Math.log10(Math.max(minPos * 10, maxPos));
    const logSpan = Math.max(0.5, logHi - logLo);
    yMin = 10 ** (logLo - logSpan * 0.08);
    yMax = 10 ** (logHi + logSpan * 0.28);
  } else {
    yMin = Math.max(0, rawYMin - yPad);
    yMax = rawYMax + yPad;
  }
  const safeMidS = useLogY ? Math.max(yMin, Math.min(yMax, midS > 0 ? midS : yMin)) : midS;

  const lineCol = isDark ? '#3F4452' : '#D5D2CA';
  renderScatterSvg(el, {
    isDark,
    height: 332,
    margin: { l: 56, r: 16, t: 12, b: 48 },
    ariaLabel: 'Карта маржинальности SKU',
    xRange: [xMin, xMax],
    yRange: [yMin, yMax],
    xTitle: 'Маржинальность (%)',
    yTitle: useLogY ? 'Выручка (лог.), ₽' : 'Выручка',
    yCurrency: true,
    yLogScale: useLogY,
    yScaleMode: scaleMode,
    showDataLabels: Boolean(showDataLabels),
    exportName: 'sparkle_margin_map',
    quadrants: [
      { x0: xMin, y0: safeMidS, x1: midM, y1: yMax, color: '#64748b', opacity: 0.07 },
      { x0: midM, y0: safeMidS, x1: xMax, y1: yMax, color: '#10b981', opacity: 0.08 },
      { x0: xMin, y0: yMin, x1: midM, y1: safeMidS, color: '#ef4444', opacity: 0.07 },
      { x0: midM, y0: yMin, x1: xMax, y1: safeMidS, color: '#3b82f6', opacity: 0.07 },
    ],
    refLines: [
      { x0: midM, y0: yMin, x1: midM, y1: yMax, color: lineCol },
      { x0: xMin, y0: safeMidS, x1: xMax, y1: safeMidS, color: lineCol },
    ],
    annotations: [
      { paper: true, x: 0.02, y: 0.98, text: 'Повысить маржу', xanchor: 'left', yanchor: 'top', bold: true, color: isDark ? '#A3A199' : '#625F57' },
      { paper: true, x: 0.90, y: 0.98, text: 'Звёзды', xanchor: 'right', yanchor: 'top', bold: true, color: '#10b981' },
      { paper: true, x: 0.02, y: 0.02, text: 'Отстающие', xanchor: 'left', yanchor: 'bottom', bold: true, color: '#ef4444' },
      { paper: true, x: 0.98, y: 0.02, text: 'Растить продажи', xanchor: 'right', yanchor: 'bottom', bold: true, color: '#3b82f6' },
    ],
    points: filteredItems.map((it) => {
      const dense = filteredItems.length > 60;
      const revTxt = fmtShortVal(it.sales_rub, scaleMode);
      const margTxt = Number.isFinite(it.margin_pct) ? `${Math.round(it.margin_pct)}%` : '';
      return {
        x: it.margin_pct,
        y: it.sales_rub,
        size: dense ? 8.4 : 11,
        strokeWidth: dense ? 1.2 : 1.8,
        opacity: dense ? 0.78 : 0.9,
        color: catColor.get(it.category),
        series: it.category,
        dataLabel: margTxt ? `${revTxt} · ${margTxt}` : revTxt,
        labelPriority: Math.abs(Number(it.sales_rub) || 0) + (Number(it.margin_pct) < 0 ? 1e6 : 0),
        customdata: { ...it, profit_rub: (it.sales_rub || 0) - (it.costs_rub || 0) },
      };
    }),
    legend: cats.map((name) => ({ name, color: catColor.get(name) })),
    onHover: (pt, ev) => {
      const d = pt.customdata;
      if (!d) return;
      showSparkleChartTip(
        el,
        `<div class="wf-tip-title">${esc(d.product)} · ${esc(d.category)}</div>` +
          `<div class="wf-tip-val">Выручка: ${fmtRubScale(d.sales_rub, scaleMode)}</div>` +
          `<div class="wf-tip-row">Прибыль: ${fmtRubScale(d.profit_rub, scaleMode)} · Маржа: ${(d.margin_pct || 0).toFixed(1)}%</div>` +
          `<div class="wf-tip-row">Квадрант: ${esc(formatQuadrantRu(d.quadrant))}</div>` +
          `<div class="wf-tip-hint">Клик для карточки SKU</div>`,
        ev
      );
    },
    onUnhover: hideSparkleChartTip,
    onClick: onPointSelect ? (pt) => { if (pt.customdata) onPointSelect(pt.customdata); } : null,
  });
}

function aggregateTimeSeriesByCategory(allSeries) {
  const byCat = new Map();
  for (const s of allSeries) {
    const cat = s.category || String(s.series_name || '').split('_')[0] || 'Категория';
    if (!byCat.has(cat)) byCat.set(cat, new Map());
    const periodMap = byCat.get(cat);
    for (const p of (s.points || [])) {
      const key = p.date_text;
      if (!periodMap.has(key)) {
        periodMap.set(key, { date_text: key, sales: 0, profit: 0, units: 0, hasSales: false, hasUnits: false });
      }
      const acc = periodMap.get(key);
      if (Number.isFinite(p.sales_rub)) {
        acc.sales += p.sales_rub;
        acc.hasSales = true;
        if (Number.isFinite(p.margin_pct)) {
          acc.profit += p.sales_rub * (p.margin_pct / 100);
        }
      }
      if (Number.isFinite(p.sales_units)) {
        acc.units += p.sales_units;
        acc.hasUnits = true;
      }
    }
  }
  return [...byCat.entries()].map(([cat, pMap]) => ({
    series_name: cat,
    category: cat,
    points: [...pMap.values()].map((a) => ({
      date_text: a.date_text,
      sales_rub: a.hasSales ? a.sales : null,
      sales_units: a.hasUnits ? a.units : null,
      margin_pct: a.hasSales && a.sales > 0 ? (a.profit / a.sales) * 100 : null,
    })),
  }));
}

function prepareTimeSeries(rawData, categoryFilter, skuFilter, yearFilter, aggMode) {
  let allSeries = (rawData.series || [])
    .filter((s) => {
      const cat = s.category || String(s.series_name || '').split('_')[0];
      return matchesFilterSet(categoryFilter, cat) && matchesFilterSet(skuFilter, s.series_name);
    })
    .map((s) => ({
      ...s,
      points: (s.points || []).filter((p) => matchesFilterSet(yearFilter, p.year)),
    }))
    .filter((s) => s.points.length > 0);
  if (aggMode === 'cat') allSeries = aggregateTimeSeriesByCategory(allSeries);
  return allSeries;
}

/**
 * 2. Monthly Sales Dynamics
 */
export function renderSalesChange(
  containerId,
  salesData,
  isDark = false,
  categoryFilter = 'all',
  aggMode = 'sku',
  heightPx = 332,
  scaleMode = 'auto',
  skuFilter = 'all',
  onPointSelect = null,
  yearFilter = 'all',
  showDataLabels = false
) {
  const el = document.getElementById(containerId);
  if (!el || !salesData) return;

  const allSeries = prepareTimeSeries(salesData, categoryFilter, skuFilter, yearFilter, aggMode);
  const series = allSeries.map((s) => {
    const cat = s.category || String(s.series_name || '').split('_')[0] || '';
    const prod = aggMode === 'cat' ? '' : (s.product || String(s.series_name || '').split('_').slice(1).join('_') || '');
    return {
      name: s.series_name,
      points: s.points.map((p) => ({ x: p.date_text, y: p.sales_rub, customdata: [cat, prod, p.date_text] })),
    };
  });

  renderLineSvg(el, {
    isDark,
    height: heightPx,
    ariaLabel: 'Динамика выручки по месяцам',
    xTitle: 'Месяц',
    hideXTitle: heightPx <= 200,
    yTitle: 'Выручка',
    yCurrency: true,
    yScaleMode: scaleMode,
    showDataLabels: Boolean(showDataLabels),
    formatLabel: (v) => fmtShortVal(v, scaleMode),
    strokeWidth: aggMode === 'cat' ? 2.3 : 1.6,
    exportName: 'sparkle_sales_dynamics',
    series,
    onHover: (pt, ev) => {
      const cd = Array.isArray(pt.customdata) ? pt.customdata : ['', '', pt.x || ''];
      const hint = aggMode === 'sku'
        ? '<div class="wf-tip-hint">Клик для карточки SKU</div>'
        : '<div class="wf-tip-hint">Клик для фильтра по категории</div>';
      showSparkleChartTip(
        el,
        `<div class="wf-tip-title">${esc(pt.name)}</div>` +
          `<div class="wf-tip-val">Выручка: ${fmtRubScale(pt.y, scaleMode)}</div>` +
          `<div class="wf-tip-row">Период: ${esc(formatAxisDateLabel(cd[2] || pt.x || ''))}</div>` +
          hint,
        ev
      );
    },
    onUnhover: hideSparkleChartTip,
    onClick: onPointSelect
      ? (pt) => {
          const cd = pt.customdata;
          if (Array.isArray(cd) && cd.length >= 2) onPointSelect(cd[0], cd[1]);
        }
      : null,
  });
}

/**
 * 2b. Monthly Units Dynamics (шт)
 */
export function renderUnitsChange(
  containerId,
  unitsData,
  isDark = false,
  categoryFilter = 'all',
  aggMode = 'sku',
  heightPx = 332,
  scaleMode = 'auto',
  skuFilter = 'all',
  onPointSelect = null,
  yearFilter = 'all',
  showDataLabels = false
) {
  const el = document.getElementById(containerId);
  if (!el || !unitsData) return;

  const allSeries = prepareTimeSeries(unitsData, categoryFilter, skuFilter, yearFilter, aggMode);
  const series = allSeries.map((s) => {
    const cat = s.category || String(s.series_name || '').split('_')[0] || '';
    const prod = aggMode === 'cat' ? '' : (s.product || String(s.series_name || '').split('_').slice(1).join('_') || '');
    return {
      name: s.series_name,
      points: s.points.map((p) => ({ x: p.date_text, y: p.sales_units, customdata: [cat, prod, p.date_text] })),
    };
  });

  renderLineSvg(el, {
    isDark,
    height: heightPx,
    ariaLabel: 'Динамика продаж в штуках по месяцам',
    xTitle: 'Месяц',
    hideXTitle: heightPx <= 200,
    yTitle: 'Объём (шт)',
    yCurrency: false,
    yScaleMode: scaleMode,
    showDataLabels: Boolean(showDataLabels),
    formatLabel: (v) => fmtShortVal(v, scaleMode),
    strokeWidth: aggMode === 'cat' ? 2.3 : 1.6,
    exportName: 'sparkle_units_dynamics',
    series,
    onHover: (pt, ev) => {
      const cd = Array.isArray(pt.customdata) ? pt.customdata : ['', '', pt.x || ''];
      const hint = aggMode === 'sku'
        ? '<div class="wf-tip-hint">Клик для карточки SKU</div>'
        : '<div class="wf-tip-hint">Клик для фильтра по категории</div>';
      showSparkleChartTip(
        el,
        `<div class="wf-tip-title">${esc(pt.name)}</div>` +
          `<div class="wf-tip-val">Объём: ${fmtUnitsScale(pt.y, scaleMode)}</div>` +
          `<div class="wf-tip-row">Период: ${esc(formatAxisDateLabel(cd[2] || pt.x || ''))}</div>` +
          hint,
        ev
      );
    },
    onUnhover: hideSparkleChartTip,
    onClick: onPointSelect
      ? (pt) => {
          const cd = pt.customdata;
          if (Array.isArray(cd) && cd.length >= 2) onPointSelect(cd[0], cd[1]);
        }
      : null,
  });
}

/**
 * 3. Monthly Margin Dynamics
 */
export function renderMargChange(
  containerId,
  margData,
  isDark = false,
  categoryFilter = 'all',
  aggMode = 'sku',
  heightPx = 332,
  skuFilter = 'all',
  onPointSelect = null,
  yearFilter = 'all',
  showDataLabels = false
) {
  const el = document.getElementById(containerId);
  if (!el || !margData) return;

  const allSeries = prepareTimeSeries(margData, categoryFilter, skuFilter, yearFilter, aggMode);
  const series = allSeries.map((s) => {
    const cat = s.category || String(s.series_name || '').split('_')[0] || '';
    const prod = aggMode === 'cat' ? '' : (s.product || String(s.series_name || '').split('_').slice(1).join('_') || '');
    return {
      name: s.series_name,
      points: s.points.map((p) => ({ x: p.date_text, y: p.margin_pct, customdata: [cat, prod, p.date_text] })),
    };
  });

  renderLineSvg(el, {
    isDark,
    height: heightPx,
    ariaLabel: 'Динамика маржинальности по месяцам',
    xTitle: 'Месяц',
    showLegend: heightPx > 200,
    yTitle: 'Маржа (%)',
    yScaleMode: 'auto',
    showDataLabels: Boolean(showDataLabels),
    formatLabel: (v) => (Number.isFinite(v) ? `${Math.round(v)}%` : ''),
    strokeWidth: aggMode === 'cat' ? 2.3 : 1.6,
    exportName: 'sparkle_margin_dynamics',
    series,
    onHover: (pt, ev) => {
      const cd = Array.isArray(pt.customdata) ? pt.customdata : ['', '', pt.x || ''];
      const val = Number.isFinite(pt.y) ? `${pt.y.toFixed(1)}%` : '—';
      const hint = aggMode === 'sku'
        ? '<div class="wf-tip-hint">Клик для карточки SKU</div>'
        : '<div class="wf-tip-hint">Клик для фильтра по категории</div>';
      showSparkleChartTip(
        el,
        `<div class="wf-tip-title">${esc(pt.name)}</div>` +
          `<div class="wf-tip-val">Маржинальность: ${val}</div>` +
          `<div class="wf-tip-row">Период: ${esc(formatAxisDateLabel(cd[2] || pt.x || ''))}</div>` +
          hint,
        ev
      );
    },
    onUnhover: hideSparkleChartTip,
    onClick: onPointSelect
      ? (pt) => {
          const cd = pt.customdata;
          if (Array.isArray(cd) && cd.length >= 2) onPointSelect(cd[0], cd[1]);
        }
      : null,
  });
}

function renderSeasonalityHeatmap(containerId, heatData, isDark, categoryFilter, heightPx, skuFilter, onPointSelect, cfg) {
  const el = document.getElementById(containerId);
  if (!el || !heatData) return;

  const cats = heatData.categories || [];
  const prods = heatData.products || [];
  const months = heatData.months || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const keepIdx = prods
    .map((_, i) => i)
    .filter((i) => {
      const key = `${cats[i] || ''}_${prods[i]}`;
      return matchesFilterSet(categoryFilter, cats[i]) && matchesFilterSet(skuFilter, key);
    });

  const z = keepIdx.map((i) => heatData.matrix[i]);
  const hasAnyFinite = z.some((row) => Array.isArray(row) && row.some((v) => v != null && Number.isFinite(Number(v))));
  if (!z.length || !hasAnyFinite) {
    clearSvgChart(el);
    const empty = document.createElement('div');
    empty.className = 'svg-chart-empty';
    empty.textContent = 'Нет данных по сезонности (требуется колонка «Продажи, шт» с ненулевыми объёмами).';
    el.replaceChildren(empty);
    return;
  }
  const yLabels = keepIdx.map((i) => `${cats[i] || ''} · ${prods[i]}`.trim());
  const customdata = keepIdx.map((i) => months.map(() => [cats[i] || '', prods[i]]));

  renderHeatmapSvg(el, {
    isDark,
    minHeight: heightPx,
    ariaLabel: cfg.ariaLabel,
    xTitle: 'Месяц',
    xLabels: months,
    yLabels,
    z,
    zmid: 1.0,
    colorscale: cfg.colorscale,
    customdata,
    exportName: cfg.exportName,
    onHover: (pt, ev) => {
      const cd = Array.isArray(pt.customdata) ? pt.customdata : ['', ''];
      const zVal = Number.isFinite(pt.z) ? pt.z : null;
      const pctDelta = zVal != null ? Math.round((zVal - 1) * 100) : null;
      const deltaText = pctDelta == null
        ? ''
        : (pctDelta > 0 ? ` (+${pctDelta}% ${cfg.baseLabel})` : pctDelta < 0 ? ` (${pctDelta}% ${cfg.baseLabel})` : ` (${cfg.eqLabel})`);
      showSparkleChartTip(
        el,
        `<div class="wf-tip-title">${esc(cd[1])} · ${esc(cd[0])}</div>` +
          `<div class="wf-tip-val">${cfg.metricLabel}: ${zVal != null ? zVal.toFixed(2) : '—'}${deltaText}</div>` +
          `<div class="wf-tip-row">Месяц: ${esc(pt.x)}</div>` +
          `<div class="wf-tip-hint">Клик для карточки SKU</div>`,
        ev
      );
    },
    onUnhover: hideSparkleChartTip,
    onClick: onPointSelect
      ? (pt) => {
          const cd = pt.customdata;
          if (Array.isArray(cd) && cd.length >= 2) onPointSelect(cd[0], cd[1]);
        }
      : null,
  });
}

/**
 * 4. Sales Seasonality Heatmap (12 months)
 */
export function renderSalesHeatmap(containerId, heatData, isDark = false, categoryFilter = 'all', heightPx = 220, skuFilter = 'all', onPointSelect = null) {
  const neutralBg = isDark ? '#242730' : '#F8F7F4';
  renderSeasonalityHeatmap(containerId, heatData, isDark, categoryFilter, heightPx, skuFilter, onPointSelect, {
    ariaLabel: 'Тепловая карта сезонности продаж',
    metricLabel: 'Индекс продаж',
    baseLabel: 'к норме',
    eqLabel: 'норма',
    exportName: 'sparkle_sales_seasonality',
    colorscale: [
      [0, '#B84630'],
      [0.25, '#F3C4B6'],
      [0.5, neutralBg],
      [0.75, '#AEE6CB'],
      [1, '#146C34'],
    ],
  });
}

/**
 * 5. Price Seasonality Heatmap (12 months)
 */
export function renderPricesHeatmap(containerId, priceHeatData, isDark = false, categoryFilter = 'all', heightPx = 220, skuFilter = 'all', onPointSelect = null) {
  const neutralBg = isDark ? '#242730' : '#F8F7F4';
  renderSeasonalityHeatmap(containerId, priceHeatData, isDark, categoryFilter, heightPx, skuFilter, onPointSelect, {
    ariaLabel: 'Тепловая карта сезонности цен',
    metricLabel: 'Индекс цены',
    baseLabel: 'к средней',
    eqLabel: 'средняя',
    exportName: 'sparkle_price_seasonality',
    colorscale: [
      [0, '#B84630'],
      [0.25, '#F3C4B6'],
      [0.5, neutralBg],
      [0.75, '#AEE6CB'],
      [1, '#146C34'],
    ],
  });
}

function computeOlsLine(xs, ys) {
  const pts = [];
  for (let i = 0; i < xs.length; i++) {
    if (Number.isFinite(xs[i]) && Number.isFinite(ys[i])) pts.push([xs[i], ys[i]]);
  }
  if (pts.length < 2) return null;
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p[0], 0) / n;
  const my = pts.reduce((a, p) => a + p[1], 0) / n;
  let num = 0;
  let den = 0;
  for (const [x, y] of pts) {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  }
  if (Math.abs(den) < 1e-9) return null;
  const slope = num / den;
  const intercept = my - slope * mx;
  const minX = Math.min(...pts.map((p) => p[0]));
  const maxX = Math.max(...pts.map((p) => p[0]));
  const elast = my !== 0 ? slope * (mx / my) : null;
  return { x: [minX, maxX], y: [slope * minX + intercept, slope * maxX + intercept], elast };
}

/**
 * 6. Price Elasticity Subplots (with SKU filter & OLS trendlines)
 */
export function renderPriceElasticity(containerId, elasticityData, isDark = false, categoryFilter = 'all', skuFilter = 'all', onPointSelect = null) {
  const el = document.getElementById(containerId);
  if (!el || !elasticityData) return;

  const prods = (elasticityData.products || []).filter((p) => {
    const cat = p.category || String(p.series_name || '').split('_')[0];
    return matchesFilterSet(categoryFilter, cat) && matchesFilterSet(skuFilter, p.series_name);
  });

  const prepared = prods.map((prod) => {
    const prices = (prod.points || []).map((pt) => pt.price);
    const volumes = (prod.points || []).map((pt) => pt.volume);
    // Demand OLS Q(P) preserves exact elasticity E = (dQ/dP)·(P/Q);
    // plotted on standard Marshallian axes: X = Volume (шт), Y = Price (₽).
    const olsRaw = computeOlsLine(prices, volumes);
    const ols = olsRaw ? { x: olsRaw.y, y: olsRaw.x, elast: olsRaw.elast } : null;
    const eNum = ols && Number.isFinite(ols.elast) ? (Math.abs(ols.elast) < 0.05 ? 0 : ols.elast) : null;
    const eLabel = eNum !== null ? ` (E ≈ ${eNum < 0 ? '−' + Math.abs(eNum).toFixed(1) : eNum.toFixed(1)})` : '';
    const eShort = eNum !== null ? ` (${eNum < 0 ? '−' + Math.abs(eNum).toFixed(1) : eNum.toFixed(1)})` : '';
    const cat = prod.category || String(prod.series_name || '').split('_')[0];
    const pName = prod.product || String(prod.series_name || '').split('_').slice(1).join('_');
    const cleanTitle = pName && cat ? `${cat} · ${pName}` : String(prod.series_name || '').replace(/_/g, ' · ');
    return {
      title: `${cleanTitle}${eLabel}`,
      shortTitle: pName || cleanTitle,
      eShort,
      xs: volumes,
      ys: prices,
      ols,
      customdata: [cat, pName, cleanTitle],
    };
  });

  const ELAST_REGIME_TIPS = {
    strong: {
      name: 'Зависимый спрос',
      desc: 'При росте цены на 1% продажи падают более чем на 1%. Повышать цену невыгодно — лучше работают скидки и акции.',
    },
    stable: {
      name: 'Устойчивый спрос',
      desc: 'Товар продолжают покупать даже дороже. Есть запас для плавного повышения цены без заметной потери объёма.',
    },
    neutral: {
      name: 'Спрос без эффекта цены',
      desc: 'Продажи почти не зависят от цены — основное влияние оказывают сезонность, наличие и общий поток покупателей.',
    },
    atypical: {
      name: 'Обратный спрос',
      desc: 'Объём продаж рос одновременно с ценой. Обычно это связано с высоким сезоном, дефицитом или сменой позиционирования.',
    },
  };

  renderElasticityGridSvg(el, {
    isDark,
    products: prepared,
    exportName: 'sparkle_price_elasticity',
    onLegendHover: (gi, eStyle, ev) => {
      const info = ELAST_REGIME_TIPS[gi.key] || ELAST_REGIME_TIPS.neutral;
      const rangeLbl = gi.key === 'strong'
        ? 'E < −1'
        : gi.key === 'stable'
          ? '−1 < E < 0'
          : gi.key === 'atypical'
            ? 'E > 0'
            : 'E ≈ 0';
      showSparkleChartTip(
        el,
        `<div class="wf-tip-title" style="color:${eStyle.titleColor}">${esc(rangeLbl)} · ${esc(info.name)}</div>` +
          `<div class="wf-tip-row">${esc(info.desc)}</div>` +
          `<div class="wf-tip-hint">Клик — фильтр по типу спроса</div>`,
        ev
      );
    },
    onLineHover: (prod, eStyle, ev) => {
      const cd = Array.isArray(prod.customdata) ? prod.customdata : ['', '', prod.title || ''];
      const eRaw = prod.ols?.elast;
      const eNum = Number.isFinite(eRaw) ? (Math.abs(eRaw) < 0.05 ? 0 : eRaw) : null;
      const eTxt = eNum !== null ? `E ≈ ${eNum < 0 ? '−' + Math.abs(eNum).toFixed(1) : eNum.toFixed(1)}` : 'E ≈ 0.0';
      const info = ELAST_REGIME_TIPS[eStyle.key] || ELAST_REGIME_TIPS.neutral;
      showSparkleChartTip(
        el,
        `<div class="wf-tip-title">${esc(cd[2] || prod.title)}</div>` +
          `<div class="wf-tip-val" style="color:${eStyle.titleColor}">${esc(eTxt)} · ${esc(info.name)}</div>` +
          `<div class="wf-tip-row">${esc(info.desc)}</div>` +
          `<div class="wf-tip-hint">Линия тренда цены и объёма</div>`,
        ev
      );
    },
    onHover: (pt, ev) => {
      const cd = Array.isArray(pt.customdata) ? pt.customdata : ['', '', ''];
      const priceVal = pt.y;
      const priceStr = Number.isFinite(priceVal)
        ? (Math.abs(priceVal) < 20 && Math.abs(priceVal - Math.round(priceVal)) > 0.005
          ? `${priceVal.toFixed(2).replace('.', ',')} ₽`
          : `${Math.round(priceVal).toLocaleString('ru-RU')} ₽`)
        : '—';
      const volStr = Number.isFinite(pt.x) ? `${Math.round(pt.x).toLocaleString('ru-RU')} шт` : '—';
      showSparkleChartTip(
        el,
        `<div class="wf-tip-title">${esc(cd[2] || `${cd[0]} · ${cd[1]}`)}</div>` +
          `<div class="wf-tip-val">Цена: ${priceStr}</div>` +
          `<div class="wf-tip-row">Объём продаж: ${volStr}</div>` +
          `<div class="wf-tip-hint">Клик для карточки SKU</div>`,
        ev
      );
    },
    onUnhover: hideSparkleChartTip,
    onClick: onPointSelect
      ? (pt) => {
          const cd = pt.customdata;
          if (Array.isArray(cd) && cd.length >= 2) onPointSelect(cd[0], cd[1]);
        }
      : null,
  });
}

export function resizeAllCharts() {
  resizeAllRegisteredCharts();
}
