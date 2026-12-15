/**
 * Text-to-Speech (TTS) helper: Youdao (distinct US/UK voices) → Google Translate TTS → chrome.tts fallback.
 */

let currentAudio = null;
let speakToken = 0; // only the latest speakText() call is allowed to produce sound

/**
 * Fetch pronunciation audio with a distinct US / UK voice.
 * 1. Youdao dictvoice: type=1 = British, type=2 = American (words & sentences).
 * 2. Google Translate TTS: UK uses translate.google.co.uk + en-GB,
 *    US uses translate.google.com + en-US.
 * @returns {Promise<{blob: Blob, source: string}>}
 */
export async function fetchPronunciationAudio(text, accent = 'en-US') {
  const cleanText = String(text || '').trim();
  const isUK = accent === 'en-GB';

  try {
    const type = isUK ? 1 : 2;
    const r = await fetch(`https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(cleanText)}&type=${type}`);
    const blob = r.ok ? await r.blob() : null;
    if (blob && blob.size > 1000 && /audio/i.test(blob.type || r.headers.get('content-type') || '')) {
      return { blob, source: 'youdao' };
    }
  } catch (_) {
    // fall through to Google TTS
  }

  const host = isUK ? 'translate.google.co.uk' : 'translate.google.com';
  const tl = isUK ? 'en-GB' : 'en-US';
  const url = `https://${host}/translate_tts?ie=UTF-8&q=${encodeURIComponent(cleanText)}&tl=${tl}&client=tw-ob`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Google TTS HTTP ${response.status}`);
  return { blob: await response.blob(), source: 'google' };
}

/** Pick a system voice whose language matches the accent exactly. */
export function pickVoice(voices, accent) {
  const norm = (l) => String(l || '').replace('_', '-').toLowerCase();
  const target = norm(accent);
  const matches = (voices || []).filter((v) => norm(v.lang) === target);
  return matches.find((v) => /google/i.test(v.name || v.voiceName)) || matches[0] || null;
}

/**
 * Speak an English word or sentence.
 * @param {string} text
 * @param {object} options
 * @param {'google'|'chrome'} [options.provider='google']
 * @param {'en-US'|'en-GB'} [options.accent='en-US']
 * @param {number} [options.rate=0.95]
 */
export async function speakText(text, options = {}) {
  const cleanText = String(text || '').trim();
  if (!cleanText) return { ok: false, provider: 'none' };

  const {
    provider = 'google',
    accent = 'en-US',
    rate = 0.95
  } = options;

  stopSpeaking();
  const token = ++speakToken;

  if (provider === 'google') {
    try {
      const { blob } = await fetchPronunciationAudio(cleanText, accent);
      if (token !== speakToken) return { ok: false, provider: 'superseded' };
      const objectUrl = URL.createObjectURL(blob);
      const audio = new Audio(objectUrl);
      audio.playbackRate = Math.min(2.0, Math.max(0.5, Number(rate) || 0.95));
      currentAudio = audio;

      audio.addEventListener('ended', () => {
        URL.revokeObjectURL(objectUrl);
        if (currentAudio === audio) currentAudio = null;
      }, { once: true });

      audio.addEventListener('error', () => {
        URL.revokeObjectURL(objectUrl);
      }, { once: true });

      await audio.play();
      return { ok: true, provider: 'google' };
    } catch (err) {
      if (token !== speakToken) return { ok: false, provider: 'superseded' };
      // Fallback to chrome.tts / speechSynthesis seamlessly
      console.warn('Online TTS unavailable, falling back to system TTS:', err);
    }
  }

  return speakWithChromeOrWeb(cleanText, accent, rate);
}

export function stopSpeaking() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio = null;
  }
  if (typeof chrome !== 'undefined' && chrome.tts?.stop) {
    chrome.tts.stop();
  }
  if (typeof window !== 'undefined' && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

function speakWithChromeOrWeb(text, accent, rate) {
  return new Promise((resolve) => {
    if (typeof chrome !== 'undefined' && chrome.tts?.speak) {
      chrome.tts.getVoices((voices) => {
        const voice = pickVoice(voices, accent);
        chrome.tts.speak(text, {
          lang: accent,
          ...(voice ? { voiceName: voice.voiceName } : {}),
          rate: Number(rate) || 0.95,
          onEvent: (event) => {
            if (event.type === 'end' || event.type === 'error' || event.type === 'interrupted') {
              resolve({ ok: event.type !== 'error', provider: 'chrome.tts' });
            }
          }
        });
      });
      return;
    }

    if (typeof window !== 'undefined' && window.speechSynthesis) {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = accent;
      const voice = pickVoice(window.speechSynthesis.getVoices(), accent);
      if (voice) utter.voice = voice;
      utter.rate = Number(rate) || 0.95;
      utter.onend = () => resolve({ ok: true, provider: 'speechSynthesis' });
      utter.onerror = () => resolve({ ok: false, provider: 'speechSynthesis' });
      window.speechSynthesis.speak(utter);
      return;
    }

    resolve({ ok: false, provider: 'none' });
  });
}
