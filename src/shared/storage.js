/**
 * Shared storage, Spaced Repetition (Repit), and default settings helpers.
 */

export const DEFAULT_SETTINGS = {
  // Reminder schedule
  reminderEnabled: true,
  reminderMode: 'seconds',  // 'seconds' | 'interval' | 'daily_times'
  intervalSeconds: 60,      // auto-popup every 60 seconds on active web tab
  intervalMinutes: 2,       // every 2 minutes
  dailyTimes: ['08:00', '12:30', '20:00'],
  wordsPerReminder: 1,
  quietHoursEnabled: false,
  quietStart: '23:00',
  quietEnd: '07:00',

  // Spaced Repetition (Repit) intervals in days
  repitPreset: 'standard', // 'intensive' | 'standard' | 'relaxed' | 'custom'
  repitIntervalsDays: [1, 3, 7, 14, 30],
  activeRecallMode: true,  // hide meaning/5W initially until user clicks reveal
  quizOnReview: true,      // show fill-in-the-blank typing quiz for words at box >= 1

  // Audio settings
  ttsProvider: 'google', // 'google' | 'chrome'
  ttsAccent: 'en-US',    // 'en-US' | 'en-GB'
  ttsRate: 0.95,
  autoPlayOnOpen: false,

  // Notification & Auto-Popup Overlay channels
  overlayEnabled: true,
  overlayPosition: 'bottom-right', // 'center' | 'bottom-right' | 'top-right' | 'bottom-left' | 'top-left'
  chromeNotifyEnabled: true,
  telegramEnabled: false,
  telegramBotToken: '',
  telegramChatId: ''
};

export const REPIT_PRESETS = {
  intensive: [0.5, 1, 2, 4, 7, 15],
  standard: [1, 3, 7, 14, 30],
  relaxed: [2, 5, 10, 21, 45]
};

const STORAGE_KEYS = {
  VOCAB: 'vocab_list',
  SETTINGS: 'user_settings',
  STATS: 'learning_stats',
  INITIALIZED: 'is_initialized',
  DATA_VERSION: 'vocab_data_version'
};

const CURRENT_DATA_VERSION = 10;

export function buildAutoImageUrl(word, pos = 'noun') {
  const clean = String(word || '').trim();
  if (!clean) return '';
  const q = String(pos || '').toLowerCase().includes('noun')
    ? clean
    : `${clean} meaning illustration`;
  return `https://tse1.mm.bing.net/th?q=${encodeURIComponent(q)}&w=480&h=260&c=7&rs=1&p=0`;
}

/**
 * Initialize storage on first install or upgrade existing vocab with new card images/words.
 */
