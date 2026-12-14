import {
  getVocabList,
  saveVocabList,
  getSettings,
  saveSettings,
  getStats,
  getDueWords,
  upsertWord,
  deleteWord,
  applyRepitReview,
  normalizeWord,
  REPIT_PRESETS
} from '../shared/storage.js';
import { speakText } from '../shared/tts.js';

// Navigation tabs
const navItems = document.querySelectorAll('.nav-item');
const tabPanels = document.querySelectorAll('.tab-panel');
const sidebarStats = document.getElementById('sidebarStats');

// Vocab elements
const vocabGrid = document.getElementById('vocabGrid');
const searchInput = document.getElementById('searchInput');
const statusFilter = document.getElementById('statusFilter');
const topicFilter = document.getElementById('topicFilter');
const addWordBtn = document.getElementById('addWordBtn');

// Modal elements
const wordModal = document.getElementById('wordModal');
const modalTitle = document.getElementById('modalTitle');
const wordForm = document.getElementById('wordForm');
const closeModalBtn = document.getElementById('closeModalBtn');
const cancelModalBtn = document.getElementById('cancelModalBtn');
const modalBackdrop = document.getElementById('modalBackdrop');

// JSON elements
const importMode = document.getElementById('importMode');
const jsonFileInput = document.getElementById('jsonFileInput');
const importStatus = document.getElementById('importStatus');
const exportJsonBtn = document.getElementById('exportJsonBtn');
const downloadTemplateBtn = document.getElementById('downloadTemplateBtn');

// Settings elements
const settingsStatus = document.getElementById('settingsStatus');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');
const testNotifyBtn = document.getElementById('testNotifyBtn');
const reminderModeEl = document.getElementById('reminderMode');
const secondsGroup = document.getElementById('secondsGroup');
const intervalGroup = document.getElementById('intervalGroup');
const dailyTimesGroup = document.getElementById('dailyTimesGroup');
const repitPresetEl = document.getElementById('repitPreset');
const repitIntervalsEl = document.getElementById('repitIntervals');

let vocabCache = [];
let settingsCache = null;
let renderLimit = 60;

