/**
 * Text-to-Speech (TTS) helper with Google Translate free TTS + chrome.tts fallback.
 */

let currentAudio = null;
let speakToken = 0; // only the latest speakText() call is allowed to produce sound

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
      const tl = accent === 'en-GB' ? 'en-GB' : 'en';
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(cleanText)}&tl=${tl}&client=tw-ob`;
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Google TTS HTTP ${response.status}`);
      }
      const blob = await response.blob();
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
      console.warn('Google TTS unavailable, falling back to system TTS:', err);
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
      chrome.tts.speak(text, {
        lang: accent,
        rate: Number(rate) || 0.95,
        onEvent: (event) => {
          if (event.type === 'end' || event.type === 'error' || event.type === 'interrupted') {
            resolve({ ok: event.type !== 'error', provider: 'chrome.tts' });
          }
        }
      });
      return;
    }

    if (typeof window !== 'undefined' && window.speechSynthesis) {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = accent;
      utter.rate = Number(rate) || 0.95;
      utter.onend = () => resolve({ ok: true, provider: 'speechSynthesis' });
      utter.onerror = () => resolve({ ok: false, provider: 'speechSynthesis' });
      window.speechSynthesis.speak(utter);
      return;
    }

    resolve({ ok: false, provider: 'none' });
  });
}
