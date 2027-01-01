# Locked daily answers

Today's riddle answer never reaches a browser before the UTC day ends.

- `riddles.answer` is not readable through the public API (column-level privileges). `select=*` on `riddles` is refused.
- `daily_riddle()` returns today's riddle without its answer; `daily_choices()` builds the multiple-choice options on the server;
  `check_daily_answer(guess, mode)` checks a guess with the same rules as `progress.js` (`rf_match`) and returns the answer only with a correct or nearly correct guess.
- `archive_riddles(search, difficulty, type, limit, offset)` serves the Archive. Today's riddle comes back with `answer = null, locked = true`
  and is not searchable by its answer. It unlocks automatically when the server's UTC date changes. The device clock, timezone and storage are never consulted.
- Leaderboard points can only be posted after the server recorded a correct solve (`daily_solves`); wrong answers earn nothing.
- Staff read answers through `staff_riddles()`.
- The desktop app shows the live website, so it behaves identically.

Known limits: the checker can be used to guess answers one at a time (every online quiz has this); a near-miss ("typo") guess returns the
answer so the player can confirm which spelling they meant.
