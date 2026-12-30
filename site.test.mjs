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
test('archive has difficulty and type filters wired to server-side columns', () => {
  const a = html('archive');
  for (const id of ['f-difficulty', 'f-type']) assert.ok(a.includes(`id="${id}"`));
  for (const col of ["eq('difficulty'", "eq('long_form'", "eq('mcq_answer'"]) assert.ok(a.includes(col), col);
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
