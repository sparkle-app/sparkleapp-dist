/**
 * Strategic Framework View (#framework):
 * Focus Stepper, Full Diagram View, and Interactive Slide Zoom Dialog.
 */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function initFrameworkView({ setupTabs } = {}) {
  let activeFwPh = 0;

  function setPh(k) {
    activeFwPh = k;
    const fwSec = $('section[data-v="framework"]');
    const isAll = fwSec?.getAttribute('data-fw-view') === 'all';
    const tabs = $$('#phs [role="tab"]');
    const panels = $$('[data-fw-panel]');
    tabs.forEach((btn, i) => {
      const active = i === k;
      btn.setAttribute('aria-selected', String(active));
      btn.tabIndex = active ? 0 : -1;
      if (active && !isAll) {
        btn.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
    panels.forEach((panel, i) => {
      const active = isAll || i === k;
      if (active) {
        panel.removeAttribute('hidden');
      } else {
        panel.setAttribute('hidden', 'until-found');
      }
    });
  }

  function setFwViewMode(mode) {
    const fwSec = $('section[data-v="framework"]');
    if (!fwSec) return;
    const next = (mode === 'all' || mode === 'slide') ? mode : 'step';
    fwSec.setAttribute('data-fw-view', next);
    $$('[data-fw-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.getAttribute('data-fw-mode') === next));
    });
    const slideView = $('#fw-slide-view');
    if (slideView) slideView.hidden = next !== 'slide';
    $$('.fw-phase-banner', fwSec).forEach((banner) => {
      if (next === 'all') {
        banner.removeAttribute('aria-hidden');
      } else {
        banner.setAttribute('aria-hidden', 'true');
      }
    });
    if (next !== 'slide') setPh(activeFwPh);
  }

  const fwSlideDlg = $('#fw-slide-dlg');
  const fwSlideFrame = $('#fw-slide-frame');
  const fwSlideViewport = $('#fw-slide-viewport');
  const fwSlideImg = $('#fw-slide-img');
  const fwZoomPct = $('#fw-zoom-pct');
  const fwZoomReset = $('#fw-zoom-reset');

  let fwScale = 1;
  let fwTx = 0;
  let fwTy = 0;
  let fwDragging = false;
  let fwDragStartX = 0;
  let fwDragStartY = 0;
  let fwDragOriginX = 0;
  let fwDragOriginY = 0;

  function applyFwSlideTransform() {
    if (fwSlideImg) {
      fwSlideImg.style.transform = `translate(${fwTx}px, ${fwTy}px) scale(${fwScale})`;
    }
    if (fwZoomPct) {
      fwZoomPct.textContent = `${Math.round(fwScale * 100)}%`;
    }
  }

  function resetFwSlideTransform() {
    fwScale = 1;
    fwTx = 0;
    fwTy = 0;
    applyFwSlideTransform();
  }

  function isSafeSlideSrc(raw) {
    const s = String(raw || '').trim();
    if (!s) return false;
    if (s.startsWith('images/') || s.startsWith('./images/') || s.startsWith('assets/') || s.startsWith('blob:')) return true;
    return /^data:image\/(?:png|jpeg|webp);base64,/i.test(s);
  }

  function openFwSlideDialog(customSrc = '', customTitle = '') {
    if (!fwSlideDlg) return;
    const img = $('#fw-slide-img');
    const hdTitle = $('.fw-slide-dlg-hd > span', fwSlideDlg);
    const dlLink = $('.fw-slide-dlg-hd a[download]', fwSlideDlg);
    const src = isSafeSlideSrc(customSrc) ? customSrc : 'images/sts_strategy_analytics_framework.png';
    const title = customTitle || 'Фреймворк стратегической аналитики';
    if (img) {
      img.src = src;
      img.alt = title;
    }
    if (hdTitle) hdTitle.textContent = title;
    if (dlLink) {
      dlLink.href = src;
      dlLink.download = `${title.replace(/[\\/:*?"<>|\x00-\x1F]/g, '_')}.png`;
    }
    resetFwSlideTransform();
    fwSlideDlg.returnValue = '';
    fwSlideDlg.showModal();
  }

  fwSlideDlg?.addEventListener('close', () => {
    fwSlideDlg.returnValue = '';
  });

  fwSlideFrame?.addEventListener('click', () => openFwSlideDialog());
  fwSlideFrame?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openFwSlideDialog();
    }
  });
  $('#fw-slide-dlg-close')?.addEventListener('click', () => fwSlideDlg?.close());
  fwZoomReset?.addEventListener('click', resetFwSlideTransform);

  fwSlideViewport?.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    const nextScale = Math.max(0.5, Math.min(4, fwScale * factor));
    if (nextScale === fwScale) return;
    const rect = fwSlideViewport.getBoundingClientRect();
    const cx = e.clientX - (rect.left + rect.width / 2);
    const cy = e.clientY - (rect.top + rect.height / 2);
    const ratio = nextScale / fwScale;
    fwTx = cx - (cx - fwTx) * ratio;
    fwTy = cy - (cy - fwTy) * ratio;
    fwScale = nextScale;
    applyFwSlideTransform();
  }, { passive: false });

  fwSlideViewport?.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    fwDragging = true;
    fwDragStartX = e.clientX;
    fwDragStartY = e.clientY;
    fwDragOriginX = fwTx;
    fwDragOriginY = fwTy;
    fwSlideViewport.classList.add('is-dragging');
    fwSlideViewport.setPointerCapture(e.pointerId);
  });

  fwSlideViewport?.addEventListener('pointermove', (e) => {
    if (!fwDragging) return;
    fwTx = fwDragOriginX + (e.clientX - fwDragStartX);
    fwTy = fwDragOriginY + (e.clientY - fwDragStartY);
    applyFwSlideTransform();
  });

  const endFwDrag = (e) => {
    if (!fwDragging) return;
    fwDragging = false;
    fwSlideViewport?.classList.remove('is-dragging');
    try { fwSlideViewport?.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };

  fwSlideViewport?.addEventListener('pointerup', endFwDrag);
  fwSlideViewport?.addEventListener('pointercancel', endFwDrag);
  fwSlideViewport?.addEventListener('dblclick', resetFwSlideTransform);

  $$('[data-fw-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setFwViewMode(btn.getAttribute('data-fw-mode')));
  });

  $$('[data-fw-jump]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Number(btn.getAttribute('data-fw-jump'));
      if (!Number.isInteger(target)) return;
      setPh(target);
      const fwSec = $('section[data-v="framework"]');
      const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
      if (fwSec && fwSec.getAttribute('data-fw-view') === 'step') {
        $('#phs')?.scrollIntoView({ behavior, block: 'nearest' });
      } else if (fwSec && fwSec.getAttribute('data-fw-view') === 'all') {
        $$('[data-fw-panel]', fwSec)[target]?.scrollIntoView({ behavior, block: 'start' });
      }
    });
  });

  $$('[data-fw-panel]').forEach((panel, i) => {
    panel.addEventListener('beforematch', () => setPh(i));
  });

  if ($('#phs') && typeof setupTabs === 'function') {
    setupTabs($('#phs'), setPh)(0);
  }

  return { openFwSlideDialog, setPh, setFwViewMode };
}
