/**
 * Sparkle Native SVG Charts for Market Analytics (#market)
 * Zero-dependency, Dashboard-aligned airiness, rotated Y-axis titles,
 * bottom legends, interactive SVG hover crosshairs/bands, PNG export,
 * and unified dark executive HTML hover tooltips.
 */

import {
  getChartTheme,
  niceTicks,
  fmtCompactAxis,
  pickAxisScale,
  formatAxisDateLabel,
  attachPngExportButton
} from './svg_charts.js?v=3.58.28';
import { esc, setSafeHtml } from './ui_helpers.js?v=3.58.28';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FONT_SANS = 'Inter, system-ui, -apple-system, sans-serif';
const FONT_MONO = 'Inter, system-ui, -apple-system, sans-serif';

// Crisp editorial palette matching #dashboard (charts.js) — zero muddy/dusty tones
const CHANNEL_PALETTE = {
  HM: '#4F46E5',
  ГМ: '#4F46E5',
  DRG: '#0EA5E9',
  MD: '#F59E0B',
  ECOM: '#10B981',
  SM: '#64748B',
  'Общий канал': '#94A3B8',
};
const FALLBACK_COLORS = ['#4F46E5', '#0EA5E9', '#F59E0B', '#10B981', '#64748B', '#8B5CF6', '#EC4899'];
const OUR_BRAND_PALETTE = ['#00A87A', '#8B5CF6', '#0EA5E9', '#EAB308', '#EC4899', '#14B8A6'];

export function getChannelColor(ch, idx = 0) {
  return CHANNEL_PALETTE[ch] || FALLBACK_COLORS[idx % FALLBACK_COLORS.length];
}

function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  }
  if (text !== null && text !== undefined) el.textContent = String(text);
  return el;
}

const escHtml = esc;

