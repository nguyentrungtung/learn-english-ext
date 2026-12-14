import {
  ensureInitialized,
  getVocabList,
  saveVocabList,
  getSettings,
  getDueWords,
  applyRepitReview
} from '../shared/storage.js';

const ALARM_PREFIX = 'vocab_reminder_';
const BADGE_ALARM = 'vocab_badge_refresh';

chrome.runtime.onInstalled.addListener(async () => {
  await ensureInitialized();
  await setupAlarms();
  await updateDueBadge();
});

chrome.runtime.onStartup.addListener(async () => {
  await ensureInitialized();
  await setupAlarms();
  await updateDueBadge();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === BADGE_ALARM) {
    await updateDueBadge();
    return;
  }
  if (alarm.name.startsWith(ALARM_PREFIX)) {
    await triggerVocabularyReminder({ force: false });
  }
});

chrome.notifications.onClicked.addListener(async (notificationId) => {
  await chrome.notifications.clear(notificationId);
  const url = chrome.runtime.getURL('src/manager/manager.html#study');
  await chrome.tabs.create({ url });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message?.type === 'RESCHEDULE_ALARMS') {
      await setupAlarms();
      await updateDueBadge();
      sendResponse({ ok: true });
      return;
    }

    if (message?.type === 'UPDATE_BADGE') {
      const count = await updateDueBadge();
      sendResponse({ ok: true, count });
      return;
    }

    if (message?.type === 'TEST_REMINDER') {
      const result = await triggerVocabularyReminder({ force: true });
      sendResponse(result);
      return;
    }

    if (message?.type === 'APPLY_REPIT_REVIEW') {
      await applyRepitReview(message.wordId, message.action);
      await updateDueBadge();
      sendResponse({ ok: true });
      return;
    }

    if (message?.type === 'FETCH_TTS_AUDIO') {
      try {
        const tl = message.accent === 'en-GB' ? 'en-GB' : 'en';
        const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(message.text || '')}&tl=${tl}&client=tw-ob`;
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const buf = await resp.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        const dataUrl = `data:audio/mpeg;base64,${btoa(binary)}`;
        sendResponse({ ok: true, dataUrl });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
      return;
    }

    if (message?.type === 'TRANSLATE_EN_VI') {
      try {
        const text = String(message.text || '').trim();
        if (!text) throw new Error('Empty text');
        const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q=${encodeURIComponent(text)}`;
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json = await resp.json();
        const translated = (json?.[0] || []).map((seg) => seg?.[0] || '').join('').trim();

        if (translated && message.wordId) {
          const list = await getVocabList();
          const idx = list.findIndex((w) => w.id === message.wordId);
          if (idx >= 0 && Array.isArray(list[idx].examples) && list[idx].examples[0]) {
            list[idx].examples[0].vi = translated;
            await saveVocabList(list);
          }
        }
        sendResponse({ ok: true, translated });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
      return;
    }

    if (message?.type === 'GET_NEXT_OVERLAY_WORD') {
      await ensureInitialized();
      const settings = await getSettings();
      if (!settings.reminderEnabled || !settings.overlayEnabled || isWithinQuietHours(settings)) {
        sendResponse({ ok: false, skipped: true });
        return;
      }
      const list = await getVocabList();
      const dueWords = getDueWords(list);
      const pool = dueWords.length > 0 ? dueWords : list.filter((w) => !w.srs?.mastered);
      if (pool.length === 0) {
        sendResponse({ ok: false, skipped: true });
        return;
      }
      // Pick randomly across due words so passive popups feel fresh
      const word = pool[Math.floor(Math.random() * pool.length)];
      sendResponse({ ok: true, word, settings });
      return;
    }

    sendResponse({ ok: false, error: 'Unknown message type' });
  })();
  return true;
});

/**
 * Configure chrome.alarms based on user settings.
 */
export async function setupAlarms() {
  const existing = await chrome.alarms.getAll();
  for (const alarm of existing) {
    if (alarm.name.startsWith(ALARM_PREFIX) || alarm.name === BADGE_ALARM) {
      await chrome.alarms.clear(alarm.name);
    }
  }

  // Periodic badge refresh every 15 minutes
  chrome.alarms.create(BADGE_ALARM, { periodInMinutes: 15 });

  const settings = await getSettings();
  if (!settings.reminderEnabled) return;

  if (settings.reminderMode === 'daily_times') {
    const times = Array.isArray(settings.dailyTimes) && settings.dailyTimes.length
      ? settings.dailyTimes
      : ['08:00', '12:30', '20:00'];

    times.forEach((timeStr, idx) => {
      const nextWhen = getNextTimestampForTime(timeStr);
      if (nextWhen) {
        chrome.alarms.create(`${ALARM_PREFIX}daily_${idx}`, {
          when: nextWhen,
          periodInMinutes: 24 * 60
        });
      }
    });
  } else if (settings.reminderMode === 'seconds') {
    // Content script handles exact seconds-level auto-popup on active tabs;
    // keep a 30-min background alarm for Chrome Notification / Telegram if enabled
    chrome.alarms.create(`${ALARM_PREFIX}interval`, {
      delayInMinutes: 30,
      periodInMinutes: 30
    });
  } else {
    const minutes = Math.max(1, Number(settings.intervalMinutes) || 120);
    chrome.alarms.create(`${ALARM_PREFIX}interval`, {
      delayInMinutes: minutes,
      periodInMinutes: minutes
    });
  }
}

