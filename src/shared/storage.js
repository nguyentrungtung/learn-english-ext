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
  wordPickerEnabled: true, // show "➕ Thêm từ" button when selecting text on web pages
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
  return { knownOnSight: 0, reviews: 0, again: 0, good: 0, mastered: 0, newWords: 0, shown: 0, newShown: 0, typedOk: 0, typedWrong: 0, dismissed: 0 };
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
const IS_SERVICE_WORKER = typeof ServiceWorkerGlobalScope !== 'undefined' && self instanceof ServiceWorkerGlobalScope;

/**
 * Popup / manager pages run in other JS contexts with their own lock; two contexts writing the
 * same storage keys at once lose updates. Send writes to the service worker so one lock covers all.
 */
async function viaServiceWorker(message, fallback) {
  if (IS_SERVICE_WORKER || typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return fallback();
  try {
    const res = await chrome.runtime.sendMessage(message);
    if (res) return res.result ?? null; // handled by the service worker (even if it failed): don't write twice
  } catch (_) {
    // service worker unreachable: write locally
  }
  return fallback();
}

export function recordWordEvent(wordId, event) {
  return viaServiceWorker({ type: 'WORD_EVENT', wordId, event }, () => recordWordEventLocal(wordId, event));
}

export function recordWordEventLocal(wordId, event) {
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
    await appendDayLog({ t: now, id: wordId, word: (data[STORAGE_KEYS.VOCAB] || []).find((w) => w.id === wordId)?.word || '', action: event });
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
    // Words marked "Đã thuộc" the first time they appear were already known: they don't use the quota
    newShownToday: Math.max(0, (today.newShown || 0) - (today.knownOnSight || 0)),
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
  return viaServiceWorker({ type: 'APPLY_REPIT_REVIEW', wordId, action }, () => applyRepitReviewLocal(wordId, action));
}

export function applyRepitReviewLocal(wordId, action) {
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
        // Already known at first sight: does not use up today's new-word quota
        if (action === 'mastered') day.knownOnSight = (day.knownOnSight || 0) + 1;
        await chrome.storage.local.set({ [STORAGE_KEYS.STATS]: stats });
      }
    }
  }
  await appendHistory({ id: word.id, word: word.word, action, ts: now, box: word.srs.box });
  await appendDayLog({ t: now, id: word.id, word: word.word, action, box: word.srs.box, isNew });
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

/**
 * Add a word only if `findExisting(list)` finds nothing (checked inside the lock,
 * so two tabs adding the same word at once cannot create a duplicate).
 * @returns {Promise<{added: boolean, word: object, match?: string}>}
 */
export function addWordIfMissing(wordData, findExisting) {
  return withLock(async () => {
    const list = await getVocabList();
    const existing = findExisting(list);
    if (existing) return { added: false, word: existing.word, match: existing.match };
    const normalized = normalizeWord(wordData);
    list.unshift(normalized);
    await saveVocabList(list);
    return { added: true, word: normalized };
  });
}

// ---------------------------------------------------------------------------
// Per-day log: one storage key per date ("daylog_2026-12-15"), never trimmed.
// ---------------------------------------------------------------------------
const DAYLOG_PREFIX = 'daylog_';

async function appendDayLog(event) {
  const date = localDateKey(event.t);
  const key = DAYLOG_PREFIX + date;
  const { [key]: log } = await chrome.storage.local.get(key);
  const next = log && Array.isArray(log.events) ? log : { date, events: [] };
  next.events.push(event);
  await chrome.storage.local.set({ [key]: next });
}

/** @returns {Promise<Record<string, {date: string, events: object[]}>>} keyed by date */
export async function getDayLogs() {
  const all = await chrome.storage.local.get(null);
  const out = {};
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith(DAYLOG_PREFIX) && v?.events) out[k.slice(DAYLOG_PREFIX.length)] = v;
  }
  return out;
}

/**
 * One-time repair: reviews done before per-day counters existed were counted in totalReviews
 * but not in stats.daily. Attribute them (estimated) to the first study day.
 */
