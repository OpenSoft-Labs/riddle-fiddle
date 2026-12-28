import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import * as magick from '@imagemagick/magick-wasm';
import { processAvatar, sniff, dimensions, MAX_BYTES, ImageError } from './image.js';

before(async () => {
  const require = createRequire(import.meta.url);
  await magick.initializeImageMagick(readFileSync(require.resolve('@imagemagick/magick-wasm/magick.wasm')));
});
const make = (fmt, w = 300, h = 200) => sharp({ create: { width: w, height: h, channels: 3, background: '#e11d48' } })[fmt]().toBuffer().then((b) => new Uint8Array(b));
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return 'no error'; };

test('png, jpeg and webp are accepted and come out as 256x256 webp', async () => {
  for (const fmt of ['png', 'jpeg', 'webp']) {
    const { webp, kind } = processAvatar(magick, await make(fmt));
    assert.equal(kind, fmt === 'jpeg' ? 'jpeg' : fmt);
    assert.equal(sniff(webp), 'webp');
    const m = await sharp(webp).metadata();
    assert.deepEqual([m.format, m.width, m.height], ['webp', 256, 256]);
  }
});
test('metadata (EXIF) is stripped', async () => {
  const withExif = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#000' } }).jpeg().withMetadata({ exif: { IFD0: { Copyright: 'secret-gps-marker' } } }).toBuffer());
  assert.ok(Buffer.from(withExif).includes('secret-gps-marker'));
  const { webp } = processAvatar(magick, withExif);
  assert.ok(!Buffer.from(webp).includes('secret-gps-marker'));
  assert.equal((await sharp(webp).metadata()).exif, undefined);
});
test('dimension parsing agrees with the real size', async () => {
  for (const fmt of ['png', 'jpeg', 'webp']) assert.deepEqual(dimensions(await make(fmt, 123, 77), fmt), { w: 123, h: 77 });
});
test('files that only pretend to be images are rejected by content, not by name', () => {
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(code(() => processAvatar(magick, enc('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>'))), 'bad_type');
  assert.equal(code(() => processAvatar(magick, enc('MZ\x90\x00 exe'))), 'bad_type');
  assert.equal(code(() => processAvatar(magick, enc('<?php system($_GET[0]); ?>'))), 'bad_type');
  assert.equal(code(() => processAvatar(magick, enc('GIF89a....'))), 'bad_type');
  assert.equal(code(() => processAvatar(magick, new Uint8Array(0))), 'empty');
});
test('a PNG header followed by junk is rejected', async () => {
  const png = await make('png');
  assert.equal(code(() => processAvatar(magick, png.slice(0, 60))), 'bad_image');
  const junk = new Uint8Array([...png.slice(0, 33), ...new Uint8Array(200).fill(7)]);
  assert.equal(code(() => processAvatar(magick, junk)), 'bad_image');
});
test('size, tiny and huge dimensions are rejected', async () => {
  const big = new Uint8Array(MAX_BYTES + 1); big.set((await make('png')).slice(0, 8));
  assert.equal(code(() => processAvatar(magick, big)), 'too_large');
  assert.equal(code(() => processAvatar(magick, new Uint8Array(0).constructor.from(readTiny))), 'too_small');
  assert.equal(code(() => processAvatar(magick, hugeHeader)), 'too_big_dimensions');
});
let readTiny, hugeHeader;
before(async () => {
  readTiny = await make('png', 8, 8);
  hugeHeader = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#000' } }).png().toBuffer());
  new DataView(hugeHeader.buffer).setUint32(16, 60000);   // claim 60000 px wide: must be refused before decoding
});
test('errors are ImageError instances', () => { try { processAvatar(magick, new Uint8Array(3)); } catch (e) { assert.ok(e instanceof ImageError); } });