function switchTab(tabName) {
  navItems.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
  tabPanels.forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${tabName}`));
}

navItems.forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function refreshAll() {
  const [list, settings, stats] = await Promise.all([
    getVocabList(),
    getSettings(),
    getStats()
  ]);

  vocabCache = list;
  settingsCache = settings;

  renderSidebarStats(list, stats);
  populateTopicFilter(list);
  renderVocabGrid();
  populateSettingsForm(settings);
  chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' }).catch(() => {});
}

function renderSidebarStats(list, stats) {
  const now = Date.now();
  const due = getDueWords(list, now).length;
  const mastered = list.filter((w) => w.srs?.mastered).length;
  const learning = list.length - mastered;

  sidebarStats.innerHTML = `
    <div class="stat-line"><span>🔥 Chuỗi học:</span><strong>${stats.streakDays || 0} ngày</strong></div>
    <div class="stat-line"><span>📚 Tổng số từ:</span><strong>${list.length}</strong></div>
    <div class="stat-line"><span>⏰ Cần ôn ngay:</span><strong>${due}</strong></div>
    <div class="stat-line"><span>🌱 Đang học:</span><strong>${learning}</strong></div>
    <div class="stat-line"><span>🎓 Đã thuộc:</span><strong>${mastered}</strong></div>
  `;
}

function populateTopicFilter(list) {
  const current = topicFilter.value;
  const topics = [...new Set(list.map((w) => w.topic).filter(Boolean))].sort();
  topicFilter.innerHTML = '<option value="all">Tất cả chủ đề</option>' +
    topics.map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  if (topics.includes(current)) topicFilter.value = current;
}

function renderVocabGrid() {
  const q = searchInput.value.trim().toLowerCase();
  const status = statusFilter.value;
  const topic = topicFilter.value;
  const now = Date.now();

  const filtered = vocabCache.filter((w) => {
    if (topic !== 'all' && w.topic !== topic) return false;
    const isMastered = Boolean(w.srs?.mastered);
    const isDue = !isMastered && (w.srs?.nextReview || 0) <= now;

    if (status === 'mastered' && !isMastered) return false;
    if (status === 'due' && !isDue) return false;
    if (status === 'learning' && isMastered) return false;

    if (q) {
      const hay = `${w.word} ${w.meaning} ${w.topic} ${w.fiveW?.what || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    vocabGrid.innerHTML = '<div class="box full-width">Không tìm thấy từ vựng phù hợp.</div>';
    return;
  }

  const visible = filtered.slice(0, renderLimit);
  const cardsHtml = visible.map((w) => {
    const isMastered = Boolean(w.srs?.mastered);
    const isDue = !isMastered && (w.srs?.nextReview || 0) <= now;
    const badge = isMastered
      ? '<span class="badge badge-mastered">🎓 Đã thuộc</span>'
      : isDue
        ? '<span class="badge badge-due">⏰ Cần ôn</span>'
        : `<span class="badge badge-learning">Box ${(w.srs?.box || 0) + 1}</span>`;

    const imgSrc = w.image
      ? (/^(https?:|data:|blob:|chrome-extension:)/i.test(w.image) ? w.image : chrome.runtime.getURL(w.image))
      : '';
    const visualHtml = imgSrc
      ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(w.word)}" loading="lazy" />`
      : `<span class="visual-emoji">${escapeHtml(w.emoji || '📘')}</span>`;

    return `
      <div class="word-card" data-id="${escapeHtml(w.id)}">
        <div class="word-card-visual">
          ${visualHtml}
          <span class="visual-level">${escapeHtml(w.level || 'Core')}</span>
        </div>
        <div class="word-card-top">
          <div>
            <div class="word-card-title">
              <h3>${escapeHtml(w.word)}</h3>
              <button class="btn btn-secondary btn-sm speak-btn" data-word="${escapeHtml(w.word)}" title="Nghe phát âm">🔊</button>
            </div>
            <div class="ipa">${escapeHtml(w.ipa)} · ${escapeHtml(w.partOfSpeech)} · ${escapeHtml(w.topic)}</div>
          </div>
          ${badge}
        </div>

        <div class="word-meaning">${escapeHtml(w.meaning)}</div>

        <div class="word-5w-mini">
          ${w.fiveW?.when ? `<div><strong>When:</strong> ${escapeHtml(w.fiveW.when)}</div>` : ''}
          ${w.fiveW?.where ? `<div><strong>Where:</strong> ${escapeHtml(w.fiveW.where)}</div>` : ''}
          ${w.fiveW?.how ? `<div><strong>How:</strong> ${escapeHtml(w.fiveW.how)}</div>` : ''}
        </div>

        <div class="word-card-actions">
          <div class="btn-row">
            <button class="btn btn-secondary btn-sm edit-btn" data-id="${escapeHtml(w.id)}">✏️ Sửa</button>
            <button class="btn btn-success btn-sm toggle-master-btn" data-id="${escapeHtml(w.id)}">
              ${isMastered ? '↩️ Học lại' : '🎓 Đã thuộc'}
            </button>
          </div>
          <button class="btn btn-danger btn-sm delete-btn" data-id="${escapeHtml(w.id)}">🗑️</button>
        </div>
      </div>
    `;
  }).join('');

  const loadMoreHtml = filtered.length > renderLimit
    ? `<div class="box full-width" style="align-items:center;">
         <p class="muted">Đang hiển thị ${visible.length} / ${filtered.length} từ</p>
         <button id="loadMoreBtn" class="btn btn-secondary">Hiển thị thêm 60 từ</button>
       </div>`
    : '';

  vocabGrid.innerHTML = cardsHtml + loadMoreHtml;
}

