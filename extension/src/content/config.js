/* Copyright (c) 2026 Ehsan Enaloo. Released under the MIT License. */
/*
  Tunables and page-structure knowledge for the content scripts: request pacing, timeouts, the
  selectors used to drive a site's own menus, and the words that identify its Delete/Archive items
  in different interface languages.
*/
(function (g) {
  'use strict';
  if (g.ABCM?.__skip) return;
  const ABCM = g.ABCM;

  ABCM.define('config', {
    // Request pacing for the API ("fast") path.
    api: {
      timeoutMs: 10000,
      readTimeoutMs: 60000,     // for the text of a conversation, which can be long
      stopGraceMs: 2000,        // how long a reply may still take after Stop
      throttleMs: 250,          // minimum gap between request starts, shared by all workers
      concurrency: 3,           // parallel workers in the API phase (the page-UI phase is always serial)
      rateLimitBackoffMs: 2000, // base cooldown after a 429 without a Retry-After; doubles with every repeat
      rateLimitMaxBackoffMs: 30000,
      rateLimitJitter: 0.2,     // +/- share of random spread added to the backoff so workers do not retry in step
      rateLimitRetries: 3,      // retries of one chat after 429 before it is reported as rate limited
      chatgpt: {
        conversation: '/backend-api/conversation/',
        list: '/backend-api/conversations',
        session: '/api/auth/session',
        // Bodies the ChatGPT backend expects for "delete" (hide) and "archive".
        deleteBody: { is_visible: false },
        archiveBody: { is_archived: true },
        unarchiveBody: { is_archived: false }
      },
      claude: { organizations: '/api/organizations', sessions: '/v1/code/sessions', sessionHeaders: { 'anthropic-version': '2023-06-01', 'anthropic-beta': 'ccr-byoc-2025-07-29' } },
      grok: { conversations: '/rest/app-chat/conversations/soft', chat: '/rest/app-chat/conversations' },
      // Gemini has one endpoint for all calls; the call is named by an id. GzXR5e is DeleteConversation (read from the site's own script, 2026-11-03).
      // DeepSeek: same-origin REST with the user's own token (page storage key userToken). delete takes a list of ids.
      deepseek: { list: '/api/v0/chat_session/fetch_page', history: '/api/v0/chat/history_messages', remove: '/api/v0/chat_session/delete' },
      // Perplexity: same-origin REST. A thread is found by its slug in the list, then deleted by its entry id and write token.
      perplexity: { list: '/rest/thread/list_ask_threads', thread: '/rest/thread/', remove: '/rest/thread/delete_thread_by_entry_uuid', query: 'version=2.18&source=default' },
      gemini: { batchexecute: '/_/BardChatUi/data/batchexecute', deleteRpc: 'GzXR5e', listRpc: 'MaZiqc', readRpc: 'hNvQHb', readPageSize: 50, readMaxPages: 200, page: '/app' }
    },

    // After a delete: wait for the site to update its list, read it, and read it once more if a deleted chat is still there.
    verify: { waitMs: 1200, againMs: 2500, budgetMs: 20000 },

    delays: { short: 100, medium: 200, long: 300, extended: 500 },
    // rowGone: how long a row may take to leave the list when it is not known whether the click did anything.
    // rowGoneAfterAction: the same once the action was sent; a busy browser can need much longer than 3 s.
    timeouts: { elementWait: 2000, elementWaitShort: 1000, rowGone: 3000, rowGoneAfterAction: 15000 },

    selectors: {
      menuButton: 'button[aria-haspopup="menu"], [role="button"][aria-haspopup="menu"], button[aria-label*="options" i], button[aria-label*="more" i]',
      menu: '[role="menu"], [data-radix-menu-content], [data-slot="dropdown-menu-content"]',
      menuItem: '[role="menuitem"], button[role="menuitem"], button, [data-testid*="delete" i], [data-testid*="archive" i]',
      dialog: '[role="dialog"], [role="alertdialog"]',
      confirmButton: 'button, [role="button"], [data-testid*="delete" i], [data-testid*="confirm" i], button[type="submit"]',
      // Extra ways to find the menu item when its text does not match a known label.
      itemFallbacks: {
        delete: ['div[role="menuitem"] .text-token-text-error', 'div[role="menuitem"][data-testid*="delete" i]'],
        archive: ['div[role="menuitem"][data-testid*="archive" i]']
      }
    },

    // Words that identify the Delete / Archive item of a site's menu in each interface language.
    labels: {
      delete: ['delete', '删除', '刪除', '削除', '삭제', 'löschen', 'supprimer', 'eliminar', 'excluir', 'elimina', 'удалить', 'verwijderen', 'usuń', 'sil', 'hapus', 'xóa', 'ลบ', 'حذف', 'מחק', 'हटाएं', 'ta bort', 'slett', 'slet', 'poista', 'smazat', 'видалити', 'διαγραφή'],
      archive: ['archive', '归档', '封存', 'アーカイブ', '보관', 'archivieren', 'archiver', 'archivar', 'arquivar', 'archivia', 'архивировать', 'archiveren', 'archiwizuj', 'arşivle', 'arsipkan', 'lưu trữ', 'เก็บถาวร', 'أرشفة', 'העבר לארכיון', 'संग्रह करें', 'arkivera', 'arkiver', 'arkivér', 'arkistoi', 'archivovat', 'архівувати', 'αρχειοθέτηση', 'بایگانی']
    }
  });
})(globalThis);