export function backfillDailyStats() {
  return withLock(async () => {
    const data = await chrome.storage.local.get([STORAGE_KEYS.STATS, STORAGE_KEYS.VOCAB, 'stats_backfill_v1']);
    if (data.stats_backfill_v1) return false;
    const stats = data[STORAGE_KEYS.STATS];
    const vocab = data[STORAGE_KEYS.VOCAB] || [];
    const daily = stats?.daily || {};
    const firstDay = Object.keys(daily).sort()[0];
    if (stats && firstDay) {
      const logged = Object.values(daily).reduce((sum, d) => sum + (d.reviews || 0), 0);
      const missingReviews = Math.max(0, (stats.totalReviews || 0) - logged);
      // Words learned before firstReview was tracked
      const missingNew = vocab.filter((w) => (w.srs?.reviewCount || 0) > 0 && !w.srs?.firstReview).length;
      if (missingReviews || missingNew) {
        const day = { ...emptyDay(), ...daily[firstDay] };
        day.reviews += missingReviews;
        day.newWords = (day.newWords || 0) + missingNew;
        day.unlogged = missingReviews; // reviews whose result (nhớ/quên/thuộc) was not recorded
        day.estimated = true;
        daily[firstDay] = day;
        stats.daily = daily;
        await chrome.storage.local.set({ [STORAGE_KEYS.STATS]: stats });
      }
    }
    await chrome.storage.local.set({ stats_backfill_v1: true });
    return true;
  }).then(() => backfillKnownOnSight());
}

/**
 * One-time: count words marked "Đã thuộc" at their very first answer (already known) for days
 * recorded before knownOnSight existed, so they stop using up that day's new-word quota.
 */
function backfillKnownOnSight() {
  return withLock(async () => {
    const data = await chrome.storage.local.get([STORAGE_KEYS.STATS, STORAGE_KEYS.VOCAB, 'stats_backfill_v2']);
    if (data.stats_backfill_v2) return false;
    const stats = data[STORAGE_KEYS.STATS];
    if (stats?.daily) {
      const perDay = {};
      for (const w of data[STORAGE_KEYS.VOCAB] || []) {
        const srs = w.srs || {};
        if (srs.mastered && srs.firstReview && (srs.reviewCount || 0) === 1) {
          const day = localDateKey(srs.firstReview);
          perDay[day] = (perDay[day] || 0) + 1;
        }
      }
      for (const [day, n] of Object.entries(perDay)) {
        if (stats.daily[day]) stats.daily[day].knownOnSight = Math.max(stats.daily[day].knownOnSight || 0, n);
      }
      await chrome.storage.local.set({ [STORAGE_KEYS.STATS]: stats });
    }
    await chrome.storage.local.set({ stats_backfill_v2: true });
    return true;
  });
}

// ---------------------------------------------------------------------------
// Backup / restore of learning progress (independent of the bundled word data)
// ---------------------------------------------------------------------------
// Bundled (reviewed) words can be rebuilt from data/vocab.json: only their progress is backed up
const isBundled = (w) => Boolean(w.reviewed) && !w.userEdited;

export async function buildBackupSnapshot() {
  const all = await chrome.storage.local.get(null);
  const vocab = all[STORAGE_KEYS.VOCAB] || [];
  const dayLogs = {};
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith(DAYLOG_PREFIX)) dayLogs[k.slice(DAYLOG_PREFIX.length)] = v;
  }
  return {
    app: '5w-english-repit',
    type: 'progress-backup',
    version: 1,
    date: localDateKey(),
    createdAt: new Date().toISOString(),
    // Bundled words: progress only. Own / web-added / edited words: the full entry.
    vocab: vocab
      .filter((w) => !isBundled(w) || (w.srs?.reviewCount || 0) > 0)
      .map((w) => (isBundled(w) ? { id: w.id, word: w.word, srs: w.srs } : w)),
    stats: all[STORAGE_KEYS.STATS] || {},
    activity: all[STORAGE_KEYS.ACTIVITY] || {},
    history: all[STORAGE_KEYS.HISTORY] || [],
    settings: all[STORAGE_KEYS.SETTINGS] || {},
    dayLogs
  };
}

export function isBackupSnapshot(obj) {
  return Boolean(obj && obj.type === 'progress-backup' && Array.isArray(obj.vocab));
}

const progressScore = (srs) => [(srs?.reviewCount || 0), (srs?.lastReview || 0)];
const isAhead = (a, b) => {
  const [ra, la] = progressScore(a);
  const [rb, lb] = progressScore(b);
  return ra > rb || (ra === rb && la > lb);
};

/**
 * Merge one or more backups into current storage. Never loses data: for every word / day /
 * counter the larger value wins, day-log events are united.
 */
