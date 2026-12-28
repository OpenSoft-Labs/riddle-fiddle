// Preset avatars: an animal emoji on a coloured circle. Stored as "<animal>:<colour>" (e.g. "fox:coral").
export const ANIMALS = {
  puzzle: '🧩', fox: '🦊', owl: '🦉', cat: '🐱', panda: '🐼', robot: '🤖',
  rocket: '🚀', star: '⭐', moon: '🌙', bulb: '💡', crown: '👑', ghost: '👻',
  ceocat: '😼',   // "CEO Cat": drawn as the SVG below (the emoji is only a text fallback)
};

// Original artwork (no third-party branding): a smug orange cat in a suit, sunglasses and a small gold crown.
// Fixed colours with a dark outline so it reads on every background colour. Constant markup, never built from user input.
const SVG_NS = 'http://www.w3.org/2000/svg';
export const ANIMAL_SVG = {
  ceocat: `<svg xmlns="${SVG_NS}" viewBox="0 0 64 64" role="img" aria-label="CEO Cat"><g transform="translate(3.5 5.5) scale(.89)">
  <path d="M6 64C6 51 18 46 32 46s26 5 26 18z" fill="#1f2a44" stroke="#0f172a" stroke-width="1.2"/>
  <path d="M25 46.5 32 58l7-11.5z" fill="#fff" stroke="#cbd5e1" stroke-width=".6"/>
  <path d="M30.2 49.5h3.6l-.8 2.6h-2z" fill="#dc2626"/><path d="M30.6 52.4h2.8l1.4 11.6h-5.6z" fill="#dc2626"/>
  <path d="M25 46.5 20 64M39 46.5 44 64" stroke="#0f172a" stroke-width="1" fill="none"/>
  <path d="M14.5 24 15 7l12.5 8.5zM49.5 24 49 7 36.5 15.5z" fill="#f4883a" stroke="#8a4513" stroke-width="1.4" stroke-linejoin="round"/>
  <path d="M17.5 20.5 17.8 11l7 5zM46.5 20.5 46.2 11l-7 5z" fill="#f9a8b8"/>
  <ellipse cx="32" cy="31" rx="18" ry="15.5" fill="#f4883a" stroke="#8a4513" stroke-width="1.4"/>
  <path d="M28.5 16.5v4.5M32 16v5.5M35.5 16.5v4.5" stroke="#c2570c" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M14.5 33h4M15 37l3.5-.8M49.5 33h-4M49 37l-3.5-.8" stroke="#c2570c" stroke-width="1.3" stroke-linecap="round"/>
  <rect x="15.5" y="26" width="15" height="9" rx="3.5" fill="#111827" stroke="#000" stroke-width=".8"/>
  <rect x="33.5" y="26" width="15" height="9" rx="3.5" fill="#111827" stroke="#000" stroke-width=".8"/>
  <path d="M30.5 29h3" stroke="#111827" stroke-width="1.6"/>
  <path d="M18 28.2l4-.1M36 28.2l4-.1" stroke="#fff" stroke-opacity=".7" stroke-width="1.2" stroke-linecap="round"/>
  <path d="M30 37.2h4l-2 2.4z" fill="#e8798f"/>
  <path d="M32 39.6c0 2.6-3.2 3.1-4.8 1.6M32 39.6c0 2.2 2.6 3.4 5.2 1.4" stroke="#7c2d12" stroke-width="1.2" fill="none" stroke-linecap="round"/>
  <path d="M25 13.5 26.2 5.5 29.4 10.2 32 3.8 34.6 10.2 37.8 5.5 39 13.5z" fill="#fbbf24" stroke="#a16207" stroke-width="1.1" stroke-linejoin="round"/>
  <circle cx="32" cy="3.8" r="1.1" fill="#ef4444"/><circle cx="26.2" cy="5.5" r=".9" fill="#38bdf8"/><circle cx="37.8" cy="5.5" r=".9" fill="#38bdf8"/>
  </g></svg>`,
};
/** A node showing the animal: inline SVG when we have artwork, otherwise the emoji. */
export function animalGlyph(animal) {
  if (Object.hasOwn(ANIMAL_SVG, animal)) {
    return document.importNode(new DOMParser().parseFromString(ANIMAL_SVG[animal], 'image/svg+xml').documentElement, true);
  }
  return document.createTextNode(ANIMALS[animal] ?? ANIMALS.puzzle);
}
export const COLORS = {
  coral: '#ff6f61', teal: '#0f766e', indigo: '#4f46e5', amber: '#f59e0b', rose: '#e11d48', sky: '#0284c7',
};
export const DEFAULT_AVATAR = 'puzzle:coral';

// Approved custom images live in the public `avatars` bucket as "<user id>/<submission id>.webp".
export const AVATAR_BASE = 'https://kvnadhknocxbcbiyobil.supabase.co/storage/v1/object/public/avatars/';
export const CUSTOM_AVATAR = 'custom:image';
const CUSTOM_PATH = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/;
export const isCustomPath = (p) => typeof p === 'string' && CUSTOM_PATH.test(p);
/** True when this profile should show its approved uploaded image. */
export const usesCustom = (row) => !!row && row.avatar === CUSTOM_AVATAR && isCustomPath(row.custom_avatar_path);

/** Turn any stored value into a safe {animal, color, emoji, hex}; anything unknown falls back to the default. */
export function parseAvatar(spec) {
  const [a, c] = String(spec ?? '').split(':');
  const animal = Object.hasOwn(ANIMALS, a) ? a : 'puzzle';
  const color = Object.hasOwn(COLORS, c) ? c : 'coral';
  return { animal, color, key: `${animal}:${color}`, emoji: ANIMALS[animal], hex: COLORS[color] };
}
export const isValidAvatar = (spec) => typeof spec === 'string' && parseAvatar(spec).key === spec;

/** A small round avatar element (browser only). */
export function avatarElement(spec, size = 36) {
  const { emoji, hex, animal, color } = parseAvatar(spec);
  const el = document.createElement('span');
  el.className = 'avatar';
  if (Object.hasOwn(ANIMAL_SVG, animal)) el.appendChild(animalGlyph(animal)); else el.textContent = emoji;
  el.style.setProperty('--avatar-bg', hex);
  el.style.setProperty('--avatar-size', size + 'px');
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', `${color} ${animal} avatar`);
  return el;
}

/** Avatar for a profile/leaderboard row ({ avatar, custom_avatar_path }): approved image if chosen, else the preset. */
export function profileAvatar(row, size = 36) {
  if (!usesCustom(row)) return avatarElement(row && row.avatar, size);
  const el = avatarElement(DEFAULT_AVATAR, size);
  const img = document.createElement('img');
  img.src = AVATAR_BASE + row.custom_avatar_path;
  img.alt = 'Profile picture';
  img.width = img.height = size;
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('load', () => el.replaceChildren(img));      // keep the preset showing until the image is ready / if it fails
  return el;
}
