/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/*
  The in-page panel: selection tools, Export/Archive/Delete, live progress and the result summary.

  It is built once into a shadow root and then updated in place from the selection state. All text
  is set with textContent; chat titles come from the page and are never parsed as HTML.
  Views: "select" (default), "running" (a bulk action is in progress) and "result" (finished).
*/
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  const t = (key, params) => ABCM.i18n.t(key, params);

  /** Tiny element builder: h('button', { class: 'btn', text: 'Go', on: { click } }, ...children) */
  function h(tag, props = {}, ...children) {
    const el = g.document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'text') el.textContent = value;
      else if (key === 'on') Object.entries(value).forEach(([type, fn]) => el.addEventListener(type, fn));
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, String(value));
    }
    children.flat().forEach((child) => { if (child !== null && child !== undefined && child !== false) el.append(child); });
    return el;
  }
  const icon = (name, cls) => ABCM.icons.icon(name, cls);

  const ui = {
    host: null, shadow: null, refs: {}, view: 'select', collapsed: false, summary: null,
    dialog: null, backup: false, systemTheme: null, toastTimer: null, built: false, loading: false
  };

  async function loadStyles() {
    const reply = await ABCM.ext.ask({ type: 'ABCM_GET_ASSET', names: ['tokens', 'components', 'panel'] });
    if (!reply?.ok) throw new Error(reply?.error || 'styles unavailable');
    return reply.css;
  }

  function applyStyles(css) {
    try {
      const sheet = new g.CSSStyleSheet();
      sheet.replaceSync(css);
      ui.shadow.adoptedStyleSheets = [sheet];
    } catch (_) {
      ui.shadow.prepend(h('style', { text: css })); // browsers without constructable stylesheets
    }
  }

  // ── theme, language, placement ───────────────────────────────────────────────────────────
  function applyAppearance() {
    if (!ui.host) return;
    const s = ABCM.settings.get();
    const dark = s.theme === 'dark' || (s.theme === 'system' && g.matchMedia?.('(prefers-color-scheme: dark)').matches);
    ui.host.setAttribute('data-theme', dark ? 'dark' : 'light');
    ui.host.setAttribute('data-accent', s.accent);
    ui.host.setAttribute('dir', ABCM.i18n.dir());
    ui.host.setAttribute('lang', ABCM.i18n.lang);
  }

  function clampToViewport() {
    const panel = ui.refs.panel;
    if (!panel || !panel.classList.contains('is-placed')) return;
    const rect = panel.getBoundingClientRect();
    const x = Math.min(Math.max(8, rect.left), Math.max(8, g.innerWidth - rect.width - 8));
    const y = Math.min(Math.max(8, rect.top), Math.max(8, g.innerHeight - rect.height - 8));
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  }

  function placeAt(x, y) {
    const panel = ui.refs.panel;
    panel.classList.add('is-placed');
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
    clampToViewport();
  }

  function enableDragging() {
    const head = ui.refs.head;
    let drag = null;
    head.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('button')) return;
      const rect = ui.refs.panel.getBoundingClientRect();
      drag = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
      head.setPointerCapture(event.pointerId);
      head.classList.add('is-dragging');
    });
    head.addEventListener('pointermove', (event) => {
      if (drag) placeAt(event.clientX - drag.dx, event.clientY - drag.dy);
    });
    const end = (event) => {
      if (!drag) return;
      drag = null;
      head.classList.remove('is-dragging');
      try { head.releasePointerCapture(event.pointerId); } catch (_) { /* already released */ }
      // A hidden panel reports a 0x0 box at 0,0; saving that would reopen the panel in the top-left corner.
      const rect = ui.refs.panel.getBoundingClientRect();
      if (ui.refs.panel.hidden || !rect.width || !rect.height) return;
      ABCM.settings.save({ panelPosition: { x: rect.left, y: rect.top } }).catch(() => {});
    };
    head.addEventListener('pointerup', end);
    head.addEventListener('pointercancel', end);
    head.addEventListener('lostpointercapture', end);
  }

  // ── rendering ────────────────────────────────────────────────────────────────────────────
  /**
   * Screen-reader announcement. One live region exists for the whole life of the panel and its text
   * is set shortly after it is cleared; a region that appears already filled is often not read.
   */
  function announce(message) {
    const live = ui.refs.live;
    if (!live) return;
    live.textContent = '';
    g.clearTimeout(ui.liveTimer);
    ui.liveTimer = g.setTimeout(() => { live.textContent = message; }, 60);
  }

  function toast(message) {
    if (!ui.built) return; // a click on a row can come before the panel is there
    announce(message);
    ui.refs.toastHost.replaceChildren(h('div', { class: 'toast', 'aria-hidden': 'true', text: message }));
    g.clearTimeout(ui.toastTimer);
    ui.toastTimer = g.setTimeout(() => ui.refs.toastHost.replaceChildren(), 2600);
  }

  function setView(view) {
    ui.view = view;
    ui.refs.panel.dataset.view = view;
    ['select', 'running', 'result', 'pick'].forEach((name) => {
      ui.refs[`view-${name}`].hidden = name !== view;
      ui.refs[`footer-${name}`].hidden = name !== view;
    });
    if (view !== 'pick') { ui.pick = null; ui.refs['view-pick'].querySelector('.pick-list')?.replaceChildren(); } // the conversation text lives only while its list is on screen
    render();
  }

  /** Brings every text and state in the panel in line with the current selection. */
  function render() {
    if (!ui.built) return;
    const state = ABCM.state;
    const site = ABCM.sites.current();
    state.prune();
    const selected = state.selectedCount();
    const shown = state.visible().length;
    const r = ui.refs;

    r.siteName.textContent = site?.name || '';
    if (ui.lastAnnounced !== undefined && ui.lastAnnounced !== selected && ui.view === 'select') {
      g.clearTimeout(ui.countTimer);
      ui.countTimer = g.setTimeout(() => announce(t('panel.selectedShort', { count: ABCM.state.selectedCount() })), 700);
    }
    ui.lastAnnounced = selected;
    r.count.textContent = ABCM.i18n.format(selected);
    r.headCount.textContent = t('panel.selectedShort', { count: selected });
    r.countSub.textContent = t('panel.shown', { count: shown });
    r.empty.hidden = shown > 0;
    r.loadAll.disabled = shown === 0 && !ui.loading;
    r.hint.hidden = shown === 0;

    const none = selected === 0;
    const locked = ABCM.protect.count();
    r.protect.hidden = !!site?.idFromTitle; // these sites give a chat no id to remember
    r.protect.disabled = none;
    r.protectedList.hidden = !locked;
    r.protectedLabel.textContent = t('panel.protectedN', { count: locked });
    r.rowAge.hidden = !ABCM.siteList.supports();
    r.archive.hidden = !site?.archive;
    r.archive.disabled = none;
    r.delete.disabled = none;
    r.export.disabled = none;
    r.convo.hidden = !ABCM.reader.canRead();
    r.menuContents.hidden = !ABCM.reader.canReadMany();
    r.convoHint.hidden = r.convoFormat.value !== 'pdf';
    r.deleteLabel.textContent = none ? t('panel.delete') : t('panel.deleteN', { count: selected });
    r.clear.disabled = none;
    r.selectAll.disabled = shown === 0;
    r.invert.disabled = shown === 0;
    r.switchAuto.setAttribute('aria-checked', String(ABCM.autoAttach.isEnabled()));
    r.switchFast.setAttribute('aria-checked', String(ABCM.settings.get().fastMode));
    // Sites with no request of their own have nothing to switch.
    r.rowFast.hidden = !(site && site.method === 'api');
  }

  function menuClose() {
    ui.refs.menu.hidden = true;
    ui.refs.export.setAttribute('aria-expanded', 'false');
  }

  // ── actions ──────────────────────────────────────────────────────────────────────────────
  const READ_REASONS = ['auth', 'not-found', 'rate-limited', 'network', 'no-org', 'bad-answer', 'unsupported', 'not-a-conversation', 'empty'];

  /** Reads the open conversation now, on the user's click. Returns it, or null after telling the user why not. */
  async function readConversation() {
    try {
      const result = await ABCM.reader.read({ onProgress: () => toast(t('export.loading')) });
      if (result.ok) return result.conversation;
      toast(t('export.fail', { reason: t(`export.reason.${READ_REASONS.includes(result.reason) ? result.reason : 'other'}`) }));
    } catch (error) {
      ABCM.warn('conversation read failed', error);
      toast(t('export.fail', { reason: t('export.reason.other') }));
    }
    return null;
  }

  const EXPORT_FORMATS = ['md', 'txt', 'json', 'docx', 'pdf', 'png'];

  const exportOptions = (extra = {}) => {
    const s = ABCM.settings.get();
    return { thinking: s.exportThinking, metadata: s.exportMetadata, sourceUrl: s.exportSourceUrl, ...extra };
  };

  const exportedToast = (format) => toast(format === 'pdf' ? t('export.pdfHint') : t('export.done', { format: t(`export.${format}`) }));

  /** Exports the whole conversation open in this tab. The text is held only until the file is made. */
  async function doExportConversation(format) {
    const buttons = ui.refs.convoButtons;
    if (buttons.some((b) => b.disabled)) return;
    buttons.forEach((b) => { b.disabled = true; });
    ui.refs.convoExport.textContent = t('export.working');
    try {
      const conversation = await readConversation();
      if (!conversation) return;
      await ABCM.conversation.download(format, conversation, exportOptions());
      exportedToast(format);
    } catch (error) {
      ABCM.warn('conversation export failed', error);
      toast(t('export.fail', { reason: t('export.reason.other') }));
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
      ui.refs.convoExport.textContent = t('export.action');
    }
  }

  /** Opens the list of messages of the open conversation, each with a checkbox. */
  async function openPicker() {
    const buttons = ui.refs.convoButtons;
    if (buttons.some((b) => b.disabled)) return;
    buttons.forEach((b) => { b.disabled = true; });
    try {
      const conversation = await readConversation();
      if (!conversation) return;
      ui.pick = { conversation, selected: new Set(conversation.messages.map((_m, i) => i)) };
      buildPickList();
      setView('pick');
      ui.refs.pickBack.focus({ preventScroll: true });
    } finally {
      buttons.forEach((b) => { b.disabled = false; });
    }
  }

  const firstLine = (message) => {
    const part = message.parts.find((p) => p.kind === 'markdown' || p.kind === 'code');
    const text = String(part?.text || message.parts[0]?.text || message.parts[0]?.name || '').replace(/\s+/g, ' ').trim();
    return text.length > 90 ? `${text.slice(0, 90)}…` : text;
  };

  function pickCount() {
    const total = ui.pick ? ui.pick.conversation.messages.length : 0;
    const n = ui.pick ? ui.pick.selected.size : 0;
    ui.refs.pickCount.textContent = t('export.pickSelected', { count: ABCM.i18n.format(n), total: ABCM.i18n.format(total) });
    ui.refs.pickFormats.forEach((b) => { b.disabled = n === 0; });
  }

  function buildPickList() {
    const { conversation, selected } = ui.pick;
    const rows = conversation.messages.map((message, index) => {
      const box = h('input', { type: 'checkbox', checked: true, on: { change: () => {
        if (box.checked) selected.add(index); else selected.delete(index);
        pickCount();
      } } });
      box.dataset.index = String(index);
      const who = message.role === 'user' ? t('export.roleUser') : conversation.siteName;
      return h('li', {}, h('label', { class: 'pick-row' }, box, h('span', { class: 'pick-text' }, h('span', { class: 'pick-who', text: who }), h('span', { class: 'pick-line', text: firstLine(message) }))));
    });
    ui.refs.pickList.replaceChildren(...rows);
    pickCount();
  }

  function pickSet(predicate) {
    const { conversation, selected } = ui.pick;
    selected.clear();
    conversation.messages.forEach((m, i) => { if (predicate(m)) selected.add(i); });
    ui.refs.pickList.querySelectorAll('input[type="checkbox"]').forEach((box) => { box.checked = selected.has(Number(box.dataset.index)); });
    pickCount();
  }

  async function exportPicked(format) {
    if (!ui.pick || !ui.pick.selected.size) return;
    try {
      await ABCM.conversation.download(format, ui.pick.conversation, exportOptions({ pick: [...ui.pick.selected] }));
    } catch (error) {
      ABCM.warn('conversation export failed', error);
      toast(t('export.fail', { reason: t('export.reason.other') }));
      return;
    }
    exportedToast(format);
  }

  function doExport(format) {
    menuClose();
    const items = ABCM.state.selectedItems();
    if (!items.length) return;
    const site = ABCM.sites.current();
    ABCM.exporter.download(format, items, site?.name || '', site?.id || '');
    toast(t('toast.exported', { count: items.length, format: t(`export.${format}`) }));
  }

  /** Codes that say the same to the user as another reason. */
  const SAME_REASON = {
    'api-id-changed': 'stale-target',
    'api-no-site-id': 'conversation-id-missing',
    'api-unsupported': 'operation-failed',
    'perplexity-not-listed': 'conversation-detached',
    'gemini-no-token': 'api-auth-failed',
    'deepseek-no-token': 'api-auth-failed',
    'direct-action-not-available': 'menu-item-not-found'
  };

  function reasonText(reason) {
    const code = String(reason || 'operation-failed');
    const raw = SAME_REASON[code] || code;
    const http = raw.match(/^api-http-(\d+)$/);
    if (http) return t('reason.api-http', { code: http[1] });
    const key = `reason.${raw}`;
    const text = t(key);
    return text === key ? t('reason.unknown', { code: raw }) : text;
  }

  function exportReasonText(reason) {
    const raw = String(reason || 'other');
    const http = raw.match(/^http-(\d+)$/);
    if (http) return t('reason.api-http', { code: http[1] });
    const key = `export.reason.${raw}`;
    const text = t(key);
    return text === key ? t('export.reason.other') : text;
  }

  /** Success wording only for a list whose end was reached and whose rows are all on the page. */
  function loadedMessage(result) {
    const mounted = { count: result.actionable ?? result.total };
    switch (result.status) {
      case 'complete': return t('toast.loaded', { count: result.total });
      case 'stopped': return t('toast.loadStopped', mounted);
      case 'busy': return t('toast.loadBusy');
      default: return t('toast.loadedPartial', mounted); // stalled, recycled, limit
    }
  }

  const OBSERVED_ITEM = { 'no-longer-listed': 'observe.item.noLongerListed', 'still-listed': 'observe.item.stillListed', 'not-confirmed': 'observe.item.notConfirmed' };
  const OBSERVED_COUNT = [['no-longer-listed', 'observe.noLongerListed'], ['still-listed', 'observe.stillListed'], ['not-confirmed', 'observe.notConfirmed']];

  function summaryTitle(summary) {
    const failed = summary.failures.length;
    const unknown = (summary.unknown || []).length;
    const verb = summary.operation === 'DELETE' ? 'deleted' : summary.operation === 'EXPORT' ? 'exported' : 'archived';
    if (summary.restored && !summary.succeeded && !failed && !unknown) return t('result.restored', { count: summary.restored });
    if (summary.stopped) return t('result.stopped', { done: summary.succeeded, total: summary.total });
    if (!failed && !unknown) return t(`result.${verb}`, { count: summary.succeeded });
    if (!summary.succeeded && !unknown) return t('result.allFailed', { count: failed });
    if (!summary.succeeded && !failed) return t('result.unknown', { count: unknown });
    if (unknown && failed) return `${t('result.partial', { succeeded: summary.succeeded, total: summary.total, failed })}; ${t('result.unknown', { count: unknown })}`;
    if (unknown) return t('result.partialUnknown', { succeeded: summary.succeeded, total: summary.total, unknown });
    return t('result.partial', { succeeded: summary.succeeded, total: summary.total, failed });
  }

  /** Undo needs the site's own request, so with Fast mode off the card says where to restore by hand. */
  function archiveUndoHint(summary) {
    const site = ABCM.sites.current();
    const offered = summary.operation === 'ARCHIVE' && summary.succeeded > 0 && site?.archive;
    return offered && !ABCM.apiEngine.canUndoArchive() ? t('result.undoHint') : '';
  }

  function showResult(summary) {
    ui.summary = summary;
    const r = ui.refs;
    const problems = [...summary.failures, ...(summary.unknown || [])];
    const failed = problems.length;
    const good = !failed && !summary.stopped;
    r.resultHead.className = `result-head ${good ? 'ok' : 'warn'}`;
    r.resultIcon.replaceChildren(icon(good ? 'checkCircle' : 'alert', 'result-icon'));
    r.resultTitle.textContent = summaryTitle(summary);
    // A chat that was unticked during the run is a failure too, but there is nothing left to retry. A failure
    // without an id stands for the whole run, whose chats are still ticked.
    const retryable = summary.failures.some((item) => (item.id ? ABCM.state.isSelected(item.id) : ABCM.state.selectedCount() > 0));
    const checked = (summary.items || []).filter((item) => item.status === 'unknown' && item.observation);
    const untrusted = checked.some((item) => !['page-list', 'site-list'].includes(item.observation.basis));
    const detail = summary.stopped ? t('result.stoppedHint')
      : checked.length ? `${t('result.observedHint')}${untrusted ? ` ${t('result.observedUntrusted')}` : ''}`
        : (summary.unknown || []).length ? t('result.unknownHint') : retryable ? t('result.failedHint') : failed ? '' : archiveUndoHint(summary);
    r.resultSub.textContent = [summary.note, summary.siteChecked ? t('result.siteChecked') : '', detail].filter(Boolean).join(' ');
    r.resultSub.hidden = !r.resultSub.textContent;
    const observedOf = new Map((summary.items || []).filter((item) => item.observation).map((item) => [item.id, item.observation.result]));
    r.failList.replaceChildren(...problems.map((item) => h('li', {},
      h('div', { class: 'fail-title', text: item.title || t('panel.untitled') }),
      h('div', { class: 'fail-reason', text: summary.operation === 'EXPORT' ? exportReasonText(item.reason) : reasonText(item.reason) }),
      observedOf.has(item.id) ? h('div', { class: 'fail-observed', text: t(OBSERVED_ITEM[observedOf.get(item.id)]) }) : null)));
    const counts = ABCM.bulk.observedCounts(summary);
    const lines = checked.length ? OBSERVED_COUNT.filter(([key]) => counts[key]).map(([key, text]) => h('li', { text: t(text, { count: counts[key] }) })) : [];
    r.observed.replaceChildren(...lines);
    r.observed.hidden = !lines.length;
    r.failList.hidden = !failed;
    r.retry.hidden = !retryable || summary.operation === 'EXPORT'; // only confirmed failures are retried; unconfirmed chats are deselected
    r.copyReport.hidden = !failed;
    const hasItems = (summary.items || []).length > 0;
    r.reportJson.hidden = !hasItems;
    r.reportCsv.hidden = !hasItems;
    r.recheck.hidden = !(summary.unknown || []).length;
    r.undo.hidden = !(summary.operation === 'ARCHIVE' && summary.succeeded > 0 && ABCM.apiEngine.canUndoArchive());
    r.undo.disabled = false;
    r.resultTools.hidden = [r.reportJson, r.reportCsv, r.recheck, r.undo].every((button) => button.hidden);
    setView('result');
    announce(`${r.resultTitle.textContent}. ${r.resultSub.textContent}`.trim());
    r.done.focus({ preventScroll: true });
  }

  function exportReport(format) {
    const summary = ui.summary;
    if (!summary?.items?.length) return;
    const site = ABCM.sites.current();
    ABCM.exporter.download(format, [], site?.name || '', site?.id || '', { report: summary });
    toast(t('toast.exported', { count: summary.items.length, format: t(`export.${format}`) }));
  }

  /** Looks for the chats that were not confirmed in the site's list and on the page. It only reads and changes no selection. */
  async function recheckUnknown() {
    const summary = ui.summary;
    if (!summary?.unknown?.length || ui.refs.recheck.disabled) return;
    ui.refs.recheck.disabled = true;
    let seen;
    try {
      seen = await ABCM.bulk.recheckWithSite(summary.items.filter((item) => item.status === 'unknown'));
    } finally {
      ui.refs.recheck.disabled = false;
    }
    if (ui.summary !== summary || ui.view !== 'result') return; // the card was closed meanwhile
    ABCM.bulk.applyObservations(summary, seen);
    const counts = summary.observed;
    showResult(summary);
    toast(t('result.recheckDone', { gone: counts['no-longer-listed'], listed: counts['still-listed'], unconfirmed: counts['not-confirmed'] }));
  }

  async function undoArchive() {
    const summary = ui.summary;
    const ids = (summary?.items || []).filter((item) => item.status === 'succeeded').map((item) => item.id);
    if (!ids.length) return;
    const onProgress = showRunning(t('running.restoring'));
    let result;
    try {
      result = await ABCM.bulk.undoArchive(ids, { onProgress });
    } catch (error) {
      ABCM.warn('undo archive failed', error);
      result = { restored: [], failed: ids };
    }
    ABCM.bulk.applyRestored(summary, result.restored);
    showResult(summary);
    toast(result.failed.length ? t('result.undoFailed', { count: result.failed.length }) : t('result.undone', { count: result.restored.length }));
  }

  function showRunning(title) {
    const r = ui.refs;
    r.runTitle.textContent = title;
    r.runSub.textContent = '';
    r.runCurrent.textContent = '';
    r.runFailed.hidden = true;
    r.barFill.style.transform = 'scaleX(0)';
    r.bar.setAttribute('aria-valuenow', '0');
    setView('running');
    announce(title);
    r.stop.disabled = false;
    r.stop.focus({ preventScroll: true });
    return (p) => {
      const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
      r.runSub.textContent = t('running.progress', { done: p.done, total: p.total });
      r.barFill.style.transform = `scaleX(${pct / 100})`;
      r.bar.setAttribute('aria-valuenow', String(pct));
      r.bar.setAttribute('aria-valuetext', t('running.progress', { done: p.done, total: p.total }));
      r.runCurrent.textContent = p.currentTitle || '';
      r.runFailed.hidden = !p.failed;
      r.runFailed.textContent = t('running.failed', { count: p.failed });
    };
  }

  async function runOperation(operation, scope = {}) {
    const onProgress = showRunning(t(`running.${operation === 'DELETE' ? 'deleting' : 'archiving'}`));
    let summary;
    try {
      summary = await ABCM.bulk.run(operation, { onProgress, ...scope });
      if (operation === 'DELETE' && !summary.stopped && summary.succeeded + summary.unknown.length && ABCM.siteList.supports()) {
        ui.refs.runTitle.textContent = t('running.checking');
        ui.refs.runCurrent.textContent = '';
        ui.refs.stop.disabled = false;
        await ABCM.bulk.verifyDeleted(summary);
      }
    } catch (error) {
      summary = { operation, requested: 0, total: 0, succeeded: 0, stopped: false, unknown: [], failures: [{ id: '', title: '', reason: error?.message || 'operation-failed' }] };
    }
    showResult(summary);
  }

  /** Saves the text of every ticked chat as files in one ZIP. The ticks stay as they are. */
  async function runExportChats(format) {
    menuClose();
    const items = ABCM.state.selectedItems();
    if (!items.length) return;
    const onProgress = showRunning(t('running.exporting'));
    let summary;
    try {
      summary = await ABCM.bulkExport.run(items, { format, options: exportOptions(), onProgress });
    } catch (error) {
      ABCM.warn('bulk export failed', error);
      summary = { operation: 'EXPORT', requested: items.length, total: items.length, succeeded: 0, stopped: false, unknown: [], failures: [{ id: '', title: '', reason: 'other' }] };
    }
    showResult(summary);
  }

  const backupFormat = () => (ABCM.bulkExport.FORMATS.includes(ABCM.settings.get().exportFormat) ? ABCM.settings.get().exportFormat : 'md');

  /**
   * Saves the text of the chats first and asks once more before the delete: the page cannot tell whether the
   * browser really kept the file, only the user can. A chat that was not saved in full is never deleted.
   */
  async function saveThenDelete(items) {
    const onProgress = showRunning(t('running.exporting'));
    let saved;
    try {
      saved = await ABCM.bulkExport.run(items, { format: backupFormat(), options: exportOptions(), onProgress, complete: true });
    } catch (error) {
      ABCM.warn('saving before the delete failed', error);
      saved = { operation: 'EXPORT', requested: items.length, total: items.length, succeeded: 0, stopped: false, unknown: [], failures: [{ id: '', title: '', reason: 'other' }], saved: [] };
    }
    if (saved.stopped || !saved.file || !saved.saved.length) {
      showResult({ ...saved, note: t('result.nothingDeleted') });
      return;
    }
    setView('select');
    const only = new Set(saved.saved);
    const ready = ABCM.state.selectedItems().filter((item) => only.has(item.id)); // a chat unticked while the file was made stays
    if (!ready.length) { toast(t('result.nothingDeleted')); return; }
    openDeleteSaved(ready, saved);
  }

  // ── protected chats ──────────────────────────────────────────────────────────────────────
  async function saveProtected(change, message) {
    try {
      await ABCM.protect.save({ site: ABCM.sites.current()?.id, ...change });
      ABCM.checkboxes.refreshProtected();
      toast(message());
    } catch (error) {
      ABCM.warn('protected chats were not saved', error);
      toast(t('toast.protectFailed'));
    }
  }

  function protectSelected() {
    const ids = ABCM.state.selectedRecords().map((record) => record.id);
    const add = ids.filter(ABCM.protect.validId); // a Grok row known only by its title has no id to remember
    if (!add.length) { if (ids.length) toast(t('toast.protectNoId', { count: ids.length })); return; }
    saveProtected({ add }, () => [t('toast.protected', { count: add.length }), ids.length > add.length ? t('toast.protectNoId', { count: ids.length - add.length }) : ''].filter(Boolean).join(' '));
  }

  /** The protected chats of this site; unticking one there removes its protection. Titles are not stored, so only listed chats have one. */
  function openProtected() {
    const ids = ABCM.protect.ids();
    const titles = new Map(ABCM.state.readTitles(ABCM.state.ordered()).map((record) => [record.id, record.title]));
    const listed = ids.filter((id) => titles.has(id));
    const remove = new Set();
    const confirmBtn = h('button', { class: 'btn btn-primary', type: 'button', text: t('protected.save'), disabled: true, on: { click: () => {
      closeDialog();
      saveProtected({ remove: [...remove] }, () => t('toast.unprotected', { count: remove.size }));
    } } });
    const row = (label, chats) => {
      const box = h('input', { type: 'checkbox', checked: true, 'aria-label': label, on: { change: () => {
        chats.forEach((id) => { if (box.checked) remove.delete(id); else remove.add(id); });
        confirmBtn.disabled = !remove.size;
      } } });
      return h('li', {}, h('label', { class: 'chat-pick' }, box, h('span', { text: label })));
    };
    const others = ids.filter((id) => !titles.has(id));
    showDialog({
      title: h('h2', { text: t('protected.title') }),
      body: t('protected.body'),
      danger: false,
      content: h('ul', { class: 'chat-list', tabindex: '0', 'aria-label': t('protected.title') },
        listed.map((id) => row(titles.get(id) || t('panel.untitled'), [id])),
        others.length ? row(t('protected.others', { count: others.length }), others) : null),
      confirmBtn
    });
  }

  // ── select by age ────────────────────────────────────────────────────────────────────────
  /** Reads when each chat was last active from the site's own list and ticks (or unticks) the ones before that. */
  async function selectOlder(mode) {
    const r = ui.refs;
    if (r.ageSelect.disabled) return;
    const days = Math.max(1, Math.min(3650, Math.round(Number(r.age.value)) || 90));
    r.age.value = String(days);
    r.ageSelect.disabled = r.ageClear.disabled = true;
    toast(t('toast.readingDates'));
    try {
      const { times } = await ABCM.siteList.read({ budgetMs: 60000 });
      if (!ABCM.app.isActive() || ui.view !== 'select') return; // the user went on with something else
      const found = ABCM.state.applyOlderThan(times, Date.now() - days * 24 * 60 * 60 * 1000, mode);
      toast([t('toast.matched', { count: found.matched }), found.undated ? t('toast.undated', { count: found.undated }) : ''].filter(Boolean).join('. '));
    } catch (error) {
      ABCM.warn('chat dates were not read', error);
      toast(t('toast.datesFailed'));
    } finally {
      r.ageSelect.disabled = r.ageClear.disabled = false;
    }
  }

  // ── confirmation dialog ──────────────────────────────────────────────────────────────────
  function closeDialog(restoreFocus = true) {
    if (!ui.dialog) return;
    ui.refs.dialogHost.replaceChildren();
    const { previous } = ui.dialog;
    ui.dialog = null;
    if (restoreFocus && previous?.isConnected) previous.focus({ preventScroll: true });
  }

  /** Shows a dialog over the page. The safe choice has focus, never the destructive one. */
  function showDialog({ title, body, danger, content, confirmBtn }) {
    title.id = 'abcm-dlg-title';
    const cancelBtn = h('button', { class: 'btn', type: 'button', text: t('confirm.cancel'), on: { click: () => closeDialog() } });
    const dialog = h('div', {
      class: `dialog${danger ? ' is-danger' : ''}`, role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'abcm-dlg-title', 'aria-describedby': 'abcm-dlg-body'
    },
    h('div', { class: 'dialog-main' }, title, h('p', { id: 'abcm-dlg-body', text: body }), content),
    h('div', { class: 'dialog-actions' }, cancelBtn, confirmBtn));
    let pressedOnScrim = false;
    const scrim = h('div', { class: 'scrim', on: {
      mousedown: (event) => { pressedOnScrim = event.target === scrim; },
      click: (event) => { if (pressedOnScrim && event.target === scrim) closeDialog(); pressedOnScrim = false; }
    } }, dialog);
    ui.dialog = { previous: ui.shadow.activeElement || ui.refs.panel, scrim, dialog };
    ui.refs.dialogHost.replaceChildren(scrim);
    cancelBtn.focus({ preventScroll: true });
  }

  /** "I understand this can't be undone." for a large delete: { ack, row }. */
  function ackBox(onChange) {
    const ack = h('input', { type: 'checkbox', id: 'abcm-ack', on: { change: onChange } });
    return { ack, row: h('label', { class: 'ack', for: 'abcm-ack' }, ack, h('span', { text: t('confirm.ack') })) };
  }

  /** The question after the file was made: only the chats that are in it can be deleted. */
  function openDeleteSaved(items, saved) {
    const count = items.length;
    const site = ABCM.sites.current();
    const needsAck = count > ABCM.settings.get().confirmThreshold;
    const confirmBtn = h('button', { class: 'btn btn-danger', type: 'button', disabled: needsAck, text: t('confirm.deleteAction', { count }) });
    const { ack, row } = ackBox(() => { confirmBtn.disabled = needsAck && !ack.checked; });
    confirmBtn.addEventListener('click', () => {
      closeDialog(false);
      runOperation('DELETE', { only: new Set(items.map((item) => item.id)), skip: new Map(saved.failures.map((item) => [item.id, 'backup-failed'])) });
    });
    showDialog({
      title: h('h2', { text: t('confirm.deleteTitle', { count }) }),
      body: t('confirm.deleteBody', { site: site?.name || '' }),
      danger: true,
      content: [
        h('p', { class: 'backup-ready', text: t('confirm.backupReady', { file: saved.file }) }),
        saved.failures.length ? h('p', { class: 'backup-skipped', text: t('confirm.backupSkipped', { count: saved.failures.length }) }) : null,
        needsAck ? row : null
      ],
      confirmBtn
    });
  }

  function openConfirm(operation) {
    const initial = ABCM.state.selectedItems();
    if (!initial.length) return;
    const site = ABCM.sites.current();
    const isDelete = operation === 'DELETE';
    const keep = new Set(initial.map((item) => item.id)); // chats still ticked in this dialog
    const threshold = ABCM.settings.get().confirmThreshold;

    const search = initial.length > 8 ? h('input', { class: 'input', type: 'search', placeholder: t('confirm.search'), 'aria-label': t('confirm.search') }) : null;
    const list = h('ul', { class: 'chat-list', tabindex: '0', 'aria-label': t('confirm.listLabel') });
    const title = h('h2');
    const { ack, row: ackRow } = isDelete ? ackBox(() => refresh()) : {};
    const confirmBtn = h('button', { type: 'button' });
    const backup = isDelete && ABCM.reader.canReadMany() ? h('input', { type: 'checkbox', checked: ui.backup, 'aria-describedby': 'abcm-backup-hint', on: { change: () => { ui.backup = backup.checked; refresh(); } } }) : null;
    const backupRow = backup ? h('div', { class: 'backup' },
      h('label', {}, backup, h('span', { text: t('confirm.backup', { format: t(`export.${backupFormat()}`) }) })),
      h('p', { id: 'abcm-backup-hint', text: t('confirm.backupHint') })) : null;

    // Title, button and the extra confirmation follow the number of chats still ticked.
    const refresh = () => {
      const count = keep.size;
      const saveFirst = !!backup?.checked;
      const needsAck = isDelete && !saveFirst && count > threshold; // with a file first, the question after it asks
      title.textContent = isDelete ? t('confirm.deleteTitle', { count }) : t('confirm.archiveTitle', { count });
      confirmBtn.className = `btn ${isDelete && !saveFirst ? 'btn-danger' : 'btn-primary'}`;
      confirmBtn.textContent = saveFirst ? t('confirm.backupAction') : isDelete ? t('confirm.deleteAction', { count }) : t('confirm.archiveAction', { count });
      if (ackRow) ackRow.hidden = !needsAck;
      confirmBtn.disabled = count === 0 || (needsAck && !ack.checked);
    };
    const paint = (query = '') => {
      const q = query.trim().toLowerCase();
      list.replaceChildren(...initial.filter((item) => !q || `${item.title} ${item.id}`.toLowerCase().includes(q)).map((item) => {
        const label = item.title || t('panel.untitled');
        const box = h('input', { type: 'checkbox', checked: keep.has(item.id), 'aria-label': label });
        box.addEventListener('change', () => { if (box.checked) keep.add(item.id); else keep.delete(item.id); refresh(); });
        return h('li', { title: item.title }, h('label', { class: 'chat-pick' }, box, h('span', { text: label })));
      }));
    };
    paint();
    search?.addEventListener('input', () => paint(search.value));
    confirmBtn.addEventListener('click', () => {
      // Chats unticked here leave the selection, so the run touches only what the user still sees ticked.
      initial.forEach((item) => { if (!keep.has(item.id)) ABCM.state.setSelected(item.id, false); });
      closeDialog(false);
      if (backup?.checked) saveThenDelete(initial.filter((item) => keep.has(item.id)));
      else runOperation(operation);
    });
    refresh();
    showDialog({
      title, danger: isDelete, content: [search, list, backupRow, ackRow], confirmBtn,
      body: isDelete ? t('confirm.deleteBody', { site: site?.name || '' }) : t('confirm.archiveBody', { site: site?.name || '' })
    });
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      if (!ui.dialog && !ui.refs.settings.hidden) { ui.refs.settings.hidden = true; ui.refs.settingsBtn.setAttribute('aria-expanded', 'false'); ui.refs.settingsBtn.focus(); event.stopPropagation(); return; }
      if (ui.dialog) { event.preventDefault(); event.stopPropagation(); closeDialog(); return; }
      if (!ui.refs.menu.hidden) { menuClose(); ui.refs.export.focus(); event.stopPropagation(); return; }
    }
    if (event.key === 'Tab' && ui.dialog) {
      const focusable = Array.from(ui.dialog.dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), [tabindex="0"]'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = ui.shadow.activeElement;
      if (event.shiftKey && active === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus(); }
    }
  }

  // ── construction ─────────────────────────────────────────────────────────────────────────
  function build() {
    const r = ui.refs;
    const act = (fn) => ({ click: fn });
    const state = ABCM.state;

    r.siteName = h('span', { class: 'head-site' });
    r.headCount = h('span', { class: 'head-count' });
    r.settingsBtn = h('button', { class: 'btn btn-quiet btn-icon is-toggle', type: 'button', 'aria-expanded': 'false', 'aria-label': t('panel.settings'), title: t('panel.settings'), on: act(() => {
      const open = r.settings.hidden;
      r.settings.hidden = !open;
      r.settingsBtn.setAttribute('aria-expanded', String(open));
    }) }, icon('sliders'));
    r.collapseBtn = h('button', { class: 'btn btn-quiet btn-icon', type: 'button', 'aria-expanded': 'true', 'aria-label': t('panel.collapse'), title: t('panel.collapse'), on: act(() => setCollapsed(!ui.collapsed)) }, icon('minus'));
    r.closeBtn = h('button', { class: 'btn btn-quiet btn-icon', type: 'button', 'aria-label': t('panel.close'), title: t('panel.close'), on: act(() => ABCM.app.stop()) }, icon('x'));
    r.head = h('div', { class: 'head', title: t('panel.dragHint') },
      ABCM.icons.logo('logo'),
      h('div', { class: 'head-text' }, h('div', { class: 'head-title', text: t('panel.title') }), r.siteName),
      r.headCount, r.settingsBtn, r.collapseBtn, r.closeBtn);

    const makeSwitch = (id) => h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': 'false', 'aria-labelledby': id });
    r.switchAuto = makeSwitch('abcm-s-auto');
    r.switchFast = makeSwitch('abcm-s-fast');
    r.switchAuto.addEventListener('click', () => {
      ABCM.settings.save({ autoLoad: !ABCM.autoAttach.isEnabled() }).catch(() => {});
      if (ABCM.autoAttach.isEnabled()) ABCM.autoAttach.disable(); else { ABCM.autoAttach.enable(); }
      render();
    });
    r.switchFast.addEventListener('click', () => {
      ABCM.settings.save({ fastMode: !ABCM.settings.get().fastMode }).then(render).catch(() => {});
    });
    r.settings = h('div', { class: 'settings', hidden: true },
      h('div', { class: 'setting' }, h('div', { class: 'setting-text' }, h('div', { class: 'setting-title', id: 'abcm-s-auto', text: t('settings.autoLoad') }), h('div', { class: 'setting-hint', text: t('settings.autoLoadHint') })), r.switchAuto),
      r.rowFast = h('div', { class: 'setting' }, h('div', { class: 'setting-text' }, h('div', { class: 'setting-title', id: 'abcm-s-fast', text: t('settings.fastMode') }), h('div', { class: 'setting-hint', text: t('settings.fastModeHint') })), r.switchFast),
      h('button', { class: 'link more', type: 'button', text: t('settings.all'), on: act(() => ABCM.ext.sendMessage({ type: 'ABCM_OPEN_OPTIONS' }).catch(() => {})) }));

    // select view
    r.count = h('span', { class: 'count-num' });
    r.countSub = h('div', { class: 'count-sub' });
    r.selectAll = h('button', { class: 'btn', type: 'button', on: act(() => { ABCM.state.selectVisible(); }) }, icon('listChecks'), h('span', { text: t('panel.selectAll') }));
    r.clear = h('button', { class: 'btn', type: 'button', on: act(() => { ABCM.state.clearSelection(); }) }, icon('clear'), h('span', { text: t('panel.clear') }));
    r.invert = h('button', { class: 'btn', type: 'button', on: act(() => { ABCM.state.invertVisible(); }) }, icon('invert'), h('span', { text: t('panel.invert') }));
    r.filter = h('input', { class: 'input', type: 'text', placeholder: t('panel.titlePlaceholder'), 'aria-label': t('panel.titlePlaceholder') });
    const byTitle = (mode) => () => {
      const n = ABCM.state.applyFilter(r.filter.value, mode);
      toast(t('toast.matched', { count: n }));
    };
    r.filter.addEventListener('keydown', (event) => { if (event.key === 'Enter' && event.isTrusted) byTitle('select')(); });
    r.oldest = h('input', { class: 'input', type: 'number', min: '1', max: '500', value: '10', 'aria-label': t('panel.oldest') });
    const byAge = (mode) => () => {
      const n = ABCM.state.applyOldest(r.oldest.value, mode);
      toast(t('toast.matched', { count: n }));
    };
    r.loadAllLabel = h('span', { text: t('panel.loadAll') });
    r.loadAll = h('button', { class: 'btn btn-quiet btn-sm load-all', type: 'button', on: act(async () => {
      if (ui.loading) { ABCM.loader.stop(); return; }
      ui.loading = true;
      r.loadAllLabel.textContent = t('panel.loadingAll', { count: ABCM.dom.getAllConversations().length });
      let result = null;
      try {
        result = await ABCM.loader.loadAll({ onProgress: (n) => { r.loadAllLabel.textContent = t('panel.loadingAll', { count: n }); } });
      } catch (error) {
        ABCM.warn('load all failed', error);
      } finally {
        ui.loading = false;
        r.loadAllLabel.textContent = t('panel.loadAll');
      }
      if (result && !r.panel.hidden) toast(loadedMessage(result));
      render();
    }) }, icon('chevronsDown'), r.loadAllLabel);
    r.protect = h('button', { class: 'btn btn-quiet btn-sm', type: 'button', title: t('protected.body'), on: act(protectSelected) }, icon('lock'), h('span', { text: t('panel.protect') }));
    r.protectedLabel = h('span');
    r.protectedList = h('button', { class: 'btn btn-quiet btn-sm', type: 'button', hidden: true, on: act(openProtected) }, r.protectedLabel);
    r.age = h('input', { class: 'input', type: 'number', min: '1', max: '3650', value: '90', 'aria-label': t('panel.olderThan') });
    r.ageSelect = h('button', { class: 'btn', type: 'button', text: t('panel.select'), on: act(() => selectOlder('select')) });
    r.ageClear = h('button', { class: 'btn btn-quiet', type: 'button', text: t('panel.unselect'), on: act(() => selectOlder('clear')) });
    r.rowAge = h('div', { class: 'more-row with-label' }, h('span', { class: 'more-label', text: t('panel.olderThan') }), r.age, r.ageSelect, r.ageClear);
    r.empty = h('div', { class: 'empty', role: 'status', text: t('panel.empty') });
    r.hint = h('p', { class: 'hint', text: t('panel.hint') });
    const formatSelect = () => {
      const select = h('select', { class: 'input fmt', 'aria-label': t('export.format') }, ...EXPORT_FORMATS.map((f) => h('option', { value: f, text: t(`export.${f}`) })));
      select.value = ABCM.settings.get().exportFormat;
      select.addEventListener('change', () => {
        ABCM.settings.save({ exportFormat: select.value }).catch(() => {});
        r.convoFormat.value = select.value;
        r.pickFormat.value = select.value;
        r.convoHint.hidden = select.value !== 'pdf';
      });
      return select;
    };
    r.convoFormat = formatSelect();
    r.pickFormat = formatSelect();
    r.convoExport = h('button', { class: 'btn btn-primary', type: 'button', text: t('export.action'), on: act(() => doExportConversation(r.convoFormat.value)) });
    r.pickOpen = h('button', { class: 'btn btn-sm', type: 'button', on: act(openPicker) }, icon('listChecks'), h('span', { text: t('export.choose') }));
    r.convoHint = h('p', { class: 'hint', text: t('export.pdfNote'), hidden: true });
    r.convoButtons = [r.convoFormat, r.convoExport, r.pickOpen];
    r.convo = h('div', { class: 'convo', role: 'group', 'aria-label': t('export.conversation'), hidden: true },
      h('div', { class: 'more-label', text: t('export.conversation') }),
      h('div', { class: 'convo-row' }, r.convoFormat, r.convoExport),
      r.convoHint,
      r.pickOpen);
    r['view-select'] = h('div', { class: 'view' },
      r.convo,
      h('div', { class: 'count' }, r.count, h('span', { class: 'count-word', text: t('panel.selectedWord') })),
      r.countSub,
      h('div', { class: 'quick' }, r.selectAll, r.clear, r.invert),
      h('div', { class: 'load-row' }, r.loadAll),
      h('div', { class: 'protect-row' }, r.protect, r.protectedList),
      h('details', { class: 'more-ways' },
        h('summary', {}, h('span', { text: t('panel.moreWays') }), icon('chevronDown')),
        h('div', { class: 'more-row' }, r.filter, h('button', { class: 'btn', type: 'button', text: t('panel.select'), on: act(byTitle('select')) }), h('button', { class: 'btn btn-quiet', type: 'button', text: t('panel.unselect'), on: act(byTitle('clear')) })),
        h('div', { class: 'more-row with-label' }, h('span', { class: 'more-label', text: t('panel.oldest') }), r.oldest, h('button', { class: 'btn', type: 'button', text: t('panel.select'), on: act(byAge('select')) }), h('button', { class: 'btn btn-quiet', type: 'button', text: t('panel.unselect'), on: act(byAge('clear')) })),
        r.rowAge),
      r.empty, r.hint);

    // running view
    r.runTitle = h('div', { class: 'run-title' });
    r.runSub = h('div', { class: 'run-sub', 'aria-live': 'polite' });
    r.barFill = h('span');
    r.bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': t('panel.progress'), 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, r.barFill);
    r.runCurrent = h('div', { class: 'run-current' });
    r.runFailed = h('div', { class: 'run-failed', hidden: true });
    r['view-running'] = h('div', { class: 'view', hidden: true }, r.runTitle, r.runSub, r.bar, r.runCurrent, r.runFailed);

    // result view
    r.resultIcon = h('span');
    r.resultTitle = h('div', { class: 'run-title' });
    r.resultSub = h('div', { class: 'run-sub' });
    r.resultHead = h('div', { class: 'result-head' }, r.resultIcon, h('div', {}, r.resultTitle, r.resultSub));
    r.failList = h('ul', { class: 'fail-list', tabindex: '0', 'aria-label': t('result.failures') });
    r.observed = h('ul', { class: 'observed', hidden: true });
    r.reportJson = h('button', { class: 'btn btn-quiet btn-sm', type: 'button', hidden: true, on: act(() => exportReport('json')) }, icon('download'), h('span', { text: t('result.reportJson') }));
    r.reportCsv = h('button', { class: 'btn btn-quiet btn-sm', type: 'button', hidden: true, on: act(() => exportReport('csv')) }, icon('download'), h('span', { text: t('result.reportCsv') }));
    r.recheck = h('button', { class: 'btn btn-quiet btn-sm', type: 'button', hidden: true, on: act(recheckUnknown) }, icon('search'), h('span', { text: t('result.recheck') }));
    r.undo = h('button', { class: 'btn btn-quiet btn-sm', type: 'button', hidden: true, on: act(undoArchive) }, icon('retry'), h('span', { text: t('result.undo') }));
    r.resultTools = h('div', { class: 'result-tools', hidden: true }, r.recheck, r.undo, r.reportJson, r.reportCsv);
    r['view-result'] = h('div', { class: 'view', hidden: true }, r.resultHead, r.observed, r.failList, r.resultTools);

    // message picker
    r.pickCount = h('div', { class: 'pick-count', role: 'status' });
    r.pickList = h('ul', { class: 'pick-list', tabindex: '0', 'aria-label': t('export.choose') });
    r['view-pick'] = h('div', { class: 'view', hidden: true },
      r.pickCount,
      h('div', { class: 'quick' },
        h('button', { class: 'btn btn-sm', type: 'button', text: t('export.pickAll'), on: act(() => pickSet(() => true)) }),
        h('button', { class: 'btn btn-sm', type: 'button', text: t('export.pickNone'), on: act(() => pickSet(() => false)) }),
        h('button', { class: 'btn btn-sm', type: 'button', text: t('export.pickPrompts'), on: act(() => pickSet((m) => m.role === 'user')) })),
      r.pickList);

    r.body = h('div', { class: 'body' }, r['view-select'], r['view-running'], r['view-result'], r['view-pick']);

    // footers
    r.export = h('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', on: act(() => {
      const open = r.menu.hidden;
      r.menu.hidden = !open;
      r.export.setAttribute('aria-expanded', String(open));
      if (open) r.menu.querySelector('[role=group]:not([hidden]) button')?.focus();
    }) }, icon('download'), h('span', { text: t('panel.export') }));
    r.menuContents = h('div', { role: 'group', 'aria-label': t('export.contentsHeading') },
      h('div', { class: 'menu-label', text: t('export.contentsHeading') }),
      ...ABCM.bulkExport.FORMATS.map((format) => h('button', { type: 'button', text: t(`export.${format}`), on: act(() => runExportChats(format)) })));
    r.menu = h('div', { class: 'menu', role: 'group', 'aria-label': t('panel.export'), hidden: true },
      r.menuContents,
      h('div', { role: 'group', 'aria-label': t('export.listHeading') },
        h('div', { class: 'menu-label', text: t('export.listHeading') }),
        ...['json', 'csv', 'md'].map((format) => h('button', { type: 'button', text: t(`export.${format}`), on: act(() => doExport(format)) }))));
    r.menu.addEventListener('focusout', (event) => { if (!r.menu.contains(event.relatedTarget) && event.relatedTarget !== r.export) menuClose(); });
    r.archive = h('button', { class: 'btn', type: 'button', on: act(() => openConfirm('ARCHIVE')) }, icon('archive'), h('span', { text: t('panel.archive') }));
    r.deleteLabel = h('span');
    r.delete = h('button', { class: 'btn btn-danger btn-delete', type: 'button', on: act(() => openConfirm('DELETE')) }, icon('trash'), r.deleteLabel);
    r['footer-select'] = h('div', { class: 'footer' }, h('div', { class: 'menu-wrap' }, r.export, r.menu), r.archive, r.delete);

    r.stop = h('button', { class: 'btn btn-outline-danger', type: 'button', on: act(() => { r.stop.disabled = true; ABCM.state.requestStop(); }) }, icon('stop'), h('span', { text: t('panel.stop') }));
    r['footer-running'] = h('div', { class: 'footer', hidden: true }, r.stop);

    r.retry = h('button', { class: 'btn', type: 'button', hidden: true, on: act(() => { setView('select'); openConfirm(ui.summary?.operation || 'DELETE'); }) }, icon('retry'), h('span', { text: t('result.retry') }));
    r.copyReport = h('button', { class: 'btn btn-quiet', type: 'button', hidden: true, on: act(async () => {
      const text = ([...(ui.summary?.failures || []), ...(ui.summary?.unknown || [])]).map((f) => `${f.title || f.id} — ${ui.summary?.operation === 'EXPORT' ? exportReasonText(f.reason) : reasonText(f.reason)}`).join('\n');
      try { await g.navigator.clipboard.writeText(text); toast(t('result.copied')); } catch (_) { toast(t('result.copyFailed')); }
    }) }, icon('copy'), h('span', { text: t('result.copy') }));
    r.done = h('button', { class: 'btn btn-primary', type: 'button', text: t('result.done'), on: act(() => { setView('select'); r.selectAll.focus({ preventScroll: true }); }) });
    r['footer-result'] = h('div', { class: 'footer footer-result', hidden: true }, r.copyReport, r.retry, r.done);

    r.pickBack = h('button', { class: 'btn', type: 'button', on: act(() => { setView('select'); r.convo.querySelector('select')?.focus({ preventScroll: true }); }) }, icon('arrowLeft', 'flip'), h('span', { text: t('export.pickBack') }));
    r.pickExport = h('button', { class: 'btn btn-primary', type: 'button', text: t('export.action'), on: act(() => exportPicked(r.pickFormat.value)) });
    r.pickFormats = [r.pickFormat, r.pickExport];
    r['footer-pick'] = h('div', { class: 'footer', hidden: true }, r.pickBack, r.pickFormat, r.pickExport);

    r.panel = h('section', { class: 'panel', role: 'region', 'aria-label': t('panel.title'), dataset: { view: 'select', collapsed: 'false' } }, r.head, r.settings, r.body, r['footer-select'], r['footer-running'], r['footer-result'], r['footer-pick']);
    r.dialogHost = h('div');
    r.toastHost = h('div');
    r.live = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' });
    r.launcher = h('button', { class: 'launcher', type: 'button', hidden: true, 'aria-label': t('launcher.label'), title: t('launcher.label'), on: act(() => ABCM.app.start()) }, ABCM.icons.logo('logo'));

    ui.shadow.append(r.panel, r.dialogHost, r.toastHost, r.live, r.launcher);
    ui.built = true;
    enableDragging();
    // The page can reach an open shadow root and call element.click() or dispatch events on it. Only
    // real user input may drive the panel, so a script on the site can never confirm a delete.
    const trusted = (event) => { if (!event.isTrusted) { event.stopImmediatePropagation(); event.preventDefault(); } };
    ['click', 'change', 'input', 'submit', 'pointerdown'].forEach((type) => ui.shadow.addEventListener(type, trusted, true));
    ui.shadow.addEventListener('keydown', onKeydown);
    ui.shadow.addEventListener('click', (event) => {
      if (!event.composedPath().includes(r.menu) && !event.composedPath().includes(r.export)) menuClose();
    });
    state.subscribe(render);
    // Chat sites change the address without a reload, so the "This conversation" block follows the address.
    let lastHref = g.location.href;
    g.clearInterval(ui.hrefTimer);
    ui.hrefTimer = g.setInterval(() => {
      if (g.location.href === lastHref || !ui.refs.convo) return;
      lastHref = g.location.href;
      if (!ui.refs.panel.hidden) render();
    }, 700);
  }

  function setCollapsed(on) {
    ui.collapsed = on;
    ui.refs.panel.dataset.collapsed = String(on);
    const label = t(on ? 'panel.expand' : 'panel.collapse');
    ui.refs.collapseBtn.setAttribute('aria-label', label);
    ui.refs.collapseBtn.setAttribute('aria-expanded', String(!on));
    ui.refs.collapseBtn.title = label;
    ui.refs.collapseBtn.replaceChildren(icon(on ? 'chevronUp' : 'minus'));
    menuClose();
  }

  // ── lifecycle ────────────────────────────────────────────────────────────────────────────
  // Two callers at once (the launcher is set up while the panel is opened) must share one mount, or the page gets two panels.
  let mounting = null;
  function mount() {
    if (ui.host) return Promise.resolve();
    if (!mounting) mounting = doMount().finally(() => { mounting = null; });
    return mounting;
  }

  async function doMount() {
    if (ui.host) return;
    const css = await loadStyles();
    ui.host = g.document.createElement('div');
    ui.host.setAttribute('data-abcm-root', '');
    ui.shadow = ui.host.attachShadow({ mode: 'open' });
    applyStyles(css);
    applyAppearance();
    build();
    // Keep typing inside the panel from reaching the site's own keyboard shortcuts.
    ['keydown', 'keyup', 'keypress'].forEach((type) => ui.host.addEventListener(type, (event) => event.stopPropagation()));
    g.document.documentElement.appendChild(ui.host);
    // A real drag is kept at least 8px from the edges, so 0,0 can only come from a hidden panel.
    const pos = ABCM.settings.get().panelPosition;
    if (pos && (pos.x || pos.y)) placeAt(pos.x, pos.y);
    g.addEventListener('resize', clampToViewport);
    ui.systemTheme = g.matchMedia?.('(prefers-color-scheme: dark)');
    ui.systemTheme?.addEventListener?.('change', applyAppearance);
    setView('select');
  }

  async function open() {
    await mount();
    const wasHidden = ui.refs.panel.hidden;
    ui.refs.panel.hidden = false;
    ui.refs.launcher.hidden = true;
    render();
    if (wasHidden) {
      ui.refs.panel.tabIndex = -1;
      ui.refs.panel.focus({ preventScroll: true });
    }
  }

  function close() {
    if (!ui.host) return;
    closeDialog(false);
    menuClose();
    if (ui.loading) ABCM.loader.stop();
    ui.refs.panel.hidden = true;
    ui.refs.launcher.hidden = !ABCM.settings.get().showLauncher;
    if (ui.view !== 'running') setView('select');
  }

  /** Shows the small launcher button when the setting is on and the panel is closed. */
  async function syncLauncher() {
    const want = ABCM.settings.get().showLauncher;
    if (!want && !ui.host) return;
    await mount();
    if (ui.refs.panel.hidden || !ABCM.app.isActive()) {
      ui.refs.panel.hidden = true;
      ui.refs.launcher.hidden = !want;
    }
  }

  function refreshLanguage() {
    if (!ui.host) return;
    const keep = { collapsed: ui.collapsed, hidden: ui.refs.panel.hidden };
    ui.host.remove();
    ui.shadow = ui.refs = null;
    ui.host = null; ui.built = false; ui.refs = {};
    return mount().then(() => {
      setCollapsed(keep.collapsed);
      ui.refs.panel.hidden = keep.hidden;
      ui.refs.launcher.hidden = !keep.hidden || !ABCM.settings.get().showLauncher;
      render();
    });
  }

  function destroy() {
    g.clearInterval(ui.hrefTimer);
    ui.host?.remove();
    ui.host = null;
    ui.built = false;
    ui.refs = {};
  }

  ABCM.define('panel', {
    open, close, destroy, syncLauncher, applyAppearance, refreshLanguage, render, toast,
    isOpen: () => !!ui.host && !ui.refs.panel.hidden,
    isRunning: () => ui.view === 'running'
  });
})(globalThis);
