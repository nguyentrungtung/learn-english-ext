import {
  getVocabList,
  getSettings,
  getStats,
  getDueWords,
  getNextStudyWords,
  recordWordEvent,
  applyRepitReview,
  deleteWord,
  DEFAULT_SETTINGS
} from '../shared/storage.js';
import { speakText } from '../shared/tts.js';

const cardContainer = document.getElementById('cardContainer');
const streakBadge = document.getElementById('streakBadge');
const dueBadge = document.getElementById('dueBadge');
const openManagerBtn = document.getElementById('openManagerBtn');
const openSettingsBtn = document.getElementById('openSettingsBtn');

let currentWord = null;
let cachedSettings = DEFAULT_SETTINGS;
let duePool = [];
let wordHistory = [];
let historyIdx = -1;

openManagerBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/manager/manager.html') });
});

openSettingsBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/manager/manager.html#settings') });
});

document.getElementById('closePopupBtn').addEventListener('click', () => {
  window.close();
});

async function loadAndRender() {
  const [vocabList, settings, stats] = await Promise.all([
    getVocabList(),
    getSettings(),
    getStats()
  ]);

  cachedSettings = settings;
  duePool = getDueWords(vocabList);
  streakBadge.textContent = `🔥 ${stats.streakDays || 0} ngày`;
  dueBadge.textContent = `Cần ôn: ${duePool.length}`;

  chrome.runtime.sendMessage({ type: 'UPDATE_BADGE' }).catch(() => {});

  if (duePool.length > 0) {
    // Forgotten / due words first, then a new word
    const [nextWord] = await getNextStudyWords(1);
    if (nextWord) {
      showWordInHistory(nextWord, { isExtraPractice: false });
      return;
    }
  }

  const activeWords = vocabList.filter((w) => !w.srs?.mastered);
  renderAllCaughtUp(activeWords.length, vocabList.length);
}

function showWordInHistory(word, { isExtraPractice = false, push = true } = {}) {
  if (push) {
    wordHistory = wordHistory.slice(0, historyIdx + 1);
    wordHistory.push(word);
    historyIdx = wordHistory.length - 1;
    recordWordEvent(word.id, 'shown').catch(() => {});
  }
  currentWord = word;
  renderWordCard(word, { isExtraPractice });
  if (cachedSettings.autoPlayOnOpen) {
    speakText(word.word, {
      provider: cachedSettings.ttsProvider,
      accent: cachedSettings.ttsAccent,
      rate: cachedSettings.ttsRate
    });
  }
}

function formatWhen(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const hm = d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  if (ts >= startOfToday.getTime()) return `hôm nay ${hm}`;
  if (ts >= startOfToday.getTime() - 86400000) return `hôm qua ${hm}`;
  return `${d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' })} ${hm}`;
}

/** One line telling the learner why this card is on screen now. */
function describeStudyReason(word) {
  const srs = word.srs || {};
  const answeredBefore = (srs.lastReview || 0) > 0;
  const notDueYet = answeredBefore && !srs.mastered && (srs.nextReview || 0) > Date.now();
  switch (word.studyReason) {
    case 'forgot': return `🔁 Học lại: lần trước (${formatWhen(srs.lastReview)}) bạn bấm Quên`;
    case 'due': return `📅 Đến hạn ôn: lần trước bạn nhớ (${formatWhen(srs.lastReview)})`;
    case 'closed': return `↩️ Đã hiện ${formatWhen(word.lastShownAt)} nhưng bạn đóng thẻ, chưa trả lời`;
    case 'new': return '🆕 Từ mới';
    case 'practice': return `➕ Ôn thêm, chưa đến hạn (lịch ôn: ${formatWhen(srs.nextReview)})`;
    default:
      if (notDueYet) return `➕ Ôn thêm, chưa đến hạn (lịch ôn: ${formatWhen(srs.nextReview)})`;
      return answeredBefore ? `📅 Ôn lại (lần trước ${formatWhen(srs.lastReview)})` : '🆕 Từ mới';
  }
}

/** "Nhớ" label: real next interval when due, or "giữ lịch" when it is extra practice. */
function goodButtonLabel(word, nextLabel) {
  const srs = word.srs || {};
  const notDueYet = (srs.lastReview || 0) > 0 && (srs.nextReview || 0) > Date.now();
  return notDueYet ? '✅ Nhớ (giữ lịch)' : `✅ Nhớ (+${nextLabel})`;
}

