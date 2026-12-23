/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/* Content script entry point: loads settings and language, then starts listening. */
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  let markReady;
  ABCM.ready = new Promise((resolve) => { markReady = resolve; });

  /** Shows the launcher button. On a very busy computer its styles may not arrive at first, so it is tried again later. */
  async function showLauncher(waits = [5000, 20000, 60000]) {
    for (let i = 0; ; i += 1) {
      try { await ABCM.panel.syncLauncher(); return; } catch (error) {
        if (i >= waits.length || !ABCM.isAlive()) { ABCM.warn('the launcher button could not be shown', error); return; }
      }
      await ABCM.util.delay(waits[i]);
    }
  }

  async function boot() {
    if (!ABCM.sites.current()) { markReady(); return; } // not a supported page
    if (ABCM.replacedStaleInstance) ABCM.checkboxes.cleanupLeftovers();

    // The bridge goes first so the popup can always reach this tab, even if settings fail to load.
    ABCM.bridge.install();

    try { await ABCM.settings.load(); } catch (error) { ABCM.warn('settings unavailable, using defaults', error); }
    try { await ABCM.protect.load(); } catch (error) { ABCM.warn('protected chats unavailable', error); }
    try { await ABCM.i18n.init(ABCM.settings.get().language); } catch (error) { ABCM.warn('language unavailable, using English', error); }

    ABCM.settings.onChange(async (now, before) => {
      try {
        if (now.language !== before.language) {
          await ABCM.i18n.init(now.language);
          await ABCM.panel.refreshLanguage();
          ABCM.checkboxes.relabel();
        }
        if (now.theme !== before.theme || now.accent !== before.accent) ABCM.panel.applyAppearance();
        if (now.showLauncher !== before.showLauncher) await ABCM.panel.syncLauncher();
        ABCM.panel.render();
      } catch (error) {
        ABCM.warn('could not apply a settings change', error);
      }
    });

    ABCM.protect.onChange(() => ABCM.checkboxes.refreshProtected());

    markReady(); // settings and language are in place: the panel can open with the right language and theme
    showLauncher();
    // Lets the worker refresh the monthly support badge at a moment the extension is in use.
    ABCM.ext.sendMessage({ type: 'ABCM_SUPPORT_PING' }).catch(() => {});
  }

  boot().catch((error) => { markReady(); ABCM.warn('failed to start', error); });
})(globalThis);
