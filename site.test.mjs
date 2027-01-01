import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const PAGES = ['index', 'archive', 'create', 'leaderboard', 'about', 'account', 'moderate'];
const html = (p) => readFileSync(new URL(`./${p}.html`, import.meta.url), 'utf8');
const navOf = (s) => (s.match(/<nav class="nav-buttons"[^>]*>([\s\S]*?)<\/nav>/) || [])[1];
const links = (nav) => [...nav.matchAll(/<a href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]);

test('every page has the same toolbar: same links, labels and order', () => {
  const ref = links(navOf(html('index')));
  assert.deepEqual(ref.map((l) => l[0]), ['index.html', 'archive.html', 'create.html', 'leaderboard.html', 'about.html', 'account.html']);
  for (const p of PAGES) assert.deepEqual(links(navOf(html(p))), ref, p);
});
test('each page marks itself as the current page', () => {
  for (const p of ['index', 'archive', 'create', 'leaderboard', 'about', 'account']) {
    const cur = [...navOf(html(p)).matchAll(/<a href="([^"]+)" aria-current="page"/g)].map((m) => m[1]);
    assert.deepEqual(cur, [`${p}.html`], p);
  }
});
test('every page uses the one shared theme script and no page keeps its own theme code', () => {
  for (const p of PAGES) {
    const s = html(p);
    assert.ok(/<head>[\s\S]*<script src="theme.js"><\/script>[\s\S]*<\/head>/.test(s), `${p} loads theme.js in <head>`);
    assert.ok(!/applyTheme|localStorage\.(get|set)Item\(['"]theme/.test(s), `${p} has its own theme code`);
  }
});
test('theme.js stores one key, follows the system until chosen, and syncs across windows', () => {
  const t = readFileSync(new URL('./theme.js', import.meta.url), 'utf8');
  assert.ok(t.includes("'theme'") && t.includes("'storage'") && t.includes('prefers-color-scheme'));
  assert.ok(/:root\.dark, body\.dark/.test(readFileSync(new URL('./style.css', import.meta.url), 'utf8')));
});

test('difficulty UI: badges carry a text label and the question uses text-only rendering', () => {
  const ui = readFileSync(new URL('./riddle-ui.js', import.meta.url), 'utf8');
  assert.ok(ui.includes('textContent = LEVELS[difficulty].toUpperCase()') && ui.includes('aria-label'));
  assert.ok(!/innerHTML/.test(ui));
  const css = readFileSync(new URL('./style.css', import.meta.url), 'utf8');
  for (const lvl of ['easy', 'medium', 'hard']) assert.ok(css.includes(`.level-${lvl}`) && css.includes(`:root.dark .level-${lvl}`));
  assert.ok(/\.riddle-q\.long[^}]*line-height: 1\.75/.test(css) && /white-space: pre-line/.test(css));
});
test('archive has difficulty and type filters wired to the server-side archive function', () => {
  const a = html('archive');
  for (const id of ['f-difficulty', 'f-type']) assert.ok(a.includes(`id="${id}"`));
  for (const arg of ['p_difficulty', 'p_type', 'p_search']) assert.ok(a.includes(arg), arg);
});

test('no page reads riddles.answer from the public API; today\'s answer is locked in the Archive', () => {
  const a = html('archive'), idx = html('index');
  assert.ok(a.includes("rpc('archive_riddles'") && a.includes('Answer locked until tomorrow'));
  assert.ok(!a.includes(".from('riddles')"));                       // the table is never queried directly for cards
  assert.ok(idx.includes("rpc('check_daily_answer'") && idx.includes("rpc('daily_choices'"));
  assert.ok(!/riddle\.answer|matchAnswer|buildChoices/.test(idx));    // the answer is never in the page's data
  for (const p of ['index', 'archive', 'account', 'create', 'moderate', 'admin']) {
    const h = html(p);
    assert.ok(!/from\('riddles'\)\.select\('\*'/.test(h), p);      // select=* is refused by the database for riddles
  }
  assert.ok(html('moderate').includes("rpc('staff_riddles'"));
});

test('admin dashboard and restriction page exist, escape output and never trust the client', () => {
  const admin = readFileSync(new URL('./admin.html', import.meta.url), 'utf8');
  const restricted = readFileSync(new URL('./restricted.html', import.meta.url), 'utf8');
  for (const s of ['Overview', 'Users', 'Moderation', 'Riddles', 'Avatars', 'Appeals', 'Audit log']) assert.ok(admin.includes(s), s);
  assert.ok(admin.includes('const esc'));
  assert.ok(!/service_role/i.test(admin + restricted));
  assert.ok(restricted.includes('submit_appeal') && restricted.includes('Sign out'));
  for (const f of ['index.html', 'create.html', 'account.html']) assert.ok(readFileSync(new URL('./' + f, import.meta.url), 'utf8').includes('redirectIfRestricted'));
});

test('every element a page script looks up by id exists in that page (moderate.html regression)', () => {
  for (const p of ['moderate', 'admin', 'restricted', 'index', 'archive']) {
    const h = html(p);
    const ids = new Set([...h.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
    for (const m of h.matchAll(/\$\('([\w-]+)'\)\.(hidden|textContent|addEventListener|innerHTML|value)/g)) {
      assert.ok(ids.has(m[1]), `${p}.html uses #${m[1]} but it does not exist`);
    }
  }
});
