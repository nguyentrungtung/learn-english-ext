/**
 * Helpers to add a word the user found while browsing:
 * - find whether it (or its base form) is already in the vocab list
 * - look up meaning / IPA / part of speech and build a vocab entry
 */

import { buildAutoImageUrl } from './storage.js';

const MAX_WORDS = 4;

/** Normalize a selection into a vocab headword, or '' if it isn't one. */
export function cleanSelection(text) {
  const t = String(text || '')
    .normalize('NFC')
    .replace(/[‘’]/g, "'")
    .replace(/[“”"«»()[\]{}]/g, ' ')
    .replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '') // trim punctuation / digits at the ends
    .replace(/\s+/g, ' ')
    .trim();
  if (!t || !/^[A-Za-z][A-Za-z' -]*$/.test(t)) return '';
  if (t.split(' ').length > MAX_WORDS || t.length > 40) return '';
  // Keep "I" and all-caps acronyms (e.g. "NASA"); lowercase everything else
  if (t === 'I' || (t.length > 1 && t === t.toUpperCase() && !t.includes(' '))) return t;
  return t.toLowerCase();
}

function keyOf(word) {
  return String(word || '').split(' (')[0].trim().toLowerCase().replace(/’/g, "'");
}

/** Possible base forms of an inflected word (running -> run, studies -> study...). */
function baseFormCandidates(word) {
  const w = word.toLowerCase();
  if (w.includes(' ')) return [];
  const out = new Set();
  const add = (s) => { if (s && s.length >= 2 && s !== w) out.add(s); };
  if (w.endsWith('ies')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('es')) add(w.slice(0, -2));
  if (w.endsWith('s') && !w.endsWith('ss')) add(w.slice(0, -1));
  if (w.endsWith('ied')) add(w.slice(0, -3) + 'y');
  if (w.endsWith('ed')) {
    add(w.slice(0, -2));
    add(w.slice(0, -1));
    if (/(.)\1ed$/.test(w)) add(w.slice(0, -3)); // stopped -> stop
  }
  if (w.endsWith('ing')) {
    add(w.slice(0, -3));
    add(w.slice(0, -3) + 'e');
    if (/(.)\1ing$/.test(w)) add(w.slice(0, -4)); // running -> run
  }
  return [...out];
}

/**
 * Find a word in the list.
 * @returns {{word: object, match: 'exact'|'base'} | null}
 */
export function findExistingWord(list, text, { exactOnly = false } = {}) {
  const key = keyOf(text);
  if (!key) return null;
  const byKey = new Map();
  for (const w of list || []) {
    const k = keyOf(w.word);
    if (k && !byKey.has(k)) byKey.set(k, w);
  }
  if (byKey.has(key)) return { word: byKey.get(key), match: 'exact' };
  if (exactOnly) return null;
  for (const cand of baseFormCandidates(key)) {
    if (byKey.has(cand)) return { word: byKey.get(cand), match: 'base' };
  }
  return null;
}

const POS_MAP = {
  noun: 'noun', verb: 'verb', adjective: 'adj', adverb: 'adv', pronoun: 'pron',
  preposition: 'prep', conjunction: 'conj', interjection: 'interjection',
  exclamation: 'interjection', determiner: 'det', article: 'det', abbreviation: 'abbr', phrase: 'phrase'
};
const mapPos = (p) => POS_MAP[String(p || '').toLowerCase()] || String(p || '').toLowerCase();
const nfc = (s) => String(s || '').normalize('NFC').trim();

async function fetchJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Google Translate (gtx): Vietnamese translation + dictionary terms by part of speech. */
async function lookupGoogle(text) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&dt=bd&dj=1&q=${encodeURIComponent(text)}`;
  const json = await fetchJson(url);
  const translation = nfc((json.sentences || []).map((s) => s.trans || '').join(''));
  const dict = (json.dict || []).map((d) => ({
    pos: mapPos(d.pos),
    terms: (d.terms || []).map(nfc).filter(Boolean).slice(0, 4)
  })).filter((d) => d.terms.length);
  return { translation, dict };
}

/** dictionaryapi.dev: IPA, English definition, example. */
async function lookupEnglishDictionary(text) {
  if (text.includes(' ')) return null;
  try {
    const entries = await fetchJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(text.toLowerCase())}`);
    const e = Array.isArray(entries) ? entries[0] : null;
    if (!e) return null;
    const ipa = e.phonetic || (e.phonetics || []).map((p) => p.text).find(Boolean) || '';
    const meanings = e.meanings || [];
    const first = meanings[0]?.definitions?.[0] || {};
    const example = meanings.flatMap((m) => m.definitions || []).map((d) => d.example).find(Boolean) || '';
    return {
      ipa,
      pos: meanings.map((m) => mapPos(m.partOfSpeech)).filter(Boolean),
      definition: first.definition || '',
      example
    };
  } catch (_) {
    return null;
  }
}

