/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/*
  Promise wrappers over the callback style of the `chrome.*` extension APIs.

  The callback form is the one that behaves the same in Chrome, Edge and Firefox (Manifest V3),
  so every extension call in this project goes through here. A rejected promise carries
  chrome.runtime.lastError's message.
*/
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  function call(fn, thisArg, ...args) {
    return new Promise((resolve, reject) => {
      try {
        fn.call(thisArg, ...args, (result) => {
          const error = g.chrome?.runtime?.lastError;
          if (error) reject(new Error(error.message || String(error)));
          else resolve(result);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  const api = () => g.chrome;

  const ext = {
    call,
    isAlive: () => ABCM.isAlive(),
    getURL: (path) => api().runtime.getURL(path),
    getManifest: () => api().runtime.getManifest(),
    uiLanguage: () => { try { return api().i18n?.getUILanguage?.() || g.navigator?.language || 'en'; } catch (_) { return 'en'; } },

    storageGet: (keys) => call(api().storage.local.get, api().storage.local, keys),
    storageSet: (items) => call(api().storage.local.set, api().storage.local, items),
    storageRemove: (keys) => call(api().storage.local.remove, api().storage.local, keys),
    onStorageChanged: (listener) => api().storage.onChanged.addListener(listener),

    /**
     * A request that only reads. When no reply comes it is asked again, because one lost reply would otherwise leave the
     * caller waiting until the page is reloaded. A slow reply still counts: the first good reply to any of the
     * requests wins. An error or a reply without ok is asked again after a short wait that doubles each time; the last
     * one of these is what the caller gets. Right after an install, update or reload the worker is not there yet
     * ("Receiving end does not exist"), on a busy computer for many seconds, so the tries cover about 25 seconds.
     */
    ask(message, { again = 4000, soon = 300, tries = 10 } = {}) {
      return new Promise((resolve, reject) => {
        let sent = 0;
        let failed = 0;
        let timer = null;
        const done = (settle, value) => { clearTimeout(timer); sent = tries; settle(value); };
        const send = () => {
          clearTimeout(timer);
          if (sent >= tries) return;
          sent += 1;
          if (sent < tries) timer = setTimeout(send, again);
          const retry = (settle, value) => {
            failed += 1;
            if (failed >= tries || !ABCM.isAlive()) { done(settle, value); return; }
            if (sent < tries) { clearTimeout(timer); timer = setTimeout(send, Math.min(soon * 2 ** (failed - 1), again)); }
          };
          ext.sendMessage(message).then((reply) => { if (reply?.ok) done(resolve, reply); else retry(resolve, reply); }, (error) => retry(reject, error));
        };
        send();
      });
    },
    /**
     * Sends a change to the background worker, the only writer. Returns its reply, or null when nobody received the
     * message: only then may the page write by itself. When a reply is late or got lost, the worker may still write,
     * so that is { ok: false }.
     */
    async askWriter(message, timeoutMs = 8000) {
      let timer = null;
      const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), timeoutMs); });
      try {
        return await Promise.race([ext.sendMessage(message), late]) ?? { ok: false, error: 'no reply' };
      } catch (error) {
        return /Receiving end does not exist/i.test(error.message) ? null : { ok: false, error: error.message };
      } finally {
        clearTimeout(timer);
      }
    },
    sendMessage: (message) => call(api().runtime.sendMessage, api().runtime, message),
    onMessage: (listener) => api().runtime.onMessage.addListener(listener),

    tabsQuery: (query) => call(api().tabs.query, api().tabs, query),
    tabsSendMessage: (tabId, message) => call(api().tabs.sendMessage, api().tabs, tabId, message),
    tabsCreate: (options) => call(api().tabs.create, api().tabs, options),
    openOptionsPage: () => call(api().runtime.openOptionsPage, api().runtime),
    executeScript: (injection) => call(api().scripting.executeScript, api().scripting, injection),

    /** Opens a link in a new tab (extension pages only: content scripts have no tabs API and never open links). */
    openTab(url) {
      return ext.tabsCreate({ url });
    }
  };

  ABCM.define('ext', ext);
})(globalThis);