export function restoreFromBackups(snapshots) {
  return withLock(async () => {
    const all = await chrome.storage.local.get(null);
    const vocab = all[STORAGE_KEYS.VOCAB] || [];
    const stats = all[STORAGE_KEYS.STATS] || { totalReviews: 0, streakDays: 0, lastStudyDate: null };
    const activity = all[STORAGE_KEYS.ACTIVITY] || {};
    let history = all[STORAGE_KEYS.HISTORY] || [];
    const update = {};
    const summary = { files: 0, wordsUpdated: 0, wordsAdded: 0, days: new Set() };

    const byId = new Map(vocab.map((w, i) => [w.id, i]));
    const byWord = new Map(vocab.map((w, i) => [wordKey(w.word), i]));

    for (const snap of snapshots) {
      if (!isBackupSnapshot(snap)) continue;
      summary.files += 1;

      for (const item of snap.vocab) {
        const idx = byId.has(item.id) ? byId.get(item.id) : byWord.get(wordKey(item.word));
        if (idx === undefined) {
          if (item.meaning) {
            const w = { ...normalizeWord(item), srs: { ...normalizeWord(item).srs } };
            vocab.unshift(w);
            // indexes shifted: rebuild maps
            byId.clear(); byWord.clear();
            vocab.forEach((v, i) => { byId.set(v.id, i); byWord.set(wordKey(v.word), i); });
            summary.wordsAdded += 1;
          }
          continue;
        }
        if (item.srs && isAhead(item.srs, vocab[idx].srs)) {
          vocab[idx] = { ...vocab[idx], srs: { ...vocab[idx].srs, ...item.srs } };
          summary.wordsUpdated += 1;
        }
      }

      const sd = snap.stats || {};
      stats.totalReviews = Math.max(stats.totalReviews || 0, sd.totalReviews || 0);
      if ((sd.lastStudyDate || '') > (stats.lastStudyDate || '')) {
        stats.lastStudyDate = sd.lastStudyDate;
        stats.streakDays = sd.streakDays;
      } else if (sd.lastStudyDate === stats.lastStudyDate) {
        stats.streakDays = Math.max(stats.streakDays || 0, sd.streakDays || 0);
      }
      stats.daily = stats.daily || {};
      for (const [date, d] of Object.entries(sd.daily || {})) {
        const cur = { ...emptyDay(), ...(stats.daily[date] || {}) };
        for (const [k, v] of Object.entries(d)) {
          cur[k] = typeof v === 'number' ? Math.max(cur[k] || 0, v) : (cur[k] || v);
        }
        stats.daily[date] = cur;
        summary.days.add(date);
      }

      for (const [id, a] of Object.entries(snap.activity || {})) {
        const cur = activity[id] || {};
        const merged = { ...cur };
        for (const [k, v] of Object.entries(a)) {
          if (typeof v !== 'number') continue;
          merged[k] = k === 'firstShown' && cur[k] ? Math.min(cur[k], v) : Math.max(cur[k] || 0, v);
        }
        activity[id] = merged;
      }

      const seen = new Set(history.map((h) => `${h.ts}|${h.id}|${h.action}`));
      for (const h of snap.history || []) {
        if (!seen.has(`${h.ts}|${h.id}|${h.action}`)) history.push(h);
      }

      for (const [date, log] of Object.entries(snap.dayLogs || {})) {
        const key = DAYLOG_PREFIX + date;
        const cur = update[key] || all[key] || { date, events: [] };
        const have = new Set(cur.events.map((e) => `${e.t}|${e.id}|${e.action}`));
        const events = [...cur.events, ...(log.events || []).filter((e) => !have.has(`${e.t}|${e.id}|${e.action}`))];
        events.sort((a, b) => a.t - b.t);
        update[key] = { date, events };
        summary.days.add(date);
      }
    }

    history.sort((a, b) => a.ts - b.ts);
    if (history.length > HISTORY_LIMIT) history = history.slice(-HISTORY_LIMIT);
    Object.assign(update, {
      [STORAGE_KEYS.VOCAB]: vocab,
      [STORAGE_KEYS.STATS]: stats,
      [STORAGE_KEYS.ACTIVITY]: activity,
      [STORAGE_KEYS.HISTORY]: history
    });
    await chrome.storage.local.set(update);
    return { files: summary.files, wordsUpdated: summary.wordsUpdated, wordsAdded: summary.wordsAdded, days: summary.days.size };
  });
}
