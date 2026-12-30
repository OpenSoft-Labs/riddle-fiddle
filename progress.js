// Pure helpers for progress (no browser or network access, so they can be unit tested).
export const POINTS = { easy: 10, medium: 20, hard: 30, unknown: 10 };
export const pointsFor = (difficulty) => POINTS[difficulty] ?? 10;

const DAY = 86400000;
const dayNum = (iso) => Math.floor(Date.parse(iso) / DAY);

/** Read guest progress from a Storage-like object: keys "solved-YYYY-MM-DD" -> riddle id. */
export function readGuestSolved(storage) {
  const out = {};
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    const m = /^solved-(\d{4}-\d{2}-\d{2})$/.exec(key || '');
    if (m) {
      const id = Number(storage.getItem(key));
      if (Number.isFinite(id)) out[m[1]] = { id, pts: null };
    }
  }
  return out;
}

/** Fill unknown points (guest days) using a lookup of riddle id -> difficulty. */
export function withPoints(solved, difficultyById) {
  const out = {};
  for (const [day, v] of Object.entries(solved)) {
    out[day] = { id: v.id, pts: v.pts ?? pointsFor(difficultyById[v.id]) };
  }
  return out;
}

/** Union of two progress maps; entries in `existing` win (mirrors the SQL merge). */
export function mergeSolved(existing, incoming) {
  return { ...incoming, ...existing };
}

export function totalPoints(solved) {
  return Object.values(solved).reduce((n, v) => n + (v.pts || 0), 0);
}

/** Current streak: consecutive solved days ending today (or yesterday, so today is still open). */
export function currentStreak(solved, todayIso) {
  const days = new Set(Object.keys(solved).map(dayNum));
  let d = dayNum(todayIso);
  if (!days.has(d)) d -= 1;
  let n = 0;
  while (days.has(d)) { n++; d--; }
  return n;
}

export function bestStreak(solved) {
  const days = [...new Set(Object.keys(solved).map(dayNum))].sort((a, b) => a - b);
  let best = 0, run = 0, prev = null;
  for (const d of days) {
    run = prev !== null && d === prev + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = d;
  }
  return best;
}

export function defaultDisplayName(email) {
  const base = String(email || 'player').split('@')[0].replace(/[^\p{L}\p{N}_ .-]/gu, '').trim();
  return (base || 'player').slice(0, 20);
}

// ---------- answer matching ----------
export function normalizeAnswer(text) {
  return String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim().replace(/^(a|an|the)\s+/, '');
}

export function editDistance(a, b) {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/**
 * Is the guess the answer, or close enough?
 * Returns 'exact', 'typo', 'close' or null.
 *  'typo'  = a spelling away from the answer; the page asks the player which word they meant
 *  - ignores case, punctuation and a leading a/an/the
 *  - tolerates small typos: 1 edit for answers of 5-7 letters, 2 for 8+ letters (none for very short answers)
 *  - accepts the answer inside a short sentence ("it is a clock"), whole words only
 */
/** The opening part of a long answer, up to the first comma, full stop, semicolon, colon, dash or ?/! ("Nowhere" in "Nowhere, survivors can't be buried"). */
const FILLER_OPENERS = new Set(['answer', 'because', 'well', 'so', 'ok', 'okay', 'hmm', 'um']);
export function leadingClause(answer) {
  const first = String(answer ?? '').split(/[,;:.!?\u2014\u2013]|\s-\s/)[0];
  const n = normalizeAnswer(first);
  return n.length >= 3 && n !== normalizeAnswer(answer) && !FILLER_OPENERS.has(n) ? n : null;
}

export function matchAnswer(guess, answer) {
  const g = normalizeAnswer(guess), a = normalizeAnswer(answer);
  if (!g || !a) return null;
  if (g === a) return 'exact';
  // Long, sentence-style answers (common in imported riddles): the short key part counts too.
  const lead = leadingClause(answer);
  if (lead) {
    if (g === lead) return 'exact';
    const allowedLead = lead.length <= 4 ? 0 : lead.length <= 7 ? 1 : 2;
    if (allowedLead && editDistance(g, lead) <= allowedLead) return 'typo';
  }
  const allowed = a.length <= 4 ? 0 : a.length <= 7 ? 1 : 2;
  if (allowed && editDistance(g, a) <= allowed) return 'typo';
  if (a.length >= 4) {
    const words = g.split(' ');
    const needle = a.split(' ');
    if (words.length <= needle.length + 5) {
      for (let i = 0; i + needle.length <= words.length; i++) {
        if (words.slice(i, i + needle.length).join(' ') === a) return 'close';
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------- multiple choice for long answers
/** Long answers are tedious to type exactly, so they are offered as a multiple-choice question. */
export function isLongAnswer(answer) {
  const s = String(answer || '').trim();
  return s.split(/\s+/).filter(Boolean).length >= 4 || s.length >= 28;
}
function hashSeed(str) { let h = 2166136261; for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let a = hashSeed(seed); return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function shuffled(list, rand) { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/**
 * Four options (the right answer + three look-alike answers from other riddles), in a fixed order for a given seed so a
 * page reload shows the same choices. Returns null when there are not enough different answers to build a fair question.
 */
export function buildChoices(correct, pool, seed, count = 4) {
  const key = (s) => normalizeAnswer(s);
  const seen = new Set([key(correct)]);
  const others = [];
  for (const p of pool || []) { const k = key(p); if (k && !seen.has(k)) { seen.add(k); others.push(String(p).trim()); } }
  if (others.length < count - 1) return null;
  const rand = rng(seed);
  const len = String(correct).length;
  // Prefer answers of a similar shape (long ones, similar length) so the right one does not stand out.
  const close = shuffled(others, rand).sort((a, b) => (Math.abs(a.length - len) + (isLongAnswer(a) ? 0 : 25)) - (Math.abs(b.length - len) + (isLongAnswer(b) ? 0 : 25)));
  const picks = close.slice(0, Math.max(count - 1, 8));
  return shuffled([String(correct).trim(), ...shuffled(picks, rand).slice(0, count - 1)], rand);
}

// ---------------------------------------------------------------- daily scoring
// The daily challenge awards a flat 10 points for every difficulty (the existing leaderboard behaviour). Difficulty-based
// points (easy 10 / medium 20 / hard 30, see POINTS) stay available behind this switch but are OFF until explicitly approved.
export const USE_DIFFICULTY_POINTS = false;
export const DAILY_POINTS = 10;
export const dailyPoints = (difficulty) => (USE_DIFFICULTY_POINTS ? pointsFor(difficulty) : DAILY_POINTS);
