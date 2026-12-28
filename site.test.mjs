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
