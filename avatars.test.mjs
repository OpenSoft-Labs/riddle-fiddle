import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAvatar, isValidAvatar, DEFAULT_AVATAR, ANIMALS, COLORS } from './avatars.js';

test('default avatar is valid', () => assert.ok(isValidAvatar(DEFAULT_AVATAR)));
test('every animal/colour combination is valid', () => {
  for (const a of Object.keys(ANIMALS)) for (const c of Object.keys(COLORS)) assert.ok(isValidAvatar(`${a}:${c}`));
});
test('junk is rejected and parses to the default', () => {
  for (const bad of [null, '', 'fox', 'fox:pink', 'dragon:teal', '<img>:x', 5]) {
    assert.equal(isValidAvatar(bad), false);
    assert.ok(isValidAvatar(parseAvatar(bad).key));
  }
});

import { ANIMAL_SVG, usesCustom, isCustomPath, CUSTOM_AVATAR, AVATAR_BASE } from './avatars.js';
const U = '00000000-0000-4000-8000-000000000001', S = '00000000-0000-4000-8000-000000000002';
test('CEO Cat is a valid preset on every colour and existing presets are untouched', () => {
  for (const c of Object.keys(COLORS)) assert.ok(isValidAvatar(`ceocat:${c}`));
  for (const a of ['puzzle', 'fox', 'owl', 'cat', 'panda', 'robot', 'rocket', 'star', 'moon', 'bulb', 'crown', 'ghost']) assert.ok(ANIMALS[a]);
  assert.equal(Object.keys(ANIMALS).length, 13);
});
test('CEO Cat artwork is inert markup (no scripts, handlers, links or external references)', () => {
  const svg = ANIMAL_SVG.ceocat;
  assert.ok(svg.startsWith('<svg') && svg.trim().endsWith('</svg>'));
  assert.ok(!/<script|foreignObject|\son\w+\s*=|href=|<image|url\(http/i.test(svg));
  assert.equal((svg.match(/<svg/g) || []).length, 1);
});
test('custom avatars show only when chosen AND the approved path is well formed', () => {
  const path = `${U}/${S}.webp`;
  assert.ok(isCustomPath(path));
  assert.ok(usesCustom({ avatar: CUSTOM_AVATAR, custom_avatar_path: path }));
  assert.equal(usesCustom({ avatar: 'fox:teal', custom_avatar_path: path }), false);
  assert.equal(usesCustom({ avatar: CUSTOM_AVATAR, custom_avatar_path: null }), false);
  for (const bad of ['../x.webp', `${U}/${S}.png`, `${U}/${S}.webp?x=1`, 'https://evil.example/a.webp', `${U}/../${S}.webp`])
    assert.equal(isCustomPath(bad), false, bad);
  assert.ok(AVATAR_BASE.startsWith('https://kvnadhknocxbcbiyobil.supabase.co/storage/v1/object/public/avatars/'));
});
test('the stored value "custom:image" is not a preset', () => assert.equal(isValidAvatar(CUSTOM_AVATAR), false));
