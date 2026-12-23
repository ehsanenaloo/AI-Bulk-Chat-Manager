/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/*
  User settings, kept in chrome.storage.local under one key and shared by every part of the
  extension. Stored values are always passed through normalize(), so a damaged or older entry
  can never put the UI into an undefined state.
*/
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  const KEY = 'settings';
  const LEGACY_FAST_KEY = 'fastApiMode'; // written by versions before 9.0.0

  const THEMES = ['system', 'light', 'dark'];
  const ACCENTS = ['teal', 'blue', 'indigo', 'neutral'];
  const EXPORT_FORMATS = ['md', 'txt', 'json', 'docx', 'pdf', 'png'];

  const DEFAULTS = Object.freeze({
    language: 'auto',      // 'auto' follows the browser language, otherwise a code from i18n.LANGUAGES
    theme: 'system',
    accent: 'teal',
    fastMode: true,        // call the site's backend first, fall back to its page UI
    autoLoad: true,        // keep adding checkboxes to chats the site loads while you scroll
    confirmThreshold: 20,  // above this many chats a delete needs an extra confirmation tick
    showLauncher: true,    // small button on chat pages that opens the panel
    exportThinking: false, // conversation export: include the model's thinking
    exportMetadata: true,  // conversation export: site, model and times
    exportSourceUrl: true, // conversation export: the address of the chat
    exportFormat: 'md',    // conversation export: the format picked last
    panelPosition: null    // { x, y } in CSS pixels from the top-left of the viewport, or null for the default corner
  });

  function number(value, min, max, fallback) {
    const n = Math.round(Number(value));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  }

  function normalize(raw) {
    const s = raw && typeof raw === 'object' ? raw : {};
    const pos = s.panelPosition;
    return {
      language: typeof s.language === 'string' && /^[A-Za-z-]{2,10}$/.test(s.language) ? s.language : DEFAULTS.language,
      theme: THEMES.includes(s.theme) ? s.theme : DEFAULTS.theme,
      accent: ACCENTS.includes(s.accent) ? s.accent : DEFAULTS.accent,
      fastMode: typeof s.fastMode === 'boolean' ? s.fastMode : DEFAULTS.fastMode,
      autoLoad: typeof s.autoLoad === 'boolean' ? s.autoLoad : DEFAULTS.autoLoad,
      confirmThreshold: number(s.confirmThreshold, 1, 500, DEFAULTS.confirmThreshold),
      showLauncher: typeof s.showLauncher === 'boolean' ? s.showLauncher : DEFAULTS.showLauncher,
      exportThinking: typeof s.exportThinking === 'boolean' ? s.exportThinking : DEFAULTS.exportThinking,
      exportMetadata: typeof s.exportMetadata === 'boolean' ? s.exportMetadata : DEFAULTS.exportMetadata,
      exportSourceUrl: typeof s.exportSourceUrl === 'boolean' ? s.exportSourceUrl : DEFAULTS.exportSourceUrl,
      exportFormat: EXPORT_FORMATS.includes(s.exportFormat) ? s.exportFormat : DEFAULTS.exportFormat,
      panelPosition: pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? { x: Math.round(pos.x), y: Math.round(pos.y) } : null
    };
  }

  let current = normalize(null);
  const listeners = new Set();

  /** The stored settings, with the Fast mode choice of an older version when no newer one is stored. */
  async function read() {
    const stored = await ABCM.ext.storageGet([KEY, LEGACY_FAST_KEY]);
    const raw = stored?.[KEY] && typeof stored[KEY] === 'object' ? { ...stored[KEY] } : {};
    if (!('fastMode' in raw) && typeof stored?.[LEGACY_FAST_KEY] === 'boolean') raw.fastMode = stored[LEGACY_FAST_KEY];
    return normalize(raw);
  }

  async function load() {
    current = await read();
    return current;
  }

  // Writes in this context run one after another, so two quick saves cannot read the same old value.
  let writeQueue = Promise.resolve();
  function enqueue(write) {
    const run = writeQueue.then(async () => { current = await write(); return current; });
    writeQueue = run.catch(() => {});
    return run;
  }

  /** Reads the stored settings, merges the patch and writes the result. Callers in one context are serialized. */
  const commit = (patch) => enqueue(async () => {
    const next = normalize({ ...await read(), ...(patch && typeof patch === 'object' ? patch : {}) });
    await ABCM.ext.storageSet({ [KEY]: next });
    return next;
  });

  /** Removes the stored settings, also the value of an older version, so every default is back. */
  const commitReset = () => enqueue(async () => {
    await ABCM.ext.storageRemove([KEY, LEGACY_FAST_KEY]);
    return normalize(null);
  });

  /**
   * The background worker is the one writer shared by every page, so two pages changing different fields at once both
   * keep their change. Only when there is no worker does the page write by itself. A late, lost or refused change is
   * reported as failed and can be tried again.
   */
  async function viaWriter(message, writeHere) {
    const reply = await ABCM.ext.askWriter(message);
    if (reply === null) return writeHere();
    if (!reply.ok || !reply.settings) throw new Error(reply.error === 'timeout' ? 'settings-save-timeout' : 'settings-save-failed');
    current = normalize(reply.settings);
    return current;
  }

  /** Saves a partial change. */
  const save = (patch) => viaWriter({ type: 'ABCM_SAVE_SETTINGS', patch }, () => commit(patch));

  const reset = () => viaWriter({ type: 'ABCM_RESET_SETTINGS' }, commitReset);

  function onChange(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  // Keep the cached copy in step with changes made anywhere else in the browser.
  try {
    ABCM.ext.onStorageChanged((changes, area) => {
      if (area !== 'local' || !changes[KEY]) return;
      const before = current;
      current = normalize(changes[KEY].newValue);
      listeners.forEach((listener) => { try { listener(current, before); } catch (error) { ABCM.warn('settings listener failed', error); } });
    });
  } catch (_) { /* no storage API (unit tests without a chrome stub) */ }

  ABCM.define('settings', {
    KEY,
    DEFAULTS,
    THEMES,
    ACCENTS,
    normalize,
    load,
    save,
    reset,
    commit,
    commitReset,
    onChange,
    get: () => current
  });
})(globalThis);