vocabGrid.addEventListener('click', async (e) => {
  if (e.target.closest('#loadMoreBtn')) {
    renderLimit += 60;
    renderVocabGrid();
    return;
  }
  const speakBtn = e.target.closest('.speak-btn');
  if (speakBtn) {
    speakText(speakBtn.dataset.word, {
      provider: settingsCache.ttsProvider,
      accent: settingsCache.ttsAccent,
      rate: settingsCache.ttsRate
    });
    return;
  }

  const editBtn = e.target.closest('.edit-btn');
  if (editBtn) {
    openWordModal(editBtn.dataset.id);
    return;
  }

  const toggleBtn = e.target.closest('.toggle-master-btn');
  if (toggleBtn) {
    const word = vocabCache.find((w) => w.id === toggleBtn.dataset.id);
    if (!word) return;
    await applyRepitReview(word.id, word.srs?.mastered ? 'unmaster' : 'mastered');
    await refreshAll();
    return;
  }

  const delBtn = e.target.closest('.delete-btn');
  if (delBtn) {
    await deleteWord(delBtn.dataset.id);
    await refreshAll();
  }
});

searchInput.addEventListener('input', () => { renderLimit = 60; renderVocabGrid(); });
statusFilter.addEventListener('change', () => { renderLimit = 60; renderVocabGrid(); });
topicFilter.addEventListener('change', () => { renderLimit = 60; renderVocabGrid(); });

// Modal Add / Edit
function openWordModal(wordId = null) {
  const word = wordId ? vocabCache.find((w) => w.id === wordId) : null;
  modalTitle.textContent = word ? `Sửa từ: ${word.word}` : 'Thêm từ vựng mới';

  document.getElementById('editWordId').value = word?.id || '';
  document.getElementById('fWord').value = word?.word || '';
  document.getElementById('fIpa').value = word?.ipa || '';
  document.getElementById('fPos').value = word?.partOfSpeech || 'verb';
  document.getElementById('fLevel').value = word?.level || 'B1';
  document.getElementById('fTopic').value = word?.topic || 'Daily Life';
  document.getElementById('fMeaning').value = word?.meaning || '';
  document.getElementById('fEmoji').value = word?.emoji || '📘';
  document.getElementById('fImage').value = word?.image || '';
  document.getElementById('fWhat').value = word?.fiveW?.what || '';
  document.getElementById('fWhy').value = word?.fiveW?.why || '';
  document.getElementById('fWhen').value = word?.fiveW?.when || '';
  document.getElementById('fWhere').value = word?.fiveW?.where || '';
  document.getElementById('fHow').value = word?.fiveW?.how || '';
  document.getElementById('fExEn').value = word?.examples?.[0]?.en || '';
  document.getElementById('fExVi').value = word?.examples?.[0]?.vi || '';

  wordModal.classList.remove('hidden');
}

function closeWordModal() {
  wordModal.classList.add('hidden');
}

addWordBtn.addEventListener('click', () => openWordModal(null));
closeModalBtn.addEventListener('click', closeWordModal);
cancelModalBtn.addEventListener('click', closeWordModal);
modalBackdrop.addEventListener('click', closeWordModal);

wordForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const exEn = document.getElementById('fExEn').value.trim();
  const exVi = document.getElementById('fExVi').value.trim();

  await upsertWord({
    id: document.getElementById('editWordId').value || undefined,
    word: document.getElementById('fWord').value,
    ipa: document.getElementById('fIpa').value,
    partOfSpeech: document.getElementById('fPos').value,
    level: document.getElementById('fLevel').value,
    topic: document.getElementById('fTopic').value,
    meaning: document.getElementById('fMeaning').value,
    emoji: document.getElementById('fEmoji').value || '📘',
    image: document.getElementById('fImage').value,
    fiveW: {
      what: document.getElementById('fWhat').value,
      why: document.getElementById('fWhy').value,
      when: document.getElementById('fWhen').value,
      where: document.getElementById('fWhere').value,
      how: document.getElementById('fHow').value
    },
    examples: exEn ? [{ en: exEn, vi: exVi }] : []
  });

  closeWordModal();
  await refreshAll();
});

