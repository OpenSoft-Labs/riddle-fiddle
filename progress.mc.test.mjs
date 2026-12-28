import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLongAnswer, buildChoices, normalizeAnswer } from './progress.js';

const POOL = ['A coffin', 'Nowhere, survivors cannot be buried, they are alive', 'The letter e', 'An echo that repeats everything you say',
  'A map with no places on it', 'The shadow of a tree at noon', 'Your own reflection in a still pond', 'A candle', 'A secret that someone keeps safe', 'Time'];

test('long answers are detected by words or length, short ones are not', () => {
  assert.equal(isLongAnswer('A coffin'), false);
  assert.equal(isLongAnswer('Cattle'), false);
  assert.equal(isLongAnswer('The shadow of a tree'), true);
  assert.equal(isLongAnswer('Incomprehensibilities'), false);
  assert.equal(isLongAnswer('Supercalifragilisticexpialidocious!!'), true);
  assert.equal(isLongAnswer(''), false);
});
test('choices contain the right answer once, 4 distinct options, no duplicates of it', () => {
  const correct = 'An echo that repeats everything you say';
  const c = buildChoices(correct, [...POOL, correct, correct.toUpperCase()], 'd:1');
  assert.equal(c.length, 4);
  assert.equal(c.filter((x) => normalizeAnswer(x) === normalizeAnswer(correct)).length, 1);
  assert.equal(new Set(c.map(normalizeAnswer)).size, 4);
});
test('the same seed gives the same order (reload-safe), a different seed can differ', () => {
  const a = buildChoices('The shadow of a tree at noon', POOL, '2026-12-29:7');
  assert.deepEqual(buildChoices('The shadow of a tree at noon', POOL, '2026-12-29:7'), a);
  const others = ['x', 'y', 'z', 'w', 'v'].map((s) => buildChoices('The shadow of a tree at noon', POOL, s).join('|'));
  assert.ok(new Set(others).size > 1);
});
test('not enough different answers -> no multiple choice (falls back to typing)', () => {
  assert.equal(buildChoices('Something long and unique here', ['Something long and unique here', 'Other'], 's'), null);
  assert.equal(buildChoices('x y z w', [], 's'), null);
});
