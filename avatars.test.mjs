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
