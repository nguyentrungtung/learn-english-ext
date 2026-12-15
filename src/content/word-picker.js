/**
 * Word picker: select an English word on any page -> "➕ Thêm từ" button.
 * The service worker checks the vocab list and either adds the word or reports it exists.
 */
(() => {
  if (globalThis.__fiveWWordPickerLoaded) return;
  globalThis.__fiveWWordPickerLoaded = true;

  const HOST_ID = 'fivew-word-picker-host';
  let enabled = true;
  let host = null;
  let shadow = null;
  let hideTimer = null;
  let lastSelection = null; // { text, context, rect }

  const WORDLIKE = /^[A-Za-z][A-Za-z'’ -]{0,39}$/;

  chrome.storage.local.get('user_settings').then(({ user_settings: s = {} }) => {
    enabled = s.wordPickerEnabled !== false;
  }).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.user_settings) {
      enabled = changes.user_settings.newValue?.wordPickerEnabled !== false;
      if (!enabled) hide();
    }
  });

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function isEditable(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(el?.closest?.('input, textarea, [contenteditable=""], [contenteditable="true"]'));
  }

  /** The sentence around the selection, used as the word's example. */
  function getContextSentence(range, text) {
    const el = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const block = el?.closest?.('p, li, td, th, dd, blockquote, h1, h2, h3, h4, h5, h6, figcaption, article, section, div') || el;
    const full = String(block?.innerText || block?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!full) return '';
    const needle = text.toLowerCase();
    const sentences = full.split(/(?<=[.!?…])\s+(?=[A-Z0-9"“'‘(])/);
    const hit = sentences.find((s) => s.toLowerCase().includes(needle)) || '';
    return hit.length >= text.length + 3 && hit.length <= 220 ? hit : '';
  }

  function readSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const text = sel.toString().replace(/\s+/g, ' ').trim();
    if (!text || !WORDLIKE.test(text) || text.split(' ').length > 4) return null;
    const range = sel.getRangeAt(0);
    if (isEditable(range.startContainer)) return null;
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;
    return { text, context: getContextSentence(range, text), rect };
  }

  function ensureHost() {
    if (host && document.documentElement.contains(host)) return;
    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .wrap { position: fixed; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
        .btn {
          display: inline-flex; align-items: center; gap: 4px;
          padding: 5px 10px; border-radius: 999px; border: none; cursor: pointer;
          background: #4f46e5; color: #fff; font-size: 13px; font-weight: 600;
          box-shadow: 0 4px 14px rgba(79,70,229,.35);
        }
        .btn:hover { background: #4338ca; }
        .btn[disabled] { opacity: .8; cursor: progress; }
        .card {
          width: 290px; padding: 12px 14px; border-radius: 12px; background: #fff; color: #111827;
          box-shadow: 0 10px 30px rgba(0,0,0,.18); border: 1px solid #e5e7eb; font-size: 13px; line-height: 1.45;
        }
        .status { font-weight: 700; margin-bottom: 6px; }
        .status.added { color: #15803d; }
        .status.exists { color: #1d4ed8; }
        .status.error { color: #b91c1c; }
        .word { font-size: 16px; font-weight: 800; }
        .ipa { color: #4f46e5; margin-left: 6px; }
        .pos { color: #6b7280; font-size: 12px; margin-left: 4px; }
        .meaning { margin-top: 4px; }
        .note { margin-top: 6px; color: #6b7280; font-size: 12px; }
        .close { float: right; border: none; background: none; cursor: pointer; font-size: 15px; color: #9ca3af; padding: 0 0 0 8px; }
      </style>
      <div class="wrap" id="wrap"></div>`;
    document.documentElement.appendChild(host);
  }

  function place(wrap, rect, width = 0) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect ? rect.left : vw - width - 16;
    let top = rect ? rect.bottom + 8 : 16;
    if (width) left = Math.min(Math.max(8, left), vw - width - 8);
    if (rect && top > vh - 60) top = Math.max(8, rect.top - 44);
    wrap.style.left = `${Math.round(left)}px`;
    wrap.style.top = `${Math.round(top)}px`;
  }

  function hide() {
    clearTimeout(hideTimer);
    if (host) host.remove();
    host = null;
    shadow = null;
  }

  function showButton(selection) {
    ensureHost();
    const wrap = shadow.getElementById('wrap');
    wrap.innerHTML = '<button class="btn" id="addBtn" title="Thêm vào kho từ vựng 5W English">➕ Thêm từ</button>';
    place(wrap, selection.rect, 100);
    const btn = shadow.getElementById('addBtn');
    // Keep the page selection when pressing the button
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      addWord(selection);
    });
  }

  function showResult(res, rect) {
    ensureHost();
    const wrap = shadow.getElementById('wrap');
    let html;
    if (!res?.ok) {
      html = `<div class="status error">⚠️ Không thêm được</div><div>${escapeHtml(res?.error || 'Lỗi không xác định.')}</div>`;
    } else {
      const w = res.word || {};
      const statusHtml = res.status === 'added'
        ? '<div class="status added">✅ Đã thêm vào kho từ vựng</div>'
        : '<div class="status exists">ℹ️ Từ này đã có trong kho</div>';
      const baseNote = res.status === 'exists' && res.match === 'base'
        ? `<div class="note">"${escapeHtml(res.query)}" có vẻ là dạng của từ gốc "${escapeHtml(w.word)}" đã có.</div>
           <div style="margin-top:8px"><button class="btn" id="forceBtn">➕ Vẫn thêm "${escapeHtml(res.query)}"</button></div>` : '';
      const addedNote = res.status === 'added'
        ? '<div class="note">Từ mới sẽ xuất hiện trong lượt học tiếp theo.</div>' : '';
      html = `${statusHtml}
        <div><span class="word">${escapeHtml(w.word)}</span>${w.ipa ? `<span class="ipa">${escapeHtml(w.ipa)}</span>` : ''}${w.partOfSpeech ? `<span class="pos">· ${escapeHtml(w.partOfSpeech)}</span>` : ''}</div>
        <div class="meaning">${escapeHtml(w.meaning)}</div>${baseNote}${addedNote}`;
    }
    wrap.innerHTML = `<div class="card"><button class="close" id="closeBtn" title="Đóng">✕</button>${html}</div>`;
    place(wrap, rect, 290);
    shadow.getElementById('closeBtn').addEventListener('click', hide);
    const forceBtn = shadow.getElementById('forceBtn');
    if (forceBtn) {
      forceBtn.addEventListener('mousedown', (e) => e.preventDefault());
      forceBtn.addEventListener('click', () => {
        forceBtn.disabled = true;
        forceBtn.textContent = '⏳ Đang tra...';
        clearTimeout(hideTimer);
        addWord({ ...lastResultSelection, force: true });
      });
    }
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, 6000);
  }

  let lastResultSelection = null;

  async function addWord(selection) {
    lastResultSelection = selection;
    const btn = shadow?.getElementById('addBtn');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Đang tra...';
    }
    let res;
    try {
      res = await chrome.runtime.sendMessage({
        type: 'ADD_WORD_FROM_PAGE',
        text: selection.text,
        context: selection.context,
        sourceUrl: location.href,
        sourceTitle: document.title,
        force: Boolean(selection.force)
      });
    } catch (_) {
      res = { ok: false, error: 'Extension vừa được tải lại — hãy tải lại trang này.' };
    }
    showResult(res, selection.rect);
  }

  document.addEventListener('mouseup', (e) => {
    if (!enabled || (host && e.composedPath().includes(host))) return;
    setTimeout(() => {
      const selection = readSelection();
      lastSelection = selection;
      if (selection) showButton(selection);
      else if (shadow?.getElementById('addBtn')) hide();
    }, 10);
  }, true);

  document.addEventListener('mousedown', (e) => {
    if (host && !e.composedPath().includes(host) && shadow?.getElementById('addBtn')) hide();
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  }, true);

  window.addEventListener('scroll', () => {
    if (shadow?.getElementById('addBtn')) hide();
  }, { passive: true, capture: true });

  // Right-click menu "➕ Thêm ... vào 5W English" (works even when the button is turned off)
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'PICKER_ADD_SELECTION') {
      const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
      const sameText = (sel) => sel && norm(sel.text) === norm(message.text);
      const current = readSelection();
      const selection = (sameText(current) && current) || (sameText(lastSelection) && lastSelection)
        || { text: norm(message.text), context: '', rect: null };
      ensureHost();
      addWord(selection);
      sendResponse({ ok: true });
    }
    return false;
  });
})();