export async function ensureInitialized() {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.INITIALIZED,
    STORAGE_KEYS.VOCAB,
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.STATS,
    STORAGE_KEYS.DATA_VERSION
  ]);

  if (!data[STORAGE_KEYS.INITIALIZED] || !Array.isArray(data[STORAGE_KEYS.VOCAB])) {
    const url = chrome.runtime.getURL('data/vocab.json');
    const resp = await fetch(url);
    const starterVocab = await resp.json();
    const normalized = starterVocab.map(normalizeWord);

    await chrome.storage.local.set({
      [STORAGE_KEYS.VOCAB]: normalized,
      [STORAGE_KEYS.SETTINGS]: { ...DEFAULT_SETTINGS, ...(data[STORAGE_KEYS.SETTINGS] || {}) },
      [STORAGE_KEYS.STATS]: data[STORAGE_KEYS.STATS] || {
        totalReviews: 0,
        streakDays: 0,
        lastStudyDate: null
      },
      [STORAGE_KEYS.INITIALIZED]: true,
      [STORAGE_KEYS.DATA_VERSION]: CURRENT_DATA_VERSION
    });
    return normalized;
  }

  // Auto-sync card images & missing words when upgrading data version (keeps user SRS progress)
  if ((data[STORAGE_KEYS.DATA_VERSION] || 0) < CURRENT_DATA_VERSION) {
    const url = chrome.runtime.getURL('data/vocab.json');
    const resp = await fetch(url);
    const starterVocab = await resp.json();
    const starterByWord = new Map(starterVocab.map((w) => [String(w.word || '').trim().toLowerCase(), w]));

    const existing = data[STORAGE_KEYS.VOCAB];
    const existingWords = new Set();
    const merged = existing.map((w) => {
      const key = String(w.word || '').trim().toLowerCase();
      existingWords.add(key);
      const match = starterByWord.get(key);
      if (match) {
        let updated = {
          ...w,
          meaning: match.meaning || w.meaning,
          partOfSpeech: match.partOfSpeech || w.partOfSpeech,
          fiveW: match.fiveW || w.fiveW
        };
        if ((!w.image || w.image.startsWith('assets/cards/')) && match.image) {
          updated = { ...updated, image: match.image };
        }
        const curVi = w.examples?.[0]?.vi || '';
        if ((!curVi || curVi.startsWith('Ví dụ ngữ cảnh:') || curVi.includes('hươu cái')) && match.examples?.[0]?.vi) {
          updated = { ...updated, examples: match.examples };
        }
        return updated;
      }
      return w;
    });

    for (const item of starterVocab) {
      const key = String(item.word || '').trim().toLowerCase();
      if (key && !existingWords.has(key)) {
        merged.push(normalizeWord(item));
      }
    }

    const curSettings = data[STORAGE_KEYS.SETTINGS] || {};
    const nextSettings = { ...DEFAULT_SETTINGS, ...curSettings, quietHoursEnabled: false };
    if (curSettings.intervalMinutes === 120) {
      nextSettings.reminderMode = 'seconds';
      nextSettings.intervalSeconds = 60;
      nextSettings.intervalMinutes = 2;
    }

    await chrome.storage.local.set({
      [STORAGE_KEYS.VOCAB]: merged,
      [STORAGE_KEYS.SETTINGS]: nextSettings,
      [STORAGE_KEYS.DATA_VERSION]: CURRENT_DATA_VERSION
    });
    return merged;
  }

  return data[STORAGE_KEYS.VOCAB];
}

export function normalizeWord(item, index = 0) {
  const now = Date.now();
  const wordStr = String(item.word || '').trim();
  const posStr = String(item.partOfSpeech || 'noun').trim();
  const rawImg = String(item.image || '').trim();
  return {
    id: item.id || `w_${now}_${index}_${Math.random().toString(36).slice(2, 6)}`,
    word: wordStr,
    ipa: String(item.ipa || '').trim(),
    partOfSpeech: posStr,
    level: String(item.level || 'B1').trim(),
    topic: String(item.topic || 'General').trim(),
    meaning: String(item.meaning || '').trim(),
    image: rawImg || buildAutoImageUrl(wordStr, posStr),
    emoji: String(item.emoji || '📘').trim(),
    fiveW: {
      what: String(item.fiveW?.what || '').trim(),
      why: String(item.fiveW?.why || '').trim(),
      when: String(item.fiveW?.when || '').trim(),
      where: String(item.fiveW?.where || '').trim(),
      how: String(item.fiveW?.how || '').trim()
    },
    examples: Array.isArray(item.examples) ? item.examples : [],
    srs: {
      box: Number.isFinite(item.srs?.box) ? item.srs.box : 0,
      nextReview: Number.isFinite(item.srs?.nextReview) ? item.srs.nextReview : 0,
      lastReview: Number.isFinite(item.srs?.lastReview) ? item.srs.lastReview : 0,
      reviewCount: Number.isFinite(item.srs?.reviewCount) ? item.srs.reviewCount : 0,
      mastered: Boolean(item.srs?.mastered)
    }
  };
}

export async function getVocabList() {
  await ensureInitialized();
  const { [STORAGE_KEYS.VOCAB]: list = [] } = await chrome.storage.local.get(STORAGE_KEYS.VOCAB);
  return list;
}

export async function saveVocabList(list) {
  await chrome.storage.local.set({ [STORAGE_KEYS.VOCAB]: list });
}

