/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/*
  The site's own chat list, read with the user's session: the id of every chat and when it was last active. It only reads,
  and nothing is stored. Used to check that deleted chats are really gone and to select chats by age.

  These requests are internal to the sites and can change. So a chat that is missing from the list counts as gone only
  when the list was read to its end and also holds the other chats the sidebar shows (see covers()).
*/
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  const DAY = 24 * 60 * 60 * 1000;
  const CACHE_MS = 60 * 1000;
  const PAGE_GAP_MS = 150;
  let cache = null; // { at, site, path, list }

  /** A time as milliseconds: ISO text (UTC when it names no zone), seconds or milliseconds. null when it cannot be a chat's time. */
  function toTime(value) {
    let ms = NaN;
    if (typeof value === 'number') ms = value > 1e11 ? value : value * 1000;
    else if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)) ms = Date.parse(/(Z|[+-]\d\d:?\d\d)$/i.test(value) ? value : `${value}Z`);
    return ms > Date.UTC(2020, 0, 1) && ms < Date.now() + DAY ? ms : null;
  }

  /** The site would not give the list, for example because the user is signed out. */
  const refused = (reason, more) => Object.assign(new Error(reason), { outside: true, ...more });

  const fetchJson = async (path, init = {}) => {
    const res = await ABCM.apiEngine.timedFetch(new g.URL(path, g.location.origin).href, { credentials: 'include', ...init, headers: { Accept: 'application/json', ...init.headers } });
    if (!res.ok || res.redirected) throw refused(`list-${res.status}`, { status: res.status });
    return res.json();
  };
  const array = (value) => { if (!Array.isArray(value)) throw new Error('list-shape'); return value; };

  // Each reader is called for one page after the other: page(cursor) returns { chats: [[id, time]], next }.
  // next is the cursor of the following page, or null at the end. The first cursor is undefined.
  const READERS = {
    async chatgpt() {
      let token = await ABCM.apiEngine.getAccessToken();
      return async (offset = 0) => {
        const ask = () => fetchJson(`${ABCM.config.api.chatgpt.list}?offset=${offset}&limit=100&order=updated`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
        const page = await ask().catch(async (error) => {
          if (error.status !== 401 && error.status !== 403) throw error;
          token = await ABCM.apiEngine.getAccessToken(true);
          return ask();
        });
        const items = array(page?.items);
        const end = offset + items.length;
        // "total" is only one more than what was read while more follows.
        return { chats: items.map((chat) => [chat?.id, chat?.update_time ?? chat?.create_time]), next: items.length && !(end >= Number(page.total)) ? end : null };
      };
    },

    async claude() {
      const org = await ABCM.apiEngine.getClaudeOrg();
      if (!org) throw refused('no-org');
      const size = 100;
      return async (offset = 0) => {
        const items = array(await fetchJson(`${ABCM.config.api.claude.organizations}/${encodeURIComponent(org)}/chat_conversations?limit=${size}&offset=${offset}`));
        return { chats: items.map((chat) => [chat?.uuid, chat?.updated_at]), next: items.length === size ? offset + size : null };
      };
    },

    async gemini() {
      return async (cursor = null) => {
        const { listRpc } = ABCM.config.api.gemini;
        const reply = await ABCM.apiEngine.geminiRpc(listRpc, [13, cursor, [0, null, 1]], '');
        if (!reply.ok) throw refused(reply.reason, { outside: reply.reason !== 'api-bad-answer' });
        const data = array(JSON.parse(reply.entry[2]));
        const chats = [];
        const walk = (node) => {
          if (!Array.isArray(node)) return;
          if (typeof node[0] === 'string' && /^c_[\w-]+$/.test(node[0])) chats.push([node[0].slice(2), node[5]?.[0]]);
          else node.forEach(walk);
        };
        walk(data);
        return { chats, next: typeof data[1] === 'string' && data[1] ? data[1] : null };
      };
    },

    async grok() {
      return async (token = '') => {
        const page = await fetchJson(`${ABCM.config.api.grok.chat}?pageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
        return { chats: array(page?.conversations).map((chat) => [chat?.conversationId, chat?.modifyTime ?? chat?.createTime]), next: page.nextPageToken || null };
      };
    },

    async deepseek() {
      const token = ABCM.apiEngine.deepseekToken();
      if (!token) throw refused('no-token');
      return async (before = null) => {
        const query = `lte_cursor.pinned=false${before === null ? '' : `&lte_cursor.updated_at=${encodeURIComponent(before)}`}`;
        const reply = await fetchJson(`${ABCM.config.api.deepseek.list}?${query}`, { headers: ABCM.apiEngine.deepseekHeaders(token) });
        if (reply?.code !== 0 || reply.data?.biz_code !== 0) throw refused('list-refused');
        const items = array(reply.data.biz_data?.chat_sessions);
        return { chats: items.map((chat) => [chat?.id, chat?.updated_at]), next: reply.data.biz_data.has_more ? items.at(-1)?.updated_at ?? undefined : null };
      };
    },

    async perplexity() {
      const { list, query } = ABCM.config.api.perplexity;
      return async (offset = 0) => {
        const items = array(await fetchJson(`${list}?${query}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ limit: 20, ascending: false, offset, search_term: '', exclude_asi: false }) }));
        return { chats: items.map((chat) => [chat?.slug, chat?.last_query_datetime]), next: items.length ? offset + items.length : null };
      };
    }
  };

  const supports = () => Object.hasOwn(READERS, ABCM.sites.current()?.id || '');

  /**
   * Reads the list page by page. Returns { complete, times } where times is a Map of chat id to milliseconds (or null when
   * the site gave no usable time). complete is false when the time ran out, Stop was pressed or a page did not follow.
   * Throws when the first page cannot be read.
   */
  async function read({ budgetMs = 20000, fresh = false } = {}) {
    const site = ABCM.sites.current()?.id;
    if (!supports()) throw new Error('unsupported');
    const path = /^\/u\/\d+/.exec(g.location.pathname)?.[0] || ''; // a second Google account has its own list
    if (!fresh && cache && cache.site === site && cache.path === path && Date.now() - cache.at < CACHE_MS) return cache.list;
    cache = null;
    const until = Date.now() + budgetMs;
    const page = await READERS[site]();
    const times = new Map();
    let complete = false;
    let cursor;
    for (let first = true; ; first = false) {
      let got;
      try { got = await page(cursor); } catch (error) {
        if (first) throw error;
        ABCM.warn('the chat list was not read to its end', error);
        break;
      }
      const before = times.size;
      let unreadable = 0;
      for (const [id, time] of got.chats) if (typeof id === 'string' && id) { if (!times.has(id)) times.set(id, toTime(time)); } else unreadable += 1;
      if (unreadable) { if (unreadable === got.chats.length) throw new Error('list-shape'); break; }
      if (got.next === null) { complete = true; break; }
      // The same page again: the site does not follow the cursor, so the rest is unknown.
      if (times.size === before || got.next === undefined || got.next === cursor) break;
      cursor = got.next;
      if (Date.now() > until || ABCM.state.stopRequested) break;
      await ABCM.util.delay(PAGE_GAP_MS);
    }
    const list = { complete, times };
    if (complete) cache = { at: Date.now(), site, path, list };
    return list;
  }

  /** Chats that the list is known not to hold always: a ChatGPT Project's chats and Claude's Code and Cowork sessions. */
  function listable(id, url = '') {
    if (!id || String(id).startsWith('t:')) return false;
    const site = ABCM.sites.current()?.id;
    if (site === 'chatgpt') return !/\/g\/[^/]+\/c\//.test(url);
    if (site === 'claude') return !/^(session|cse)_/.test(id);
    return true;
  }

  /** Whether a chat missing from this list can be called gone. gone: the ids that are being looked up. */
  function covers(list, gone) {
    if (!list?.complete) return false;
    const others = ABCM.dom.getAllConversations()
      .filter((row) => !row.closest('[data-abcm-retired]'))
      .map((row) => ({ id: ABCM.dom.idFromElement(row), url: ABCM.dom.urlOf(row) }))
      .filter(({ id, url }) => !gone.has(id) && listable(id, url));
    return others.length ? others.every(({ id }) => list.times.has(id)) : list.times.size > 0;
  }

  /** Looks chats up in the list just read: a Map of id to 'still-listed' | 'no-longer-listed' | 'not-confirmed'. */
  function lookUp(list, items) {
    const trusted = covers(list, new Set(items.map((item) => item.id)));
    return new Map(items.map(({ id, url }) => [id, list.times.has(id) ? 'still-listed' : trusted && listable(id, url) ? 'no-longer-listed' : 'not-confirmed']));
  }

  ABCM.define('siteList', { supports, read, listable, lookUp, toTime, forget: () => { cache = null; } });
})(globalThis);
