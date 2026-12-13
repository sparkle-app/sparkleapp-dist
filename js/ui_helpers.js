/**
 * Shared UI / DOM / Security / Download helpers for Sparkle App.
 */

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

export function setSafeHtml(el, html) {
  if (!el) return;
  if (!html) {
    el.replaceChildren();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const frag = range.createContextualFragment(String(html));
  frag.querySelectorAll('script,iframe,object,embed').forEach((n) => n.remove());
  frag.querySelectorAll('*').forEach((n) => {
    for (const attr of [...n.attributes]) {
      if (/^on/i.test(attr.name)) {
        n.removeAttribute(attr.name);
      } else if ((attr.name === 'href' || attr.name === 'src') && /^\s*javascript:/i.test(attr.value)) {
        n.removeAttribute(attr.name);
      }
    }
  });
  el.replaceChildren(frag);
}

export function closePopupMenu(trigger, menu, restoreFocus = false) {
  if (!menu) return;
  if (typeof menu.hidePopover === 'function' && menu.matches(':popover-open')) {
    menu.hidePopover();
  } else {
    menu.classList.remove(':popover-open');
    trigger?.setAttribute('aria-expanded', 'false');
  }
  if (restoreFocus && trigger) {
    try { trigger.focus({ focusVisible: false }); } catch { trigger.focus(); }
  }
}

export function positionPopupMenuFallback(trigger, menu) {
  if (!menu || !trigger) return;
  if (CSS.supports && CSS.supports('position-area: block-end')) return;
  const r = trigger.getBoundingClientRect();
  const mw = menu.offsetWidth || 210;
  const mh = menu.offsetHeight || 130;
  const left = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
  const top = (r.bottom + 6 + mh > window.innerHeight) ? Math.max(8, r.top - mh - 6) : (r.bottom + 6);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

export function setupPopupMenu(trigger, menu) {
  if (!trigger || !menu) return;
  const group = menu.querySelector('[focusgroup~="menu"]');

  menu.addEventListener('toggle', (e) => {
    const isOpen = e.newState === 'open';
    trigger.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) {
      positionPopupMenuFallback(trigger, menu);
    }
  });

  if (!('commandForElement' in HTMLButtonElement.prototype) || !Object.hasOwn(HTMLElement.prototype, 'popover')) {
    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      if (Object.hasOwn(HTMLElement.prototype, 'popover')) {
        if (menu.matches(':popover-open')) {
          menu.hidePopover();
        } else {
          try { menu.showPopover({ source: trigger }); } catch { menu.showPopover(); }
        }
      } else {
        const nextOpen = !menu.classList.contains(':popover-open');
        menu.classList.toggle(':popover-open', nextOpen);
        trigger.setAttribute('aria-expanded', String(nextOpen));
        if (nextOpen) positionPopupMenuFallback(trigger, menu);
      }
    });
  }

  if (group && !('focusGroup' in HTMLElement.prototype)) {
    group.setAttribute('role', 'menu');
    group.querySelectorAll('button:not([role])').forEach((item) => {
      item.setAttribute('role', 'menuitem');
    });
    group.addEventListener('keydown', (event) => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = [...group.querySelectorAll('button')].filter((i) => !i.disabled);
      const current = items.indexOf(document.activeElement);
      if (current < 0) return;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
      event.preventDefault();
      event.stopImmediatePropagation();
      items[next].focus({ preventScroll: true });
    }, true);
  }

  trigger.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const isOpen = menu.matches?.(':popover-open') || menu.classList.contains(':popover-open');
      if (!isOpen) trigger.click();
      setTimeout(() => menu.querySelector('button')?.focus(), 0);
    }
  });
}

export function downloadBlob(content, filename, mime) {
  const safeName = String(filename || 'export').replace(/[\\/:*?"<>|\x00-\x1F]/g, '_');
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