// JSON Import / Export
jsonFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed)) {
      throw new Error('File JSON phải là một mảng [...] các đối tượng từ vựng.');
    }

    const incoming = parsed
      .filter((item) => item && item.word && item.meaning)
      .map((item, idx) => normalizeWord(item, idx));

    if (incoming.length === 0) {
      throw new Error('Không tìm thấy từ hợp lệ (cần ít nhất trường "word" và "meaning").');
    }

    if (importMode.value === 'replace') {
      await saveVocabList(incoming);
      importStatus.textContent = `✅ Đã thay thế kho từ bằng ${incoming.length} từ mới.`;
    } else {
      const existingMap = new Set(vocabCache.map((w) => w.word.toLowerCase()));
      const newOnes = incoming.filter((w) => !existingMap.has(w.word.toLowerCase()));
      await saveVocabList([...newOnes, ...vocabCache]);
      importStatus.textContent = `✅ Đã gộp thêm ${newOnes.length} từ mới (bỏ qua ${incoming.length - newOnes.length} từ trùng).`;
    }

    await refreshAll();
  } catch (err) {
    importStatus.textContent = `❌ Lỗi: ${err.message}`;
  } finally {
    jsonFileInput.value = '';
  }
});

function downloadJsonFile(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

exportJsonBtn.addEventListener('click', () => {
  const dateStr = new Date().toISOString().slice(0, 10);
  downloadJsonFile(`vocab_5w_backup_${dateStr}.json`, vocabCache);
});

downloadTemplateBtn.addEventListener('click', () => {
  downloadJsonFile('vocab_5w_template.json', vocabCache.slice(0, 3));
});

// Settings
function toggleReminderModeFields() {
  const mode = reminderModeEl.value;
  secondsGroup.style.display = mode === 'seconds' ? 'flex' : 'none';
  intervalGroup.style.display = mode === 'interval' ? 'flex' : 'none';
  dailyTimesGroup.style.display = mode === 'daily_times' ? 'flex' : 'none';
}

reminderModeEl.addEventListener('change', toggleReminderModeFields);

repitPresetEl.addEventListener('change', () => {
  const preset = REPIT_PRESETS[repitPresetEl.value];
  if (preset) {
    repitIntervalsEl.value = preset.join(', ');
  }
});

function populateSettingsForm(s) {
  document.getElementById('reminderEnabled').checked = Boolean(s.reminderEnabled);
  reminderModeEl.value = s.reminderMode || 'seconds';
  document.getElementById('intervalSeconds').value = s.intervalSeconds || 60;
  document.getElementById('intervalMinutes').value = s.intervalMinutes || 120;
  document.getElementById('dailyTimes').value = (s.dailyTimes || ['08:00', '12:30', '20:00']).join(', ');
  document.getElementById('wordsPerReminder').value = s.wordsPerReminder || 1;
  document.getElementById('quietHoursEnabled').checked = Boolean(s.quietHoursEnabled);
  document.getElementById('quietStart').value = s.quietStart || '23:00';
  document.getElementById('quietEnd').value = s.quietEnd || '07:00';

  repitPresetEl.value = s.repitPreset || 'standard';
  repitIntervalsEl.value = (s.repitIntervalsDays || [1, 3, 7, 14, 30]).join(', ');
  document.getElementById('activeRecallMode').checked = s.activeRecallMode !== false;
  document.getElementById('quizOnReview').checked = s.quizOnReview !== false;

  document.getElementById('ttsProvider').value = s.ttsProvider || 'google';
  document.getElementById('ttsAccent').value = s.ttsAccent || 'en-US';
  document.getElementById('ttsRate').value = s.ttsRate || 0.95;
  document.getElementById('autoPlayOnOpen').checked = Boolean(s.autoPlayOnOpen);

  document.getElementById('overlayEnabled').checked = s.overlayEnabled !== false;
  document.getElementById('overlayPosition').value = s.overlayPosition || 'bottom-right';
  document.getElementById('chromeNotifyEnabled').checked = Boolean(s.chromeNotifyEnabled);
  document.getElementById('telegramEnabled').checked = Boolean(s.telegramEnabled);
  document.getElementById('telegramBotToken').value = s.telegramBotToken || '';
  document.getElementById('telegramChatId').value = s.telegramChatId || '';

  toggleReminderModeFields();
}

saveSettingsBtn.addEventListener('click', async () => {
  const parsedIntervals = repitIntervalsEl.value
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);

  const parsedTimes = document.getElementById('dailyTimes').value
    .split(',')
    .map((x) => x.trim())
    .filter((t) => /^\d{1,2}:\d{2}$/.test(t));

  await saveSettings({
    reminderEnabled: document.getElementById('reminderEnabled').checked,
    reminderMode: reminderModeEl.value,
    intervalSeconds: Math.max(10, Number(document.getElementById('intervalSeconds').value) || 60),
    intervalMinutes: Math.max(1, Number(document.getElementById('intervalMinutes').value) || 120),
    dailyTimes: parsedTimes.length ? parsedTimes : ['08:00', '12:30', '20:00'],
    wordsPerReminder: Math.max(1, Math.min(5, Number(document.getElementById('wordsPerReminder').value) || 1)),
    quietHoursEnabled: document.getElementById('quietHoursEnabled').checked,
    quietStart: document.getElementById('quietStart').value || '23:00',
    quietEnd: document.getElementById('quietEnd').value || '07:00',
    repitPreset: repitPresetEl.value,
    repitIntervalsDays: parsedIntervals.length ? parsedIntervals : [1, 3, 7, 14, 30],
    activeRecallMode: document.getElementById('activeRecallMode').checked,
    quizOnReview: document.getElementById('quizOnReview').checked,
    ttsProvider: document.getElementById('ttsProvider').value,
    ttsAccent: document.getElementById('ttsAccent').value,
    ttsRate: Number(document.getElementById('ttsRate').value) || 0.95,
    autoPlayOnOpen: document.getElementById('autoPlayOnOpen').checked,
    overlayEnabled: document.getElementById('overlayEnabled').checked,
    overlayPosition: document.getElementById('overlayPosition').value,
    chromeNotifyEnabled: document.getElementById('chromeNotifyEnabled').checked,
    telegramEnabled: document.getElementById('telegramEnabled').checked,
    telegramBotToken: document.getElementById('telegramBotToken').value.trim(),
    telegramChatId: document.getElementById('telegramChatId').value.trim()
  });

  await chrome.runtime.sendMessage({ type: 'RESCHEDULE_ALARMS' });
  settingsStatus.textContent = '✅ Đã lưu cài đặt và cập nhật lịch nhắc!';
  setTimeout(() => { settingsStatus.textContent = ''; }, 3000);
});

