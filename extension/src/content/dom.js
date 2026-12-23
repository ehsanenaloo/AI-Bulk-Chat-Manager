/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/* Site-aware access to the chat list on the current page. All selectors come from ABCM.sites. */
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  const site = () => ABCM.sites.current();

  /** True when the element is attached, not hidden and actually rendered. */
  function isVisible(el, { fast = false } = {}) {
    if (!el || !el.isConnected) return false;
    if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return false;
    if (fast) return true;
    const style = g.getComputedStyle ? g.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return false;
    return el.offsetParent !== null || (el.getClientRects?.().length || 0) > 0;
  }

  /**
   * The container that holds the chat rows. The first selector hit is not always the sidebar (a bare
   * <nav> can be a top bar with no rows), so prefer the first candidate that actually contains rows
   * and keep the first structural hit only as a fallback.
   */
  function getHistoryRoot() {
    const current = site();
    if (!current) return g.document.querySelector('nav') || g.document.body;
    let firstFound = null;
    for (const selector of current.history) {
      let el = null;
      try { el = g.document.querySelector(selector); } catch (_) { el = null; }
      if (!el) continue;
      if (!firstFound) firstFound = el;
      if (el.querySelector(current.conversation)) return el;
    }
    return firstFound || g.document.querySelector('nav') || g.document.body;
  }

  /** All chat rows (anchors) currently in the DOM, scoped to the sidebar when it can be found. */
  function getAllConversations() {
    const current = site();
    if (!current) return [];
    if (current.offPaths?.test(g.location.pathname)) return [];
    const scoped = getHistoryRoot()?.querySelectorAll(current.conversation);
    if (scoped && scoped.length) {
      const rows = Array.from(scoped);
      if (current.extraRows) {
        // One row per chat: a chat already in the sidebar keeps its sidebar row.
        const seen = new Set(rows.map((row) => idFromHref(row.getAttribute('href'))));
        g.document.querySelectorAll(current.extraRows).forEach((row) => {
          const id = idFromHref(row.getAttribute('href'));
          if (!id || seen.has(id)) return;
          seen.add(id);
          rows.push(row);
        });
      }
      return rows;
    }
    // Virtualised or portal-rendered sidebars can place rows outside every structural candidate.
    // The selector only applies on this site, so the worst case is an extra checkbox on a chat link.
    return Array.from(g.document.querySelectorAll(current.conversation));
  }

  function idFromHref(href) {
    const current = site();
    if (!current) return '';
    const match = String(href || '').match(current.idRe);
    return match ? match[1] : '';
  }

  function anchorOf(element) {
    const current = site();
    if (!element || !current) return null;
    return element.matches?.(current.anchorMatch) ? element : element.closest?.(current.anchorMatch) || null;
  }

  /**
   * Sites whose rows carry no link or id (Qwen, Z.ai): the chat is known by its title and, among chats with
   * the same title, by its place in the list. The row itself is what the page menu acts on, so no site id is needed.
   */
  function titleKey(anchor) {
    const title = titleOf(anchor);
    if (!title) return '';
    const nth = (titleIndex().get(title) || []).indexOf(anchor);
    return nth < 0 ? '' : `t:${title}#${nth}`;
  }

  // Rows grouped by title, kept only until the current task ends and only while the page does not change: a loop over
  // all rows would otherwise list every row and read every title once for every row.
  let index = null;
  const later = g.queueMicrotask ? (fn) => g.queueMicrotask(fn) : (fn) => Promise.resolve().then(fn);
  const WATCHED = {
    childList: true, characterData: true, subtree: true,
    attributes: true, attributeFilter: ['href', 'class', 'id', 'role', 'draggable', 'aria-label', 'data-testid', 'data-reorder-item']
  };
  const ownNode = (node) => node.nodeType === 1 && !!node.closest('[data-abcm-wrap], [data-abcm-root]');
  /** A change the extension made itself: a checkbox was added or removed, or one of its parts changed. */
  const ownChange = (record) => ownNode(record.target)
    || (record.type === 'childList' && [...record.addedNodes, ...record.removedNodes].every((node) => node.nodeType === 1 && node.matches('[data-abcm-wrap], [data-abcm-root]')));

  function dropIndex() {
    index?.watcher.disconnect();
    index = null;
  }

  function titleIndex() {
    if (index && index.path === g.location.pathname && index.watcher.takeRecords().every(ownChange)) return index.byTitle;
    dropIndex();
    const byTitle = new Map();
    for (const row of getAllConversations()) {
      const title = titleOf(row);
      if (!title) continue;
      if (!byTitle.has(title)) byTitle.set(title, []);
      byTitle.get(title).push(row);
    }
    if (typeof g.MutationObserver !== 'function') return byTitle;
    const built = { byTitle, path: g.location.pathname, watcher: new g.MutationObserver(() => {}) };
    built.watcher.observe(g.document, WATCHED);
    index = built;
    later(() => { if (index === built) dropIndex(); });
    return byTitle;
  }

  /** A row with no link on a site that can name it from its chat list (Grok). */
  function isLinkless(element) {
    return !!(site()?.titleIds && element?.getAttribute && !element.hasAttribute('href'));
  }

  /**
   * The id of a row with no link: the site's own id when the title appears once in the sidebar and once in
   * the site's chat list (then it can only be that chat), else the title key, which only the row menu uses.
   */
  function linklessId(anchor) {
    const key = titleKey(anchor);
    if (!key) return '';
    const title = titleOf(anchor);
    if ((titleIndex().get(title) || []).length !== 1) return key;
    return ABCM.apiEngine?.idForTitle?.(title) || key;
  }

  function idFromElement(element) {
    const anchor = anchorOf(element);
    if (site()?.idFromTitle) return anchor ? titleKey(anchor) : '';
    if (anchor && isLinkless(anchor)) return linklessId(anchor);
    return idFromHref(anchor?.getAttribute?.('href') || anchor?.href || '');
  }

  /**
   * Whether a row element shows this chat now. A site can reuse the element of one row for another chat, so an
   * element that is still on the page is not proof. A row with no link is compared by its title.
   */
  function showsChat(anchor, record) {
    const id = String(record?.id || '');
    if (!anchor || !id) return !!anchor;
    if (site()?.idFromTitle || isLinkless(anchor)) {
      const title = id.startsWith('t:') ? id.slice(2, id.lastIndexOf('#')) : record.title;
      if (title && titleOf(anchor) === title) return true;
    }
    return idFromElement(anchor) === id;
  }

  /** The text of a node without screen-reader-only and tooltip parts (a status or environment label is not the title). */
  function visibleText(node) {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.nodeValue;
      else if (child.nodeType === 1 && !child.matches?.('.sr-only, [role="tooltip"]')) out += visibleText(child);
    }
    return out;
  }

  function titleOf(anchor) {
    if (!anchor) return '';
    const current = site();
    if (current?.title) {
      const node = anchor.querySelector(current.title);
      const text = (node?.textContent || '').replace(/\s+/g, ' ').trim();
      if (text) return text;
    }
    const text = visibleText(anchor).replace(/\s+/g, ' ').trim();
    // A link that only covers its row has no text of its own; its label carries the title.
    return text || (anchor.getAttribute?.('aria-label') || '').replace(/\s+/g, ' ').trim();
  }

  /** The absolute address of a chat, so exports stay useful outside the page. */
  function urlOf(anchor) {
    if (site()?.idFromTitle) return site().url;
    if (isLinkless(anchor)) {
      const id = linklessId(anchor);
      return id && !id.startsWith('t:') ? new g.URL(`/c/${id}`, g.location.href).href : site().url;
    }
    const raw = anchor?.getAttribute?.('href') || anchor?.href || '';
    try { return new URL(raw, g.location.href).href; } catch (_) { return raw; }
  }

  /**
   * The smallest ancestor of a chat link that still contains no other chat link: the "row" that
   * owns this chat's hover controls (for example its "..." button, which on some sites is a
   * sibling of the link, not a child). The walk is short and never leaves the list, so a control
   * found inside the row can only belong to this chat.
   */
  /** Whether a box holds more chats than this one. The first match answers for every row but the first of a list. */
  function holdsOthers(box, anchor, selector) {
    const first = box.querySelector(selector);
    if (first && first !== anchor && anchor.matches(selector)) return true;
    return box.querySelectorAll(selector).length > 1;
  }

  function rowOf(anchor) {
    const current = site();
    if (!anchor) return null;
    if (current?.rowIsLink) return anchor;
    let row = anchor;
    for (let i = 0; i < 4; i += 1) {
      const parent = row.parentElement;
      if (!parent || parent.matches('nav, aside, ul, ol, main, body, [role="list"], [role="navigation"]')) break;
      if (current && holdsOthers(parent, anchor, current.conversation)) break;
      row = parent;
    }
    return row;
  }

  function dispatchHover(el) {
    try { el.dispatchEvent(new MouseEvent('mouseover', { view: g.window, bubbles: true, cancelable: true })); } catch (_) { /* detached */ }
  }

  ABCM.define('dom', { isVisible, getHistoryRoot, getAllConversations, idFromHref, idFromElement, isLinkless, showsChat, anchorOf, titleOf, urlOf, rowOf, dispatchHover });
})(globalThis);
