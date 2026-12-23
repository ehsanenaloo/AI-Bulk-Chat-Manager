/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/*
  Checkbox overlay for the chat rows.

  Each chat row gets one native checkbox, appended to the row's positioned container and shown over
  space reserved with padding. The site's own children are never moved or re-parented: external DOM
  surgery on framework-managed nodes makes React throw NotFoundError when it next reconciles. The
  chat link itself is left alone, because sites rely on it: ChatGPT's link is only the title text and
  stretches a ::before overlay over the whole row, which only works while the link is not positioned.
  While selecting, a click on the row toggles its checkbox instead of opening the chat.
*/
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  const CHECKBOX_ATTR = 'data-abcm-checkbox';
  const WRAP_ATTR = 'data-abcm-wrap';
  const RESERVED_PX = 26; // room kept at the start of the row for the checkbox
  const handlers = new WeakMap(); // anchor -> click listener
  const boxOwners = new WeakMap(); // checkbox -> { id, anchor }

  const PAGE_CSS = `
    [data-abcm-selected]{background-color:rgba(14,124,149,.16)!important;outline:1px solid rgba(14,124,149,.55)!important;outline-offset:-1px}
    [data-abcm-retired]{display:none!important}
  `;

  /** Adds the small page-level stylesheet (selected-row tint, retired rows) once. */
  function ensurePageStyles() {
    if (g.document.getElementById('abcm-page-style') || g.__abcmPageSheet) return;
    try {
      const sheet = new g.CSSStyleSheet();
      sheet.replaceSync(PAGE_CSS);
      g.document.adoptedStyleSheets = [...g.document.adoptedStyleSheets, sheet];
      g.__abcmPageSheet = sheet;
      return;
    } catch (_) { /* constructable stylesheets unavailable: use a <style> element */ }
    const style = g.document.createElement('style');
    style.id = 'abcm-page-style';
    style.textContent = PAGE_CSS;
    (g.document.head || g.document.documentElement).appendChild(style);
  }

  /*
   * The box. Sites restyle form controls (ChatGPT sets appearance:none, which leaves an invisible
   * box), and a native checkbox looks different on every site and OS. So the visible box is drawn by
   * the extension, entirely with inline !important styles that no site stylesheet can override, and
   * it is the same on ChatGPT, Claude, Gemini and Grok: an 18px rounded square, a grey border when
   * empty, the teal fill with a white tick when selected. The real <input type="checkbox"> stays on
   * top of it, invisible and larger (28px) for the pointer, the keyboard and screen readers.
   */
  const BOX = { size: 18, hit: 28, border: '#7a8e98', fill: '#0e7c95', ring: '#3fc4de', locked: '#5b6b74' };

  function important(el, rules) {
    for (const [name, value] of Object.entries(rules)) el.style.setProperty(name, value, 'important');
  }

  function buildBox(anchor) {
    const doc = g.document;
    const wrap = doc.createElement('span');
    wrap.setAttribute(WRAP_ATTR, '1');
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.setAttribute(CHECKBOX_ATTR, '1');
    const tick = ABCM.icons.icon('check');
    tick.setAttribute('data-abcm-tick', '1');
    const lock = ABCM.icons.icon('lock');
    lock.setAttribute('data-abcm-lock', '1');
    wrap.append(input, tick, lock);
    input.addEventListener('click', (event) => onCheckboxClick(event, anchor));
    const refocus = () => {
      let visible = false;
      try { visible = input.matches(':focus-visible'); } catch (_) { visible = false; }
      wrap.dataset.focus = visible && doc.activeElement === input ? '1' : '';
      paint(input);
    };
    input.addEventListener('focus', refocus);
    input.addEventListener('blur', refocus);
    return wrap;
  }

  function styleBox(wrap) {
    const input = wrap.querySelector(`[${CHECKBOX_ATTR}]`);
    const tick = wrap.querySelector('[data-abcm-tick]');
    important(wrap, {
      position: 'absolute', 'inset-inline-start': '8px', 'inset-block-start': '50%', transform: 'translateY(-50%)',
      display: 'block', width: `${BOX.size}px`, height: `${BOX.size}px`, 'box-sizing': 'border-box', margin: '0', padding: '0',
      'border-width': '2px', 'border-style': 'solid', 'border-radius': '5px', 'z-index': '5', opacity: '1', visibility: 'visible',
      'pointer-events': 'none', 'clip-path': 'none', 'line-height': '0'
    });
    important(input, {
      appearance: 'none', '-webkit-appearance': 'none', position: 'absolute',
      'inset-inline-start': `${(BOX.size - BOX.hit) / 2 - 2}px`, 'inset-block-start': `${(BOX.size - BOX.hit) / 2 - 2}px`,
      width: `${BOX.hit}px`, height: `${BOX.hit}px`, margin: '0', padding: '0', border: '0', opacity: '0', display: 'block',
      visibility: 'visible', 'pointer-events': 'auto', cursor: 'pointer', 'z-index': '1', background: 'transparent', 'clip-path': 'none'
    });
    important(tick, {
      position: 'absolute', 'inset-inline-start': '0', 'inset-block-start': '0', width: '100%', height: '100%', display: 'none',
      fill: 'none', stroke: '#ffffff', 'stroke-width': '3.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none'
    });
    const lock = wrap.querySelector('[data-abcm-lock]');
    if (lock) {
      important(lock, {
        position: 'absolute', 'inset-inline-start': '1px', 'inset-block-start': '1px', width: '12px', height: '12px', display: 'none',
        fill: 'none', stroke: '#ffffff', 'stroke-width': '2.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'pointer-events': 'none'
      });
    }
    paint(input);
  }

  /** Redraws one box from its input's state (checked, keyboard focus). */
  function paint(input) {
    const wrap = input?.parentElement;
    if (!wrap || !wrap.hasAttribute(WRAP_ATTR)) return;
    const on = !!input.checked;
    const locked = wrap.hasAttribute('data-abcm-locked');
    const fill = locked ? BOX.locked : on ? BOX.fill : '';
    important(wrap, {
      'background-color': fill || 'transparent',
      'border-color': fill || BOX.border,
      outline: wrap.dataset.focus ? `2px solid ${BOX.ring}` : 'none',
      'outline-offset': '2px'
    });
    const tick = wrap.querySelector('[data-abcm-tick]');
    if (tick) tick.style.setProperty('display', on && !locked ? 'block' : 'none', 'important');
    wrap.querySelector('[data-abcm-lock]')?.style.setProperty('display', locked ? 'block' : 'none', 'important');
  }

  /**
   * The element the checkbox lives in: the nearest ancestor of the chat link (up to its row) that is
   * already positioned, so nothing about the site's layout has to change; otherwise the row itself. A link that is
   * its own row (DeepSeek) holds its checkbox itself: anything above it belongs to other chats too.
   */
  function hostFor(anchor) {
    const row = ABCM.dom.rowOf(anchor) || anchor;
    if (row === anchor && anchor.tagName === 'A') return anchor;
    for (let el = anchor.parentElement; el; el = el.parentElement) {
      if (el.tagName === 'TR') break; // a table row ignores padding: the cell is used below
      if (g.getComputedStyle(el).position !== 'static') return el;
      if (el === row) break;
    }
    // A table row ignores padding, so the box goes into the cell that holds the link.
    if (row.tagName === 'TR' || anchor.closest('tr') === row) return anchor.closest('td, th') || row;
    return row === anchor ? anchor.parentElement || anchor : row;
  }

  /** Where a row's checkbox goes and the styles that matter there. Reads only. */
  function measure(anchor) {
    const host = hostFor(anchor);
    const computed = host.dataset.abcmPad === undefined && g.getComputedStyle ? g.getComputedStyle(host) : null;
    return { row: ABCM.dom.rowOf(anchor) || anchor, host, fixed: computed?.position !== 'static', padding: parseFloat(computed?.paddingInlineStart) || 0 };
  }

  function reserveSpace({ host, fixed, padding }) {
    if (host.dataset.abcmPad !== undefined) return;
    if (!fixed) {
      host.style.position = 'relative';
      host.dataset.abcmPos = '1';
    }
    host.dataset.abcmPad = host.style.paddingInlineStart || '';
    host.style.paddingInlineStart = `${padding + RESERVED_PX}px`;
  }

  function releaseSpace(host) {
    if (host.dataset.abcmPad !== undefined) {
      host.style.paddingInlineStart = host.dataset.abcmPad;
      delete host.dataset.abcmPad;
    }
    if (host.dataset.abcmPos) {
      host.style.position = '';
      delete host.dataset.abcmPos;
    }
  }

  /** The checkbox's accessible name: "Select chat: <title>" in the current language. */
  function labelFor(anchor) {
    const base = ABCM.i18n.t(ABCM.state.isProtected(ABCM.dom.idFromElement(anchor)) ? 'page.protectedChat' : 'page.selectChat');
    const title = ABCM.dom.titleOf(anchor);
    return title ? `${base}: ${title}` : base;
  }

  /** Labels the checkboxes of these records again, or of all (the language may have changed). */
  function relabel(list = ABCM.state.ordered()) {
    list.forEach((record) => record.checkbox?.setAttribute('aria-label', labelFor(record.anchor)));
  }

  /** Shows a lock in place of the box for a protected chat. */
  function markProtected(input, anchor) {
    const locked = ABCM.state.isProtected(ABCM.dom.idFromElement(anchor));
    input.parentElement.toggleAttribute('data-abcm-locked', locked);
    if (locked) input.setAttribute('aria-disabled', 'true'); else input.removeAttribute('aria-disabled');
    input.setAttribute('aria-label', labelFor(anchor));
    paint(input);
  }

  /** The list of protected chats changed: they leave the selection and every box is drawn again. */
  function refreshProtected() {
    ABCM.state.dropProtected();
    g.document.querySelectorAll(`[${CHECKBOX_ATTR}]`).forEach((box) => {
      const owner = boxOwners.get(box);
      if (owner) markProtected(box, owner.anchor);
    });
  }

  /** Says why a click did not tick the chat. */
  function explain(id) {
    if (ABCM.state.isProtected(id)) ABCM.panel.toast(ABCM.i18n.t('toast.protectedChat'));
  }

  // Only real user input counts: a script on the site can dispatch clicks too, and must not be able to
  // build a selection for the user. (Tests clear ABCM.trustedOnly because jsdom events are never trusted.)
  const allowed = (event) => event.isTrusted || ABCM.trustedOnly === false;

  function onCheckboxClick(event, anchor) {
    event.stopPropagation();
    if (!allowed(event)) { event.preventDefault(); return; }
    const state = ABCM.state;
    const id = state.get(ABCM.dom.idFromElement(anchor))?.id || ABCM.dom.idFromElement(anchor);
    if (!id) return;
    const on = event.currentTarget.checked;
    if (event.shiftKey && state.lastChecked && on) state.selectRange(state.lastChecked, id);
    else state.setSelected(id, on);
    state.lastChecked = id;
    event.currentTarget.checked = state.isSelected(id);
    paint(event.currentTarget);
    if (on) explain(id);
  }

  /** Ticks or unticks the chat a box belongs to (a click the input shield took during a run). */
  function toggle(box) {
    const id = ABCM.dom.idFromElement(boxOwners.get(box)?.anchor);
    if (id) ABCM.state.setSelected(id, !ABCM.state.isSelected(id));
  }

  function onRowClick(event, anchor) {
    // Let the site's own buttons (the "..." menu, inputs) keep working.
    const target = event.target;
    if (target?.closest?.(`[${CHECKBOX_ATTR}]`)) return;
    // The row itself can be a button (Grok, Z.ai): only a control other than the row is the site's own.
    const control = target?.closest?.('button, [role="button"], [role="menuitem"], input, textarea, select');
    if (control && control !== anchor) return;
    event.preventDefault();
    event.stopPropagation();
    if (!allowed(event)) return;
    const state = ABCM.state;
    const id = ABCM.dom.idFromElement(anchor);
    if (!id) return;
    const on = !state.isSelected(id);
    if (event.shiftKey && state.lastChecked && on) state.selectRange(state.lastChecked, id);
    else state.setSelected(id, on);
    state.lastChecked = id;
    if (on) explain(id);
  }

  /**
   * Makes sure one wired checkbox exists inside the row and the registry knows about it. place: the row's measure(),
   * when a caller with many rows has read them all before the first change.
   */
  function attach(anchor, place = null) {
    const id = ABCM.dom.idFromElement(anchor);
    if (!id) return null;
    ensurePageStyles();

    const spot = place || measure(anchor);
    const { row, host } = spot;
    const found = row.querySelectorAll(`[${WRAP_ATTR}]`);
    let wrap = found[0] || null;
    found.forEach((extra, i) => { if (i > 0) extra.remove(); });
    if (!wrap) wrap = buildBox(anchor);
    const checkbox = wrap.querySelector(`[${CHECKBOX_ATTR}]`);
    if (wrap.parentElement !== host) {
      const previous = wrap.parentElement;
      host.appendChild(wrap);
      if (previous && previous !== host) releaseSpace(previous);
    }
    styleBox(wrap);
    reserveSpace(spot);

    if (!handlers.has(anchor)) {
      const listener = (event) => onRowClick(event, anchor);
      handlers.set(anchor, listener);
      anchor.addEventListener('click', listener, true);
    }

    boxOwners.set(checkbox, { id, anchor });
    markProtected(checkbox, anchor);
    const record = ABCM.state.register({ id, anchor, checkbox });
    if (ABCM.state.isSelected(id)) row.setAttribute('data-abcm-selected', '1'); else row.removeAttribute('data-abcm-selected');
    // A row hidden after its delete can be reused by the site for another chat, which must be seen.
    const retired = row.getAttribute('data-abcm-retired');
    if (retired && retired !== '1' && retired !== id && !ABCM.dom.isLinkless(anchor)) row.removeAttribute('data-abcm-retired');
    return record;
  }

  /** Adds checkboxes to every chat row that has none (or whose row element was replaced). */
  function attachAll() {
    const anchors = ABCM.dom.getAllConversations();
    let added = 0;
    let skipped = 0;
    const missing = [];
    anchors.forEach((anchor) => {
      const id = ABCM.dom.idFromElement(anchor);
      if (!id) return;
      const record = ABCM.state.get(id);
      if (record && record.anchor === anchor && record.checkbox?.isConnected && handlers.has(anchor)) { skipped += 1; return; }
      missing.push(anchor);
    });
    // All reads first: a style that is read after each change makes the browser style the whole list once per row.
    const places = missing.map(measure);
    missing.forEach((anchor, i) => { if (attach(anchor, places[i])) added += 1; });
    return { added, skipped, total: anchors.length };
  }

  /** Removes the checkbox and every trace of selection mode from one row. */
  function detach(anchor) {
    if (!anchor) return false;
    const listener = handlers.get(anchor);
    if (listener) {
      anchor.removeEventListener('click', listener, true);
      handlers.delete(anchor);
    }
    const row = ABCM.dom.rowOf(anchor) || anchor;
    const boxes = row.querySelectorAll(`[${WRAP_ATTR}]`);
    boxes.forEach((box) => { const host = box.parentElement; box.remove(); if (host) releaseSpace(host); });
    row.removeAttribute('data-abcm-selected');
    anchor.removeAttribute('data-abcm-selected');
    return boxes.length > 0;
  }

  /** Ends selection mode: removes every checkbox and forgets the registry and the selection. */
  function removeAll() {
    let removed = 0;
    ABCM.state.ordered().forEach((record) => { if (detach(record.anchor)) removed += 1; });
    // Rows the registry lost track of (a re-rendered row keeps its old checkbox until the site drops it).
    g.document.querySelectorAll(`[${WRAP_ATTR}]`).forEach((box) => {
      const host = box.parentElement;
      box.remove();
      if (host) releaseSpace(host);
      removed += 1;
    });
    g.document.querySelectorAll('[data-abcm-selected]').forEach((el) => el.removeAttribute('data-abcm-selected'));
    ABCM.state.reset();
    return removed;
  }

  /**
   * Removes what an orphaned earlier copy left in the page after an update: its panel, its
   * checkboxes, and the padding and attributes of version 8 (data-bulk-*, .conversation-checkbox).
   */
  function cleanupLeftovers() {
    g.document.querySelectorAll('[data-abcm-root]').forEach((el) => el.remove());
    g.document.querySelectorAll(`[${WRAP_ATTR}], [${CHECKBOX_ATTR}], .conversation-checkbox, [data-bulk-checkbox]`).forEach((el) => {
      if (!el.isConnected) return; // already removed together with its box
      const anchor = el.parentElement;
      el.remove();
      if (anchor) {
        releaseSpace(anchor);
        if (anchor.dataset.bulkPadApplied) {
          anchor.style.paddingLeft = anchor.dataset.bulkPrevPadLeft || '';
          delete anchor.dataset.bulkPadApplied;
          delete anchor.dataset.bulkPrevPadLeft;
        }
        if (anchor.dataset.bulkPosApplied) { anchor.style.position = ''; delete anchor.dataset.bulkPosApplied; }
        ['data-bulk-bound', 'data-bulk-conversation-id', 'data-abcm-selected', 'data-abcm-id'].forEach((name) => anchor.removeAttribute(name));
        anchor.style.cursor = '';
      }
    });
  }

  /**
   * One chat can be listed twice (ChatGPT shows a Project's chat under Recents and inside its Project). The
   * registry holds one record per chat, so the other row's box would keep an old tick. This makes every box of a
   * chat show the selection.
   */
  function syncCopies() {
    const byId = new Map();
    g.document.querySelectorAll(`[${CHECKBOX_ATTR}]`).forEach((box) => {
      const owner = boxOwners.get(box);
      if (!owner) return;
      if (!byId.has(owner.id)) byId.set(owner.id, []);
      byId.get(owner.id).push({ box, anchor: owner.anchor });
    });
    for (const [id, copies] of byId) {
      if (copies.length < 2) continue;
      const on = ABCM.state.isSelected(id);
      for (const { box, anchor } of copies) {
        if (box.checked !== on) { box.checked = on; paint(box); }
        const row = ABCM.dom.rowOf(anchor) || anchor;
        if (on) row.setAttribute('data-abcm-selected', '1'); else row.removeAttribute('data-abcm-selected');
      }
    }
  }

  ABCM.state.subscribe(syncCopies);

  ABCM.define('checkboxes', { attach, attachAll, detach, removeAll, cleanupLeftovers, ensurePageStyles, relabel, refreshProtected, paint, toggle, syncCopies, RESERVED_PX });
})(globalThis);
