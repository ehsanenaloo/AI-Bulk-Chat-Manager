/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/*
  Registry and selection state for the chats on the page.

  A record is { id, anchor, checkbox, title, href, url }. The registry only ever holds records for
  rows that exist in the DOM; selection is a set of ids, so it survives a site re-rendering the row.
  Changes are announced to subscribers once per tick, however many records changed.
*/
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  const records = new Map();
  const selected = new Set();
  const subscribers = new Set();

  const state = {
    /** 'idle' (no checkboxes), 'ready' (selecting) or 'running' (a bulk action is in progress). */
    status: 'idle',
    stopRequested: false,
    shiftPressed: false,
    lastChecked: null,
    /** How the last Load all ended ({ status, at }), or null. Check again needs it to judge the page list. */
    listing: null,
    diagnostics: { failures: {}, apiFallbacks: 0, anchorRebinds: 0, retries: 0, runs: 0 },

    // ── change notification ────────────────────────────────────────────────────────────────
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    _pending: false,
    emit() {
      if (state._pending) return;
      state._pending = true;
      Promise.resolve().then(() => {
        state._pending = false;
        subscribers.forEach((listener) => { try { listener(state); } catch (error) { ABCM.warn('state listener failed', error); } });
      });
    },

    // ── registry ───────────────────────────────────────────────────────────────────────────
    get(id) { return records.get(String(id || '')) || null; },

    /** Adds or updates a record. Returns it, or null when no id can be determined. */
    register(meta) {
      const id = String(meta?.id || ABCM.dom.idFromElement(meta?.anchor) || '').trim();
      if (!id) return null;
      let record = records.get(id);
      if (!record) {
        record = { id, anchor: null, checkbox: null, title: '', href: '', url: '' };
        records.set(id, record);
      }
      if (meta.anchor) record.anchor = meta.anchor;
      if (meta.checkbox) record.checkbox = meta.checkbox;
      if (record.anchor) {
        record.anchor.dataset.abcmId = id;
        record.href = record.anchor.getAttribute('href') || record.href;
        record.url = ABCM.dom.urlOf(record.anchor);
        if (!record.title) record.title = ABCM.dom.titleOf(record.anchor) || record.title;
      }
      if (record.checkbox) { record.checkbox.checked = selected.has(id); ABCM.checkboxes?.paint(record.checkbox); }
      state.emit();
      return record;
    },

    unregister(id) {
      const key = String(id || '');
      const record = records.get(key);
      if (record?.anchor?.dataset.abcmId === key) record.anchor.removeAttribute('data-abcm-id'); // a reused row can carry another chat's stamp by now
      selected.delete(key);
      records.delete(key);
      if (state.lastChecked === key) state.lastChecked = null;
      state.emit();
    },

    /** Forgets everything (used when selection mode ends). */
    reset() {
      records.forEach((record) => record.anchor?.removeAttribute?.('data-abcm-id'));
      records.clear();
      selected.clear();
      state.lastChecked = null;
      state.emit();
    },

    /**
     * Reconciles the registry with the page. A record whose row node went stale is rebound when the
     * site re-rendered the same chat (selection survives); it is dropped only when the chat is gone.
     * A row node the site reused for another chat is stale too, and is registered again as what it shows.
     */
    prune() {
      for (const [id, record] of Array.from(records)) {
        if (state.isLive(record)) continue;
        const old = record.anchor;
        const live = ABCM.bulk?.findLiveAnchor?.(id);
        if (live) ABCM.checkboxes.attach(live);
        else state.unregister(id);
        if (old?.isConnected) ABCM.checkboxes.attach(old);
      }
    },

    /** The record's row is on the page and still shows this chat. */
    isLive: (record) => !!record?.anchor?.isConnected && ABCM.dom.showsChat(record.anchor, record),

    /** Whether any registered record points at a row that left the page or shows another chat. */
    hasStaleRecord() {
      for (const record of records.values()) if (!state.isLive(record)) return true;
      return false;
    },

    /** Live records in the order they appear on the page. */
    ordered() {
      const live = Array.from(records.values()).filter(state.isLive);
      if (live.length < 2) return live;
      const rank = new Map();
      let cursor = 0;
      g.document.querySelectorAll('[data-abcm-id]').forEach((el) => rank.set(el, cursor++));
      const at = (record) => (rank.has(record.anchor) ? rank.get(record.anchor) : Number.MAX_SAFE_INTEGER);
      return live.sort((a, b) => at(a) - at(b));
    },

    /** Records the user can currently see (collapsed or filtered-out rows are excluded). */
    visible() {
      return state.ordered().filter((record) => ABCM.dom.isVisible(record.anchor));
    },

    /**
     * Reads the titles of live records from their rows again: a site can name a new chat late, and the user can rename
     * one. An empty title (a row being drawn or renamed) keeps the last one. Returns the records.
     */
    readTitles(list) {
      const changed = list.filter((record) => {
        const title = ABCM.dom.titleOf(record.anchor);
        if (!title || title === record.title) return false;
        record.title = title;
        return true;
      });
      if (changed.length) ABCM.checkboxes.relabel(changed);
      return list;
    },

    // ── selection ──────────────────────────────────────────────────────────────────────────
    isSelected: (id) => selected.has(String(id)),
    selectedCount: () => selected.size,

    /**
     * Whether the user locked this chat. A row known only by its title (Grok, when titles repeat or the list was not
     * read) counts as protected when it could be a protected chat.
     */
    isProtected(id) {
      const key = String(id || '');
      if (!ABCM.protect.count()) return false;
      if (!key.startsWith('t:')) return ABCM.protect.has(key);
      const same = ABCM.apiEngine.idsForTitle(key.slice(2, key.lastIndexOf('#')));
      return !same || same.some((other) => ABCM.protect.has(other));
    },

    setSelected(id, wanted) {
      const key = String(id || '');
      if (!key) return false;
      const on = !!wanted && !state.isProtected(key);
      if (on) selected.add(key); else selected.delete(key);
      const known = records.get(key);
      const record = known && ABCM.dom.showsChat(known.anchor, known) ? known : null; // a reused row belongs to another chat
      if (record?.checkbox && record.checkbox.checked !== !!on) { record.checkbox.checked = !!on; ABCM.checkboxes?.paint(record.checkbox); }
      if (record?.anchor) {
        const row = ABCM.dom.rowOf(record.anchor) || record.anchor;
        if (on) row.setAttribute('data-abcm-selected', '1'); else row.removeAttribute('data-abcm-selected');
      }
      state.emit();
      return !!on;
    },

    /** Takes protected chats out of the selection. */
    dropProtected() {
      Array.from(selected).forEach((id) => { if (state.isProtected(id)) state.setSelected(id, false); });
      state.emit();
    },

    toggle(id) {
      return state.setSelected(id, !selected.has(String(id)));
    },

    selectedRecords() {
      state.prune();
      return state.readTitles(state.ordered().filter((record) => selected.has(record.id)));
    },

    selectedItems() {
      const site = ABCM.sites.current();
      return state.selectedRecords().map((record) => ({ id: record.id, title: record.title, url: record.url, site: site?.id || '' }));
    },

    selectVisible() {
      return state.visible().filter((record) => state.setSelected(record.id, true)).length;
    },

    clearSelection() {
      const count = selected.size;
      Array.from(selected).forEach((id) => state.setSelected(id, false));
      return count;
    },

    invertVisible() {
      const list = state.visible();
      list.forEach((record) => state.setSelected(record.id, !selected.has(record.id)));
      return list.length;
    },

    /** Selects or clears every visible chat whose title contains `query`. The address is left out: "chat" or "app" is part of every address on some sites. Returns the number matched. */
    applyFilter(query, mode) {
      const needle = String(query || '').trim().toLowerCase();
      if (!needle) return 0;
      let matched = 0;
      state.readTitles(state.visible()).forEach((record) => {
        if (!String(record.title || '').toLowerCase().includes(needle)) return;
        if (mode === 'select' && state.isProtected(record.id)) return;
        state.setSelected(record.id, mode === 'select');
        matched += 1;
      });
      return matched;
    },

    /**
     * Selects or clears every visible chat last active before `before`. times: a Map of chat id to milliseconds. A chat
     * with no known time is left alone and counted in `undated`.
     */
    applyOlderThan(times, before, mode) {
      const found = { matched: 0, undated: 0 };
      state.visible().forEach((record) => {
        if (mode === 'select' && state.isProtected(record.id)) return;
        const at = times.get(record.id);
        if (!at) { found.undated += 1; return; }
        if (at >= before) return;
        state.setSelected(record.id, mode === 'select');
        found.matched += 1;
      });
      return found;
    },

    /** Selects or clears the last `limit` visible chats (the oldest ones, as the list is newest-first). */
    applyOldest(limit, mode) {
      const n = Math.max(1, Math.min(500, Math.round(Number(limit)) || 10));
      const target = state.visible().filter((record) => mode !== 'select' || !state.isProtected(record.id)).slice(-n);
      target.forEach((record) => state.setSelected(record.id, mode === 'select'));
      return target.length;
    },

    /** Selects the visible chats between two ids, inclusive (Shift-click). */
    selectRange(fromId, toId) {
      const ids = state.visible().map((record) => record.id);
      const a = ids.indexOf(String(fromId));
      const b = ids.indexOf(String(toId));
      if (a === -1 || b === -1) return 0;
      const [lo, hi] = a < b ? [a, b] : [b, a];
      for (let i = lo; i <= hi; i += 1) state.setSelected(ids[i], true);
      return hi - lo + 1;
    },

    // ── run control ────────────────────────────────────────────────────────────────────────
    setStatus(next) { state.status = next; state.emit(); },
    requestStop() { state.stopRequested = true; state.emit(); },
    clearStop() { state.stopRequested = false; },

    countFailure(reason) {
      const key = String(reason || 'unknown');
      state.diagnostics.failures[key] = (state.diagnostics.failures[key] || 0) + 1;
    },

    snapshot() {
      return {
        status: state.status,
        records: records.size,
        visible: state.visible().length,
        selected: selected.size
      };
    }
  };

  ABCM.define('state', state);
})(globalThis);
