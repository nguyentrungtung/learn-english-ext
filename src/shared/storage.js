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
  newWordsPerDay: 20,       // max brand-new words introduced per day; after that, review today's words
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
  DATA_VERSION: 'vocab_data_version',
  HISTORY: 'learning_history',
  ACTIVITY: 'word_activity'
};

const CURRENT_DATA_VERSION = 12;
const HISTORY_LIMIT = 3000;
export const AGAIN_DELAY_MINUTES = 10;

/** Local (not UTC) YYYY-MM-DD, so days roll over at the user's midnight. */
export function localDateKey(ts = Date.now()) {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

let lockChain = Promise.resolve();
/** Serialize storage read-modify-write sections within this context (avoids lost updates). */
function withLock(fn) {
  const run = lockChain.then(fn, fn);
  lockChain = run.catch(() => {});
  return run;
}

function wordKey(word) {
  return String(word || '').split(' (')[0].trim().toLowerCase().replace(/\u2019/g, "'");
}

const WORD_RENAMES = { clothe: 'clothes' };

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
    const starterById = new Map(starterVocab.map((w) => [w.id, w]));
    const starterByWord = new Map(starterVocab.map((w) => [wordKey(w.word), w]));
    const findStarter = (w) => {
      const key = wordKey(w.word);
      return starterById.get(w.id) || starterByWord.get(WORD_RENAMES[key] || key);
    };

    // Bundled words get the reviewed content (meaning, usage, example, image);
    // the user's own learning progress (srs) is always kept.
    const merged = [];
    const usedStarter = new Map(); // starter id -> index in merged
    for (const w of data[STORAGE_KEYS.VOCAB]) {
      const match = findStarter(w);
      if (!match) {
        merged.push(w);
        continue;
      }
      if (usedStarter.has(match.id)) {
        // Duplicate of a word already merged: keep whichever progress is further along
        const at = usedStarter.get(match.id);
        if ((w.srs?.reviewCount || 0) > (merged[at].srs?.reviewCount || 0)) {
          merged[at] = { ...merged[at], srs: w.srs };
        }
        continue;
      }
      const content = w.userEdited ? {} : {
        word: match.word,
        ipa: match.ipa || w.ipa,
        partOfSpeech: match.partOfSpeech,
        topic: match.topic,
        meaning: match.meaning,
        emoji: match.emoji,
        image: match.image || '',
        imageQuery: match.imageQuery || '',
        fiveW: match.fiveW,
        examples: match.examples,
        reviewed: true
      };
      usedStarter.set(match.id, merged.length);
      merged.push({ ...w, ...content });
    }

    for (const item of starterVocab) {
      if (!usedStarter.has(item.id)) {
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
  // Reviewed (bundled) words may deliberately have no image: the emoji is shown instead.
  const image = rawImg || (item.reviewed ? '' : buildAutoImageUrl(wordStr, posStr));
  return {
    id: item.id || `w_${now}_${index}_${Math.random().toString(36).slice(2, 6)}`,
    word: wordStr,
    ipa: String(item.ipa || '').trim(),
    partOfSpeech: posStr,
    level: String(item.level || 'B1').trim(),
    topic: String(item.topic || 'General').trim(),
    meaning: String(item.meaning || '').trim(),
    image,
    imageQuery: String(item.imageQuery || '').trim(),
    reviewed: Boolean(item.reviewed),
    userEdited: Boolean(item.userEdited),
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
      againCount: Number.isFinite(item.srs?.againCount) ? item.srs.againCount : 0,
      goodCount: Number.isFinite(item.srs?.goodCount) ? item.srs.goodCount : 0,
      firstReview: Number.isFinite(item.srs?.firstReview) ? item.srs.firstReview : 0,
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
function emptyDay() {
  return { reviews: 0, again: 0, good: 0, mastered: 0, newWords: 0, shown: 0, newShown: 0, typedOk: 0, typedWrong: 0, dismissed: 0 };
}

export async function getWordActivity() {
  const { [STORAGE_KEYS.ACTIVITY]: activity = {} } = await chrome.storage.local.get(STORAGE_KEYS.ACTIVITY);
  return activity;
}

/**
 * Record what happened to a card that was not a Repit button press:
 * 'shown' (card appeared), 'typed_ok' / 'typed_wrong' (typing quiz), 'dismissed' (closed with ✕).
 * Per word: shown, typedOk, typedWrong, dismissed, firstShown, lastShown. Per day: same counters.
 */
export function recordWordEvent(wordId, event) {
  return withLock(async () => {
    const now = Date.now();
    const data = await chrome.storage.local.get([STORAGE_KEYS.ACTIVITY, STORAGE_KEYS.STATS, STORAGE_KEYS.HISTORY, STORAGE_KEYS.VOCAB]);
    const activity = data[STORAGE_KEYS.ACTIVITY] || {};
    const stats = data[STORAGE_KEYS.STATS] || { totalReviews: 0, streakDays: 0, lastStudyDate: null };
    const a = activity[wordId] || { shown: 0, typedOk: 0, typedWrong: 0, dismissed: 0, firstShown: 0, lastShown: 0 };
    const today = localDateKey(now);
    stats.daily = stats.daily || {};
    const day = { ...emptyDay(), ...(stats.daily[today] || {}) };

    if (event === 'shown') {
      const word = (data[STORAGE_KEYS.VOCAB] || []).find((w) => w.id === wordId);
      if (!a.shown && !(word?.srs?.lastReview > 0)) day.newShown += 1; // first time ever on screen
      a.shown += 1;
      if (!a.firstShown) a.firstShown = now;
      a.lastShown = now;
      day.shown += 1;
    } else if (event === 'typed_ok') {
      a.typedOk += 1;
      day.typedOk += 1;
    } else if (event === 'typed_wrong') {
      a.typedWrong += 1;
      day.typedWrong += 1;
    } else if (event === 'dismissed') {
      a.dismissed += 1;
      day.dismissed += 1;
    } else {
      return null;
    }
    activity[wordId] = a;
    stats.daily[today] = day;
    const update = { [STORAGE_KEYS.ACTIVITY]: activity, [STORAGE_KEYS.STATS]: stats };
    if (event === 'typed_ok' || event === 'typed_wrong') {
      const word = (data[STORAGE_KEYS.VOCAB] || []).find((w) => w.id === wordId);
      const history = data[STORAGE_KEYS.HISTORY] || [];
      history.push({ id: wordId, word: word?.word || '', action: event, ts: now });
      update[STORAGE_KEYS.HISTORY] = history.length > HISTORY_LIMIT ? history.slice(-HISTORY_LIMIT) : history;
    }
    await chrome.storage.local.set(update);
    return a;
  });
}

export async function recordStudyActivity(action = 'good') {
  const stats = await getStats();
  const today = localDateKey();

  if (stats.lastStudyDate !== today) {
    const yesterday = localDateKey(Date.now() - 86400000);
    stats.streakDays = stats.lastStudyDate === yesterday ? (stats.streakDays || 0) + 1 : 1;
    stats.lastStudyDate = today;
  }
  stats.totalReviews = (stats.totalReviews || 0) + 1;
  stats.daily = stats.daily || {};
  const day = { ...emptyDay(), ...(stats.daily[today] || {}) };
  day.reviews += 1;
  if (action in day) day[action] += 1;
  stats.daily[today] = day;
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

const REPEAT_GAP_MS = AGAIN_DELAY_MINUTES * 60 * 1000;
const PRACTICE_GAP_MS = 60 * 60 * 1000; // extra practice: same word at most once an hour

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Choose what to study next, in this order:
 * 1. Words already answered that are due again (incl. "Quên" words after 10 min), most overdue first.
 * 2. Words shown before but never answered (card closed), after a growing wait.
 * 3. A brand-new word, while today's new-word quota (newWordsPerDay) is not used up.
 * 4. Otherwise practise words in progress that were not shown in the last hour.
 * 5. Otherwise a new word anyway (better variety than repeating the same few words).
 * 6. Last resort: any not-mastered word.
 */
export function pickStudyWords(vocabList, count = 1, {
  excludeIds = [],
  now = Date.now(),
  activity = {},
  newShownToday = 0,
  newWordsPerDay = DEFAULT_SETTINGS.newWordsPerDay
} = {}) {
  const exclude = new Set(excludeIds);
  const active = vocabList.filter((w) => !w.srs?.mastered && !exclude.has(w.id));
  const lastShown = (w) => activity[w.id]?.lastShown || 0;
  const answered = (w) => (w.srs?.lastReview || 0) > 0;
  const picked = [];
  const ids = new Set();
  // studyReason tells the card why this word is shown now (see describeStudyReason in overlay/popup)
  const take = (arr, reason) => {
    for (const w of arr) {
      if (picked.length >= count) return;
      if (!ids.has(w.id)) {
        const r = typeof reason === 'function' ? reason(w) : reason;
        picked.push({ ...w, studyReason: r, lastShownAt: lastShown(w) });
        ids.add(w.id);
      }
    }
  };

  take(active
    .filter((w) => answered(w) && (w.srs?.nextReview || 0) <= now)
    .sort((a, b) => (a.srs?.nextReview || 0) - (b.srs?.nextReview || 0)),
    (w) => ((w.srs?.box || 0) === 0 ? 'forgot' : 'due'));

  // Closed without answering: come back later, waiting longer each time it is closed (30m, 1h, 2h, 4h, 8h)
  const closedGap = (w) => 30 * 60 * 1000 * 2 ** Math.min(4, activity[w.id]?.dismissed || 0);
  take(active
    .filter((w) => !answered(w) && lastShown(w) > 0 && now - lastShown(w) >= Math.max(REPEAT_GAP_MS, closedGap(w) / 2))
    .sort((a, b) => lastShown(a) - lastShown(b)), 'closed');

  const quotaLeft = Math.max(0, (Number(newWordsPerDay) || 0) - newShownToday);
  if (quotaLeft > 0) {
    take(shuffle(active.filter((w) => !answered(w) && lastShown(w) === 0)).slice(0, quotaLeft), 'new');
  }

  const lastSeen = (w) => Math.max(lastShown(w), w.srs?.lastReview || 0);
  take(active
    .filter((w) => (answered(w) || lastShown(w) > 0) && now - lastSeen(w) >= PRACTICE_GAP_MS)
    .sort((a, b) => lastSeen(a) - lastSeen(b)),
    (w) => (answered(w) ? 'practice' : 'closed'));

  take(shuffle(active.filter((w) => !answered(w) && lastShown(w) === 0)), 'new');

  take(shuffle(active), (w) => (answered(w) ? 'practice' : 'new'));
  return picked;
}

/** Load everything pickStudyWords needs and pick. */
export async function getNextStudyWords(count = 1, { excludeIds = [] } = {}) {
  const [list, settings, stats, activity] = await Promise.all([
    getVocabList(), getSettings(), getStats(), getWordActivity()
  ]);
  const today = stats.daily?.[localDateKey()] || {};
  return pickStudyWords(list, count, {
    excludeIds,
    activity,
    newShownToday: today.newShown || 0,
    newWordsPerDay: settings.newWordsPerDay
  });
}

export async function getHistory() {
  const { [STORAGE_KEYS.HISTORY]: history = [] } = await chrome.storage.local.get(STORAGE_KEYS.HISTORY);
  return history;
}

async function appendHistory(entry) {
  const history = await getHistory();
  history.push(entry);
  const trimmed = history.length > HISTORY_LIMIT ? history.slice(-HISTORY_LIMIT) : history;
  await chrome.storage.local.set({ [STORAGE_KEYS.HISTORY]: trimmed });
}

/**
 * Apply Spaced Repetition (Repit) result to a word:
 * - 'again': reset box to 0, review in 10 minutes
 * - 'good': advance box, schedule by repitIntervalsDays[box] (or mark mastered if past last box)
 * - 'mastered': mark as mastered immediately (stops repeating)
 */
export function applyRepitReview(wordId, action) {
  return withLock(() => applyRepitReviewUnlocked(wordId, action));
}

async function applyRepitReviewUnlocked(wordId, action) {
  const list = await getVocabList();
  const settings = await getSettings();
  const intervals = settings.repitIntervalsDays?.length
    ? settings.repitIntervalsDays
    : DEFAULT_SETTINGS.repitIntervalsDays;

  const idx = list.findIndex((w) => w.id === wordId);
  if (idx === -1) return null;

  const word = { ...list[idx], srs: { ...list[idx].srs } };
  const now = Date.now();
  const isNew = !(word.srs.lastReview > 0);
  if (isNew) word.srs.firstReview = now;
  word.srs.lastReview = now;
  word.srs.reviewCount = (word.srs.reviewCount || 0) + 1;
  if (action === 'again') word.srs.againCount = (word.srs.againCount || 0) + 1;
  if (action === 'good') word.srs.goodCount = (word.srs.goodCount || 0) + 1;

  if (action === 'again') {
    word.srs.box = 0;
    word.srs.mastered = false;
    // Comes back first in line once this delay has passed (see pickStudyWords)
    word.srs.nextReview = now + AGAIN_DELAY_MINUTES * 60 * 1000;
  } else if (action === 'good' && !isNew && (list[idx].srs?.nextReview || 0) > now) {
    // Extra practice before the word is due: count it, but keep the Repit schedule unchanged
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
  if (action !== 'unmaster') {
    await recordStudyActivity(action);
    if (isNew) {
      const stats = await getStats();
      const day = stats.daily?.[localDateKey(now)];
      if (day) {
        day.newWords = (day.newWords || 0) + 1;
        await chrome.storage.local.set({ [STORAGE_KEYS.STATS]: stats });
      }
    }
  }
  await appendHistory({ id: word.id, word: word.word, action, ts: now, box: word.srs.box });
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
    normalized.userEdited = true; // keep the user's edits on future data upgrades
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
