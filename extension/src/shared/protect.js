/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/*
  Protected chats: ids the user locked, so they can never be ticked, deleted or archived by this extension.

  Kept in chrome.storage.local under one key as { site: [id, ...] }. Only ids are stored, never titles. Changes go
  through the background worker, one at a time, so two open tabs cannot overwrite each other's change.
  A run reads the list again before it starts and changes nothing when that fails: a chat could otherwise lose its protection.
*/
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  const KEY = 'protectedChats';
  let sites = new Map(); // site id -> Set of chat ids
  const listeners = new Set();

  /** A title key ("t:...") is not a chat id: it holds the title and moves to another chat when the list changes. */
  const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 300 && !id.startsWith('t:');

  function parse(raw) {
    const out = new Map();
    if (!raw || typeof raw !== 'object') return out;
    for (const site of ABCM.sites.all) {
      const ids = Object.hasOwn(raw, site.id) && Array.isArray(raw[site.id]) ? raw[site.id].filter(validId) : [];
      if (ids.length) out.set(site.id, new Set(ids));
    }
    return out;
  }
  const plain = (map) => Object.fromEntries([...map].filter(([, ids]) => ids.size).map(([site, ids]) => [site, [...ids]]));

  function take(raw) {
    sites = parse(raw);
    listeners.forEach((listener) => { try { listener(); } catch (error) { ABCM.warn('protect listener failed', error); } });
  }

  async function load() {
    const stored = await ABCM.ext.storageGet([KEY]);
    sites = parse(stored?.[KEY]);
  }

  let queue = Promise.resolve();
  /** Reads, changes and writes the stored list. change: { site, add: [], remove: [] } or { clear: true }. */
  function commit(change) {
    const run = queue.then(async () => {
      if (change?.clear === true) { await ABCM.ext.storageRemove([KEY]); take(null); return; }
      if (!ABCM.sites.all.some((site) => site.id === change?.site)) throw new Error('unknown site');
      const map = parse((await ABCM.ext.storageGet([KEY]))?.[KEY]);
      const ids = map.get(change.site) || new Set();
      for (const id of Array.isArray(change.remove) ? change.remove : []) ids.delete(id);
      for (const id of Array.isArray(change.add) ? change.add : []) if (validId(id)) ids.add(id);
      map.set(change.site, ids);
      const next = plain(map);
      await ABCM.ext.storageSet({ [KEY]: next });
      take(next);
    });
    queue = run.catch(() => {});
    return run;
  }

  /** Saves a change through the worker. Without a worker the page saves by itself; a slow or failed worker is an error. */
  async function save(change) {
    const reply = await ABCM.ext.askWriter({ type: 'ABCM_PROTECT', change });
    if (reply === null) return commit(change);
    if (!reply.ok) throw new Error('protect-save-failed');
    await load();
    listeners.forEach((listener) => listener());
    return undefined;
  }

  const here = () => sites.get(ABCM.sites.current()?.id) || new Set();

  try {
    ABCM.ext.onStorageChanged((changes, area) => { if (area === 'local' && changes[KEY]) take(changes[KEY].newValue); });
  } catch (_) { /* no storage API (unit tests without a chrome stub) */ }

  ABCM.define('protect', {
    KEY, load, save, commit, validId,
    has: (id) => here().has(String(id)),
    count: () => here().size,
    /** The protected ids of the current site. */
    ids: () => [...here()],
    /** Protected chats on all sites. */
    total: () => [...sites.values()].reduce((sum, ids) => sum + ids.size, 0),
    onChange: (listener) => { listeners.add(listener); return () => listeners.delete(listener); }
  });
})(globalThis);