testNotifyBtn.addEventListener('click', async () => {
  settingsStatus.textContent = '⏳ Đang gửi thông báo thử...';
  const res = await chrome.runtime.sendMessage({ type: 'TEST_REMINDER' });
  if (res?.telegramError) {
    settingsStatus.textContent = `⚠️ Overlay/Chrome OK, nhưng Telegram lỗi: ${res.telegramError}`;
  } else if (res?.overlay) {
    settingsStatus.textContent = '✅ Đã bật Popup nổi trên tab web đang mở & gửi thông báo!';
  } else {
    settingsStatus.textContent = '✅ Đã gửi thông báo Chrome! (Hãy mở thêm 1 tab web http/https để thấy Popup nổi tự động).';
  }
});

document.getElementById('findImageBtn').addEventListener('click', () => {
  const word = document.getElementById('fWord').value.trim();
  if (!word) return;
  window.open(`https://www.google.com/search?tbm=isch&q=${encodeURIComponent(word)}`, '_blank');
});

// Handle deep links (#settings, #edit=id)
function handleHash() {
  const hash = window.location.hash;
  if (hash === '#settings') {
    switchTab('settings');
  } else if (hash.startsWith('#edit=')) {
    switchTab('vocab');
    const id = decodeURIComponent(hash.slice('#edit='.length));
    openWordModal(id);
  }
}

(async () => {
  await refreshAll();
  handleHash();
})();