function getNextIntervalLabel(word, settings) {
  const intervals = settings.repitIntervalsDays?.length
    ? settings.repitIntervalsDays
    : DEFAULT_SETTINGS.repitIntervalsDays;
  const box = word.srs?.box || 0;
  if (box >= intervals.length) return 'Thuộc!';
  const days = intervals[box];
  return days < 1 ? `${Math.round(days * 24)}h` : `${days}d`;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveImageUrl(img) {
  if (!img) return '';
  if (/^(https?:|data:|blob:|chrome-extension:)/i.test(img)) return img;
  return chrome.runtime.getURL(img);
}

function maskWordInSentence(sentence, word) {
  const escaped = String(word || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return sentence;
  const re = new RegExp(`\\b${escaped}\\w*\\b`, 'gi');
  return re.test(sentence) ? sentence.replace(re, '_______') : `${sentence} (Điền: _______)`;
}

function renderWordCard(word, { isExtraPractice }) {
  const nextLabel = getNextIntervalLabel(word, cachedSettings);
  const example = word.examples?.[0];
  const imgSrc = resolveImageUrl(word.image);
  const hasImage = Boolean(imgSrc);
  const hideInitially = cachedSettings.activeRecallMode !== false;
  const showQuizInitially = cachedSettings.quizOnReview !== false && (word.srs?.box || 0) >= 1;

  cardContainer.innerHTML = `
    <div class="card">
      <div class="visual-banner">
        ${hasImage
          ? `<img id="wordImg" src="${escapeHtml(imgSrc)}" alt="${escapeHtml(word.word)}" />`
          : `<span class="visual-emoji">${escapeHtml(word.emoji || '📘')}</span>`
        }
        <div class="visual-meta">
          <span class="badge-tag">${escapeHtml(word.topic)} · ${escapeHtml(word.level)}</span>
          <span class="badge-tag">${isExtraPractice ? 'Ôn thêm' : `Repit Box ${(word.srs?.box || 0) + 1}`}</span>
        </div>
      </div>

      <div class="card-body">
        <div class="word-header">
          <div>
            <div class="word-title">${escapeHtml(word.word)}</div>
            <div class="word-sub">
              <span class="ipa">${escapeHtml(word.ipa || '')}</span>
              <span>(${escapeHtml(word.partOfSpeech)})</span>
            </div>
            <div class="study-reason">${escapeHtml(describeStudyReason(word))}</div>
          </div>
          <div class="audio-controls">
            <button id="toggleQuizBtn" class="audio-btn" title="Luyện gõ từ">✍️</button>
            <button id="speakUsBtn" class="audio-btn" title="Phát âm Mỹ (US)">🔊 US</button>
            <button id="speakUkBtn" class="audio-btn" title="Phát âm Anh (UK)">🇬🇧 UK</button>
          </div>
        </div>

        <div id="quizBox" class="quiz-box ${showQuizInitially ? '' : 'recall-hidden'}">
          <div class="quiz-prompt">
            ✍️ Gõ lại từ tiếng Anh: ${example?.en ? escapeHtml(maskWordInSentence(example.en, word.word)) : escapeHtml(word.meaning)}
          </div>
          <div class="quiz-input-row">
            <input id="quizInput" class="quiz-input" type="text" placeholder="Nhập từ tiếng Anh..." autocomplete="off" />
            <button id="quizCheckBtn" class="audio-btn" style="background:var(--primary);color:#fff;border-color:var(--primary);">Kiểm tra</button>
            <button id="quizHintBtn" class="audio-btn" title="Gợi ý chữ cái">💡</button>
          </div>
          <div id="quizFeedback" class="quiz-feedback"></div>
        </div>

        ${hideInitially ? `
          <button id="revealCardBtn" class="reveal-btn">
            👁️ Nhẩm nghĩa trước, rồi bấm để lật xem nghĩa &amp; 5W
          </button>
        ` : ''}

        <div id="recallContent" class="recall-content ${hideInitially ? 'recall-hidden' : ''}">
          <div class="meaning-box">${escapeHtml(word.meaning)}</div>

          <div class="fivew-grid">
            ${word.fiveW?.what ? `<div class="fivew-item"><span class="fivew-label">Là gì:</span>${escapeHtml(word.fiveW.what)}</div>` : ''}
            ${word.fiveW?.why ? `<div class="fivew-item"><span class="fivew-label">⚠️ Lưu ý:</span>${escapeHtml(word.fiveW.why)}</div>` : ''}
            ${word.fiveW?.when ? `<div class="fivew-item"><span class="fivew-label">Khi nào dùng:</span>${escapeHtml(word.fiveW.when)}</div>` : ''}
            ${word.fiveW?.where ? `<div class="fivew-item"><span class="fivew-label">Ở đâu:</span>${escapeHtml(word.fiveW.where)}</div>` : ''}
            ${word.fiveW?.how ? `<div class="fivew-item"><span class="fivew-label">Cách dùng:</span>${escapeHtml(word.fiveW.how)}</div>` : ''}
          </div>

          ${example ? `
            <div class="example-box">
              <div class="example-top">
                <div class="example-en">${escapeHtml(example.en)}</div>
                <div style="display:flex; gap:4px; flex-shrink:0;">
                  <button id="translateExBtn" class="audio-btn" title="Dịch câu ví dụ sang tiếng Việt">🌐 Dịch</button>
                  <button id="speakExBtn" class="audio-btn" title="Nghe câu ví dụ">🔊</button>
                </div>
              </div>
              <div id="exampleViText" class="example-vi">${escapeHtml(example.vi || 'Đang dịch...')}</div>
            </div>
          ` : ''}
        </div>

        <div class="repit-actions">
          <button id="againBtn" class="btn btn-again">🔄 Quên – hỏi lại sau 10p</button>
          <button id="goodBtn" class="btn btn-good">${escapeHtml(goodButtonLabel(word, nextLabel))}</button>
          <button id="masterBtn" class="btn btn-master">🎓 Đã thuộc</button>
        </div>

        <div class="nav-actions">
          <button id="prevWordBtn" class="nav-btn" ${historyIdx <= 0 ? 'disabled' : ''}>◀️ Trước</button>
          <span class="nav-counter">${historyIdx + 1} / ${wordHistory.length}</span>
          <button id="nextWordBtn" class="nav-btn">Tiếp ▶️ (${duePool.length > 1 ? 'Từ khác' : 'Ngẫu nhiên'})</button>
        </div>

        <div class="card-footer-tools">
          <span>Đã ôn: ${word.srs?.reviewCount || 0} lần</span>
          <div>
            <button id="editWordLink" class="text-link">✏️ Sửa</button>
            ·
            <button id="deleteWordLink" class="text-link">🗑️ Xoá</button>
          </div>
        </div>
      </div>
    </div>
  `;

  const imgEl = document.getElementById('wordImg');
  if (imgEl) {
    imgEl.addEventListener('error', () => {
      imgEl.replaceWith(Object.assign(document.createElement('span'), {
        className: 'visual-emoji',
        textContent: word.emoji || '📘'
      }));
    });
  }

  const revealBtn = document.getElementById('revealCardBtn');
  const recallContent = document.getElementById('recallContent');
  const revealAll = () => {
    if (revealBtn) revealBtn.style.display = 'none';
    if (recallContent) recallContent.classList.remove('recall-hidden');
  };
  if (revealBtn) {
    revealBtn.addEventListener('click', revealAll);
  }

  const quizBox = document.getElementById('quizBox');
  const quizInput = document.getElementById('quizInput');
  const quizFeedback = document.getElementById('quizFeedback');
  document.getElementById('toggleQuizBtn').addEventListener('click', () => {
    quizBox.classList.toggle('recall-hidden');
    if (!quizBox.classList.contains('recall-hidden')) quizInput.focus();
  });

  const checkQuiz = () => {
    const val = quizInput.value.trim().toLowerCase();
    const target = word.word.trim().toLowerCase();
    if (!val) return;
    if (val === target || val.startsWith(target)) {
      quizFeedback.className = 'quiz-feedback ok';
      quizFeedback.textContent = `✅ Chính xác! "${word.word}"`;
      if (!quizInput.dataset.recorded) recordWordEvent(word.id, 'typed_ok').catch(() => {});
      quizInput.dataset.recorded = '1';
      revealAll();
      speakText(word.word, {
        provider: cachedSettings.ttsProvider,
        accent: cachedSettings.ttsAccent,
        rate: cachedSettings.ttsRate
      });
    } else {
      quizFeedback.className = 'quiz-feedback err';
      quizFeedback.textContent = '❌ Chưa khớp, thử lại hoặc bấm 💡 gợi ý.';
      recordWordEvent(word.id, 'typed_wrong').catch(() => {});
    }
  };

  document.getElementById('quizCheckBtn').addEventListener('click', checkQuiz);
  quizInput.addEventListener('keydown', (e) => {
    // Vietnamese IME (Telex/VNI) fires an extra Enter while composing; ignore it and key-repeat
    if (e.isComposing || e.keyCode === 229 || e.repeat) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      checkQuiz();
    }
  });
  document.getElementById('quizHintBtn').addEventListener('click', () => {
    const w = word.word.trim();
    const masked = w[0] + ' ' + '_ '.repeat(Math.max(1, w.length - 2)) + (w.length > 1 ? w[w.length - 1] : '');
    quizFeedback.className = 'quiz-feedback';
    quizFeedback.textContent = `💡 Gợi ý (${w.length} chữ): ${masked}`;
  });

  document.getElementById('speakUsBtn').addEventListener('click', () => {
    speakText(word.word, {
      provider: cachedSettings.ttsProvider,
      accent: 'en-US',
      rate: cachedSettings.ttsRate
    });
  });

  document.getElementById('speakUkBtn').addEventListener('click', () => {
    speakText(word.word, {
      provider: cachedSettings.ttsProvider,
      accent: 'en-GB',
      rate: cachedSettings.ttsRate
    });
  });

  const speakExBtn = document.getElementById('speakExBtn');
  if (speakExBtn && example) {
    speakExBtn.addEventListener('click', () => {
      speakText(example.en, {
        provider: cachedSettings.ttsProvider,
        accent: cachedSettings.ttsAccent,
        rate: cachedSettings.ttsRate
      });
    });
  }

  const translateExBtn = document.getElementById('translateExBtn');
  const exampleViText = document.getElementById('exampleViText');
  const runTranslateExample = async () => {
    if (!example?.en || !exampleViText) return;
    exampleViText.textContent = '⏳ Đang dịch sang tiếng Việt...';
    const res = await chrome.runtime.sendMessage({
      type: 'TRANSLATE_EN_VI',
      text: example.en,
      wordId: word.id
    });
    if (res?.ok && res.translated) {
      example.vi = res.translated;
      exampleViText.textContent = res.translated;
    } else {
      exampleViText.textContent = example.vi || 'Không dịch được (kiểm tra mạng).';
    }
  };

  if (translateExBtn && example) {
    translateExBtn.addEventListener('click', runTranslateExample);
    if (!example.vi || example.vi.startsWith('Ví dụ ')) {
      runTranslateExample();
    }
  }

  document.getElementById('prevWordBtn').addEventListener('click', () => {
    if (historyIdx > 0) {
      historyIdx -= 1;
      showWordInHistory(wordHistory[historyIdx], { push: false });
    }
  });

  document.getElementById('nextWordBtn').addEventListener('click', async () => {
    if (historyIdx < wordHistory.length - 1) {
      historyIdx += 1;
      showWordInHistory(wordHistory[historyIdx], { push: false });
      return;
    }
    const [nextWord] = await getNextStudyWords(1, { excludeIds: [word.id] });
    if (!nextWord) return;
    showWordInHistory(nextWord, { push: true });
  });

  document.getElementById('againBtn').addEventListener('click', async () => {
    await applyRepitReview(word.id, 'again');
    await loadAndRender();
  });

  document.getElementById('goodBtn').addEventListener('click', async () => {
    await applyRepitReview(word.id, 'good');
    await loadAndRender();
  });

  document.getElementById('masterBtn').addEventListener('click', async () => {
    await applyRepitReview(word.id, 'mastered');
    await loadAndRender();
  });

  document.getElementById('editWordLink').addEventListener('click', () => {
    chrome.tabs.create({
      url: chrome.runtime.getURL(`src/manager/manager.html#edit=${encodeURIComponent(word.id)}`)
    });
  });

  document.getElementById('deleteWordLink').addEventListener('click', async () => {
    await deleteWord(word.id);
    await loadAndRender();
  });
}

function renderAllCaughtUp(activeCount, totalCount) {
  cardContainer.innerHTML = `
    <div class="empty-state">
      <div class="big-emoji">🎉</div>
      <h2>Bạn đã hoàn thành từ cần ôn hôm nay!</h2>
      <p style="color: var(--muted);">
        Đang học: <strong>${activeCount}</strong> từ · Tổng kho: <strong>${totalCount}</strong> từ.
        Bạn có thể thêm từ mới hoặc ôn ngẫu nhiên thêm.
      </p>
      <div style="display:flex; gap:8px; margin-top:6px;">
        <button id="practiceRandomBtn" class="btn btn-good" style="padding:9px 14px;">🎲 Ôn ngẫu nhiên</button>
        <button id="openMgrBtn2" class="btn btn-master" style="padding:9px 14px;">➕ Thêm từ / JSON</button>
      </div>
    </div>
  `;

  document.getElementById('practiceRandomBtn').addEventListener('click', async () => {
    const list = await getVocabList();
    const pool = list.filter((w) => !w.srs?.mastered);
    if (pool.length === 0) return;
    const randomWord = pool[Math.floor(Math.random() * pool.length)];
    renderWordCard(randomWord, { isExtraPractice: true });
  });

  document.getElementById('openMgrBtn2').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/manager/manager.html') });
  });
}

loadAndRender();