function getNextTimestampForTime(timeStr) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr || '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;

  const now = new Date();
  const target = new Date(now);
  target.setHours(hours, minutes, 0, 0);
  if (target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

function isWithinQuietHours(settings) {
  if (!settings.quietHoursEnabled) return false;
  const now = new Date();
  const currentMins = now.getHours() * 60 + now.getMinutes();

  const [sh, sm] = String(settings.quietStart || '23:00').split(':').map(Number);
  const [eh, em] = String(settings.quietEnd || '07:00').split(':').map(Number);
  const startMins = (sh || 0) * 60 + (sm || 0);
  const endMins = (eh || 0) * 60 + (em || 0);

  if (startMins <= endMins) {
    return currentMins >= startMins && currentMins < endMins;
  }
  return currentMins >= startMins || currentMins < endMins;
}

export async function updateDueBadge() {
  const list = await getVocabList();
  const dueCount = getDueWords(list).length;
  const text = dueCount > 0 ? (dueCount > 99 ? '99+' : String(dueCount)) : '';
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color: '#4f46e5' });
  return dueCount;
}

async function triggerVocabularyReminder({ force = false } = {}) {
  const settings = await getSettings();
  if (!force && (!settings.reminderEnabled || isWithinQuietHours(settings))) {
    return { ok: true, skipped: true, reason: 'disabled_or_quiet_hours' };
  }

  const vocabList = await getVocabList();
  const dueWords = getDueWords(vocabList);
  const pool = dueWords.length > 0
    ? dueWords
    : vocabList.filter((w) => !w.srs?.mastered);

  if (pool.length === 0) {
    return { ok: true, skipped: true, reason: 'no_active_words' };
  }

  const count = Math.max(1, Math.min(5, Number(settings.wordsPerReminder) || 1));
  const selected = pool.slice(0, count);

  const results = { ok: true, overlay: false, chrome: false, telegram: false, telegramError: null };

  if (settings.overlayEnabled && selected.length > 0) {
    results.overlay = await showOverlayOnActiveTab(selected[0], settings);
  }

  if (settings.chromeNotifyEnabled) {
    const iconUrl = chrome.runtime.getURL('icons/icon-128.png');
    for (const word of selected) {
      const notifId = `vocab_${word.id}_${Date.now()}`;
      const whenHint = word.fiveW?.when ? `\n⏰ Khi nào: ${word.fiveW.when}` : '';
      await chrome.notifications.create(notifId, {
        type: 'basic',
        iconUrl,
        title: `${word.emoji || '📘'} ${word.word} ${word.ipa || ''}`.trim(),
        message: `${word.meaning}${whenHint}`,
        priority: 2
      });
    }
    results.chrome = true;
  }

  if (settings.telegramEnabled && settings.telegramBotToken && settings.telegramChatId) {
    try {
      for (const word of selected) {
        await sendTelegramMessage(
          settings.telegramBotToken.trim(),
          settings.telegramChatId.trim(),
          formatTelegramWord(word)
        );
      }
      results.telegram = true;
    } catch (err) {
      results.telegramError = err.message;
    }
  }

  await updateDueBadge();
  return results;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatTelegramWord(w) {
  const ex = w.examples?.[0];
  const lines = [
    `${w.emoji || '📘'} <b>${escapeHtml(w.word)}</b> <code>${escapeHtml(w.ipa)}</code> (${escapeHtml(w.partOfSpeech)})`,
    `🇻🇳 <b>Nghĩa:</b> ${escapeHtml(w.meaning)}`,
    ''
  ];

  if (w.fiveW?.what) lines.push(`🔹 <b>What:</b> ${escapeHtml(w.fiveW.what)}`);
  if (w.fiveW?.why) lines.push(`🔹 <b>Why:</b> ${escapeHtml(w.fiveW.why)}`);
  if (w.fiveW?.when) lines.push(`🔹 <b>When:</b> ${escapeHtml(w.fiveW.when)}`);
  if (w.fiveW?.where) lines.push(`🔹 <b>Where:</b> ${escapeHtml(w.fiveW.where)}`);
  if (w.fiveW?.how) lines.push(`🔹 <b>How:</b> ${escapeHtml(w.fiveW.how)}`);

  if (ex) {
    lines.push('', `💬 <i>${escapeHtml(ex.en)}</i>`, `↳ ${escapeHtml(ex.vi)}`);
  }

  return lines.join('\n');
}

async function sendTelegramMessage(token, chatId, htmlText) {
  const endpoint = `https://api.telegram.org/bot${token}/sendMessage`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true
    })
  });
  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`Telegram API ${resp.status}: ${body}`);
  }
}

async function showOverlayOnActiveTab(word, settings) {
  try {
    let tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    let targetTab = tabs.find((t) => t.id && /^https?:\/\//i.test(t.url || ''));

    if (!targetTab) {
      const allHttpTabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
      targetTab = allHttpTabs.find((t) => t.active) || allHttpTabs[0];
    }

    if (!targetTab?.id) return false;

    try {
      await chrome.tabs.sendMessage(targetTab.id, {
        type: 'SHOW_VOCAB_OVERLAY',
        word,
        settings
      });
      return true;
    } catch (_) {
      // Tab may have been open before extension reload; inject content script then retry
      await chrome.scripting.executeScript({
        target: { tabId: targetTab.id },
        files: ['src/content/overlay.js']
      });
      await chrome.tabs.sendMessage(targetTab.id, {
        type: 'SHOW_VOCAB_OVERLAY',
        word,
        settings
      });
      return true;
    }
  } catch (err) {
    console.warn('Could not show overlay on tab:', err);
    return false;
  }
}