function fmtMoney(v, hasSales = true) {
  if (!Number.isFinite(v)) return '—';
  if (!hasSales) return `${Math.round(v)} SKU`;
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

function fmtNum1(v) {
  if (!Number.isFinite(v)) return '—';
  return v.toFixed(1).replace('.', ',');
}

function sw(color) {
  return `<i class="mkt-tip-sw" style="background:${color}"></i>`;
}

/* Shared floating dark executive HTML tooltip (matches Dashboard .wf-tip) */
let tipEl = null;
function ensureTip() {
  if (tipEl && document.body.contains(tipEl)) return tipEl;
  tipEl = document.createElement('div');
  tipEl.className = 'mkt-chart-tip';
  tipEl.setAttribute('role', 'tooltip');
  tipEl.hidden = true;
  document.body.appendChild(tipEl);
  return tipEl;
}

export function hideMarketTip() {
  if (tipEl) tipEl.hidden = true;
}

export function showMarketTip(evt, html) {
  const tip = ensureTip();
  setSafeHtml(tip, html);
  tip.hidden = false;
  const pad = 12;
  const rect = tip.getBoundingClientRect();
  let x = evt.clientX + 16;
  let y = evt.clientY - rect.height / 2;
  if (x + rect.width > window.innerWidth - pad) {
    x = evt.clientX - rect.width - 16;
  }
  if (y < pad) y = pad;
  if (y + rect.height > window.innerHeight - pad) {
    y = window.innerHeight - rect.height - pad;
  }
  tip.style.left = `${Math.max(pad, Math.round(x))}px`;
  tip.style.top = `${Math.max(pad, Math.round(y))}px`;
}

function attachHover(node, getHtml) {
  node.addEventListener('pointerenter', (e) => {
    node.classList.add('is-hov');
    showMarketTip(e, getHtml());
  });
  node.addEventListener('pointermove', (e) => showMarketTip(e, getHtml()));
  node.addEventListener('pointerleave', () => {
    node.classList.remove('is-hov');
    hideMarketTip();
  });
}

function clearAndMeasure(container, fallbackW = 640, height = 296, pngName = '', isDark = false) {
  hideMarketTip();
  container.textContent = '';
  const w = Math.max(320, Math.floor(container.clientWidth || fallbackW));
  const svg = svgEl('svg', {
    class: 'mkt-svg',
    viewBox: `0 0 ${w} ${height}`,
    width: '100%',
    height: String(height),
    role: 'img'
  });
  container.appendChild(svg);
  if (pngName) {
    attachPngExportButton(container, svg, pngName, isDark);
  }
  return { svg, w, h: height };
}

/* Rotated Y-axis label matching Dashboard svg_charts.js */
function drawYAxisTitle(svg, text, x, yMid, th) {
  svg.appendChild(svgEl('text', {
    x,
    y: yMid,
    'text-anchor': 'middle',
    fill: th.muted,
    'font-size': '10.5',
    'font-family': FONT_SANS,
    transform: `rotate(-90 ${x} ${yMid})`
  }, text));
}

/* Bottom legend matching Dashboard's crisp left-aligned bottom legend */
function drawBottomLegend(svg, items, xStart, y, th, maxW = 540) {
  let lx = xStart;
  let ly = y;
  for (const it of items) {
    const labelW = it.label.length * 6.2 + 24;
    if (lx > xStart && lx + labelW > xStart + maxW) {
      lx = xStart;
      ly += 16;
    }
    if (it.dot) {
      svg.appendChild(svgEl('circle', {
        cx: lx + 4.5, cy: ly - 3.5, r: 4,
        fill: it.color, stroke: th.pointStroke, 'stroke-width': 1
      }));
    } else if (it.line) {
      svg.appendChild(svgEl('line', {
        x1: lx, y1: ly - 3.5, x2: lx + 14, y2: ly - 3.5,
        stroke: it.color, 'stroke-width': 2.2,
        'stroke-dasharray': it.dash ? '4,2' : ''
      }));
    } else if (it.outline) {
      svg.appendChild(svgEl('rect', {
        x: lx, y: ly - 8, width: 10, height: 9, rx: 2,
        fill: it.color, stroke: it.stroke || it.color, 'stroke-width': 1
      }));
    } else {
      svg.appendChild(svgEl('rect', {
        x: lx, y: ly - 8, width: 9, height: 9, rx: 2.5,
        fill: it.color
      }));
    }
    const textOffset = it.line ? 18 : (it.dot ? 13 : 14);
    svg.appendChild(svgEl('text', {
      x: lx + textOffset, y: ly, fill: th.muted,
      'font-size': '10.5', 'font-family': FONT_SANS
    }, it.label));
    lx += textOffset + it.label.length * 6.0 + 14;
  }
}

/* ==========================================================================
   1. Price Tiers Histogram (Base + Promo OR Compare Periods) + Drill-down
   ========================================================================== */
export function renderPriceTiersChart(container, tiers, {
  isDark = false,
  mode = 'promo', // 'promo' | 'compare'
  hasSales = true,
  hasPrev = false,
  ourBrand = '',
  ourBrands = [],
  periodLabel = '',
  prevPeriodLabel = '',
  onTierClick = null
} = {}) {
  if (!container) return;
  if (!tiers || !tiers.length) {
    container.textContent = 'Нет данных для построения ценовых тиров.';
    return;
  }

  const th = getChartTheme(isDark);
  const { svg, w, h } = clearAndMeasure(container, 640, 276, 'sparkle_market_price_tiers', isDark);
  const ml = 58;
  const mr = 14;
  const mt = 14;
  const mb = 82;
  const pw = w - ml - mr;
  const ph = h - mt - mb;

  const maxVal = Math.max(
    1,
    ...tiers.map((t) => Math.max(t.total_sales || 0, mode === 'compare' && hasPrev ? (t.prev_sales || 0) : 0))
  );
  const ticks = niceTicks(0, maxVal * 1.18, 4).slice();
  if (ticks.length >= 2) {
    const tStep = ticks[1] - ticks[0];
    while (tStep > 0 && ticks[ticks.length - 1] < maxVal * 1.14) {
      ticks.push(ticks[ticks.length - 1] + tStep);
    }
  }
  const yMax = Math.max(maxVal * 1.16, ticks[ticks.length - 1] || maxVal * 1.18);
  const scale = hasSales ? pickAxisScale(0, yMax, 'auto') : { div: 1, unit: 'SKU' };

  const xStep = pw / tiers.length;
  const barW = Math.max(10, Math.min(34, xStep * 0.62));
  const yPos = (v) => mt + ph - (Math.max(0, v) / yMax) * ph;

  // Gridlines & Y ticks
  for (const tv of ticks) {
    const y = yPos(tv);
    svg.appendChild(svgEl('line', {
      x1: ml, y1: y, x2: ml + pw, y2: y,
      stroke: tv === 0 ? th.zero : th.grid,
      'stroke-width': tv === 0 ? 1 : 0.75,
      'stroke-dasharray': tv === 0 ? '' : '2,3'
    }));
    const lbl = hasSales
      ? (scale.div === 1 ? Math.round(tv).toLocaleString('ru-RU') : (tv / scale.div).toFixed(1).replace(/\.0$/, ''))
      : String(Math.round(tv));
    svg.appendChild(svgEl('text', {
      x: ml - 8, y: y + 3.5, 'text-anchor': 'end',
      fill: th.muted, 'font-size': '10.5', 'font-family': FONT_MONO
    }, lbl));
  }

  drawYAxisTitle(svg, hasSales ? `Продажи (${scale.unit})` : 'Количество SKU', 15, mt + ph / 2, th);

  // Consolidation zone subtle highlight bands
  tiers.forEach((t, i) => {
    if (!t.is_consolidation) return;
    svg.appendChild(svgEl('rect', {
      x: ml + i * xStep + 2,
      y: mt,
      width: Math.max(4, xStep - 4),
      height: ph,
      rx: 4,
      fill: isDark ? 'rgba(242,106,61,0.09)' : 'rgba(242,106,61,0.065)'
    }));
  });

  const promoCol = '#F26A3D';
  const baseCol = isDark ? '#64748B' : '#475569';
  const prevCol = isDark ? 'rgba(148,163,184,0.42)' : 'rgba(100,116,139,0.28)';
  const hoverBandFill = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(20,22,26,0.035)';
  const rotateX = tiers.length > 7 || xStep < 62;

  const activeOurBrands = Array.isArray(ourBrands) && ourBrands.length
    ? ourBrands
    : (ourBrand ? [ourBrand] : []);
  const ourBrandColorMap = new Map(
    activeOurBrands.map((b, idx) => [b.toLowerCase(), OUR_BRAND_PALETTE[idx % OUR_BRAND_PALETTE.length]])
  );
  const getOurBrandColor = (b, fallbackIdx = 0) =>
    ourBrandColorMap.get(String(b || '').toLowerCase()) || OUR_BRAND_PALETTE[fallbackIdx % OUR_BRAND_PALETTE.length];

  tiers.forEach((t, i) => {
    const cx = ml + i * xStep + xStep / 2;
    const g = svgEl('g', { class: 'mkt-bar-col', style: 'cursor:pointer' });

    // Subtle column hover band
    g.appendChild(svgEl('rect', {
      class: 'mkt-hover-band',
      x: ml + i * xStep + 2, y: mt, width: Math.max(4, xStep - 4), height: ph,
      rx: 4, fill: hoverBandFill
    }));

    if (mode === 'compare' && hasPrev) {
      const subW = Math.max(5, barW * 0.48);
      const yPrev = yPos(t.prev_sales || 0);
      const yCur = yPos(t.total_sales || 0);
      g.appendChild(svgEl('rect', {
        x: cx - subW - 1, y: yPrev, width: subW, height: Math.max(0, mt + ph - yPrev),
        fill: prevCol, rx: 2
      }));
      g.appendChild(svgEl('rect', {
        x: cx + 1, y: yCur, width: subW, height: Math.max(0, mt + ph - yCur),
        fill: '#4F46E5', rx: 2.5
      }));
    } else {
      const yTot = yPos(t.total_sales);
      const yPro = yPos(t.promo_sales);
      const rawBaseH = Math.max(0, yPro - yTot);
      const rawPromoH = Math.max(0, mt + ph - yPro);
      const gap = (rawBaseH > 4 && rawPromoH > 4) ? 2 : 0;
      const baseH = Math.max(0, rawBaseH - gap);
      const promoH = rawPromoH;
      if (baseH > 0) {
        g.appendChild(svgEl('rect', {
          x: cx - barW / 2, y: yTot, width: barW, height: baseH,
          fill: baseCol, rx: Math.min(3, baseH / 2)
        }));
      }
      if (promoH > 0) {
        g.appendChild(svgEl('rect', {
          x: cx - barW / 2, y: yPro, width: barW, height: promoH,
          fill: promoCol, rx: Math.min(3, promoH / 2)
        }));
      }
    }

    const perBrandPts = Array.isArray(t.our_brand_sales) && t.our_brand_sales.length
      ? t.our_brand_sales.filter((bp) => bp.sales > 0)
      : [];
    if (perBrandPts.length) {
      const nPts = perBrandPts.length;
      const dxStep = nPts > 1 ? Math.min(7, (barW * 0.65) / nPts) : 0;
      perBrandPts.forEach((bp, bi) => {
        const yOur = yPos(bp.sales);
        const ox = nPts > 1 ? (bi - (nPts - 1) / 2) * dxStep : 0;
        g.appendChild(svgEl('circle', {
          cx: cx + ox,
          cy: Math.min(mt + ph - 8, Math.max(mt + 6, yOur)),
          r: 4.5,
          fill: getOurBrandColor(bp.brand, bi),
          stroke: th.pointStroke,
          'stroke-width': 1.5
        }));
      });
    } else if (ourBrand && t.our_sales > 0) {
      const yOur = yPos(t.our_sales);
      g.appendChild(svgEl('circle', {
        cx, cy: Math.min(mt + ph - 8, Math.max(mt + 6, yOur)), r: 4.5,
        fill: '#00A87A', stroke: th.pointStroke, 'stroke-width': 1.5
      }));
    }

    if (t.is_consolidation && t.share_pct >= 8) {
      svg.appendChild(svgEl('text', {
        x: cx, y: Math.max(mt + 11, yPos(t.total_sales) - 6),
        'text-anchor': 'middle', fill: th.text,
        'font-size': '10', 'font-weight': '600', 'font-family': FONT_MONO,
        'pointer-events': 'none'
      }, `${Math.round(t.share_pct)}%`));
    }

    g.appendChild(svgEl('rect', {
      x: ml + i * xStep, y: mt, width: xStep, height: ph, fill: 'transparent'
    }));

    attachHover(g, () => {
      const deltaRow = (t.delta_vs_prev_pct !== null && t.delta_vs_prev_pct !== undefined)
        ? `<div><span>К пред. периоду:</span><b>${t.delta_vs_prev_pct >= 0 ? '+' : ''}${fmtNum1(t.delta_vs_prev_pct)}%</b></div>`
        : '';
      const ourRow = perBrandPts.length
        ? perBrandPts.map((bp, bi) =>
            `<div><span>${sw(getOurBrandColor(bp.brand, bi))}${escHtml(bp.brand)}:</span><b>${fmtMoney(bp.sales, hasSales)}</b></div>`
          ).join('')
        : (ourBrand
          ? `<div><span>${sw('#00A87A')}${escHtml(ourBrand)}:</span><b>${fmtMoney(t.our_sales, hasSales)}</b></div>`
          : '');
      const badge = t.is_consolidation ? '<span class="mkt-tip-tag">Зона спроса</span>' : '';
      return `
        <div class="mkt-tip-hd"><b>Тир ${escHtml(t.label)} ₽</b>${badge}</div>
        <div class="mkt-tip-rows">
          <div><span>${sw(baseCol)}Объём (${escHtml(periodLabel)}):</span><b>${fmtMoney(t.total_sales, hasSales)} (${fmtNum1(t.share_pct)}%)</b></div>
          <div><span>${sw(promoCol)}Доля промо:</span><b>${fmtNum1(t.promo_share_pct)}%</b></div>
          <div><span>SKU в тире:</span><b>${t.sku_count}</b></div>
          ${deltaRow}
          ${ourRow}
        </div>
        <div class="mkt-tip-foot">Клик по столбцу — раскрыть SKU тира</div>
      `;
    });

    if (onTierClick) {
      g.addEventListener('click', () => onTierClick(t));
    }
    svg.appendChild(g);

    svg.appendChild(svgEl('text', {
      x: cx,
      y: rotateX ? mt + ph + 13 : mt + ph + 17,
      'text-anchor': rotateX ? 'end' : 'middle',
      fill: th.muted,
      'font-size': '10',
      'font-family': FONT_MONO,
      transform: rotateX ? `rotate(-36 ${cx} ${mt + ph + 13})` : ''
    }, t.label));
  });

  // X-axis title
  svg.appendChild(svgEl('text', {
    x: ml + pw / 2, y: mt + ph + (rotateX ? 57 : 38), 'text-anchor': 'middle',
    fill: th.muted, 'font-size': '10.5', 'font-family': FONT_SANS
  }, 'Ценовой тир, ₽'));

  // Clean bottom legend (matching Dashboard)
  const legItems = mode === 'compare' && hasPrev
    ? [
      { label: prevPeriodLabel || 'Пред. период', color: prevCol },
      { label: periodLabel || 'Текущий период', color: '#2D6CDF' }
    ]
    : [
      { label: 'Промо', color: promoCol },
      { label: 'Базовая', color: baseCol },
      { label: 'Зона спроса (%)', color: isDark ? 'rgba(242,106,61,0.18)' : 'rgba(242,106,61,0.14)', outline: true, stroke: promoCol }
    ];
  if (activeOurBrands.length > 0) {
    activeOurBrands.slice(0, 6).forEach((b, bi) => {
      legItems.push({ label: b, color: getOurBrandColor(b, bi), dot: true });
    });
  } else if (ourBrand) {
    legItems.push({ label: ourBrand, color: '#00A87A', dot: true });
  }
  drawBottomLegend(svg, legItems, ml, h - 8, th, pw);
}

/* ==========================================================================
   2. 100% Stacked Channel Share by Price Tier
   ========================================================================== */
export function renderChannelByTierChart(container, tiers, allChannels, {
  isDark = false,
  periodLabel = '',
  onTierClick = null
} = {}) {
  if (!container) return;
  if (!tiers || !tiers.length || !allChannels || !allChannels.length) {
    container.textContent = 'Нет данных по каналам для построения структуры тиров.';
    return;
  }

  const th = getChartTheme(isDark);
  const { svg, w, h } = clearAndMeasure(container, 640, 276, 'sparkle_market_channels_by_tier', isDark);
  const ml = 54;
  const mr = 14;
  const mt = 14;
  const mb = 82;
  const pw = w - ml - mr;
  const ph = h - mt - mb;

  const xStep = pw / tiers.length;
  const barW = Math.max(10, Math.min(34, xStep * 0.62));
  const yPos = (pct) => mt + ph - (pct / 100) * ph;
  const hoverBandFill = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(20,22,26,0.04)';

  for (const pct of [0, 50, 100]) {
    const y = yPos(pct);
    svg.appendChild(svgEl('line', {
      x1: ml, y1: y, x2: ml + pw, y2: y,
      stroke: pct === 0 ? th.zero : th.grid,
      'stroke-width': pct === 0 ? 1 : 0.75,
      'stroke-dasharray': pct === 0 ? '' : '2,3'
    }));
    svg.appendChild(svgEl('text', {
      x: ml - 8, y: y + 3.5, 'text-anchor': 'end',
      fill: th.muted, 'font-size': '10.5', 'font-family': FONT_MONO
    }, `${pct}%`));
  }

  drawYAxisTitle(svg, 'Доля канала, %', 15, mt + ph / 2, th);

  const rotateX = tiers.length > 7 || xStep < 62;
  const chOrder = allChannels.slice(0, 7);

  tiers.forEach((t, i) => {
    const cx = ml + i * xStep + xStep / 2;
    const g = svgEl('g', { class: 'mkt-bar-col', style: 'cursor:pointer' });

    g.appendChild(svgEl('rect', {
      class: 'mkt-hover-band',
      x: ml + i * xStep + 2, y: mt, width: Math.max(4, xStep - 4), height: ph,
      rx: 4, fill: hoverBandFill
    }));

    const map = new Map((t.channel_shares || []).map((c) => [c.channel, c.share_pct]));
    let acc = 0;
    const activeSegs = chOrder
      .map((ch, ci) => ({ ch, ci, pct: map.get(ch) || 0 }))
      .filter((s) => s.pct > 0.1);
    activeSegs.forEach((s, idx) => {
      const y1 = yPos(acc + s.pct);
      const y0 = yPos(acc);
      const rawH = Math.max(1, y0 - y1);
      const gap = (idx > 0 && rawH > 4) ? 2 : 0;
      const segH = Math.max(1, rawH - gap);
      g.appendChild(svgEl('rect', {
        x: cx - barW / 2,
        y: y1,
        width: barW,
        height: segH,
        rx: Math.min(3, segH / 2),
        fill: getChannelColor(s.ch, s.ci)
      }));
      acc += s.pct;
    });

    g.appendChild(svgEl('rect', {
      x: ml + i * xStep, y: mt, width: xStep, height: ph, fill: 'transparent'
    }));

    attachHover(g, () => {
      const rows = (t.channel_shares || [])
        .slice(0, 6)
        .map((c) => {
          const ci = chOrder.indexOf(c.channel);
          return `<div><span>${sw(getChannelColor(c.channel, ci >= 0 ? ci : 0))}${escHtml(c.channel)}:</span><b>${fmtNum1(c.share_pct)}%</b></div>`;
        })
        .join('');
      return `
        <div class="mkt-tip-hd"><b>Каналы в тире ${escHtml(t.label)} ₽</b></div>
        <div class="mkt-tip-rows">${rows || '<div><span>Нет разбивки</span><b>—</b></div>'}</div>
        <div class="mkt-tip-foot">${escHtml(periodLabel)} · Клик — список SKU</div>
      `;
    });

    if (onTierClick) {
      g.addEventListener('click', () => onTierClick(t));
    }
    svg.appendChild(g);

    svg.appendChild(svgEl('text', {
      x: cx,
      y: rotateX ? mt + ph + 13 : mt + ph + 17,
      'text-anchor': rotateX ? 'end' : 'middle',
      fill: th.muted, 'font-size': '10', 'font-family': FONT_MONO,
      transform: rotateX ? `rotate(-36 ${cx} ${mt + ph + 13})` : ''
    }, t.label));
  });

  svg.appendChild(svgEl('text', {
    x: ml + pw / 2, y: mt + ph + (rotateX ? 57 : 38), 'text-anchor': 'middle',
    fill: th.muted, 'font-size': '10.5', 'font-family': FONT_SANS
  }, 'Ценовой тир, ₽'));

  const chLeg = chOrder.map((ch, idx) => ({ label: ch, color: getChannelColor(ch, idx) }));
  drawBottomLegend(svg, chLeg, ml, h - 8, th, pw);
}

/* ==========================================================================
   3. Promo Share Monthly Trend (with 50% promo-dependency threshold)
   ========================================================================== */
export function renderPromoTrendChart(container, trend, {
  isDark = false,
  ourBrand = ''
} = {}) {
  if (!container) return;
  if (!trend || trend.length < 2) {
    container.textContent = 'Нужно не менее 2 периодов для тренда доли промо.';
    return;
  }

  const th = getChartTheme(isDark);
  const { svg, w, h } = clearAndMeasure(container, 580, 276, 'sparkle_market_promo_trend', isDark);
  const ml = 54;
  const mr = 16;
  const mt = 14;
  const mb = 60;
  const pw = w - ml - mr;
  const ph = h - mt - mb;

  const yPos = (pct) => mt + ph - (Math.max(0, Math.min(100, pct)) / 100) * ph;
  const xStep = pw / trend.length;
  const barW = Math.max(5, Math.min(18, xStep * 0.64));
  const hoverBandFill = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(20,22,26,0.04)';

  for (const pct of [0, 25, 50, 75, 100]) {
    const y = yPos(pct);
    svg.appendChild(svgEl('line', {
      x1: ml, y1: y, x2: ml + pw, y2: y,
      stroke: pct === 0 ? th.zero : th.grid,
      'stroke-width': pct === 0 ? 1 : 0.75,
      'stroke-dasharray': pct === 0 ? '' : '2,3'
    }));
    svg.appendChild(svgEl('text', {
      x: ml - 8, y: y + 3.5, 'text-anchor': 'end',
      fill: th.muted, 'font-size': '10.5', 'font-family': FONT_MONO
    }, `${pct}%`));
  }

  drawYAxisTitle(svg, 'Доля промо, %', 15, mt + ph / 2, th);

  const ourPts = [];
  const labelEvery = Math.max(1, Math.ceil(trend.length / 5));

  trend.forEach((pt, i) => {
    const cx = ml + i * xStep + xStep / 2;
    const y = yPos(pt.promo_share_pct);
    const barColor = pt.promo_share_pct >= 50 ? '#F26A3D' : '#4F46E5';
    const g = svgEl('g', { class: 'mkt-bar-col', style: 'cursor:crosshair' });

    g.appendChild(svgEl('rect', {
      class: 'mkt-hover-band',
      x: ml + i * xStep, y: mt, width: xStep, height: ph,
      rx: 3, fill: hoverBandFill
    }));
    const barH = Math.max(1, mt + ph - y);
    g.appendChild(svgEl('rect', {
      x: cx - barW / 2, y, width: barW, height: barH,
      fill: barColor, opacity: '0.88', rx: Math.min(3, barH / 2)
    }));
    g.appendChild(svgEl('rect', {
      x: ml + i * xStep, y: mt, width: xStep, height: ph, fill: 'transparent'
    }));

    if (ourBrand && pt.our_promo_share_pct !== null && pt.our_promo_share_pct !== undefined) {
      ourPts.push([cx, yPos(pt.our_promo_share_pct)]);
    }

    attachHover(g, () => {
      const ourRow = (ourBrand && pt.our_promo_share_pct !== null && pt.our_promo_share_pct !== undefined)
        ? `<div><span>${sw('#00A87A')}${escHtml(ourBrand)}:</span><b>${fmtNum1(pt.our_promo_share_pct)}%</b></div>`
        : '';
      return `
        <div class="mkt-tip-hd"><b>${escHtml(formatAxisDateLabel(pt.period))}</b></div>
        <div class="mkt-tip-rows">
          <div><span>${sw(barColor)}Доля промо (рынок):</span><b>${fmtNum1(pt.promo_share_pct)}%</b></div>
          <div><span>Ср. глубина скидки:</span><b>-${fmtNum1(pt.avg_discount_pct)}%</b></div>
          ${ourRow}
        </div>
      `;
    });
    svg.appendChild(g);

    if (i % labelEvery === 0 || i === trend.length - 1) {
      const anchor = i === 0 ? 'start' : (i === trend.length - 1 ? 'end' : 'middle');
      svg.appendChild(svgEl('text', {
        x: cx, y: mt + ph + 17, 'text-anchor': anchor,
        fill: th.muted, 'font-size': '10', 'font-family': FONT_MONO
      }, formatAxisDateLabel(pt.period)));
    }
  });

  if (ourPts.length >= 2) {
    const d = ourPts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    svg.appendChild(svgEl('path', {
      d, fill: 'none', stroke: '#00A87A', 'stroke-width': 2.2,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none'
    }));
    ourPts.forEach(([x, y]) => {
      svg.appendChild(svgEl('circle', {
        cx: x, cy: y, r: 3.2, fill: '#00A87A', stroke: th.pointStroke, 'stroke-width': 1.4,
        'pointer-events': 'none'
      }));
    });
  }

  // Crisp 50% threshold dashed line + surface pill on top of bars
  const y50 = yPos(50);
  svg.appendChild(svgEl('line', {
    x1: ml, y1: y50, x2: ml + pw, y2: y50,
    stroke: isDark ? 'rgba(255,145,102,0.85)' : 'rgba(184,58,8,0.75)',
    'stroke-width': 1.25, 'stroke-dasharray': '4 3', 'pointer-events': 'none'
  }));
  const pillW = 62;
  const pillH = 16;
  const pillX = ml + pw - pillW - 4;
  const pillY = y50 - pillH / 2;
  svg.appendChild(svgEl('rect', {
    x: pillX, y: pillY, width: pillW, height: pillH, rx: 4,
    fill: isDark ? '#1A1E26' : '#FFFFFF', 'fill-opacity': '0.94',
    stroke: isDark ? 'rgba(255,145,102,0.6)' : 'rgba(154,46,5,0.4)', 'stroke-width': 1,
    'pointer-events': 'none'
  }));
  svg.appendChild(svgEl('text', {
    x: pillX + pillW / 2, y: y50 + 3.5, 'text-anchor': 'middle',
    fill: isDark ? '#FFB390' : '#9A2E05', 'font-size': '9.5', 'font-weight': '650', 'font-family': FONT_SANS,
    'pointer-events': 'none'
  }, 'Порог 50%'));

  svg.appendChild(svgEl('text', {
    x: ml + pw / 2, y: mt + ph + 36, 'text-anchor': 'middle',
    fill: th.muted, 'font-size': '10.5', 'font-family': FONT_SANS
  }, 'Период'));

  const ptLeg = [{ label: 'Рынок (промо %)', color: '#F26A3D' }];
  if (ourBrand && trend.some((p) => p.our_promo_share_pct !== null && p.our_promo_share_pct !== undefined)) {
    ptLeg.push({ label: ourBrand, color: '#00A87A', line: true });
  }
  drawBottomLegend(svg, ptLeg, ml, h - 8, th, pw);
}

/* ==========================================================================
   4. Unit Price Curve (Price per kg / l / pcs vs Pack Size — PPA Step Discount)
   ========================================================================== */
export function renderUnitPriceCurveChart(container, curve, {
  isDark = false,
  normPriceLabel = '₽/шт',
  ourBrand = ''
} = {}) {
  if (!container) return;
  if (!curve || !curve.length) {
    container.textContent = 'Нет распознанных фасовок для кривой удельной цены.';
    return;
  }

  const th = getChartTheme(isDark);
  const { svg, w, h } = clearAndMeasure(container, 640, 274, 'sparkle_market_unit_price_curve', isDark);
  const ml = 62;
  const mr = 20;
  const mt = 20;
  const mb = 74;
  const pw = w - ml - mr;
  const ph = h - mt - mb;

  const vals = [];
  curve.forEach((p) => {
    if (p.market_unit_price > 0) vals.push(p.market_unit_price);
    if (p.top3_unit_price > 0) vals.push(p.top3_unit_price);
    if (p.our_unit_price > 0) vals.push(p.our_unit_price);
  });
  const rawMax = Math.max(1, ...vals);
  const maxY = rawMax * 1.18;
  const minY = Math.max(0, Math.min(...vals) * 0.72);
  const ticks = niceTicks(minY, maxY, 4).slice();
  if (ticks.length && ticks[ticks.length - 1] < rawMax * 1.12) {
    const step = ticks.length > 1 ? (ticks[1] - ticks[0]) : Math.max(1, ticks[0] * 0.25);
    ticks.push(ticks[ticks.length - 1] + step);
  }
  const yLo = ticks[0];
  const yHi = ticks[ticks.length - 1];
  const yPos = (v) => mt + ph - ((v - yLo) / Math.max(1e-6, yHi - yLo)) * ph;

  for (const tv of ticks) {
    const y = yPos(tv);
    svg.appendChild(svgEl('line', {
      x1: ml, y1: y, x2: ml + pw, y2: y,
      stroke: tv === yLo ? th.zero : th.grid,
      'stroke-width': tv === yLo ? 1 : 0.75,
      'stroke-dasharray': tv === yLo ? '' : '2,3'
    }));
    svg.appendChild(svgEl('text', {
      x: ml - 8, y: y + 3.5, 'text-anchor': 'end',
      fill: th.muted, 'font-size': '10.5', 'font-family': FONT_MONO
    }, fmtCompactAxis(tv, 'auto')));
  }

  drawYAxisTitle(svg, `Удельная цена (${normPriceLabel})`, 15, mt + ph / 2, th);

  const xPos = (i) => (curve.length === 1 ? ml + pw / 2 : ml + (i / (curve.length - 1)) * pw * 0.84 + pw * 0.08);

  const drawSeries = (getter, color, dash = false) => {
    const pts = [];
    curve.forEach((p, i) => {
      const v = getter(p);
      if (Number.isFinite(v) && v > 0) pts.push([xPos(i), yPos(v), p, v]);
    });
    if (pts.length >= 2) {
      const d = pts.map((pt, idx) => `${idx === 0 ? 'M' : 'L'}${pt[0].toFixed(1)},${pt[1].toFixed(1)}`).join(' ');
      svg.appendChild(svgEl('path', {
        d, fill: 'none', stroke: color, 'stroke-width': dash ? 1.8 : 2.4,
        'stroke-dasharray': dash ? '5,3' : '', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        'pointer-events': 'none'
      }));
    }
    return pts;
  };

  drawSeries((p) => p.top3_unit_price, '#F26A3D', true);
  drawSeries((p) => p.market_unit_price, '#4F46E5', false);
  if (ourBrand) drawSeries((p) => p.our_unit_price, '#00A87A', false);

  const sliceW = curve.length === 1 ? pw : (pw * 0.84) / Math.max(1, curve.length - 1);

  curve.forEach((p, i) => {
    const x = xPos(i);
    const g = svgEl('g', { class: 'mkt-pt-col', style: 'cursor:crosshair' });

    // Interactive vertical crosshair
    g.appendChild(svgEl('line', {
      class: 'mkt-crosshair',
      x1: x, y1: mt, x2: x, y2: mt + ph,
      stroke: th.zero, 'stroke-width': 1, 'stroke-dasharray': '3,3'
    }));

    if (p.market_unit_price > 0) {
      const y = yPos(p.market_unit_price);
      const sharePct = Number(p.sales_share_pct ?? p.share_pct ?? 0);
      const r = Math.max(4.5, Math.min(9, 4 + Math.sqrt(Math.max(0, sharePct)) * 0.8));
      g.appendChild(svgEl('circle', {
        class: 'mkt-pt-halo',
        cx: x, cy: y, r: r + 5,
        fill: 'rgba(79,70,229,0.18)'
      }));
      g.appendChild(svgEl('circle', {
        cx: x, cy: y, r, fill: '#4F46E5', stroke: th.pointStroke, 'stroke-width': 1.8
      }));
      svg.appendChild(svgEl('text', {
        x, y: Math.max(mt + 11, y - r - 6), 'text-anchor': 'middle',
        fill: th.text, 'font-size': '10.5', 'font-weight': '600', 'font-family': FONT_MONO,
        'pointer-events': 'none'
      }, fmtNum1(p.market_unit_price)));
    }

    if (ourBrand && p.our_unit_price > 0) {
      const yOur = yPos(p.our_unit_price);
      g.appendChild(svgEl('circle', {
        class: 'mkt-pt-halo',
        cx: x, cy: yOur, r: 9.5,
        fill: 'rgba(0,168,122,0.22)'
      }));
      g.appendChild(svgEl('circle', {
        cx: x, cy: yOur, r: 5, fill: '#00A87A', stroke: th.pointStroke, 'stroke-width': 1.8
      }));
    }

    g.appendChild(svgEl('rect', {
      x: x - sliceW / 2, y: mt, width: sliceW, height: ph, fill: 'transparent'
    }));

    attachHover(g, () => {
      const disc = p.volume_discount_pct !== null && p.volume_discount_pct !== undefined
        ? `<div><span>Скидка за объём к базе:</span><b>${p.volume_discount_pct >= 0 ? '-' : '+'}${fmtNum1(Math.abs(p.volume_discount_pct))}%</b></div>`
        : '';
      const ourRow = (ourBrand && p.our_unit_price > 0)
        ? `<div><span>${sw('#00A87A')}${escHtml(ourBrand)}:</span><b>${fmtNum1(p.our_unit_price)} ${escHtml(normPriceLabel)}</b></div>`
        : '';
      return `
        <div class="mkt-tip-hd"><b>Фасовка ${escHtml(p.pack_label)}</b></div>
        <div class="mkt-tip-rows">
          <div><span>${sw('#4F46E5')}Рынок (взвеш.):</span><b>${fmtNum1(p.market_unit_price)} ${escHtml(normPriceLabel)}</b></div>
          <div><span>${sw('#F26A3D')}Топ-3 бренда:</span><b>${fmtNum1(p.top3_unit_price)} ${escHtml(normPriceLabel)}</b></div>
          ${ourRow}
          <div><span>Доля фасовки:</span><b>${fmtNum1(Number(p.sales_share_pct ?? p.share_pct ?? 0))}% (${p.sku_count} SKU)</b></div>
          ${disc}
        </div>
      `;
    });

    svg.appendChild(g);

    // X labels + volume discount badge underneath
    svg.appendChild(svgEl('text', {
      x, y: mt + ph + 17, 'text-anchor': 'middle',
      fill: th.text, 'font-size': '10.5', 'font-weight': '600', 'font-family': FONT_MONO
    }, p.pack_label));
    if (p.volume_discount_pct !== null && p.volume_discount_pct !== undefined && Math.abs(p.volume_discount_pct) >= 1) {
      svg.appendChild(svgEl('text', {
        x, y: mt + ph + 31, 'text-anchor': 'middle',
        fill: p.volume_discount_pct > 0 ? (isDark ? '#34D399' : '#0F7652') : th.muted,
        'font-size': '9.5', 'font-family': FONT_MONO
      }, `${p.volume_discount_pct > 0 ? '-' : '+'}${Math.round(Math.abs(p.volume_discount_pct))}%`));
    }
  });

  svg.appendChild(svgEl('text', {
    x: ml + pw / 2, y: mt + ph + 48, 'text-anchor': 'middle',
    fill: th.muted, 'font-size': '10.5', 'font-family': FONT_SANS
  }, 'Размер фасовки (скидка за объём)'));

  const leg = [
    { label: 'Рынок (взвеш.)', color: '#4F46E5', line: true },
    { label: 'Топ-3 бренда', color: '#F26A3D', line: true, dash: true }
  ];
  if (ourBrand && curve.some((p) => p.our_unit_price > 0)) {
    leg.push({ label: ourBrand, color: '#00A87A', dot: true });
  }
  drawBottomLegend(svg, leg, ml, h - 8, th, pw);
}

/* ==========================================================================
   5. Base vs Promo Price Dynamics & Discount Depth Over Time (Tab 3)
   ========================================================================== */
export function renderPriceDynamicsChart(container, dynamics, {
  isDark = false,
  ourBrand = ''
} = {}) {
  if (!container) return;
  if (!dynamics || dynamics.length < 2) {
    container.textContent = 'Нужно не менее 2 периодов для графика ценовой динамики.';
    return;
  }

  const th = getChartTheme(isDark);
  const { svg, w, h } = clearAndMeasure(container, 580, 276, 'sparkle_market_price_dynamics', isDark);
  const ml = 68;
  const mr = 58;
  const mt = 14;
  const mb = 60;
  const pw = w - ml - mr;
  const ph = h - mt - mb;

  const vals = [];
  dynamics.forEach((d) => {
    if (d.base_price > 0) vals.push(d.base_price);
    if (d.promo_price > 0) vals.push(d.promo_price);
    if (ourBrand && d.our_avg_price > 0) vals.push(d.our_avg_price);
  });
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const rawLo = minV * 0.88;
  const rawHi = maxV * 1.08;
  const ticks = niceTicks(rawLo, rawHi, 4);
  const yLo = Math.min(ticks[0], rawLo);
  const yHi = Math.max(ticks[ticks.length - 1], rawHi);
  const yPos = (v) => mt + ph - ((v - yLo) / Math.max(1e-6, yHi - yLo)) * ph;
  const xPos = (i) => ml + (i / (dynamics.length - 1)) * pw;
  const useFracY = yHi < 20;

  for (const tv of ticks) {
    const y = yPos(tv);
    svg.appendChild(svgEl('line', {
      x1: ml, y1: y, x2: ml + pw, y2: y,
      stroke: tv === ticks[0] ? th.zero : th.grid,
      'stroke-width': tv === ticks[0] ? 1 : 0.75,
      'stroke-dasharray': tv === ticks[0] ? '' : '2,3'
    }));
    svg.appendChild(svgEl('text', {
      x: ml - 8, y: y + 3.5, 'text-anchor': 'end',
      fill: th.muted, 'font-size': '10.5', 'font-family': FONT_MONO
    }, useFracY ? fmtNum1(tv) : Math.round(tv).toLocaleString('ru-RU')));
  }

  drawYAxisTitle(svg, 'Цена, ₽', 13, mt + ph / 2, th);

  // Shaded corridor between Base and Promo (visualizes discount depth)
  const areaTop = dynamics.map((d, i) => `${xPos(i).toFixed(1)},${yPos(d.base_price).toFixed(1)}`).join(' L');
  const areaBot = dynamics.slice().reverse().map((d, ri) => {
    const i = dynamics.length - 1 - ri;
    return `${xPos(i).toFixed(1)},${yPos(d.promo_price).toFixed(1)}`;
  }).join(' L');
  svg.appendChild(svgEl('path', {
    d: `M${areaTop} L${areaBot} Z`,
    fill: isDark ? 'rgba(242,106,61,0.16)' : 'rgba(242,106,61,0.14)',
    'pointer-events': 'none'
  }));

  const drawLine = (getter, color, dash = false) => {
    const pts = [];
    dynamics.forEach((d, i) => {
      const v = getter(d);
      if (Number.isFinite(v) && v > 0) pts.push([xPos(i), yPos(v), v]);
    });
    if (pts.length >= 2) {
      const pathD = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      svg.appendChild(svgEl('path', {
        d: pathD, fill: 'none', stroke: color, 'stroke-width': dash ? 2.2 : 2.75,
        'stroke-dasharray': dash ? '5,3' : '', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        'pointer-events': 'none'
      }));
      const last = pts[pts.length - 1];
      svg.appendChild(svgEl('circle', {
        cx: last[0], cy: last[1], r: 4,
        fill: color, stroke: th.pointStroke, 'stroke-width': 1.5, 'pointer-events': 'none'
      }));
      svg.appendChild(svgEl('text', {
        x: last[0] + 7, y: last[1] + 3.5, 'text-anchor': 'start',
        fill: color, 'font-size': '10.5', 'font-weight': '650', 'font-family': FONT_MONO,
        'pointer-events': 'none'
      }, fmtPrice(last[2])));
    }
  };

  drawLine((d) => d.base_price, '#4F46E5', false);
  drawLine((d) => d.promo_price, '#F26A3D', false);
  if (ourBrand) drawLine((d) => d.our_avg_price, '#00A87A', true);

  const maxTicks = Math.max(3, Math.floor(pw / 82));
  const tickIndices = [];
  for (let k = 0; k < maxTicks; k++) {
    const idx = Math.round((k * (dynamics.length - 1)) / Math.max(1, maxTicks - 1));
    if (!tickIndices.length || idx > tickIndices[tickIndices.length - 1]) {
      tickIndices.push(idx);
    }
  }
  const tickSet = new Set(tickIndices);
  const sliceW = pw / Math.max(1, dynamics.length - 1);

  dynamics.forEach((d, i) => {
    const cx = xPos(i);
    if (tickSet.has(i)) {
      const anchor = i === 0 ? 'start' : (i === dynamics.length - 1 ? 'end' : 'middle');
      svg.appendChild(svgEl('text', {
        x: cx, y: mt + ph + 17, 'text-anchor': anchor,
        fill: th.muted, 'font-size': '10', 'font-family': FONT_MONO
      }, formatAxisDateLabel(d.period)));
    }

    const g = svgEl('g', { class: 'mkt-pt-col', style: 'cursor:crosshair' });
    g.appendChild(svgEl('line', {
      class: 'mkt-crosshair',
      x1: cx, y1: mt, x2: cx, y2: mt + ph,
      stroke: th.zero, 'stroke-width': 1, 'stroke-dasharray': '3,3'
    }));
    if (d.base_price > 0) {
      g.appendChild(svgEl('circle', {
        class: 'mkt-pt-halo',
        cx, cy: yPos(d.base_price), r: 4.5,
        fill: '#4F46E5', stroke: th.pointStroke, 'stroke-width': 1.6
      }));
    }
    if (d.promo_price > 0) {
      g.appendChild(svgEl('circle', {
        class: 'mkt-pt-halo',
        cx, cy: yPos(d.promo_price), r: 4.5,
        fill: '#F26A3D', stroke: th.pointStroke, 'stroke-width': 1.6
      }));
    }
    if (ourBrand && d.our_avg_price > 0) {
      g.appendChild(svgEl('circle', {
        class: 'mkt-pt-halo',
        cx, cy: yPos(d.our_avg_price), r: 4.5,
        fill: '#00A87A', stroke: th.pointStroke, 'stroke-width': 1.6
      }));
    }
    g.appendChild(svgEl('rect', {
      x: cx - sliceW / 2, y: mt, width: sliceW, height: ph, fill: 'transparent'
    }));

    attachHover(g, () => {
      const ourRow = ourBrand && d.our_avg_price > 0
        ? `<div><span>${sw('#00A87A')}${escHtml(ourBrand)} (ср.):</span><b>${fmtPrice(d.our_avg_price)}${d.our_price_index ? ` (PI ${d.our_price_index.toFixed(2).replace('.', ',')})` : ''}</b></div>`
        : '';
      return `
        <div class="mkt-tip-hd"><b>${escHtml(formatAxisDateLabel(d.period))}</b></div>
        <div class="mkt-tip-rows">
          <div><span>${sw('#4F46E5')}Базовая цена:</span><b>${fmtPrice(d.base_price)}</b></div>
          <div><span>${sw('#F26A3D')}Промо-цена:</span><b>${fmtPrice(d.promo_price)}</b></div>
          <div><span>Средняя (факт):</span><b>${fmtPrice(d.avg_price)}</b></div>
          <div><span>Глубина скидки:</span><b>${d.discount_pct > 0.05 ? `-${fmtNum1(d.discount_pct)}%` : '0%'}</b></div>
          ${ourRow}
        </div>
      `;
    });
    svg.appendChild(g);
  });

  svg.appendChild(svgEl('text', {
    x: ml + pw / 2, y: mt + ph + 36, 'text-anchor': 'middle',
    fill: th.muted, 'font-size': '10.5', 'font-family': FONT_SANS
  }, 'Период'));

  const leg = [
    { label: 'Базовая', color: '#4F46E5', line: true },
    { label: 'Промо', color: '#F26A3D', line: true }
  ];
  if (ourBrand && dynamics.some((d) => d.our_avg_price > 0)) {
    leg.push({ label: `${ourBrand} (ср.)`, color: '#00A87A', line: true, dash: true });
  }
  drawBottomLegend(svg, leg, ml, h - 8, th, pw);
}