export async function getSettings() {
  const { [STORAGE_KEYS.SETTINGS]: settings } = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

export async function saveSettings(newSettings) {
  const merged = { ...DEFAULT_SETTINGS, ...newSettings };
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: merged });
  return merged;
}

export async function getStats() {
  const { [STORAGE_KEYS.STATS]: stats } = await chrome.storage.local.get(STORAGE_KEYS.STATS);
  return stats || { totalReviews: 0, streakDays: 0, lastStudyDate: null };
}

/**
 * Update daily study streak and total reviews.
 */
export async function recordStudyActivity() {
  const stats = await getStats();
  const today = new Date().toISOString().slice(0, 10);

  if (stats.lastStudyDate !== today) {
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    stats.streakDays = stats.lastStudyDate === yesterday ? (stats.streakDays || 0) + 1 : 1;
    stats.lastStudyDate = today;
  }
  stats.totalReviews = (stats.totalReviews || 0) + 1;
  await chrome.storage.local.set({ [STORAGE_KEYS.STATS]: stats });
  return stats;
}

/**
 * Get words due for review (not mastered, nextReview <= now).
 * Prioritizes overdue words first, then unseen words (nextReview === 0).
 */
export function getDueWords(vocabList, now = Date.now()) {
  return vocabList
    .filter((w) => !w.srs?.mastered && (w.srs?.nextReview || 0) <= now)
    .sort((a, b) => (a.srs?.nextReview || 0) - (b.srs?.nextReview || 0));
}

/**
 * Apply Spaced Repetition (Repit) result to a word:
 * - 'again': reset box to 0, review in 10 minutes
 * - 'good': advance box, schedule by repitIntervalsDays[box] (or mark mastered if past last box)
 * - 'mastered': mark as mastered immediately (stops repeating)
 */
export async function applyRepitReview(wordId, action) {
  const list = await getVocabList();
  const settings = await getSettings();
  const intervals = settings.repitIntervalsDays?.length
    ? settings.repitIntervalsDays
    : DEFAULT_SETTINGS.repitIntervalsDays;

  const idx = list.findIndex((w) => w.id === wordId);
  if (idx === -1) return null;

  const word = { ...list[idx], srs: { ...list[idx].srs } };
  const now = Date.now();
  word.srs.lastReview = now;
  word.srs.reviewCount = (word.srs.reviewCount || 0) + 1;

  if (action === 'again') {
    word.srs.box = 0;
    word.srs.mastered = false;
    word.srs.nextReview = now + 10 * 60 * 1000; // 10 minutes
  } else if (action === 'good') {
    const currentBox = word.srs.box || 0;
    if (currentBox >= intervals.length) {
      word.srs.mastered = true;
      word.srs.nextReview = Number.MAX_SAFE_INTEGER;
    } else {
      const days = intervals[currentBox];
      word.srs.box = currentBox + 1;
      word.srs.nextReview = now + days * 24 * 60 * 60 * 1000;
    }
  } else if (action === 'mastered') {
    word.srs.mastered = true;
    word.srs.nextReview = Number.MAX_SAFE_INTEGER;
  } else if (action === 'unmaster') {
    word.srs.mastered = false;
    word.srs.box = 0;
    word.srs.nextReview = now;
  }

  list[idx] = word;
  await saveVocabList(list);
  await recordStudyActivity();
  return word;
}

/**
 * Add or update a word in storage.
 */
export async function upsertWord(wordData) {
  const list = await getVocabList();
  const idx = wordData.id ? list.findIndex((w) => w.id === wordData.id) : -1;
  const normalized = normalizeWord(wordData);

  if (idx >= 0) {
    normalized.srs = list[idx].srs;
    list[idx] = normalized;
  } else {
    list.unshift(normalized);
  }
  await saveVocabList(list);
  return normalized;
}

/**
 * Delete a word by ID.
 */
export async function deleteWord(wordId) {
  const list = await getVocabList();
  const filtered = list.filter((w) => w.id !== wordId);
  await saveVocabList(filtered);
  return filtered;
}
