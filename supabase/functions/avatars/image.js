// Server-side avatar image checks and re-encoding. Pure functions; the ImageMagick module is injected so the same code
// runs in the Deno Edge Function and in the Node tests.
export const MAX_BYTES = 2 * 1024 * 1024;
export const MIN_SIDE = 32;
export const MAX_SIDE = 4096;     // refuse decompression bombs before decoding
export const OUT_SIDE = 256;

export class ImageError extends Error { constructor(code, message) { super(message); this.code = code; } }
const bad = (code, msg) => { throw new ImageError(code, msg); };
const ascii = (b, from, len) => String.fromCharCode(...b.slice(from, from + len));

/** The real type from the file's own bytes (the declared MIME type / extension are never trusted). */
export function sniff(b) {
  if (b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') return 'webp';
  return null;
}

/** Width/height from the headers only (no decoding). Returns null if the header is malformed. */
export function dimensions(b, kind) {
  const u32 = (o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (kind === 'png') return b.length >= 24 && ascii(b, 12, 4) === 'IHDR' ? { w: u32(16), h: u32(20) } : null;
  if (kind === 'webp') {
    const t = ascii(b, 12, 4);
    if (t === 'VP8X' && b.length >= 30) return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (t === 'VP8L' && b.length >= 25 && b[20] === 0x2f) { const v = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return { w: 1 + (v & 0x3fff), h: 1 + ((v >> 14) & 0x3fff) }; }
    if (t === 'VP8 ' && b.length >= 30 && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff };
    return null;
  }
  // jpeg: walk the segments to the first start-of-frame marker
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) return null;
    const m = b[o + 1];
    if (m === 0xff) { o++; continue; }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: (b[o + 7] << 8) | b[o + 8], h: (b[o + 5] << 8) | b[o + 6] };
    o += 2 + ((b[o + 2] << 8) | b[o + 3]);
  }
  return null;
}

/** Validate and re-encode. Returns { webp: Uint8Array, kind }. Throws ImageError with a stable code. */
/** @returns {{ webp: Uint8Array, kind: string }} */
export function processAvatar(magick, bytes) {
  const { ImageMagick, MagickFormat, MagickGeometry, MagickReadSettings, Gravity } = magick;
  if (!bytes || !bytes.length) bad('empty', 'Empty file');
  if (bytes.length > MAX_BYTES) bad('too_large', 'Image is larger than 2 MB');
  const kind = sniff(bytes);
  if (!kind) bad('bad_type', 'Only PNG, JPEG and WebP images are accepted');
  const dim = dimensions(bytes, kind);
  if (!dim) bad('bad_image', 'Could not read the image header');
  if (dim.w < MIN_SIDE || dim.h < MIN_SIDE) bad('too_small', `Image must be at least ${MIN_SIDE}x${MIN_SIDE}`);
  if (dim.w > MAX_SIDE || dim.h > MAX_SIDE) bad('too_big_dimensions', `Image must be at most ${MAX_SIDE}x${MAX_SIDE}`);
  // Force the decoder that matches the sniffed bytes so ImageMagick never auto-detects another (SVG, PDF, MVG...) coder.
  const settings = new MagickReadSettings();
  settings.format = { png: MagickFormat.Png, jpeg: MagickFormat.Jpeg, webp: MagickFormat.WebP }[kind];
  /** @type {Uint8Array | undefined} */
  let out;
  try {
    ImageMagick.read(bytes, settings, (img) => {
      img.strip();                                   // drop EXIF / ICC / comments
      const g = new MagickGeometry(OUT_SIDE, OUT_SIDE);
      g.fillArea = true;                             // cover the square
      img.resize(g);
      img.crop(new MagickGeometry(OUT_SIDE, OUT_SIDE), Gravity.Center);
      img.resetPage();
      img.quality = 85;
      img.write(MagickFormat.WebP, (data) => { out = new Uint8Array(data); });
    });
  } catch (e) { if (globalThis.AVATAR_DEBUG) console.error(e); bad('bad_image', 'The image could not be decoded'); }
  if (!out || sniff(out) !== 'webp' || out.length > 262144) bad('bad_image', 'The image could not be processed');
  return { webp: /** @type {Uint8Array} */ (out), kind: /** @type {string} */ (kind) };
}
