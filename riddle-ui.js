// Shared riddle presentation: difficulty badge and readable question text (used by the daily challenge and the archive).
export const LEVELS = { easy: 'Easy', medium: 'Medium', hard: 'Hard' };

/** A badge with a text label (never colour alone). Unknown levels get no badge. */
export function difficultyBadge(difficulty) {
  if (!Object.hasOwn(LEVELS, difficulty)) return null;
  const el = document.createElement('span');
  el.className = `badge-level level-${difficulty}`;
  el.textContent = LEVELS[difficulty].toUpperCase();
  el.setAttribute('aria-label', `Difficulty: ${LEVELS[difficulty]}`);
  return el;
}

export const LONG_QUESTION_CHARS = 160;
/** Short riddles keep the big card look; longer ones switch to a calmer, readable text style. */
export const isLongQuestion = (text) => String(text || '').length > LONG_QUESTION_CHARS || /\n/.test(String(text || ''));

/** Fill an element with a question: paragraph breaks kept, long text styled for reading and made scrollable by keyboard. */
export function renderQuestion(el, text) {
  el.textContent = text;                                   // text only, never HTML
  el.classList.toggle('long', isLongQuestion(text));
  el.classList.toggle('short', !isLongQuestion(text));
  const scrolls = () => el.scrollHeight > el.clientHeight + 2;
  requestAnimationFrame(() => {
    if (scrolls()) { el.tabIndex = 0; el.setAttribute('role', 'region'); el.setAttribute('aria-label', 'Riddle text (scrollable)'); }
    else { el.removeAttribute('tabindex'); el.removeAttribute('role'); el.removeAttribute('aria-label'); }
  });
}