export async function translateEnVi(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const json = await fetchJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q=${encodeURIComponent(t)}`);
  return nfc((json?.[0] || []).map((seg) => seg?.[0] || '').join(''));
}

/**
 * Build a full vocab entry for a word found on a web page.
 * @param {string} text cleaned headword
 * @param {{context?: string, sourceUrl?: string, sourceTitle?: string}} opts
 */
export async function buildWordFromWeb(text, { context = '', sourceUrl = '', sourceTitle = '' } = {}) {
  const [google, eng] = await Promise.all([
    lookupGoogle(text).catch(() => ({ translation: '', dict: [] })),
    lookupEnglishDictionary(text)
  ]);

  // Meaning: "(n) a, b; (v) c" when there are several parts of speech, else plain terms
  let meaning = '';
  if (google.dict.length > 1) {
    meaning = google.dict.slice(0, 3).map((d) => `(${d.pos}) ${d.terms.slice(0, 3).join(', ')}`).join('; ');
  } else if (google.dict.length === 1) {
    meaning = google.dict[0].terms.join(', ');
  }
  if (!meaning) meaning = google.translation;
  if (!meaning || meaning.toLowerCase() === text.toLowerCase()) {
    throw new Error('Không tìm được nghĩa của từ này');
  }

  const posList = [...new Set([...(google.dict.map((d) => d.pos)), ...(eng?.pos || [])])].filter(Boolean);
  const partOfSpeech = posList.slice(0, 2).join('/') || (text.includes(' ') ? 'phrase' : 'noun');

  // Example: prefer the sentence where the user actually met the word
  const sentence = String(context || '').replace(/\s+/g, ' ').trim();
  const exampleEn = sentence && sentence.length <= 220 ? sentence : (eng?.example || '');
  let exampleVi = '';
  if (exampleEn) exampleVi = await translateEnVi(exampleEn).catch(() => '');

  let host = '';
  try { host = sourceUrl ? new URL(sourceUrl).hostname.replace(/^www\./, '') : ''; } catch (_) {}

  return {
    word: text,
    ipa: eng?.ipa || '',
    partOfSpeech,
    level: 'Web',
    topic: 'Từ gặp trên web',
    meaning,
    emoji: '🌐',
    image: buildAutoImageUrl(text, partOfSpeech),
    imageQuery: text,
    fiveW: {
      what: eng?.definition || '',
      why: '',
      when: '',
      where: host ? `Gặp trên ${host}${sourceTitle ? ` — ${sourceTitle.slice(0, 60)}` : ''}` : '',
      how: google.dict.length ? google.dict.map((d) => `${d.pos}: ${d.terms.slice(0, 2).join(', ')}`).join(' | ') : ''
    },
    examples: exampleEn ? [{ en: exampleEn, vi: exampleVi }] : [],
    source: { url: sourceUrl, title: sourceTitle, addedAt: Date.now() }
  };
}
