(() => {
  if (globalThis.__fiveWOverlayLoaded) return;
  globalThis.__fiveWOverlayLoaded = true;

  const HOST_ID = 'fivew-english-repit-overlay-host';
  let currentAudio = null;
  let speakToken = 0; // only the latest playPronunciation() call is allowed to produce sound
  let autoPopupTimerId = null;

  async function checkAndShowDueOverlay() {
    if (document.visibilityState !== 'visible') return;
    if (document.getElementById(HOST_ID)) return;

    try {
      const { user_settings: settings = {}, last_overlay_shown_at: lastShown = 0 } =
        await chrome.storage.local.get(['user_settings', 'last_overlay_shown_at']);

      const enabled = settings.reminderEnabled !== false && settings.overlayEnabled !== false;
      if (!enabled) return;

      const mode = settings.reminderMode || 'seconds';
      if (mode === 'daily_times') return;

      const intervalMs = mode === 'interval'
        ? Math.max(1, Number(settings.intervalMinutes) || 2) * 60 * 1000
        : Math.max(10, Number(settings.intervalSeconds) || 60) * 1000;

      if (Date.now() - lastShown < intervalMs) return;

      const res = await chrome.runtime.sendMessage({ type: 'GET_NEXT_OVERLAY_WORD' });
      if (res?.ok && res.word) {
        await chrome.storage.local.set({ last_overlay_shown_at: Date.now() });
        renderOverlay(res.word, res.settings || settings);
      }
    } catch (_) {
      // Ignore if extension context was invalidated after reload
    }
  }

  async function syncAutoPopupTimer() {
    if (autoPopupTimerId) {
      clearInterval(autoPopupTimerId);
      autoPopupTimerId = null;
    }

    // Poll every 5s using shared last_overlay_shown_at timestamp so navigating across pages doesn't reset the countdown
    autoPopupTimerId = setInterval(checkAndShowDueOverlay, 5000);
    await checkAndShowDueOverlay();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkAndShowDueOverlay();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.user_settings) {
      syncAutoPopupTimer();
    }
  });

  syncAutoPopupTimer();

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'SHOW_VOCAB_OVERLAY' && message.word) {
      renderOverlay(message.word, message.settings || {});
      sendResponse({ ok: true });
    }
    return false;
  });

  function removeOverlay() {
    speakToken++;
    stopPronunciation();
    const existing = document.getElementById(HOST_ID);
    if (existing) existing.remove();
  }

  function stopPronunciation() {
    if (currentAudio) {
      currentAudio.pause();
      currentAudio = null;
    }
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  }

  async function playPronunciation(text, accent = 'en-US', rate = 0.95) {
    stopPronunciation();
    const token = ++speakToken;
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'FETCH_TTS_AUDIO',
        text,
        accent
      });
      if (token !== speakToken) return; // a newer request started meanwhile
      if (res?.ok && res.dataUrl) {
        const audio = new Audio(res.dataUrl);
        audio.playbackRate = Math.min(1.5, Math.max(0.6, Number(rate) || 0.95));
        currentAudio = audio;
        await audio.play();
        return;
      }
    } catch (_) {
      // Fallback to Web Speech API
    }

    if (token !== speakToken) return;
    if (window.speechSynthesis) {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = accent;
      const norm = (l) => String(l || '').replace('_', '-').toLowerCase();
      const matches = window.speechSynthesis.getVoices().filter((v) => norm(v.lang) === norm(accent));
      const voice = matches.find((v) => /google/i.test(v.name)) || matches[0];
      if (voice) utter.voice = voice;
      utter.rate = Number(rate) || 0.95;
      window.speechSynthesis.speak(utter);
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getNextIntervalLabel(word, settings) {
    const intervals = settings.repitIntervalsDays?.length
      ? settings.repitIntervalsDays
      : [1, 3, 7, 14, 30];
    const box = word.srs?.box || 0;
    if (box >= intervals.length) return 'Thuộc!';
    const days = intervals[box];
    return days < 1 ? `${Math.round(days * 24)}h` : `${days}d`;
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

  function renderOverlay(word, settings) {
    removeOverlay();

    const pos = settings.overlayPosition || 'bottom-right';
    const isCenter = pos === 'center';
    const nextLabel = getNextIntervalLabel(word, settings);
    const example = word.examples?.[0];
    const imgSrc = resolveImageUrl(word.image);
    const hasImage = Boolean(imgSrc);
    const hideInitially = settings.activeRecallMode !== false;
    const showQuizInitially = settings.quizOnReview !== false && (word.srs?.box || 0) >= 1;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; inset: 0; pointer-events: none;';
    const shadow = host.attachShadow({ mode: 'open' });

    const posCss = {
      'center': 'top: 50%; left: 50%; transform: translate(-50%, -50%);',
      'bottom-right': 'bottom: 20px; right: 20px;',
      'top-right': 'top: 20px; right: 20px;',
      'bottom-left': 'bottom: 20px; left: 20px;',
      'top-left': 'top: 20px; left: 20px;'
    }[pos] || 'bottom: 20px; right: 20px;';

    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
        .backdrop {
          position: fixed;
          inset: 0;
          background: rgba(15, 23, 42, 0.48);
          backdrop-filter: blur(3px);
          pointer-events: auto;
        }
        .card {
          position: fixed;
          ${posCss}
          width: 390px;
          max-width: calc(100vw - 24px);
          max-height: calc(100vh - 32px);
          overflow-y: auto;
          background: #ffffff;
          color: #0f172a;
          border-radius: 16px;
          border: 1px solid #cbd5e1;
          box-shadow: 0 20px 50px rgba(15, 23, 42, 0.28);
          pointer-events: auto;
          animation: popIn 0.22s ease-out;
          font-size: 13px;
          line-height: 1.45;
        }
        @keyframes popIn {
          from { opacity: 0; transform: ${isCenter ? 'translate(-50%, -48%) scale(0.95)' : 'translateY(12px) scale(0.97)'}; }
          to { opacity: 1; transform: ${isCenter ? 'translate(-50%, -50%) scale(1)' : 'translateY(0) scale(1)'}; }
        }
        .banner {
          position: relative;
          aspect-ratio: 480 / 260;
          width: 100%;
          background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 55%, #ec4899 100%);
          display: flex;
          align-items: center;
          justify-content: center;
          overflow: hidden;
        }
        .banner img {
          width: 100%;
          height: 100%;
          object-fit: cover;
        }
        .banner-emoji {
          font-size: 48px;
          filter: drop-shadow(0 4px 12px rgba(0,0,0,0.25));
        }
        .banner-top {
          position: absolute;
          top: 8px;
          left: 10px;
          right: 10px;
          display: flex;
          justify-content: space-between;
          align-items: center;
        }
        .tag {
          background: rgba(15, 23, 42, 0.65);
          color: #fff;
          font-size: 11px;
          font-weight: 600;
          padding: 3px 9px;
          border-radius: 999px;
        }
        .close-btn {
          width: 28px;
          height: 28px;
          border-radius: 50%;
          border: 1.5px solid rgba(255, 255, 255, 0.8);
          background: rgba(15, 23, 42, 0.82);
          color: #fff;
          cursor: pointer;
          font-weight: 800;
          font-size: 14px;
          display: grid;
          place-items: center;
          box-shadow: 0 2px 8px rgba(0,0,0,0.3);
          z-index: 10;
        }
        .close-btn:hover { background: #dc2626; border-color: #fff; }
        .body {
          padding: 14px;
          display: flex;
          flex-direction: column;
          gap: 9px;
        }
        .header-row {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 8px;
        }
        .word {
          font-size: 22px;
          font-weight: 800;
          color: #0f172a;
        }
        .study-reason { font-size: 12px; color: #92400e; background: #fef3c7; border-radius: 6px; padding: 3px 8px; margin-top: 6px; display: inline-block; }
        .ipa-row {
          font-size: 12px;
          color: #64748b;
          margin-top: 2px;
        }
        .ipa {
          font-family: ui-monospace, Menlo, monospace;
          color: #4f46e5;
          font-weight: 600;
        }
        .audio-btns {
          display: flex;
          gap: 5px;
        }
        .audio-btn {
          border: 1px solid #e2e8f0;
          background: #f8fafc;
          color: #0f172a;
          border-radius: 8px;
          padding: 5px 8px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
        }
        .audio-btn:hover {
          background: #eef2ff;
          border-color: #4f46e5;
          color: #4f46e5;
        }
        .meaning {
          background: #eef2ff;
          border-left: 3px solid #4f46e5;
          padding: 8px 10px;
          border-radius: 0 8px 8px 0;
          font-weight: 700;
          color: #1e1b4b;
        }
        .fivew {
          display: flex;
          flex-direction: column;
          gap: 5px;
        }
        .fivew-item {
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 8px;
          padding: 5px 8px;
          font-size: 12px;
        }
        .fivew-item b { color: #4f46e5; }
        .example {
          background: #f1f5f9;
          border-radius: 8px;
          padding: 8px 10px;
          font-size: 12px;
        }
        .example-en { font-weight: 600; color: #0f172a; }
        .example-vi { color: #64748b; margin-top: 2px; }
        .actions {
          display: grid;
          grid-template-columns: 1fr 1.3fr 1fr;
          gap: 6px;
          margin-top: 2px;
        }
        .btn {
          border: none;
          border-radius: 9px;
          padding: 9px 6px;
          font-size: 12px;
          font-weight: 700;
          cursor: pointer;
        }
        .btn-again { background: #fee2e2; color: #dc2626; }
        .btn-good { background: #4f46e5; color: #fff; }
        .btn-master { background: #dcfce7; color: #16a34a; }
        .recall-content { display: flex; flex-direction: column; gap: 9px; }
        .recall-hidden { display: none; }
        .reveal-btn {
          width: 100%;
          border: 1.5px dashed #4f46e5;
          background: #eef2ff;
          color: #4f46e5;
          border-radius: 10px;
          padding: 11px;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
          text-align: center;
        }
        .reveal-btn:hover { background: #e0e7ff; }
        .quiz-box {
          background: #f8fafc;
          border: 1px solid #e2e8f0;
          border-radius: 10px;
          padding: 9px;
          display: flex;
          flex-direction: column;
          gap: 7px;
        }
        .quiz-prompt { font-size: 12px; font-weight: 600; color: #0f172a; }
        .quiz-input-row { display: flex; gap: 5px; }
        .quiz-input {
          flex: 1;
          padding: 6px 9px;
          border: 1px solid #cbd5e1;
          border-radius: 7px;
          font-size: 13px;
          color: #0f172a;
          background: #fff;
        }
        .quiz-feedback { font-size: 12px; font-weight: 600; }
        .quiz-feedback.ok { color: #16a34a; }
        .quiz-feedback.err { color: #dc2626; }
        .fivew-note { background: #fff7ed; border-left: 3px solid #f59e0b; padding: 4px 6px; border-radius: 4px; }
        .again-toast { flex: 1; text-align: center; font-size: 13px; color: #92400e; background: #fef3c7; border-radius: 8px; padding: 10px; }
      </style>
      ${isCenter ? '<div class="backdrop" id="backdrop"></div>' : ''}
      <div class="card" role="dialog" aria-label="Nhắc học từ vựng 5W">
        <div class="banner">
          ${hasImage
            ? `<img id="wordImg" src="${escapeHtml(imgSrc)}" alt="${escapeHtml(word.word)}" />`
            : `<span class="banner-emoji">${escapeHtml(word.emoji || '📘')}</span>`
          }
          <div class="banner-top">
            <span class="tag">📘 Nhắc học · ${escapeHtml(word.topic || 'English')}</span>
            <button class="close-btn" id="closeBtn" title="Đóng">✕</button>
          </div>
        </div>
        <div class="body">
          <div class="header-row">
            <div>
              <div class="word">${escapeHtml(word.word)}</div>
              <div class="ipa-row">
                <span class="ipa">${escapeHtml(word.ipa || '')}</span>
                · ${escapeHtml(word.partOfSpeech || '')} (${escapeHtml(word.level || '')})
              </div>
              <div class="study-reason">${escapeHtml(describeStudyReason(word))}</div>
            </div>
            <div class="audio-btns">
              <button class="audio-btn" id="toggleQuizBtn" title="Luyện gõ từ">✍️</button>
              <button class="audio-btn" id="speakUsBtn">🔊 US</button>
              <button class="audio-btn" id="speakUkBtn">🇬🇧 UK</button>
            </div>
          </div>

          <div id="quizBox" class="quiz-box ${showQuizInitially ? '' : 'recall-hidden'}">
            <div class="quiz-prompt">
              ✍️ Gõ lại từ tiếng Anh: ${example?.en ? escapeHtml(maskWordInSentence(example.en, word.word)) : escapeHtml(word.meaning)}
            </div>
            <div class="quiz-input-row">
              <input id="quizInput" class="quiz-input" type="text" placeholder="Nhập từ tiếng Anh..." autocomplete="off" />
              <button id="quizCheckBtn" class="audio-btn" style="background:#4f46e5;color:#fff;border-color:#4f46e5;">Kiểm tra</button>
              <button id="quizHintBtn" class="audio-btn" title="Gợi ý">💡</button>
            </div>
            <div id="quizFeedback" class="quiz-feedback"></div>
          </div>

          ${hideInitially ? `
            <button id="revealCardBtn" class="reveal-btn">
              👁️ Nhẩm nghĩa trước, rồi bấm để lật xem nghĩa &amp; 5W
            </button>
          ` : ''}

          <div id="recallContent" class="recall-content ${hideInitially ? 'recall-hidden' : ''}">
            <div class="meaning">${escapeHtml(word.meaning)}</div>

            <div class="fivew">
              ${word.fiveW?.what ? `<div class="fivew-item"><b>Là gì:</b> ${escapeHtml(word.fiveW.what)}</div>` : ''}
              ${word.fiveW?.when ? `<div class="fivew-item"><b>Khi nào dùng:</b> ${escapeHtml(word.fiveW.when)}</div>` : ''}
              ${word.fiveW?.where ? `<div class="fivew-item"><b>Ở đâu:</b> ${escapeHtml(word.fiveW.where)}</div>` : ''}
              ${word.fiveW?.how ? `<div class="fivew-item"><b>Cách dùng:</b> ${escapeHtml(word.fiveW.how)}</div>` : ''}
              ${word.fiveW?.why ? `<div class="fivew-item fivew-note"><b>⚠️ Lưu ý:</b> ${escapeHtml(word.fiveW.why)}</div>` : ''}
            </div>

            ${example ? `
              <div class="example">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px;">
                  <div class="example-en">💬 ${escapeHtml(example.en)}</div>
                  <div style="display:flex; gap:4px; flex-shrink:0;">
                    <button class="audio-btn" id="speakExBtn" title="Nghe cả câu ví dụ">🔊</button>
                    <button class="audio-btn" id="translateExBtn" title="Dịch câu ví dụ">🌐 Dịch</button>
                  </div>
                </div>
                <div class="example-vi" id="exampleViText">${escapeHtml(example.vi || '⏳ Đang dịch...')}</div>
              </div>
            ` : ''}
          </div>

          <div class="actions">
            <button class="btn btn-again" id="againBtn">🔄 Quên – hỏi lại sau 10p</button>
            <button class="btn btn-good" id="goodBtn">${escapeHtml(goodButtonLabel(word, nextLabel))}</button>
            <button class="btn btn-master" id="masterBtn">🎓 Đã thuộc</button>
          </div>
        </div>
      </div>
    `;

    (document.body || document.documentElement).appendChild(host);

    // Statistics: how often each word appears, is typed, or is closed without an answer
    const sendWordEvent = (event) => {
      try {
        chrome.runtime.sendMessage({ type: 'WORD_EVENT', wordId: word.id, event }).catch(() => {});
      } catch (_) {}
    };
    let answered = false;
    let typedOk = false;
    const dismiss = () => {
      if (!answered) sendWordEvent('dismissed');
      answered = true;
      removeOverlay();
    };
    sendWordEvent('shown');

    const imgEl = shadow.getElementById('wordImg');
    if (imgEl) {
      imgEl.addEventListener('error', () => {
        imgEl.replaceWith(Object.assign(document.createElement('span'), {
          className: 'banner-emoji',
          textContent: word.emoji || '📘'
        }));
      });
    }

    shadow.getElementById('closeBtn').addEventListener('click', dismiss);
    const backdrop = shadow.getElementById('backdrop');
    if (backdrop) backdrop.addEventListener('click', dismiss);
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        if (document.getElementById(HOST_ID) === host) dismiss();
        document.removeEventListener('keydown', onEsc);
      }
    };
    document.addEventListener('keydown', onEsc);

    const revealBtn = shadow.getElementById('revealCardBtn');
    const recallContent = shadow.getElementById('recallContent');
    const revealAll = () => {
      if (revealBtn) revealBtn.style.display = 'none';
      if (recallContent) recallContent.classList.remove('recall-hidden');
    };
    if (revealBtn) {
      revealBtn.addEventListener('click', revealAll);
    }

    const quizBox = shadow.getElementById('quizBox');
    const quizInput = shadow.getElementById('quizInput');
    const quizFeedback = shadow.getElementById('quizFeedback');
    shadow.getElementById('toggleQuizBtn').addEventListener('click', () => {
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
        if (!typedOk) sendWordEvent('typed_ok');
        typedOk = true;
        revealAll();
        playPronunciation(word.word, settings.ttsAccent || 'en-US', settings.ttsRate);
      } else {
        quizFeedback.className = 'quiz-feedback err';
        quizFeedback.textContent = '❌ Chưa khớp, thử lại hoặc bấm 💡 gợi ý.';
        sendWordEvent('typed_wrong');
      }
    };

    shadow.getElementById('quizCheckBtn').addEventListener('click', checkQuiz);
    quizInput.addEventListener('keydown', (e) => {
      e.stopPropagation();
      // Vietnamese IME (Telex/VNI) fires an extra Enter while composing; ignore it and key-repeat
      if (e.isComposing || e.keyCode === 229 || e.repeat) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        checkQuiz();
      }
    });
    shadow.getElementById('quizHintBtn').addEventListener('click', () => {
      const w = word.word.trim();
      const masked = w[0] + ' ' + '_ '.repeat(Math.max(1, w.length - 2)) + (w.length > 1 ? w[w.length - 1] : '');
      quizFeedback.className = 'quiz-feedback';
      quizFeedback.textContent = `💡 Gợi ý (${w.length} chữ): ${masked}`;
    });

    shadow.getElementById('speakUsBtn').addEventListener('click', () => {
      playPronunciation(word.word, 'en-US', settings.ttsRate);
    });
    shadow.getElementById('speakUkBtn').addEventListener('click', () => {
      playPronunciation(word.word, 'en-GB', settings.ttsRate);
    });
    const speakExBtn = shadow.getElementById('speakExBtn');
    if (speakExBtn && example?.en) {
      speakExBtn.addEventListener('click', () => {
        playPronunciation(example.en, settings.ttsAccent || 'en-US', settings.ttsRate);
      });
    }

    const handleReview = async (action) => {
      answered = true;
      try {
        await chrome.runtime.sendMessage({
          type: 'APPLY_REPIT_REVIEW',
          wordId: word.id,
          action
        });
      } catch (_) {
        // Extension was reloaded/updated while this card was open: the old page script
        // can no longer reach it. Close the card; the next one comes from the new version.
        removeOverlay();
        return;
      }
      if (action === 'again') {
        // Make it visible that "Quên" did something: the word is queued to come back first
        const actions = shadow.querySelector('.actions');
        if (actions) {
          actions.innerHTML = `<div class="again-toast">🔁 Đã ghi nhận. "<b>${escapeHtml(word.word)}</b>" sẽ được hỏi lại đầu tiên sau 10 phút.</div>`;
        }
        setTimeout(removeOverlay, 1800);
        return;
      }
      removeOverlay();
    };

    shadow.getElementById('againBtn').addEventListener('click', () => handleReview('again'));
    shadow.getElementById('goodBtn').addEventListener('click', () => handleReview('good'));
    shadow.getElementById('masterBtn').addEventListener('click', () => handleReview('mastered'));

    const translateExBtn = shadow.getElementById('translateExBtn');
    const exampleViText = shadow.getElementById('exampleViText');
    const runTranslateExample = async () => {
      if (!example?.en || !exampleViText) return;
      exampleViText.textContent = '⏳ Đang dịch sang tiếng Việt...';
      try {
        const res = await chrome.runtime.sendMessage({
          type: 'TRANSLATE_EN_VI',
          text: example.en,
          wordId: word.id
        });
        if (res?.ok && res.translated) {
          example.vi = res.translated;
          exampleViText.textContent = res.translated;
          return;
        }
      } catch (_) {}
      exampleViText.textContent = example.vi || 'Không dịch được (kiểm tra mạng).';
    };

    if (translateExBtn && example) {
      translateExBtn.addEventListener('click', runTranslateExample);
      if (!example.vi || example.vi.startsWith('Ví dụ ')) {
        runTranslateExample();
      }
    }

    if (settings.autoPlayOnOpen) {
      playPronunciation(word.word, settings.ttsAccent || 'en-US', settings.ttsRate);
    }
  }
})();
